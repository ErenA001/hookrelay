import path from 'node:path';
import { createApp } from './app.js';
import { systemClock, systemScheduler } from './clock.js';
import { sendWebhook } from './http-client.js';
import { noopLogger } from './logger.js';
import {
  DeliveryRepository,
  EventRepository,
  IdempotencyRepository,
  SubscriberRepository,
} from './repositories.js';
import { DeliveryService } from './services/delivery-service.js';
import { DeliveryWorker } from './services/delivery-worker.js';
import { EventService } from './services/event-service.js';
import { SubscriberService } from './services/subscriber-service.js';
import { JsonlCollection } from './storage/jsonl-collection.js';
import { MemoryCollection } from './storage/memory-collection.js';

const COLLECTION_NAMES = Object.freeze(['subscribers', 'events', 'idempotency', 'deliveries']);

/**
 * @param {import('./config.js').Config} config
 * @returns {Record<string, import('./storage/collection.js').Collection>}
 */
function createCollections(config) {
  const create = (name) => {
    if (config.storage === 'file') return new JsonlCollection(path.join(config.dataDir, `${name}.jsonl`));
    if (config.storage === 'memory') return new MemoryCollection();
    throw new Error(`Unknown storage kind '${config.storage}'`);
  };
  return Object.fromEntries(COLLECTION_NAMES.map((name) => [name, create(name)]));
}

/**
 * Composition root: the only place that wires concrete classes together.
 * Everything with side effects (clock, timers, HTTP sender, randomness,
 * logging) is injectable, which is what makes the tests fast and deterministic.
 *
 * @param {object} options
 * @param {import('./config.js').Config} options.config
 * @param {import('./clock.js').Clock} [options.clock]
 * @param {import('./clock.js').Scheduler} [options.scheduler]
 * @param {(request: import('./http-client.js').WebhookRequest) => Promise<import('./http-client.js').WebhookResult>} [options.sender]
 * @param {() => number} [options.random]
 * @param {import('./logger.js').Logger} [options.logger]
 */
export function createRuntime({
  config,
  clock = systemClock,
  scheduler = systemScheduler,
  sender = sendWebhook,
  random = Math.random,
  logger = noopLogger,
}) {
  const collections = createCollections(config);
  const repositories = {
    subscribers: new SubscriberRepository(collections.subscribers),
    events: new EventRepository(collections.events),
    idempotency: new IdempotencyRepository(collections.idempotency),
    deliveries: new DeliveryRepository(collections.deliveries),
  };

  const services = {
    subscribers: new SubscriberService({ subscribers: repositories.subscribers, clock }),
    events: new EventService({ ...repositories, clock }),
    deliveries: new DeliveryService({ deliveries: repositories.deliveries, clock }),
  };

  const worker = new DeliveryWorker({
    deliveries: repositories.deliveries,
    subscribers: repositories.subscribers,
    events: repositories.events,
    clock,
    scheduler,
    sender,
    random,
    logger,
    config,
  });

  const server = createApp({
    subscriberService: services.subscribers,
    eventService: services.events,
    deliveryService: services.deliveries,
    config,
    logger,
  });

  /** @type {Promise<void> | null} */
  let closing = null;

  return {
    server,
    worker,
    services,
    repositories,

    /**
     * Starts listening and begins processing deliveries.
     * @returns {Promise<import('node:net').AddressInfo>}
     */
    async start() {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(config.port, config.host, () => {
          server.off('error', reject);
          resolve();
        });
      });
      worker.start();
      return /** @type {import('node:net').AddressInfo} */ (server.address());
    },

    /**
     * Graceful shutdown, in this order:
     *  1. stop accepting HTTP requests (no new events),
     *  2. let the worker finish in-flight deliveries,
     *  3. close storage.
     * Idempotent.
     */
    close() {
      closing ??= (async () => {
        if (server.listening) {
          await new Promise((resolve) => {
            const force = setTimeout(() => server.closeAllConnections(), config.shutdownGraceMs);
            server.close(() => {
              clearTimeout(force);
              resolve();
            });
            server.closeIdleConnections();
          });
        }
        await worker.stop();
        for (const collection of Object.values(collections)) collection.close();
      })();
      return closing;
    },
  };
}
