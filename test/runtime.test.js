import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { createRuntime } from '../src/runtime.js';
import { startReceiver } from '../testkit/receiver.js';
import { waitFor } from '../testkit/wait.js';

test('loadConfig applies defaults and validates environment values', () => {
  const config = loadConfig({});
  assert.equal(config.port, 3000);
  assert.equal(config.storage, 'file');
  assert.equal(config.maxAttempts, 6);

  const custom = loadConfig({ HOOKRELAY_PORT: '8080', HOOKRELAY_STORAGE: 'memory', HOOKRELAY_MAX_ATTEMPTS: '3' });
  assert.equal(custom.port, 8080);
  assert.equal(custom.storage, 'memory');
  assert.equal(custom.maxAttempts, 3);

  assert.throws(() => loadConfig({ HOOKRELAY_PORT: 'abc' }), /HOOKRELAY_PORT/);
  assert.throws(() => loadConfig({ HOOKRELAY_PORT: '70000' }), /HOOKRELAY_PORT/);
  assert.throws(() => loadConfig({ HOOKRELAY_STORAGE: 'redis' }), /HOOKRELAY_STORAGE/);
  assert.throws(() => loadConfig({ HOOKRELAY_MAX_ATTEMPTS: '0' }), /HOOKRELAY_MAX_ATTEMPTS/);
});

test('pending deliveries survive a restart with file storage and are delivered afterwards', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hookrelay-runtime-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const receiver = await startReceiver();
  t.after(() => receiver.close());

  const config = {
    ...loadConfig({}),
    storage: 'file',
    dataDir: dir,
    port: 0,
    pollIntervalMs: 10,
    shutdownGraceMs: 500,
  };

  // First "process": accepts the event but never starts the worker (simulates a crash before delivery).
  const first = createRuntime({ config });
  first.services.subscribers.create({ url: receiver.url, eventTypes: ['*'], description: '', active: true });
  const { deliveries } = first.services.events.ingest({ type: 'a.b', data: { n: 1 }, idempotencyKey: 'k1' });
  await first.close();
  assert.equal(receiver.requests.length, 0);

  // Second "process": loads the same files and delivers.
  const second = createRuntime({ config });
  t.after(() => second.close());
  await second.start();

  await waitFor(() => second.repositories.deliveries.get(deliveries[0].id).status === 'succeeded', {
    description: 'persisted delivery to succeed after restart',
  });
  assert.equal(receiver.requests.length, 1);

  // Idempotency records are persisted too.
  const again = second.services.events.ingest({ type: 'a.b', data: { n: 1 }, idempotencyKey: 'k1' });
  assert.equal(again.deduplicated, true);
  await second.close();
});

test('close() is idempotent and works even if the server was never started', async () => {
  const runtime = createRuntime({ config: { ...loadConfig({}), storage: 'memory', port: 0 } });
  await runtime.close();
  await runtime.close();
});
