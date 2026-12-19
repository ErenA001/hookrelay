import test from 'node:test';
import assert from 'node:assert/strict';
import { DELIVERY_ID_HEADER, EVENT_TYPE_HEADER } from '../src/constants.js';
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, verifySignature } from '../src/signature.js';
import { FakeScheduler } from '../testkit/fake-clock.js';
import { createTestRuntime } from '../testkit/harness.js';
import { waitFor } from '../testkit/wait.js';

const OK = { ok: true, statusCode: 200, durationMs: 5, error: null, retryable: false };
const transientFailure = (statusCode = 503) => ({
  ok: false,
  statusCode,
  durationMs: 5,
  error: `HTTP ${statusCode}`,
  retryable: true,
});
const permanentFailure = { ok: false, statusCode: 400, durationMs: 5, error: 'HTTP 400', retryable: false };

/** Sender that replays scripted results (the last one repeats) and records calls. */
function scriptedSender(results) {
  const calls = [];
  const sender = async (request) => {
    calls.push(request);
    return results[Math.min(calls.length - 1, results.length - 1)];
  };
  sender.calls = calls;
  return sender;
}

function seed(runtime) {
  const subscriber = runtime.services.subscribers.create({
    url: 'http://receiver.test/hook',
    eventTypes: ['*'],
    description: '',
    active: true,
  });
  const { event, deliveries } = runtime.services.events.ingest({ type: 'order.created', data: { orderId: 1 } });
  return { subscriber, event, delivery: deliveries[0] };
}

const getDelivery = (runtime, id) => runtime.repositories.deliveries.get(id);

test('a 2xx response marks the delivery succeeded and records the attempt', async () => {
  const sender = scriptedSender([OK]);
  const { runtime } = createTestRuntime({ sender });
  const { delivery } = seed(runtime);

  assert.equal(await runtime.worker.processDue(), 1);

  const stored = getDelivery(runtime, delivery.id);
  assert.equal(stored.status, 'succeeded');
  assert.equal(stored.attemptCount, 1);
  assert.equal(stored.nextAttemptAt, null);
  assert.equal(stored.attempts.length, 1);
  assert.equal(stored.attempts[0].statusCode, 200);
  assert.equal(stored.attempts[0].number, 1);
});

test('outgoing requests are signed, identified and carry the exact body', async () => {
  const sender = scriptedSender([OK]);
  const { runtime, clock } = createTestRuntime({ sender });
  const { subscriber, event, delivery } = seed(runtime);

  await runtime.worker.processDue();

  const [request] = sender.calls;
  assert.equal(request.url, subscriber.url);
  assert.equal(request.headers[DELIVERY_ID_HEADER], delivery.id);
  assert.equal(request.headers[EVENT_TYPE_HEADER], 'order.created');
  assert.equal(
    verifySignature({
      secret: subscriber.secret,
      body: request.body,
      timestamp: request.headers[TIMESTAMP_HEADER],
      signature: request.headers[SIGNATURE_HEADER],
      nowSeconds: Math.floor(clock.now() / 1000),
    }),
    true,
  );
  const payload = JSON.parse(request.body);
  assert.equal(payload.id, event.id);
  assert.equal(payload.type, 'order.created');
  assert.deepEqual(payload.data, { orderId: 1 });
});

test('transient failures are retried on an exponential backoff schedule', async () => {
  const sender = scriptedSender([transientFailure()]);
  const { runtime, clock } = createTestRuntime({
    sender,
    config: { maxAttempts: 5, backoff: { baseMs: 1000, factor: 2, maxMs: 60_000 } },
  });
  const { delivery } = seed(runtime);

  const firstAttemptAt = clock.now();
  assert.equal(await runtime.worker.processDue(), 1);
  let stored = getDelivery(runtime, delivery.id);
  assert.equal(stored.status, 'pending');
  assert.equal(stored.attemptCount, 1);
  assert.equal(stored.nextAttemptAt, firstAttemptAt + 1000);

  assert.equal(await runtime.worker.processDue(), 0, 'not due yet');
  clock.advance(999);
  assert.equal(await runtime.worker.processDue(), 0, 'still 1ms early');
  clock.advance(1);
  assert.equal(await runtime.worker.processDue(), 1);

  stored = getDelivery(runtime, delivery.id);
  assert.equal(stored.attemptCount, 2);
  assert.equal(stored.nextAttemptAt, clock.now() + 2000);
  assert.equal(sender.calls.length, 2);
});

test('exhausting max attempts moves the delivery to the dead-letter queue', async () => {
  const sender = scriptedSender([transientFailure(500)]);
  const { runtime, clock } = createTestRuntime({ sender, config: { maxAttempts: 3 } });
  const { delivery } = seed(runtime);

  for (let i = 0; i < 3; i += 1) {
    await runtime.worker.processDue();
    clock.advance(10 * 60 * 1000);
  }

  const stored = getDelivery(runtime, delivery.id);
  assert.equal(stored.status, 'dead');
  assert.equal(stored.deadReason, 'max_attempts_exceeded');
  assert.equal(stored.attempts.length, 3);
  assert.equal(stored.lastError, 'HTTP 500');
  assert.equal(await runtime.worker.processDue(), 0, 'dead deliveries are never retried');
  assert.equal(sender.calls.length, 3);
});

