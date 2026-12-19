/**
 * In-memory collection. Records are cloned on the way in and out so callers can
 * never mutate stored state by accident (the same semantics as a real database).
 *
 * @implements {import('./collection.js').Collection}
 */
export class MemoryCollection {
  /** @type {Map<string, import('./collection.js').StoredRecord>} */
  #items = new Map();

  /** @param {string} id */
  get(id) {
    const record = this.#items.get(id);
    return record === undefined ? undefined : structuredClone(record);
  }

  /** @param {import('./collection.js').StoredRecord} record */
  put(record) {
    this.#items.set(record.id, structuredClone(record));
  }

  /** @param {string} id */
  delete(id) {
    return this.#items.delete(id);
  }

  /** @param {(record: import('./collection.js').StoredRecord) => boolean} [predicate] */
  list(predicate = () => true) {
    return [...this.#items.values()].filter(predicate).map((record) => structuredClone(record));
  }

  close() {}
}
