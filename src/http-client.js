import { USER_AGENT } from './constants.js';

/** 4xx statuses that signal a transient condition and are therefore retried. */
export const RETRYABLE_CLIENT_ERROR_STATUSES = Object.freeze(new Set([408, 429]));

const HTTP_OK_MIN = 200;
const HTTP_OK_MAX = 299;
const HTTP_SERVER_ERROR_MIN = 500;

/**
 * @typedef {object} WebhookRequest
 * @property {string} url
 * @property {string} body Exact string that was signed.
 * @property {Record<string, string>} headers
 * @property {number} timeoutMs
 *
 * @typedef {object} WebhookResult
 * @property {boolean} ok True for 2xx.
 * @property {number | null} statusCode Null when no response was received.
 * @property {number} durationMs
 * @property {string | null} error
 * @property {boolean} retryable Whether another attempt could succeed.
 */

/**
 * Classifies an HTTP status.
 *  - 2xx: success
 *  - 5xx, 408, 429: transient, retry
 *  - everything else (other 4xx, 3xx): permanent, do not retry
 *
 * @param {number} statusCode
 * @returns {{ ok: boolean, retryable: boolean }}
 */
export function classifyStatus(statusCode) {
  if (statusCode >= HTTP_OK_MIN && statusCode <= HTTP_OK_MAX) return { ok: true, retryable: false };
  const retryable = statusCode >= HTTP_SERVER_ERROR_MIN || RETRYABLE_CLIENT_ERROR_STATUSES.has(statusCode);
  return { ok: false, retryable };
}

/** @param {Response} response */
async function discardBody(response) {
  try {
    await response.body?.cancel();
  } catch {
    // The status code is already known; a failure to drain the body is irrelevant.
  }
}

/**
 * Performs one webhook POST with a hard timeout. Never throws: every outcome is
 * returned as a `WebhookResult` so the worker can record it uniformly.
 * Redirects are not followed (`redirect: 'manual'`) so a subscriber cannot
 * bounce the signed request to another host.
 *
 * @param {WebhookRequest} request
 * @param {typeof fetch} [fetchImpl] Injectable for tests.
 * @returns {Promise<WebhookResult>}
 */
export async function sendWebhook({ url, body, headers, timeoutMs }, fetchImpl = globalThis.fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = performance.now();
  const elapsed = () => Math.round(performance.now() - startedAt);

  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'user-agent': USER_AGENT, ...headers },
      body,
      signal: controller.signal,
      redirect: 'manual',
    });
    await discardBody(response);
    const { ok, retryable } = classifyStatus(response.status);
    return {
      ok,
      statusCode: response.status,
      durationMs: elapsed(),
      error: ok ? null : `HTTP ${response.status}`,
      retryable,
    };
  } catch (error) {
    const timedOut = controller.signal.aborted;
    const reason = error?.cause?.code ?? error?.message ?? String(error);
    return {
      ok: false,
      statusCode: null,
      durationMs: elapsed(),
      error: timedOut ? `timeout after ${timeoutMs}ms` : `network_error: ${reason}`,
      retryable: true,
    };
  } finally {
    clearTimeout(timer);
  }
}
