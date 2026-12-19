import { createHmac, timingSafeEqual } from 'node:crypto';

/** Header carrying one or more `v1=<hex>` signatures (comma separated). */
export const SIGNATURE_HEADER = 'x-hookrelay-signature';
/** Header carrying the Unix timestamp (seconds) that was signed. */
export const TIMESTAMP_HEADER = 'x-hookrelay-timestamp';
export const SIGNATURE_VERSION = 'v1';
/** Default maximum clock skew / replay window accepted by `verifySignature`. */
export const DEFAULT_TOLERANCE_SECONDS = 300;

const MAX_TIMESTAMP_DIGITS = 15;

/**
 * HMAC-SHA256 over `"<timestamp>.<body>"`, hex encoded.
 * Binding the timestamp into the signed string prevents an attacker from
 * re-using an old signature with a fresh timestamp.
 *
 * @param {string} secret
 * @param {string | number} timestamp Unix seconds.
 * @param {string | Uint8Array} body Raw request body, exactly as sent.
 * @returns {string}
 */
export function computeSignature(secret, timestamp, body) {
  const text = typeof body === 'string' ? body : Buffer.from(body).toString('utf8');
  return createHmac('sha256', secret).update(`${timestamp}.${text}`).digest('hex');
}

/**
 * Builds the signature header value. Passing several secrets emits several
 * signatures, which enables zero-downtime secret rotation.
 *
 * @param {string | string[]} secrets
 * @param {string | number} timestamp
 * @param {string | Uint8Array} body
 * @returns {string}
 */
export function buildSignatureHeader(secrets, timestamp, body) {
  const list = Array.isArray(secrets) ? secrets : [secrets];
  return list
    .map((secret) => `${SIGNATURE_VERSION}=${computeSignature(secret, timestamp, body)}`)
    .join(',');
}

/**
 * Receiver-side verification helper. Returns `false` for any malformed,
 * stale or mismatching input; it never throws on bad user input.
 *
 * @param {object} params
 * @param {string} params.secret Subscriber secret.
 * @param {string | Uint8Array} params.body Raw body (NOT re-serialised JSON).
 * @param {string | number} params.timestamp Value of the timestamp header.
 * @param {string} params.signature Value of the signature header.
 * @param {number} [params.toleranceSeconds]
 * @param {number} [params.nowSeconds] Injectable for tests.
 * @returns {boolean}
 */
export function verifySignature({
  secret,
  body,
  timestamp,
  signature,
  toleranceSeconds = DEFAULT_TOLERANCE_SECONDS,
  nowSeconds = Math.floor(Date.now() / 1000),
}) {
  if (typeof signature !== 'string' || signature.length === 0) return false;

  const timestampText = String(timestamp ?? '');
  if (!new RegExp(`^\\d{1,${MAX_TIMESTAMP_DIGITS}}$`).test(timestampText)) return false;
  if (Math.abs(nowSeconds - Number(timestampText)) > toleranceSeconds) return false;

  const expected = Buffer.from(computeSignature(secret, timestampText, body), 'hex');
  const prefix = `${SIGNATURE_VERSION}=`;

  let matched = false;
  for (const candidate of signature.split(',')) {
    const trimmed = candidate.trim();
    if (!trimmed.startsWith(prefix)) continue;
    const actual = Buffer.from(trimmed.slice(prefix.length), 'hex');
    // timingSafeEqual throws on length mismatch, so compare lengths first.
    if (actual.length !== expected.length) continue;
    if (timingSafeEqual(actual, expected)) matched = true;
  }
  return matched;
}
