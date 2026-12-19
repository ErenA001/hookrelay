/**
 * Presenters convert internal records (epoch milliseconds, secrets) into the
 * public API representation (ISO timestamps, no internal fields).
 */

/**
 * @param {number | null | undefined} ms
 * @returns {string | null}
 */
function toIso(ms) {
  return ms === null || ms === undefined ? null : new Date(ms).toISOString();
}

/**
 * @param {object} subscriber
 * @param {{ includeSecret?: boolean }} [options] The secret is only shown on creation.
 */
export function presentSubscriber(subscriber, { includeSecret = false } = {}) {
  const view = {
    id: subscriber.id,
    url: subscriber.url,
    eventTypes: subscriber.eventTypes,
    description: subscriber.description,
    active: subscriber.active,
    createdAt: toIso(subscriber.createdAt),
    updatedAt: toIso(subscriber.updatedAt),
  };
  if (includeSecret) view.secret = subscriber.secret;
  return view;
}

/** @param {object} event */
export function presentEvent(event) {
  return {
    id: event.id,
    type: event.type,
    data: event.data,
    idempotencyKey: event.idempotencyKey,
    createdAt: toIso(event.createdAt),
  };
}

/** @param {import('./models.js').DeliveryRecord} delivery */
export function presentDelivery(delivery) {
  return {
    id: delivery.id,
    eventId: delivery.eventId,
    subscriberId: delivery.subscriberId,
    status: delivery.status,
    attemptCount: delivery.attemptCount,
    replayCount: delivery.replayCount,
    nextAttemptAt: toIso(delivery.nextAttemptAt),
    lastError: delivery.lastError,
    deadReason: delivery.deadReason,
    createdAt: toIso(delivery.createdAt),
    updatedAt: toIso(delivery.updatedAt),
    attempts: delivery.attempts.map((attempt) => ({
      number: attempt.number,
      startedAt: toIso(attempt.startedAt),
      statusCode: attempt.statusCode,
      durationMs: attempt.durationMs,
      error: attempt.error,
    })),
  };
}
