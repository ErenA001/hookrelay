import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyStatus, sendWebhook } from '../src/http-client.js';
import { startReceiver } from '../testkit/receiver.js';

test('classifyStatus separates success, transient and permanent failures', () => {
  assert.deepEqual(classifyStatus(200), { ok: true, retryable: false });
  assert.deepEqual(classifyStatus(204), { ok: true, retryable: false });
  assert.deepEqual(classifyStatus(500), { ok: false, retryable: true });
  assert.deepEqual(classifyStatus(503), { ok: false, retryable: true });
  assert.deepEqual(classifyStatus(408), { ok: false, retryable: true });
  assert.deepEqual(classifyStatus(429), { ok: false, retryable: true });
  assert.deepEqual(classifyStatus(400), { ok: false, retryable: false });
  assert.deepEqual(classifyStatus(404), { ok: false, retryable: false });
  assert.deepEqual(classifyStatus(302), { ok: false, retryable: false });
});

test('sendWebhook posts the exact body and headers to the receiver', async (t) => {
  const receiver = await startReceiver();
  t.after(() => receiver.close());

  const result = await sendWebhook({
    url: receiver.url,
    body: '{"a":1}',
    headers: { 'content-type': 'application/json', 'x-custom': 'yes' },
    timeoutMs: 2000,
  });

  assert.equal(result.ok, true);
  assert.equal(result.statusCode, 200);
  assert.equal(result.error, null);
  const [received] = receiver.requests;
  assert.equal(received.method, 'POST');
  assert.equal(received.body, '{"a":1}');
  assert.equal(received.headers['x-custom'], 'yes');
});

test('a 500 response is a retryable failure', async (t) => {
  const receiver = await startReceiver({ respond: () => ({ status: 500 }) });
  t.after(() => receiver.close());

  const result = await sendWebhook({ url: receiver.url, body: '{}', headers: {}, timeoutMs: 2000 });
  assert.equal(result.ok, false);
  assert.equal(result.statusCode, 500);
  assert.equal(result.retryable, true);
  assert.equal(result.error, 'HTTP 500');
});

test('a 400 response is a permanent failure', async (t) => {
  const receiver = await startReceiver({ respond: () => ({ status: 400 }) });
  t.after(() => receiver.close());

  const result = await sendWebhook({ url: receiver.url, body: '{}', headers: {}, timeoutMs: 2000 });
  assert.equal(result.ok, false);
  assert.equal(result.retryable, false);
});

test('timeouts abort the request and are retryable', async () => {
  /** A fetch that never answers but honours the abort signal. */
  const hangingFetch = (_url, { signal }) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });

  const result = await sendWebhook({ url: 'http://example.invalid', body: '{}', headers: {}, timeoutMs: 20 }, hangingFetch);
  assert.equal(result.ok, false);
  assert.equal(result.statusCode, null);
  assert.equal(result.retryable, true);
  assert.match(result.error, /timeout/);
});

test('connection failures are reported as retryable network errors', async () => {
  const receiver = await startReceiver();
  const { url } = receiver;
  await receiver.close(); // nothing listens on this port any more

  const result = await sendWebhook({ url, body: '{}', headers: {}, timeoutMs: 2000 });
  assert.equal(result.ok, false);
  assert.equal(result.statusCode, null);
  assert.equal(result.retryable, true);
  assert.match(result.error, /^network_error/);
});
