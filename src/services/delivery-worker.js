import { computeBackoffDelay } from '../backoff.js';
import {
  DeadReason,
  DeliveryStatus,
  DELIVERY_ID_HEADER,
  EVENT_TYPE_HEADER,
} from '../constants.js';
import { serializeEvent } from '../payload.js';
import { buildSignatureHeader, SIGNATURE_HEADER, TIMESTAMP_HEADER } from '../signature.js';

const MS_PER_SECOND = 1000;

/**
 * Background worker: picks due deliveries, signs and sends them, records the
 * attempt and decides what happens next (success, retry, dead letter).
 *
 * Guarantees at-least-once delivery: a delivery is only marked `succeeded`
 * after a 2xx response. If the process crashes mid-request, the delivery is
 * re-queued on the next start (`recoverInterrupted`), so receivers must be
 * idempotent (the `x-hookrelay-delivery-id` header is stable across retries).
 */
export class DeliveryWorker {
  #deliveries;
  #subscribers;
  #events;
  #clock;
  #scheduler;
  #sender;
  #random;
  #logger;
  #maxAttempts;
  #backoff;
  #requestTimeoutMs;
  #pollIntervalMs;
  #concurrency;

  #running = false;
  #timer = null;
  /** @type {Promise<void> | null} */
  #currentTick = null;
  /** @type {Set<Promise<void>>} */
  #inFlight = new Set();

  /**
   * @param {object} deps
   * @param {import('../repositories.js').DeliveryRepository} deps.deliveries
   * @param {import('../repositories.js').SubscriberRepository} deps.subscribers
   * @param {import('../repositories.js').EventRepository} deps.events
   * @param {import('../clock.js').Clock} deps.clock
   * @param {import('../clock.js').Scheduler} deps.scheduler
   * @param {(request: import('../http-client.js').WebhookRequest) => Promise<import('../http-client.js').WebhookResult>} deps.sender
   * @param {() => number} deps.random
   * @param {import('../logger.js').Logger} deps.logger
   * @param {import('../config.js').Config} deps.config
   */
  constructor({ deliveries, subscribers, events, clock, scheduler, sender, random, logger, config }) {
    this.#deliveries = deliveries;
    this.#subscribers = subscribers;
    this.#events = events;
    this.#clock = clock;
    this.#scheduler = scheduler;
    this.#sender = sender;
    this.#random = random;
    this.#logger = logger;
    this.#maxAttempts = config.maxAttempts;
    this.#backoff = config.backoff;
    this.#requestTimeoutMs = config.requestTimeoutMs;
    this.#pollIntervalMs = config.pollIntervalMs;
    this.#concurrency = config.concurrency;
  }

