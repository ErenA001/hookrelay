import { loadConfig } from '../src/config.js';
import { createRuntime } from '../src/runtime.js';
import { FakeClock, FakeScheduler } from './fake-clock.js';
import { waitFor } from './wait.js';

/**
 * Runtime with a fake clock, fake scheduler and (optionally) a fake sender.
 * The HTTP server is NOT started; tests drive `runtime.worker.processDue()`.
 *
 * @param {object} [options]
 * @param {Partial<import('../src/config.js').Config>} [options.config]
 * @param {Function} [options.sender]
 * @param {FakeClock} [options.clock]
 * @param {FakeScheduler} [options.scheduler]
 * @param {() => number} [options.random] Defaults to 1 => delay equals the full ceiling.
 */
export function createTestRuntime({
  config = {},
  sender,
  clock = new FakeClock(),
  scheduler = new FakeScheduler(),
  random = () => 1,
} = {}) {
  const fullConfig = { ...loadConfig({}), storage: 'memory', port: 0, ...config };
  const runtime = createRuntime({ config: fullConfig, clock, scheduler, sender, random });
  return { runtime, clock, scheduler, config: fullConfig };
}

/**
 * Real runtime (real clock, real timers, real HTTP) listening on an ephemeral
 * port, with small delays so retries happen within milliseconds.
 *
 * @param {{ config?: Partial<import('../src/config.js').Config> }} [options]
 */
export async function startApi({ config = {} } = {}) {
  const fullConfig = {
    ...loadConfig({}),
    storage: 'memory',
    port: 0,
    pollIntervalMs: 10,
    requestTimeoutMs: 1000,
    maxAttempts: 4,
    backoff: { baseMs: 5, factor: 2, maxMs: 20 },
    shutdownGraceMs: 500,
    ...config,
  };
  const runtime = createRuntime({ config: fullConfig });
  const address = await runtime.start();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  /**
   * @param {string} method
   * @param {string} path
   * @param {unknown} [body] Objects are JSON-encoded; strings are sent as-is.
   * @param {Record<string, string>} [headers]
   */
  async function request(method, path, body, headers = {}) {
    const hasBody = body !== undefined;
    const response = await fetch(baseUrl + path, {
      method,
      headers: { ...(hasBody ? { 'content-type': 'application/json' } : {}), ...headers },
      body: hasBody ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
    });
    const text = await response.text();
    return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null };
  }

  /**
   * @param {string} id Delivery id.
   * @param {string} status Expected status.
   */
  function waitForDelivery(id, status) {
    return waitFor(
      async () => {
        const { body } = await request('GET', `/deliveries/${id}`);
        return body.status === status ? body : null;
      },
      { description: `delivery ${id} to become ${status}` },
    );
  }

  return { runtime, baseUrl, request, waitForDelivery, close: () => runtime.close() };
}
