/**
 * Runtime configuration, read from environment variables with validated
 * defaults. Tests build their own config by spreading `loadConfig({})`.
 */

const DEFAULT_PORT = 3000;
const MAX_PORT = 65535;
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_DATA_DIR = './data';
const DEFAULT_MAX_ATTEMPTS = 6;
const DEFAULT_BACKOFF_BASE_MS = 1000;
const DEFAULT_BACKOFF_FACTOR = 2;
const DEFAULT_BACKOFF_MAX_MS = 5 * 60 * 1000;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_POLL_INTERVAL_MS = 250;
const DEFAULT_CONCURRENCY = 10;
const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;
const DEFAULT_LIST_LIMIT = 50;
const DEFAULT_LIST_MAX_LIMIT = 200;
const DEFAULT_SHUTDOWN_GRACE_MS = 5000;

export const STORAGE_KINDS = Object.freeze(['file', 'memory']);

/**
 * @typedef {object} BackoffPolicy
 * @property {number} baseMs Delay ceiling for the first retry.
 * @property {number} factor Multiplier applied per additional failure.
 * @property {number} maxMs Upper bound for any single delay.
 *
 * @typedef {object} Config
 * @property {string} host
 * @property {number} port
 * @property {'file'|'memory'} storage
 * @property {string} dataDir
 * @property {number} maxAttempts Total attempts before dead-lettering.
 * @property {BackoffPolicy} backoff
 * @property {number} requestTimeoutMs
 * @property {number} pollIntervalMs
 * @property {number} concurrency
 * @property {number} maxBodyBytes
 * @property {number} listDefaultLimit
 * @property {number} listMaxLimit
 * @property {number} shutdownGraceMs
 */

/**
 * @param {Record<string, string | undefined>} env
 * @param {string} name
 * @param {number} fallback
 * @param {{ min?: number, max?: number }} [bounds]
 * @returns {number}
 */
function readInt(env, name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${name} must be a non-negative integer, got '${raw}'`);
  }
  const value = Number(raw);
  if (value < min || value > max) {
    throw new Error(`${name} must be between ${min} and ${max}, got ${value}`);
  }
  return value;
}

/**
 * @param {Record<string, string | undefined>} [env]
 * @returns {Readonly<Config>}
 */
export function loadConfig(env = process.env) {
  const storage = env.HOOKRELAY_STORAGE ?? 'file';
  if (!STORAGE_KINDS.includes(storage)) {
    throw new Error(`HOOKRELAY_STORAGE must be one of ${STORAGE_KINDS.join(', ')}, got '${storage}'`);
  }
  return Object.freeze({
    host: env.HOOKRELAY_HOST ?? DEFAULT_HOST,
    port: readInt(env, 'HOOKRELAY_PORT', DEFAULT_PORT, { max: MAX_PORT }),
    storage,
    dataDir: env.HOOKRELAY_DATA_DIR ?? DEFAULT_DATA_DIR,
    maxAttempts: readInt(env, 'HOOKRELAY_MAX_ATTEMPTS', DEFAULT_MAX_ATTEMPTS, { min: 1 }),
    backoff: Object.freeze({
      baseMs: readInt(env, 'HOOKRELAY_BACKOFF_BASE_MS', DEFAULT_BACKOFF_BASE_MS, { min: 1 }),
      factor: DEFAULT_BACKOFF_FACTOR,
      maxMs: readInt(env, 'HOOKRELAY_BACKOFF_MAX_MS', DEFAULT_BACKOFF_MAX_MS, { min: 1 }),
    }),
    requestTimeoutMs: readInt(env, 'HOOKRELAY_REQUEST_TIMEOUT_MS', DEFAULT_REQUEST_TIMEOUT_MS, { min: 1 }),
    pollIntervalMs: readInt(env, 'HOOKRELAY_POLL_INTERVAL_MS', DEFAULT_POLL_INTERVAL_MS, { min: 1 }),
    concurrency: readInt(env, 'HOOKRELAY_CONCURRENCY', DEFAULT_CONCURRENCY, { min: 1 }),
    maxBodyBytes: readInt(env, 'HOOKRELAY_MAX_BODY_BYTES', DEFAULT_MAX_BODY_BYTES, { min: 1 }),
    listDefaultLimit: DEFAULT_LIST_LIMIT,
    listMaxLimit: DEFAULT_LIST_MAX_LIMIT,
    shutdownGraceMs: readInt(env, 'HOOKRELAY_SHUTDOWN_GRACE_MS', DEFAULT_SHUTDOWN_GRACE_MS, { min: 1 }),
  });
}
