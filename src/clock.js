/**
 * Time and timers are injected so tests can control them.
 *
 * @typedef {{ now: () => number }} Clock Epoch milliseconds.
 * @typedef {{
 *   setTimeout: (callback: () => void, delayMs: number) => unknown,
 *   clearTimeout: (handle: unknown) => void,
 * }} Scheduler
 */

/** @type {Clock} */
export const systemClock = Object.freeze({ now: () => Date.now() });

/** @type {Scheduler} */
export const systemScheduler = Object.freeze({
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle),
});
