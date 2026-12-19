/**
 * Shared constants. Keeping them in one place avoids "magic strings" scattered
 * across the worker, services and HTTP layer.
 */

/** Lifecycle states of a delivery. `dead` means "in the dead-letter queue". */
export const DeliveryStatus = Object.freeze({
  PENDING: 'pending',
  IN_FLIGHT: 'in_flight',
  SUCCEEDED: 'succeeded',
  DEAD: 'dead',
});

/** Why a delivery ended up in the dead-letter queue. */
export const DeadReason = Object.freeze({
  MAX_ATTEMPTS: 'max_attempts_exceeded',
  PERMANENT_FAILURE: 'permanent_failure',
  SUBSCRIBER_UNAVAILABLE: 'subscriber_unavailable',
  EVENT_MISSING: 'event_missing',
});

/** Headers (lower-case) added to every outgoing webhook besides the signature ones. */
export const DELIVERY_ID_HEADER = 'x-hookrelay-delivery-id';
export const EVENT_TYPE_HEADER = 'x-hookrelay-event-type';

export const USER_AGENT = 'HookRelay/1.0';

/** Wildcard that matches every event type in a subscriber filter. */
export const MATCH_ALL_EVENTS = '*';
