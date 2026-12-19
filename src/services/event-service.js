import { createHash } from 'node:crypto';
import { ConflictError, NotFoundError } from '../errors.js';
import { newId } from '../ids.js';
import { matchesEventType } from '../matching.js';
import { createPendingDelivery } from '../models.js';

/**
 * Hash used to detect an Idempotency-Key being re-used with a different body.
 * Note: it depends on JSON key order; a client that reorders keys between
 * retries will see a conflict (documented trade-off).
 *
 * @param {string} type
 * @param {object} data
 * @returns {string}
 */
function fingerprintOf(type, data) {
  return createHash('sha256').update(JSON.stringify([type, data])).digest('hex');
}

export class EventService {
  #events;
  #idempotency;
  #subscribers;
  #deliveries;
  #clock;

  /**
   * @param {object} deps
   * @param {import('../repositories.js').EventRepository} deps.events
   * @param {import('../repositories.js').IdempotencyRepository} deps.idempotency
   * @param {import('../repositories.js').SubscriberRepository} deps.subscribers
   * @param {import('../repositories.js').DeliveryRepository} deps.deliveries
   * @param {import('../clock.js').Clock} deps.clock
   */
  constructor({ events, idempotency, subscribers, deliveries, clock }) {
    this.#events = events;
    this.#idempotency = idempotency;
    this.#subscribers = subscribers;
    this.#deliveries = deliveries;
    this.#clock = clock;
  }

  /**
   * Stores an event and fans it out to every active, matching subscriber.
   *
   * Write order matters for crash safety: event -> deliveries -> idempotency
   * record. If the process dies midway, a client retry may create a duplicate
   * event (at-least-once, acceptable) but can never be told "already done"
   * while deliveries are missing.
   *
   * @param {{ type: string, data: object, idempotencyKey?: string }} input Validated input.
   * @returns {{ event: object, deliveries: import('../models.js').DeliveryRecord[], deduplicated: boolean }}
   */
  ingest({ type, data, idempotencyKey }) {
    const fingerprint = fingerprintOf(type, data);

    if (idempotencyKey !== undefined) {
      const existing = this.#idempotency.get(idempotencyKey);
      if (existing !== undefined) {
        if (existing.fingerprint !== fingerprint) {
          throw new ConflictError(
            'idempotency_key_reused',
            'This Idempotency-Key was already used with a different request body',
          );
        }
        const event = this.#events.get(existing.eventId);
        if (event !== undefined) {
          return {
            event,
            deliveries: this.#deliveries.list({ eventId: event.id }),
            deduplicated: true,
          };
        }
        // The key points to a missing event (partial write): fall through and recreate.
      }
    }

    const now = this.#clock.now();
    const event = {
      id: newId('evt'),
      type,
      data,
      idempotencyKey: idempotencyKey ?? null,
      fingerprint,
      createdAt: now,
    };
    this.#events.insert(event);

    const deliveries = this.#subscribers
      .list()
      .filter((subscriber) => subscriber.active && matchesEventType(subscriber.eventTypes, type))
      .map((subscriber) => createPendingDelivery({ eventId: event.id, subscriberId: subscriber.id, now }));
    for (const delivery of deliveries) this.#deliveries.insert(delivery);

    if (idempotencyKey !== undefined) {
      this.#idempotency.put({ id: idempotencyKey, eventId: event.id, fingerprint, createdAt: now });
    }
    return { event, deliveries, deduplicated: false };
  }

  /** @param {string} id */
  get(id) {
    const event = this.#events.get(id);
    if (event === undefined) throw new NotFoundError('event', id);
    return event;
  }
}
