import test from 'node:test';
import assert from 'node:assert/strict';
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, verifySignature } from '../src/signature.js';
import { startApi } from '../testkit/harness.js';
import { startReceiver } from '../testkit/receiver.js';
import { sleep, waitFor } from '../testkit/wait.js';

/**
 * Starts an API + receiver pair and registers cleanup.
 * @param {import('node:test').TestContext} t
 * @param {Parameters<typeof startReceiver>[0]} [receiverOptions]
 * @param {Parameters<typeof startApi>[0]} [apiOptions]
 */
async function setup(t, receiverOptions, apiOptions) {
  const receiver = await startReceiver(receiverOptions);
  const api = await startApi(apiOptions);
  t.after(async () => {
    await api.close();
    await receiver.close();
  });
  return { receiver, api };
}

test('GET /health responds ok', async (t) => {
  const { api } = await setup(t);
  const response = await api.request('GET', '/health');
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { status: 'ok' });
});

test('subscriber CRUD: the secret is only revealed on creation', async (t) => {
  const { api } = await setup(t);

  const created = await api.request('POST', '/subscribers', {
    url: 'https://example.com/hook',
    eventTypes: ['order.*'],
    description: 'orders',
  });
  assert.equal(created.status, 201);
  assert.match(created.body.secret, /^whsec_/);
  assert.equal(created.body.active, true);
  const { id } = created.body;

  const fetched = await api.request('GET', `/subscribers/${id}`);
  assert.equal(fetched.status, 200);
  assert.equal('secret' in fetched.body, false);

  const listed = await api.request('GET', '/subscribers');
  assert.equal(listed.body.data.length, 1);
  assert.equal('secret' in listed.body.data[0], false);

  const patched = await api.request('PATCH', `/subscribers/${id}`, { active: false, description: 'paused' });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.active, false);
  assert.equal(patched.body.description, 'paused');

  const removed = await api.request('DELETE', `/subscribers/${id}`);
  assert.equal(removed.status, 204);
  assert.equal(removed.body, null);

  const gone = await api.request('GET', `/subscribers/${id}`);
  assert.equal(gone.status, 404);
  assert.equal(gone.body.error.code, 'not_found');
});

test('errors use a consistent envelope (validation, bad JSON, 404, 405)', async (t) => {
  const { api } = await setup(t);

  const invalid = await api.request('POST', '/subscribers', { url: 'ftp://nope' });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.error.code, 'validation_error');
  assert.ok(invalid.body.error.details.some((detail) => detail.field === 'url'));

  const badJson = await api.request('POST', '/subscribers', '{not json');
  assert.equal(badJson.status, 400);
  assert.equal(badJson.body.error.code, 'invalid_json');

  const missing = await api.request('GET', '/nope');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, 'route_not_found');

  const wrongMethod = await api.request('DELETE', '/events');
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.body.error.code, 'method_not_allowed');
  assert.match(wrongMethod.headers.get('allow'), /POST/);

  const invalidEvent = await api.request('POST', '/events', { type: 'bad type', data: 'x' });
  assert.equal(invalidEvent.status, 400);
});

test('oversized request bodies are rejected with 413', async (t) => {
  const { api } = await setup(t, undefined, { config: { maxBodyBytes: 50 } });
  const response = await api.request('POST', '/subscribers', {
    url: 'https://example.com/a-rather-long-path-to-exceed-the-tiny-limit',
    description: 'x'.repeat(100),
  });
  assert.equal(response.status, 413);
  assert.equal(response.body.error.code, 'payload_too_large');
});

test('POST /events delivers a signed webhook to matching subscribers end to end', async (t) => {
  const { api, receiver } = await setup(t);
  const subscriber = await api.request('POST', '/subscribers', { url: receiver.url, eventTypes: ['order.*'] });
  await api.request('POST', '/subscribers', { url: receiver.url, eventTypes: ['user.created'] });

  const posted = await api.request('POST', '/events', { type: 'order.created', data: { orderId: 42 } });
  assert.equal(posted.status, 202);
  assert.equal(posted.body.deduplicated, false);
  assert.equal(posted.body.deliveryIds.length, 1);

  await waitFor(() => receiver.requests.length === 1, { description: 'webhook to arrive' });
  const [received] = receiver.requests;
  assert.equal(
    verifySignature({
      secret: subscriber.body.secret,
      body: received.body,
      timestamp: received.headers[TIMESTAMP_HEADER],
      signature: received.headers[SIGNATURE_HEADER],
    }),
    true,
  );
  assert.deepEqual(JSON.parse(received.body).data, { orderId: 42 });

  const delivery = await api.waitForDelivery(posted.body.deliveryIds[0], 'succeeded');
  assert.equal(delivery.attempts.length, 1);
  assert.equal(delivery.attempts[0].statusCode, 200);

  const event = await api.request('GET', `/events/${posted.body.event.id}`);
  assert.equal(event.status, 200);
  assert.equal(event.body.type, 'order.created');
});

