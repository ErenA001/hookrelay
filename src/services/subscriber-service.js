import { randomBytes } from 'node:crypto';
import { NotFoundError } from '../errors.js';
import { newId } from '../ids.js';

const SECRET_PREFIX = 'whsec_';
const SECRET_BYTES = 24;

/** @returns {string} A new random signing secret. */
export function generateSecret() {
  return `${SECRET_PREFIX}${randomBytes(SECRET_BYTES).toString('base64url')}`;
}

export class SubscriberService {
  #subscribers;
  #clock;
  #generateSecret;

  /**
   * @param {object} deps
   * @param {import('../repositories.js').SubscriberRepository} deps.subscribers
   * @param {import('../clock.js').Clock} deps.clock
   * @param {() => string} [deps.generateSecret]
   */
  constructor({ subscribers, clock, generateSecret: secretFactory = generateSecret }) {
    this.#subscribers = subscribers;
    this.#clock = clock;
    this.#generateSecret = secretFactory;
  }

  /**
   * @param {{ url: string, eventTypes: string[], description: string, active: boolean }} input Validated input.
   */
  create(input) {
    const now = this.#clock.now();
    const subscriber = {
      id: newId('sub'),
      url: input.url,
      eventTypes: input.eventTypes,
      description: input.description,
      active: input.active,
      secret: this.#generateSecret(),
      createdAt: now,
      updatedAt: now,
    };
    return this.#subscribers.insert(subscriber);
  }

  /** @param {string} id */
  get(id) {
    const subscriber = this.#subscribers.get(id);
    if (subscriber === undefined) throw new NotFoundError('subscriber', id);
    return subscriber;
  }

  list() {
    return this.#subscribers.list();
  }

  /**
   * @param {string} id
   * @param {{ url?: string, eventTypes?: string[], description?: string, active?: boolean }} patch Validated partial input.
   */
  update(id, patch) {
    const existing = this.get(id);
    return this.#subscribers.update({ ...existing, ...patch, updatedAt: this.#clock.now() });
  }

  /** @param {string} id */
  remove(id) {
    this.get(id);
    this.#subscribers.delete(id);
  }
}
