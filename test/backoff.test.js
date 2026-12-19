import test from 'node:test';
import assert from 'node:assert/strict';
import { computeBackoffDelay } from '../src/backoff.js';

const POLICY = { baseMs: 100, factor: 2, maxMs: 1000 };

test('delay doubles per failure when jitter is at its maximum', () => {
  const delays = [1, 2, 3, 4].map((n) => computeBackoffDelay(n, POLICY, () => 1));
  assert.deepEqual(delays, [100, 200, 400, 800]);
});

test('delay never exceeds maxMs', () => {
  assert.equal(computeBackoffDelay(5, POLICY, () => 1), 1000);
  assert.equal(computeBackoffDelay(6, POLICY, () => 1), 1000);
});

test('jitter keeps the delay between half the ceiling and the ceiling', () => {
  assert.equal(computeBackoffDelay(3, POLICY, () => 0), 200);
  assert.equal(computeBackoffDelay(3, POLICY, () => 0.5), 300);
  assert.equal(computeBackoffDelay(3, POLICY, () => 1), 400);
});

test('absurdly large failure counts do not overflow', () => {
  assert.equal(computeBackoffDelay(10_000, POLICY, () => 1), POLICY.maxMs);
});

test('real randomness stays within bounds', () => {
  for (let i = 0; i < 200; i += 1) {
    const delay = computeBackoffDelay(2, POLICY);
    assert.ok(delay >= 100 && delay <= 200, `delay ${delay} out of range`);
  }
});
