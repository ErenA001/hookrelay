import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSignatureHeader,
  computeSignature,
  DEFAULT_TOLERANCE_SECONDS,
  verifySignature,
} from '../src/signature.js';

const SECRET = 'whsec_test_secret';
const BODY = '{"id":"evt_1","type":"order.created","data":{"total":42}}';
const TIMESTAMP = 1_700_000_000;

test('a freshly signed payload verifies', () => {
  const signature = buildSignatureHeader(SECRET, TIMESTAMP, BODY);
  assert.match(signature, /^v1=[0-9a-f]{64}$/);
  assert.equal(
    verifySignature({ secret: SECRET, body: BODY, timestamp: String(TIMESTAMP), signature, nowSeconds: TIMESTAMP }),
    true,
  );
});

test('a tampered body or wrong secret is rejected', () => {
  const signature = buildSignatureHeader(SECRET, TIMESTAMP, BODY);
  const common = { timestamp: TIMESTAMP, signature, nowSeconds: TIMESTAMP };
  assert.equal(verifySignature({ ...common, secret: SECRET, body: `${BODY} ` }), false);
  assert.equal(verifySignature({ ...common, secret: 'whsec_other', body: BODY }), false);
});

test('replay protection: timestamps outside the tolerance window are rejected', () => {
  const signature = buildSignatureHeader(SECRET, TIMESTAMP, BODY);
  const check = (nowSeconds) =>
    verifySignature({ secret: SECRET, body: BODY, timestamp: TIMESTAMP, signature, nowSeconds });
  assert.equal(check(TIMESTAMP + DEFAULT_TOLERANCE_SECONDS), true);
  assert.equal(check(TIMESTAMP + DEFAULT_TOLERANCE_SECONDS + 1), false);
  assert.equal(check(TIMESTAMP - DEFAULT_TOLERANCE_SECONDS - 1), false);
});

test('the timestamp is part of the signed string (cannot be swapped)', () => {
  const signature = buildSignatureHeader(SECRET, TIMESTAMP, BODY);
  assert.equal(
    verifySignature({ secret: SECRET, body: BODY, timestamp: TIMESTAMP + 1, signature, nowSeconds: TIMESTAMP }),
    false,
  );
});

test('malformed signature headers and timestamps return false instead of throwing', () => {
  const base = { secret: SECRET, body: BODY, timestamp: TIMESTAMP, nowSeconds: TIMESTAMP };
  assert.equal(verifySignature({ ...base, signature: '' }), false);
  assert.equal(verifySignature({ ...base, signature: undefined }), false);
  assert.equal(verifySignature({ ...base, signature: 'v1=nothex' }), false);
  assert.equal(verifySignature({ ...base, signature: 'v1=abcd' }), false);
  assert.equal(verifySignature({ ...base, signature: computeSignature(SECRET, TIMESTAMP, BODY) }), false);
  const good = buildSignatureHeader(SECRET, TIMESTAMP, BODY);
  assert.equal(verifySignature({ ...base, signature: good, timestamp: 'abc' }), false);
  assert.equal(verifySignature({ ...base, signature: good, timestamp: undefined }), false);
});

test('rotation: a header with several signatures verifies if any secret matches', () => {
  const header = buildSignatureHeader(['whsec_old', 'whsec_new'], TIMESTAMP, BODY);
  assert.equal(header.split(',').length, 2);
  const base = { body: BODY, timestamp: TIMESTAMP, signature: header, nowSeconds: TIMESTAMP };
  assert.equal(verifySignature({ ...base, secret: 'whsec_old' }), true);
  assert.equal(verifySignature({ ...base, secret: 'whsec_new' }), true);
  assert.equal(verifySignature({ ...base, secret: 'whsec_unknown' }), false);
});

test('Buffer bodies are signed the same way as strings', () => {
  assert.equal(
    computeSignature(SECRET, TIMESTAMP, Buffer.from(BODY)),
    computeSignature(SECRET, TIMESTAMP, BODY),
  );
});
