/**
 * Exponential backoff with "equal jitter".
 *
 * ceiling = min(maxMs, baseMs * factor^(n-1))
 * delay   = ceiling/2 + random() * ceiling/2
 *
 * Half of the delay is deterministic (so retries really do back off) and half
 * is random (so many failing deliveries do not retry in lockstep, the
 * "thundering herd" problem).
 *
 * @param {number} failureCount Number of failed attempts so far (>= 1).
 * @param {{ baseMs: number, factor: number, maxMs: number }} policy
 * @param {() => number} [random] Returns a number in [0, 1]; injectable for tests.
 * @returns {number} Delay in whole milliseconds.
 */
export function computeBackoffDelay(failureCount, policy, random = Math.random) {
  const exponent = Math.max(0, failureCount - 1);
  // factor ** exponent may be Infinity for huge counts; Math.min handles that.
  const ceiling = Math.min(policy.maxMs, policy.baseMs * policy.factor ** exponent);
  const half = ceiling / 2;
  return Math.round(half + random() * half);
}
