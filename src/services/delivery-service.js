import { DeliveryStatus } from '../constants.js';
import { ConflictError, NotFoundError } from '../errors.js';

export class DeliveryService {
  #deliveries;
  #clock;

  /**
   * @param {object} deps
   * @param {import('../repositories.js').DeliveryRepository} deps.deliveries
   * @param {import('../clock.js').Clock} deps.clock
   */
  constructor({ deliveries, clock }) {
    this.#deliveries = deliveries;
    this.#clock = clock;
  }

  /** @param {{ status?: string, subscriberId?: string, eventId?: string, limit?: number }} [filters] */
  list(filters) {
    return this.#deliveries.list(filters);
  }

  /** @param {string} id */
  get(id) {
    const delivery = this.#deliveries.get(id);
    if (delivery === undefined) throw new NotFoundError('delivery', id);
    return delivery;
  }

  /**
   * Moves a dead-lettered delivery back to the queue. The attempt history is
   * kept; only the per-cycle attempt counter is reset.
   *
   * @param {string} id
   * @returns {import('../models.js').DeliveryRecord}
   */
  replay(id) {
    const delivery = this.get(id);
    if (delivery.status !== DeliveryStatus.DEAD) {
      throw new ConflictError(
        'not_dead_lettered',
        `Delivery '${id}' is ${delivery.status}; only dead-lettered deliveries can be replayed`,
      );
    }
    const now = this.#clock.now();
    return this.#deliveries.update({
      ...delivery,
      status: DeliveryStatus.PENDING,
      attemptCount: 0,
      replayCount: delivery.replayCount + 1,
      nextAttemptAt: now,
      deadReason: null,
      updatedAt: now,
    });
  }
}
