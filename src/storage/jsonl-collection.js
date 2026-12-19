import fs from 'node:fs';
import path from 'node:path';

/**
 * File-backed collection using an append-only JSON-lines log.
 *
 * Each line is `{"op":"put","record":{...}}` or `{"op":"del","id":"..."}`.
 * State is rebuilt by replaying the log at startup, then the log is compacted
 * (rewritten atomically via rename) so it does not grow forever.
 *
 * Trade-offs:
 *  - Writes are synchronous, which keeps ordering trivial and the code small.
 *  - By default there is no fsync per write (fast, but a power loss can lose the
 *    most recent writes). Pass `{ fsync: true }` for durability at a speed cost.
 *  - A torn (partially written) LAST line is tolerated; corruption elsewhere is
 *    reported loudly instead of being silently skipped.
 *
 * @implements {import('./collection.js').Collection}
 */
export class JsonlCollection {
  /** @type {Map<string, import('./collection.js').StoredRecord>} */
  #items = new Map();
  #filePath;
  #fsync;
  /** @type {number | null} */
  #fd = null;

  /**
   * @param {string} filePath
   * @param {{ fsync?: boolean }} [options]
   */
  constructor(filePath, { fsync = false } = {}) {
    this.#filePath = filePath;
    this.#fsync = fsync;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    this.#load();
    this.#compact();
    this.#fd = fs.openSync(filePath, 'a');
  }

  #load() {
    if (!fs.existsSync(this.#filePath)) return;
    const lines = fs.readFileSync(this.#filePath, 'utf8').split('\n');

    let lastContentIndex = -1;
    lines.forEach((line, index) => {
      if (line.trim() !== '') lastContentIndex = index;
    });

    lines.forEach((line, index) => {
      if (line.trim() === '') return;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch (error) {
        if (index === lastContentIndex) return; // torn write at the tail
        throw new Error(`Corrupt JSONL entry at ${this.#filePath}:${index + 1}`, { cause: error });
      }
      this.#apply(entry, index + 1);
    });
  }

  /**
   * @param {{ op?: string, record?: import('./collection.js').StoredRecord, id?: string }} entry
   * @param {number} lineNumber
   */
  #apply(entry, lineNumber) {
    if (entry?.op === 'put' && entry.record && typeof entry.record.id === 'string') {
      this.#items.set(entry.record.id, entry.record);
    } else if (entry?.op === 'del' && typeof entry.id === 'string') {
      this.#items.delete(entry.id);
    } else {
      throw new Error(`Corrupt JSONL entry at ${this.#filePath}:${lineNumber}: unknown operation`);
    }
  }

  /** Rewrites the log with only the live records, atomically. */
  #compact() {
    const temporaryPath = `${this.#filePath}.tmp`;
    const lines = [...this.#items.values()].map((record) => JSON.stringify({ op: 'put', record }));
    fs.writeFileSync(temporaryPath, lines.length === 0 ? '' : `${lines.join('\n')}\n`);
    fs.renameSync(temporaryPath, this.#filePath);
  }

  #append(entry) {
    if (this.#fd === null) throw new Error('Collection is closed');
    fs.writeSync(this.#fd, `${JSON.stringify(entry)}\n`);
    if (this.#fsync) fs.fsyncSync(this.#fd);
  }

  /** @param {string} id */
  get(id) {
    const record = this.#items.get(id);
    return record === undefined ? undefined : structuredClone(record);
  }

  /** @param {import('./collection.js').StoredRecord} record */
  put(record) {
    const copy = structuredClone(record);
    // Write to disk first: if the write throws, memory and disk stay consistent.
    this.#append({ op: 'put', record: copy });
    this.#items.set(copy.id, copy);
  }

  /** @param {string} id */
  delete(id) {
    if (!this.#items.has(id)) return false;
    this.#append({ op: 'del', id });
    return this.#items.delete(id);
  }

  /** @param {(record: import('./collection.js').StoredRecord) => boolean} [predicate] */
  list(predicate = () => true) {
    return [...this.#items.values()].filter(predicate).map((record) => structuredClone(record));
  }

  close() {
    if (this.#fd !== null) {
      fs.closeSync(this.#fd);
      this.#fd = null;
    }
  }
}
