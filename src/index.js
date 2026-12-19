import { loadConfig } from './config.js';
import { createConsoleLogger } from './logger.js';
import { createRuntime } from './runtime.js';

const FORCED_EXIT_AFTER_MS = 30_000;
const EXIT_CODE_FAILURE = 1;

const logger = createConsoleLogger();
const config = loadConfig();
const runtime = createRuntime({ config, logger });

const address = await runtime.start();
logger.info('hookrelay listening', { ...address, storage: config.storage });

let shuttingDown = false;

/** @param {string} signal */
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('shutting down', { signal });

  // Safety net: never hang forever if a subscriber keeps a request open.
  const forced = setTimeout(() => {
    logger.error('forced exit after shutdown timeout');
    process.exit(EXIT_CODE_FAILURE);
  }, FORCED_EXIT_AFTER_MS);
  forced.unref();

  try {
    await runtime.close();
    logger.info('shutdown complete');
  } catch (error) {
    logger.error('shutdown failed', { error: error.message });
    process.exitCode = EXIT_CODE_FAILURE;
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    shutdown(signal);
  });
}
