import test from 'node:test';
import assert from 'node:assert/strict';
import { ValidationError } from '../src/errors.js';
import { matchesEventType } from '../src/matching.js';
import {
  MAX_IDEMPOTENCY_KEY_LENGTH,
  parseListQuery,
  validateEventInput,
  validateIdempotencyKey,
  validateSubscriberInput,
} from '../src/validation.js';

const hasFieldError = (field) => (error) =>
  error instanceof ValidationError && error.details.some((detail) => detail.field === field);

test('subscriber creation applies defaults', () => {
  assert.deepEqual(validateSubscriberInput({ url: 'https://a.example/hook' }), {
    url: 'https://a.example/hook',
    eventTypes: ['*'],
    description: '',
    active: true,
  });
});

test('subscriber creation rejects bad URLs with field-level details', () => {
  for (const url of [undefined, '', 'not a url', 'ftp://a.example', 'https://user:pw@a.example']) {
    assert.throws(() => validateSubscriberInput({ url }), hasFieldError('url'), `url=${url}`);
  }
});

test('subscriber creation rejects malformed filters, description and active flag', () => {
  const base = { url: 'https://a.example' };
  assert.throws(() => validateSubscriberInput({ ...base, eventTypes: [] }), hasFieldError('eventTypes'));
  assert.throws(() => validateSubscriberInput({ ...base, eventTypes: ['bad type!'] }), hasFieldError('eventTypes'));
  assert.throws(() => validateSubscriberInput({ ...base, eventTypes: 'order.*' }), hasFieldError('eventTypes'));
  assert.throws(() => validateSubscriberInput({ ...base, description: 5 }), hasFieldError('description'));
  assert.throws(() => validateSubscriberInput({ ...base, active: 'yes' }), hasFieldError('active'));
  assert.throws(() => validateSubscriberInput('nope'), hasFieldError('body'));
});

test('subscriber filters accept wildcards and are de-duplicated', () => {
  const result = validateSubscriberInput({
    url: 'https://a.example',
    eventTypes: ['order.*', '*', 'user.created', 'user.created'],
  });
  assert.deepEqual(result.eventTypes, ['order.*', '*', 'user.created']);
});

test('partial updates accept a subset and reject empty bodies', () => {
  assert.deepEqual(validateSubscriberInput({ active: false }, { partial: true }), { active: false });
  assert.throws(() => validateSubscriberInput({}, { partial: true }), hasFieldError('body'));
  assert.throws(() => validateSubscriberInput({ url: 'ftp://x' }, { partial: true }), hasFieldError('url'));
});

test('event input requires a valid type and an object payload', () => {
  assert.deepEqual(validateEventInput({ type: 'order.created', data: { id: 1 } }), {
    type: 'order.created',
    data: { id: 1 },
  });
  assert.throws(() => validateEventInput({ type: '', data: {} }), hasFieldError('type'));
  assert.throws(() => validateEventInput({ type: 'order created', data: {} }), hasFieldError('type'));
  assert.throws(() => validateEventInput({ type: 'a.b', data: [] }), hasFieldError('data'));
  assert.throws(() => validateEventInput({ type: 'a.b' }), hasFieldError('data'));
  assert.throws(() => validateEventInput(null), hasFieldError('body'));
});

test('idempotency keys are validated', () => {
  assert.equal(validateIdempotencyKey(undefined), undefined);
  assert.equal(validateIdempotencyKey(' abc-123 '), 'abc-123');
  assert.throws(() => validateIdempotencyKey(''), hasFieldError('Idempotency-Key'));
  assert.throws(() => validateIdempotencyKey('has space'), hasFieldError('Idempotency-Key'));
  assert.throws(() => validateIdempotencyKey('a'.repeat(MAX_IDEMPOTENCY_KEY_LENGTH + 1)), hasFieldError('Idempotency-Key'));
});

test('list query parsing applies defaults, clamps limits and rejects junk', () => {
  const limits = { defaultLimit: 50, maxLimit: 200 };
  assert.deepEqual(parseListQuery(new URLSearchParams(''), limits), { limit: 50 });
  assert.deepEqual(parseListQuery(new URLSearchParams('status=dead&limit=9999'), limits), {
    status: 'dead',
    limit: 200,
  });
  assert.deepEqual(parseListQuery(new URLSearchParams('subscriberId=sub_1&eventId=evt_1'), limits), {
    subscriberId: 'sub_1',
    eventId: 'evt_1',
    limit: 50,
  });
  assert.throws(() => parseListQuery(new URLSearchParams('status=bogus'), limits), hasFieldError('status'));
  assert.throws(() => parseListQuery(new URLSearchParams('limit=0'), limits), hasFieldError('limit'));
  assert.throws(() => parseListQuery(new URLSearchParams('limit=abc'), limits), hasFieldError('limit'));
});

test('matchesEventType supports exact names, prefix wildcards and *', () => {
  assert.equal(matchesEventType(['*'], 'anything.at.all'), true);
  assert.equal(matchesEventType(['order.created'], 'order.created'), true);
  assert.equal(matchesEventType(['order.created'], 'order.updated'), false);
  assert.equal(matchesEventType(['order.*'], 'order.created'), true);
  assert.equal(matchesEventType(['order.*'], 'orders.created'), false);
  assert.equal(matchesEventType(['order.*'], 'order'), false);
  assert.equal(matchesEventType(['user.created', 'order.*'], 'order.paid'), true);
});
