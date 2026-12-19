import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertCollection } from '../src/storage/collection.js';
import { JsonlCollection } from '../src/storage/jsonl-collection.js';
import { MemoryCollection } from '../src/storage/memory-collection.js';

/** @param {import('node:test').TestContext} t */
function makeTempFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hookrelay-storage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'items.jsonl');
}

test('MemoryCollection isolates stored data from caller mutations', () => {
  const collection = new MemoryCollection();
  const original = { id: 'a', nested: { value: 1 } };
  collection.put(original);

  original.nested.value = 99;
  assert.equal(collection.get('a').nested.value, 1);

  const fetched = collection.get('a');
  fetched.nested.value = 50;
  assert.equal(collection.get('a').nested.value, 1);

  assert.equal(collection.get('missing'), undefined);
  assert.equal(collection.delete('a'), true);
  assert.equal(collection.delete('a'), false);
});

test('MemoryCollection.list applies the predicate', () => {
  const collection = new MemoryCollection();
  collection.put({ id: 'a', n: 1 });
  collection.put({ id: 'b', n: 2 });
  assert.deepEqual(
    collection.list((r) => r.n > 1).map((r) => r.id),
    ['b'],
  );
});

test('JsonlCollection persists puts and deletes across reopen and compacts the log', (t) => {
  const file = makeTempFile(t);

  const first = new JsonlCollection(file);
  first.put({ id: 'a', v: 1 });
  first.put({ id: 'b', v: 1 });
  first.put({ id: 'a', v: 2 });
  first.delete('b');
  first.close();

  const second = new JsonlCollection(file);
  t.after(() => second.close());
  assert.equal(second.get('a').v, 2);
  assert.equal(second.get('b'), undefined);
  assert.equal(second.list().length, 1);

  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, 1, 'log should be compacted to one live record');
});

test('JsonlCollection tolerates a torn last line from a crashed write', (t) => {
  const file = makeTempFile(t);
  const validLine = JSON.stringify({ op: 'put', record: { id: 'a', v: 1 } });
  fs.writeFileSync(file, `${validLine}\n{"op":"put","rec`);

  const collection = new JsonlCollection(file);
  t.after(() => collection.close());
  assert.equal(collection.list().length, 1);
  assert.equal(collection.get('a').v, 1);
});

test('JsonlCollection refuses to open a log corrupted in the middle', (t) => {
  const file = makeTempFile(t);
  const validLine = JSON.stringify({ op: 'put', record: { id: 'a', v: 1 } });
  fs.writeFileSync(file, `garbage\n${validLine}\n`);

  assert.throws(() => new JsonlCollection(file), /Corrupt JSONL/);
});

test('JsonlCollection rejects writes after close()', (t) => {
  const collection = new JsonlCollection(makeTempFile(t));
  collection.close();
  assert.throws(() => collection.put({ id: 'a' }), /closed/);
});

test('assertCollection accepts both backends and rejects incomplete objects', (t) => {
  assertCollection(new MemoryCollection());
  const jsonl = new JsonlCollection(makeTempFile(t));
  t.after(() => jsonl.close());
  assertCollection(jsonl);
  assert.throws(() => assertCollection({ get() {} }), TypeError);
});
