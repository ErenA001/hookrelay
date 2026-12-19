import { DeliveryStatus } from './constants.js';
import { ValidationError } from './errors.js';

export const MAX_URL_LENGTH = 2048;
export const MAX_DESCRIPTION_LENGTH = 200;
export const MAX_EVENT_TYPE_FILTERS = 50;
export const MAX_IDEMPOTENCY_KEY_LENGTH = 255;

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);
const EVENT_TYPE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const EVENT_FILTER_PATTERN = /^(\*|[A-Za-z0-9][A-Za-z0-9._:-]{0,99}(\.\*)?)$/;
const PRINTABLE_ASCII_PATTERN = /^[\x21-\x7E]+$/;
const DIGITS_PATTERN = /^\d+$/;

/** @param {unknown} value */
const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * @param {Array<{ field: string, message: string }>} details
 * @returns {never}
 */
function fail(details) {
  throw new ValidationError('Request validation failed', details);
}

/**
 * @param {unknown} value
 * @returns {string | null} Error message, or null when valid.
 */
function checkUrl(value) {
  if (typeof value !== 'string' || value.length === 0) return 'must be a non-empty string';
  if (value.length > MAX_URL_LENGTH) return `must be at most ${MAX_URL_LENGTH} characters`;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return 'must be an absolute URL';
  }
  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) return 'must use http or https';
  if (parsed.username || parsed.password) return 'must not contain embedded credentials';
  return null;
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function checkEventTypeFilters(value) {
  if (!Array.isArray(value) || value.length === 0) return 'must be a non-empty array of strings';
  if (value.length > MAX_EVENT_TYPE_FILTERS) return `must contain at most ${MAX_EVENT_TYPE_FILTERS} entries`;
  const invalid = value.find((item) => typeof item !== 'string' || !EVENT_FILTER_PATTERN.test(item));
  return invalid === undefined ? null : `invalid event type filter: ${JSON.stringify(invalid)}`;
}

/**
 * Validates a subscriber create (full) or update (partial) payload.
 *
 * @param {unknown} body
 * @param {{ partial?: boolean }} [options]
 * @returns {{ url?: string, eventTypes?: string[], description?: string, active?: boolean }}
 */
export function validateSubscriberInput(body, { partial = false } = {}) {
  if (!isPlainObject(body)) fail([{ field: 'body', message: 'must be a JSON object' }]);

  const errors = [];
  const result = {};

  if (body.url !== undefined || !partial) {
    const message = checkUrl(body.url);
    if (message) errors.push({ field: 'url', message });
    else result.url = body.url;
  }

  if (body.eventTypes !== undefined) {
    const message = checkEventTypeFilters(body.eventTypes);
    if (message) errors.push({ field: 'eventTypes', message });
    else result.eventTypes = [...new Set(body.eventTypes)];
  } else if (!partial) {
    result.eventTypes = ['*'];
  }

  if (body.description !== undefined) {
    if (typeof body.description !== 'string' || body.description.length > MAX_DESCRIPTION_LENGTH) {
      errors.push({ field: 'description', message: `must be a string of at most ${MAX_DESCRIPTION_LENGTH} characters` });
    } else {
      result.description = body.description;
    }
  } else if (!partial) {
    result.description = '';
  }

  if (body.active !== undefined) {
    if (typeof body.active !== 'boolean') errors.push({ field: 'active', message: 'must be a boolean' });
    else result.active = body.active;
  } else if (!partial) {
    result.active = true;
  }

  if (partial && errors.length === 0 && Object.keys(result).length === 0) {
    errors.push({ field: 'body', message: 'at least one updatable field is required' });
  }
  if (errors.length > 0) fail(errors);
  return result;
}

/**
 * @param {unknown} body
 * @returns {{ type: string, data: object }}
 */
export function validateEventInput(body) {
  if (!isPlainObject(body)) fail([{ field: 'body', message: 'must be a JSON object' }]);
  const errors = [];
  if (typeof body.type !== 'string' || !EVENT_TYPE_PATTERN.test(body.type)) {
    errors.push({ field: 'type', message: 'must match [A-Za-z0-9][A-Za-z0-9._:-]{0,99}' });
  }
  if (!isPlainObject(body.data)) {
    errors.push({ field: 'data', message: 'must be a JSON object' });
  }
  if (errors.length > 0) fail(errors);
  return { type: body.type, data: body.data };
}

/**
 * @param {string | undefined} value Raw `Idempotency-Key` header.
 * @returns {string | undefined}
 */
export function validateIdempotencyKey(value) {
  if (value === undefined) return undefined;
  const key = String(value).trim();
  if (key.length === 0 || key.length > MAX_IDEMPOTENCY_KEY_LENGTH || !PRINTABLE_ASCII_PATTERN.test(key)) {
    fail([
      {
        field: 'Idempotency-Key',
        message: `must be 1-${MAX_IDEMPOTENCY_KEY_LENGTH} printable ASCII characters without spaces`,
      },
    ]);
  }
  return key;
}

/**
 * Parses list query parameters (`status`, `subscriberId`, `eventId`, `limit`).
 *
 * @param {URLSearchParams} searchParams
 * @param {{ defaultLimit: number, maxLimit: number }} limits
 * @returns {{ status?: string, subscriberId?: string, eventId?: string, limit: number }}
 */
export function parseListQuery(searchParams, { defaultLimit, maxLimit }) {
  const errors = [];
  const filters = {};

  const status = searchParams.get('status');
  if (status !== null) {
    if (Object.values(DeliveryStatus).includes(status)) filters.status = status;
    else errors.push({ field: 'status', message: `must be one of ${Object.values(DeliveryStatus).join(', ')}` });
  }

  for (const key of ['subscriberId', 'eventId']) {
    const value = searchParams.get(key);
    if (value !== null && value !== '') filters[key] = value;
  }

  let limit = defaultLimit;
  const rawLimit = searchParams.get('limit');
  if (rawLimit !== null) {
    if (!DIGITS_PATTERN.test(rawLimit) || Number(rawLimit) < 1) {
      errors.push({ field: 'limit', message: 'must be a positive integer' });
    } else {
      limit = Math.min(Number(rawLimit), maxLimit);
    }
  }

  if (errors.length > 0) fail(errors);
  return { ...filters, limit };
}
