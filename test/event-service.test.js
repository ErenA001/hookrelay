import test from 'node:test';
import assert from 'node:assert/strict';
import { ConflictError } from '../src/errors.js';
import { createTestRuntime } from '../testkit/harness.js';

const subscriberInput = (overrides = {}) => ({
  url: 'http://receiver.test/hook',
  eventTypes: ['*'],
  description: '',
  active: true,
  ...overrides,
});

test('fan-out creates deliveries only for active, matching subscribers', () => {
  const { runtime } = createTestRuntime();
  const { subscribers, events } = runtime.services;

  const orders = subscribers.create(subscriberInput({ eventTypes: ['order.*'] }));
  const everything = subscribers.create(subscriberInput({ eventTypes: ['*'] }));
  subscribers.create(subscriberInput({ eventTypes: ['user.created'] }));
  subscribers.create(subscriberInput({ active: false }));

  const { deliveries, deduplicated } = events.ingest({ type: 'order.created', data: { id: 1 } });

  assert.equal(deduplicated, false);
  assert.deepEqual(
    deliveries.map((d) => d.subscriberId).sort(),
    [orders.id, everything.id].sort(),
  );
  assert.ok(deliveries.every((d) => d.status === 'pending' && d.attemptCount === 0));
});

test('an event with no matching subscribers is stored with zero deliveries', () => {
  const { runtime } = createTestRuntime();
  const { event, deliveries } = runtime.services.events.ingest({ type: 'nobody.listens', data: {} });
  assert.equal(deliveries.length, 0);
  assert.equal(runtime.services.events.get(event.id).type, 'nobody.listens');
});

test('the same Idempotency-Key returns the original event without new deliveries', () => {
  const { runtime } = createTestRuntime();
  runtime.services.subscribers.create(subscriberInput());
  runtime.services.subscribers.create(subscriberInput());

  const first = runtime.services.events.ingest({ type: 'a.b', data: { n: 1 }, idempotencyKey: 'key-1' });
  const second = runtime.services.events.ingest({ type: 'a.b', data: { n: 1 }, idempotencyKey: 'key-1' });

  assert.equal(first.deduplicated, false);
  assert.equal(second.deduplicated, true);
  assert.equal(second.event.id, first.event.id);
  assert.equal(second.deliveries.length, 2);
  assert.equal(runtime.repositories.deliveries.list().length, 2);
});

test('re-using an Idempotency-Key with a different body is a conflict', () => {
  const { runtime } = createTestRuntime();
  runtime.services.events.ingest({ type: 'a.b', data: { n: 1 }, idempotencyKey: 'key-1' });

  assert.throws(
    () => runtime.services.events.ingest({ type: 'a.b', data: { n: 2 }, idempotencyKey: 'key-1' }),
    (error) => error instanceof ConflictError && error.code === 'idempotency_key_reused',
  );
});

test('without an Idempotency-Key every call creates a new event', () => {
  const { runtime } = createTestRuntime();
  const first = runtime.services.events.ingest({ type: 'a.b', data: {} });
  const second = runtime.services.events.ingest({ type: 'a.b', data: {} });
  assert.notEqual(first.event.id, second.event.id);
});

test('replaying a delivery that is not dead-lettered is a conflict', () => {
  const { runtime } = createTestRuntime();
  runtime.services.subscribers.create(subscriberInput());
  const { deliveries } = runtime.services.events.ingest({ type: 'a.b', data: {} });

  assert.throws(
    () => runtime.services.deliveries.replay(deliveries[0].id),
    (error) => error instanceof ConflictError && error.code === 'not_dead_lettered',
  );
});
