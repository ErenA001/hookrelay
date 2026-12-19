import { randomUUID } from 'node:crypto';

/**
 * Generates a prefixed, URL-safe identifier such as `evt_3f2a...`.
 * @param {string} prefix Short resource prefix (sub, evt, dlv).
 * @returns {string}
 */
export function newId(prefix) {
  return `${prefix}_${randomUUID().replaceAll('-', '')}`;
}
