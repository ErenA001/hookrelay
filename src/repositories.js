import { DeliveryStatus } from './constants.js';
import { assertCollection } from './storage/collection.js';

/**
 * Repositories translate domain questions ("which deliveries are due?") into
 * collection operations. Services never touch the storage backend directly.
 */

export class SubscriberRepository {
  #collection;

  /** @param {import('./storage/collection.js').Collection} collection */
  constructor(collection) {
    assertCollection(collection);
    this.#collection = collection;
  }

  /** @param {object & { id: string }} subscriber */
  insert(subscriber) {
    this.#collection.put(subscriber);
    return subscriber;
  }

  /** @param {object & { id: string }} subscriber */
  update(subscriber) {
    this.#collection.put(subscriber);
    return subscriber;
  }

  /** @param {string} id */
  get(id) {
    return this.#collection.get(id);
  }

  list() {
    return this.#collection.list();
  }

  /** @param {string} id */
  delete(id) {
    return this.#collection.delete(id);
  }
}

export class EventRepository {
  #collection;

  /** @param {import('./storage/collection.js').Collection} collection */
  constructor(collection) {
    assertCollection(collection);
    this.#collection = collection;
  }

  /** @param {object & { id: string }} event */
  insert(event) {
    this.#collection.put(event);
    return event;
  }

  /** @param {string} id */
  get(id) {
    return this.#collection.get(id);
  }
}

/** Maps an Idempotency-Key (used as the record id) to the event it created. */
export class IdempotencyRepository {
  #collection;

  /** @param {import('./storage/collection.js').Collection} collection */
  constructor(collection) {
    assertCollection(collection);
    this.#collection = collection;
  }

  /** @param {string} key */
  get(key) {
    return this.#collection.get(key);
  }

  /** @param {{ id: string, eventId: string, fingerprint: string, createdAt: number }} record */
  put(record) {
    this.#collection.put(record);
  }
}

export class DeliveryRepository {
  #collection;

  /** @param {import('./storage/collection.js').Collection} collection */
  constructor(collection) {
    assertCollection(collection);
    this.#collection = collection;
  }

  /** @param {import('./models.js').DeliveryRecord} delivery */
  insert(delivery) {
    this.#collection.put(delivery);
    return delivery;
  }

  /** @param {import('./models.js').DeliveryRecord} delivery */
  update(delivery) {
    this.#collection.put(delivery);
    return delivery;
  }

  /**
   * @param {string} id
   * @returns {import('./models.js').DeliveryRecord | undefined}
   */
  get(id) {
    return this.#collection.get(id);
  }

  /**
   * Lists deliveries, newest first.
   * @param {{ status?: string, subscriberId?: string, eventId?: string, limit?: number }} [filters]
   * @returns {import('./models.js').DeliveryRecord[]}
   */
  list({ status, subscriberId, eventId, limit } = {}) {
    const matches = this.#collection.list(
      (d) =>
        (status === undefined || d.status === status) &&
        (subscriberId === undefined || d.subscriberId === subscriberId) &&
        (eventId === undefined || d.eventId === eventId),
    );
    matches.sort((a, b) => b.createdAt - a.createdAt);
    return limit === undefined ? matches : matches.slice(0, limit);
  }

  /**
   * Pending deliveries whose retry time has come, oldest due first.
   * @param {number} now Epoch ms.
   * @returns {import('./models.js').DeliveryRecord[]}
   */
  listDue(now) {
    return this.#collection
      .list((d) => d.status === DeliveryStatus.PENDING && d.nextAttemptAt !== null && d.nextAttemptAt <= now)
      .sort((a, b) => a.nextAttemptAt - b.nextAttemptAt);
  }
}
