import test from 'node:test';
import assert from 'node:assert/strict';
import { startApi } from '../testkit/harness.js';

test('malformed percent-encoding in a path parameter is a 400, not a 500', async (t) => {
  const api = await startApi();
  t.after(() => api.close());

  for (const path of ['/subscribers/%E0%A4%A', '/subscribers/%FF', '/deliveries/%', '/events/%C0%AF%']) {
    const response = await api.request('GET', path);
    assert.equal(response.status, 400, `GET ${path}`);
    assert.equal(response.body.error.code, 'bad_request', `GET ${path}`);
  }

  const replay = await api.request('POST', '/dead-letters/%E0%A4%A/replay');
  assert.equal(replay.status, 400);
  assert.equal(replay.body.error.code, 'bad_request');
});

test('valid percent-encoded path parameters are decoded before lookup', async (t) => {
  const api = await startApi();
  t.after(() => api.close());

  const response = await api.request('GET', '/subscribers/sub%5Fx');
  assert.equal(response.status, 404);
  assert.equal(response.body.error.code, 'not_found');
  assert.match(response.body.error.message, /sub_x/, 'the id in the message is the decoded value');
});

test('the server keeps serving requests after a malformed path', async (t) => {
  const api = await startApi();
  t.after(() => api.close());

  await api.request('GET', '/subscribers/%FF');
  const health = await api.request('GET', '/health');
  assert.equal(health.status, 200);
  assert.deepEqual(health.body, { status: 'ok' });
});
