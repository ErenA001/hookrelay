/**
 * @typedef {{
 *   info: (message: string, meta?: object) => void,
 *   error: (message: string, meta?: object) => void,
 * }} Logger
 */

/** @type {Logger} */
export const noopLogger = Object.freeze({
  info() {},
  error() {},
});

/**
 * Structured JSON-lines logger.
 * @param {(line: string) => void} [write]
 * @returns {Logger}
 */
export function createConsoleLogger(write = (line) => process.stdout.write(`${line}\n`)) {
  const emit =
    (level) =>
    (message, meta = {}) =>
      write(JSON.stringify({ time: new Date().toISOString(), level, message, ...meta }));
  return { info: emit('info'), error: emit('error') };
}