  /**
   * Re-queues deliveries left `in_flight` by a crashed process.
   * @returns {number} How many deliveries were recovered.
   */
  recoverInterrupted() {
    const now = this.#clock.now();
    const stuck = this.#deliveries.list({ status: DeliveryStatus.IN_FLIGHT });
    for (const delivery of stuck) {
      this.#deliveries.update({
        ...delivery,
        status: DeliveryStatus.PENDING,
        nextAttemptAt: now,
        updatedAt: now,
      });
    }
    return stuck.length;
  }

  /**
   * Processes every due delivery (bounded by the concurrency limit) and waits
   * for them to finish. Exposed publicly so tests can drive the worker with a
   * fake clock instead of waiting for real timers.
   *
   * @returns {Promise<number>} Number of deliveries attempted.
   */
  async processDue() {
    const capacity = this.#concurrency - this.#inFlight.size;
    if (capacity <= 0) return 0;

    const due = this.#deliveries.listDue(this.#clock.now()).slice(0, capacity);
    const tasks = due.map((delivery) => {
      // Claim synchronously (before any await) so overlapping calls never
      // pick the same delivery twice.
      const claimed = this.#deliveries.update({
        ...delivery,
        status: DeliveryStatus.IN_FLIGHT,
        updatedAt: this.#clock.now(),
      });
      const task = this.#attempt(claimed)
        .catch((error) => this.#logger.error('delivery attempt crashed', { id: claimed.id, error: error.message }))
        .finally(() => this.#inFlight.delete(task));
      this.#inFlight.add(task);
      return task;
    });
    await Promise.all(tasks);
    return due.length;
  }

  /** Starts the polling loop. Idempotent. */
  start() {
    if (this.#running) return;
    this.#running = true;
    const recovered = this.recoverInterrupted();
    if (recovered > 0) this.#logger.info('recovered interrupted deliveries', { recovered });
    this.#scheduleNext();
  }

  /**
   * Stops polling and waits for in-flight requests to settle, so no delivery
   * is abandoned half-recorded during a graceful shutdown.
   */
  async stop() {
    this.#running = false;
    if (this.#timer !== null) {
      this.#scheduler.clearTimeout(this.#timer);
      this.#timer = null;
    }
    await this.#currentTick;
    await Promise.allSettled([...this.#inFlight]);
  }

  #scheduleNext() {
    if (!this.#running) return;
    this.#timer = this.#scheduler.setTimeout(() => this.#tick(), this.#pollIntervalMs);
  }

  #tick() {
    this.#timer = null;
    this.#currentTick = this.processDue()
      .catch((error) => this.#logger.error('worker tick failed', { error: error.message }))
      .finally(() => {
        this.#currentTick = null;
        this.#scheduleNext();
      });
  }

  /**
   * @param {import('../models.js').DeliveryRecord} delivery Already claimed (in_flight).
   */
  async #attempt(delivery) {
    const subscriber = this.#subscribers.get(delivery.subscriberId);
    if (subscriber === undefined || !subscriber.active) {
      this.#deadLetterWithoutAttempt(delivery, DeadReason.SUBSCRIBER_UNAVAILABLE, 'subscriber is missing or inactive');
      return;
    }
    const event = this.#events.get(delivery.eventId);
    if (event === undefined) {
      this.#deadLetterWithoutAttempt(delivery, DeadReason.EVENT_MISSING, 'event record is missing');
      return;
    }

    const body = serializeEvent(event);
    const startedAt = this.#clock.now();
    const timestamp = Math.floor(startedAt / MS_PER_SECOND);
    const headers = {
      'content-type': 'application/json',
      [TIMESTAMP_HEADER]: String(timestamp),
      [SIGNATURE_HEADER]: buildSignatureHeader(subscriber.secret, timestamp, body),
      [DELIVERY_ID_HEADER]: delivery.id,
      [EVENT_TYPE_HEADER]: event.type,
    };

    /** @type {import('../http-client.js').WebhookResult} */
    let result;
    try {
      result = await this.#sender({
        url: subscriber.url,
        body,
        headers,
        timeoutMs: this.#requestTimeoutMs,
      });
    } catch (error) {
      result = {
        ok: false,
        statusCode: null,
        durationMs: 0,
        error: `sender_error: ${error?.message ?? String(error)}`,
        retryable: true,
      };
    }
    this.#recordResult(delivery, result, startedAt);
  }

  /**
   * @param {import('../models.js').DeliveryRecord} delivery
   * @param {import('../http-client.js').WebhookResult} result
   * @param {number} startedAt
   */
  #recordResult(delivery, result, startedAt) {
    const now = this.#clock.now();
    const next = {
      ...delivery,
      attempts: [
        ...delivery.attempts,
        {
          number: delivery.attempts.length + 1,
          startedAt,
          statusCode: result.statusCode,
          durationMs: result.durationMs,
          error: result.error,
        },
      ],
      attemptCount: delivery.attemptCount + 1,
      lastError: result.ok ? null : result.error,
      updatedAt: now,
    };

    if (result.ok) {
      next.status = DeliveryStatus.SUCCEEDED;
      next.nextAttemptAt = null;
      next.deadReason = null;
    } else if (!result.retryable) {
      next.status = DeliveryStatus.DEAD;
      next.nextAttemptAt = null;
      next.deadReason = DeadReason.PERMANENT_FAILURE;
    } else if (next.attemptCount >= this.#maxAttempts) {
      next.status = DeliveryStatus.DEAD;
      next.nextAttemptAt = null;
      next.deadReason = DeadReason.MAX_ATTEMPTS;
    } else {
      next.status = DeliveryStatus.PENDING;
      next.nextAttemptAt = now + computeBackoffDelay(next.attemptCount, this.#backoff, this.#random);
    }

    this.#deliveries.update(next);
    this.#logger.info('delivery attempt finished', {
      id: next.id,
      status: next.status,
      attempt: next.attemptCount,
      statusCode: result.statusCode,
    });
  }

  /**
   * @param {import('../models.js').DeliveryRecord} delivery
   * @param {string} reason One of DeadReason.
   * @param {string} message
   */
  #deadLetterWithoutAttempt(delivery, reason, message) {
    this.#deliveries.update({
      ...delivery,
      status: DeliveryStatus.DEAD,
      deadReason: reason,
      lastError: message,
      nextAttemptAt: null,
      updatedAt: this.#clock.now(),
    });
    this.#logger.info('delivery dead-lettered without attempt', { id: delivery.id, reason });
  }
}