test('permanent (4xx) failures are dead-lettered immediately without retries', async () => {
  const sender = scriptedSender([permanentFailure]);
  const { runtime, clock } = createTestRuntime({ sender });
  const { delivery } = seed(runtime);

  await runtime.worker.processDue();
  clock.advance(60 * 60 * 1000);
  await runtime.worker.processDue();

  const stored = getDelivery(runtime, delivery.id);
  assert.equal(stored.status, 'dead');
  assert.equal(stored.deadReason, 'permanent_failure');
  assert.equal(sender.calls.length, 1);
});

test('an exception thrown by the sender is treated as a retryable failure', async () => {
  const sender = async () => {
    throw new Error('boom');
  };
  const { runtime } = createTestRuntime({ sender });
  const { delivery } = seed(runtime);

  await runtime.worker.processDue();

  const stored = getDelivery(runtime, delivery.id);
  assert.equal(stored.status, 'pending');
  assert.match(stored.lastError, /boom/);
});

test('a deleted subscriber dead-letters its pending deliveries without sending', async () => {
  const sender = scriptedSender([OK]);
  const { runtime } = createTestRuntime({ sender });
  const { subscriber, delivery } = seed(runtime);

  runtime.services.subscribers.remove(subscriber.id);
  await runtime.worker.processDue();

  const stored = getDelivery(runtime, delivery.id);
  assert.equal(stored.status, 'dead');
  assert.equal(stored.deadReason, 'subscriber_unavailable');
  assert.equal(sender.calls.length, 0);
});

test('replay re-queues a dead delivery, keeps history and resets the attempt counter', async () => {
  const sender = scriptedSender([permanentFailure, OK]);
  const { runtime } = createTestRuntime({ sender });
  const { delivery } = seed(runtime);

  await runtime.worker.processDue();
  assert.equal(getDelivery(runtime, delivery.id).status, 'dead');

  const replayed = runtime.services.deliveries.replay(delivery.id);
  assert.equal(replayed.status, 'pending');
  assert.equal(replayed.attemptCount, 0);
  assert.equal(replayed.replayCount, 1);

  await runtime.worker.processDue();
  const stored = getDelivery(runtime, delivery.id);
  assert.equal(stored.status, 'succeeded');
  assert.equal(stored.attempts.length, 2);
  assert.deepEqual(
    stored.attempts.map((a) => a.number),
    [1, 2],
  );
});

test('concurrency limit bounds how many deliveries run per cycle', async () => {
  const sender = scriptedSender([OK]);
  const { runtime } = createTestRuntime({ sender, config: { concurrency: 2 } });
  for (let i = 0; i < 5; i += 1) {
    runtime.services.subscribers.create({
      url: `http://receiver.test/${i}`,
      eventTypes: ['*'],
      description: '',
      active: true,
    });
  }
  runtime.services.events.ingest({ type: 'a.b', data: {} });

  assert.equal(await runtime.worker.processDue(), 2);
  assert.equal(await runtime.worker.processDue(), 2);
  assert.equal(await runtime.worker.processDue(), 1);
  assert.equal(await runtime.worker.processDue(), 0);
  assert.equal(sender.calls.length, 5);
});

test('start() re-queues deliveries that were left in_flight by a crash', async () => {
  const { runtime, scheduler } = createTestRuntime({ sender: scriptedSender([OK]) });
  const { delivery } = seed(runtime);
  runtime.repositories.deliveries.update({ ...getDelivery(runtime, delivery.id), status: 'in_flight' });

  runtime.worker.start();
  assert.equal(getDelivery(runtime, delivery.id).status, 'pending');
  assert.equal(scheduler.pending, 1);
  await runtime.worker.stop();
});

test('the polling loop processes due work and stop() cancels the timer', async () => {
  const { runtime, scheduler, config } = createTestRuntime({ sender: scriptedSender([OK]), scheduler: new FakeScheduler() });
  const { delivery } = seed(runtime);

  runtime.worker.start();
  assert.equal(scheduler.pending, 1);
  assert.equal(scheduler.lastDelayMs, config.pollIntervalMs);

  scheduler.fireNext();
  await waitFor(() => getDelivery(runtime, delivery.id).status === 'succeeded', { description: 'delivery to succeed' });
  await waitFor(() => scheduler.pending === 1, { description: 'next tick to be scheduled' });

  await runtime.worker.stop();
  assert.equal(scheduler.pending, 0);
});

test('stop() waits for in-flight deliveries before resolving', async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const sender = async () => {
    await gate;
    return OK;
  };
  const { runtime } = createTestRuntime({ sender });
  const { delivery } = seed(runtime);

  const processing = runtime.worker.processDue();
  const stopping = runtime.worker.stop();
  let stopped = false;
  stopping.then(() => {
    stopped = true;
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(stopped, false, 'stop() must not resolve while a request is in flight');
  assert.equal(getDelivery(runtime, delivery.id).status, 'in_flight');

  release();
  await stopping;
  await processing;
  assert.equal(getDelivery(runtime, delivery.id).status, 'succeeded');
});
