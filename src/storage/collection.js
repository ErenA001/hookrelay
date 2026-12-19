/**
 * Storage contract. Every backend (memory, JSON lines, a future SQLite
 * adapter...) must implement this synchronous, id-keyed interface:
 *
 * @typedef {{ id: string }} StoredRecord
 *
 * @typedef {object} Collection
 * @property {(id: string) => StoredRecord | undefined} get Returns a copy.
 * @property {(record: StoredRecord) => void} put Insert or replace by `id`.
 * @property {(id: string) => boolean} delete
 * @property {(predicate?: (record: StoredRecord) => boolean) => StoredRecord[]} list
 * @property {() => void} close
 */

export const COLLECTION_METHODS = Object.freeze(['get', 'put', 'delete', 'list', 'close']);

/**
 * Fails fast when a repository is given an object that does not satisfy the contract.
 * @param {unknown} candidate
 * @returns {asserts candidate is Collection}
 */
export function assertCollection(candidate) {
  for (const method of COLLECTION_METHODS) {
    if (typeof candidate?.[method] !== 'function') {
      throw new TypeError(`Collection must implement ${method}()`);
    }
  }
}
