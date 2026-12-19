/** Deterministic time and timers for tests. */

export const FAKE_EPOCH_MS = 1_700_000_000_000;

export class FakeClock {
  #current;

  /** @param {number} [start] Epoch ms. */
  constructor(start = FAKE_EPOCH_MS) {
    this.#current = start;
  }

  now() {
    return this.#current;
  }

  /** @param {number} ms */
  advance(ms) {
    this.#current += ms;
  }
}

/** A scheduler that never fires on its own: tests trigger timers explicitly. */
export class FakeScheduler {
  /** @type {Map<number, { callback: () => void, delayMs: number }>} */
  timers = new Map();
  lastDelayMs = null;
  #nextHandle = 1;

  /**
   * @param {() => void} callback
   * @param {number} delayMs
   */
  setTimeout(callback, delayMs) {
    const handle = this.#nextHandle++;
    this.timers.set(handle, { callback, delayMs });
    this.lastDelayMs = delayMs;
    return handle;
  }

  /** @param {number} handle */
  clearTimeout(handle) {
    this.timers.delete(handle);
  }

  get pending() {
    return this.timers.size;
  }

  /** Fires the oldest pending timer. */
  fireNext() {
    const first = this.timers.entries().next();
    if (first.done) throw new Error('No pending timer');
    const [handle, timer] = first.value;
    this.timers.delete(handle);
    timer.callback();
  }
}