test('Idempotency-Key makes event ingestion safe to retry', async (t) => {
  const { api, receiver } = await setup(t);
  await api.request('POST', '/subscribers', { url: receiver.url });
  const headers = { 'idempotency-key': 'order-42-created' };
  const payload = { type: 'order.created', data: { orderId: 42 } };

  const first = await api.request('POST', '/events', payload, headers);
  const second = await api.request('POST', '/events', payload, headers);
  assert.equal(first.status, 202);
  assert.equal(second.status, 200);
  assert.equal(second.body.deduplicated, true);
  assert.equal(second.body.event.id, first.body.event.id);
  assert.deepEqual(second.body.deliveryIds, first.body.deliveryIds);

  const conflict = await api.request('POST', '/events', { ...payload, data: { orderId: 43 } }, headers);
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error.code, 'idempotency_key_reused');

  await api.waitForDelivery(first.body.deliveryIds[0], 'succeeded');
  await sleep(50);
  assert.equal(receiver.requests.length, 1, 'the receiver must see the event exactly once');
});

test('transient failures are retried until the receiver recovers', async (t) => {
  const { api, receiver } = await setup(t, { respond: (_request, count) => ({ status: count < 3 ? 500 : 200 }) });
  await api.request('POST', '/subscribers', { url: receiver.url });
  const posted = await api.request('POST', '/events', { type: 'a.b', data: {} });

  const delivery = await api.waitForDelivery(posted.body.deliveryIds[0], 'succeeded');
  assert.deepEqual(
    delivery.attempts.map((attempt) => attempt.statusCode),
    [500, 500, 200],
  );
  assert.equal(receiver.requests.length, 3);
});

test('dead-letter queue: failed deliveries can be listed and replayed', async (t) => {
  let healthy = false;
  const { api, receiver } = await setup(
    t,
    { respond: () => ({ status: healthy ? 200 : 500 }) },
    { config: { maxAttempts: 2 } },
  );
  await api.request('POST', '/subscribers', { url: receiver.url });
  const posted = await api.request('POST', '/events', { type: 'a.b', data: {} });
  const deliveryId = posted.body.deliveryIds[0];

  const dead = await api.waitForDelivery(deliveryId, 'dead');
  assert.equal(dead.deadReason, 'max_attempts_exceeded');
  assert.equal(dead.attempts.length, 2);

  const queue = await api.request('GET', '/dead-letters');
  assert.deepEqual(
    queue.body.data.map((d) => d.id),
    [deliveryId],
  );

  healthy = true;
  const replayed = await api.request('POST', `/dead-letters/${deliveryId}/replay`);
  assert.equal(replayed.status, 202);
  assert.equal(replayed.body.status, 'pending');
  assert.equal(replayed.body.replayCount, 1);

  const recovered = await api.waitForDelivery(deliveryId, 'succeeded');
  assert.equal(recovered.attempts.length, 3);
  assert.equal(recovered.attemptCount, 1);

  const emptyQueue = await api.request('GET', '/dead-letters');
  assert.equal(emptyQueue.body.data.length, 0);
});

test('replay of unknown or non-dead deliveries is rejected', async (t) => {
  const { api, receiver } = await setup(t);
  await api.request('POST', '/subscribers', { url: receiver.url });
  const posted = await api.request('POST', '/events', { type: 'a.b', data: {} });
  const deliveryId = posted.body.deliveryIds[0];
  await api.waitForDelivery(deliveryId, 'succeeded');

  const notDead = await api.request('POST', `/dead-letters/${deliveryId}/replay`);
  assert.equal(notDead.status, 409);
  assert.equal(notDead.body.error.code, 'not_dead_lettered');

  const unknown = await api.request('POST', '/dead-letters/dlv_missing/replay');
  assert.equal(unknown.status, 404);
});

test('GET /deliveries supports filters and validates query parameters', async (t) => {
  const { api, receiver } = await setup(t);
  await api.request('POST', '/subscribers', { url: receiver.url });
  const posted = await api.request('POST', '/events', { type: 'a.b', data: {} });
  await api.waitForDelivery(posted.body.deliveryIds[0], 'succeeded');

  const succeeded = await api.request('GET', '/deliveries?status=succeeded');
  assert.equal(succeeded.body.data.length, 1);
  const dead = await api.request('GET', '/deliveries?status=dead');
  assert.equal(dead.body.data.length, 0);
  const byEvent = await api.request('GET', `/deliveries?eventId=${posted.body.event.id}&limit=1`);
  assert.equal(byEvent.body.data.length, 1);
  const invalid = await api.request('GET', '/deliveries?status=bogus');
  assert.equal(invalid.status, 400);
});

test('graceful shutdown waits for an in-flight delivery to be recorded', async (t) => {
  const receiver = await startReceiver({ respond: () => ({ status: 200, delayMs: 150 }) });
  t.after(() => receiver.close());
  const api = await startApi();

  await api.request('POST', '/subscribers', { url: receiver.url });
  const posted = await api.request('POST', '/events', { type: 'a.b', data: {} });
  await waitFor(() => receiver.requests.length === 1, { description: 'request to reach the receiver' });

  await api.close(); // the receiver is still "thinking" for ~150ms

  const delivery = api.runtime.repositories.deliveries.get(posted.body.deliveryIds[0]);
  assert.equal(delivery.status, 'succeeded');
  assert.equal(delivery.attempts.length, 1);
});
