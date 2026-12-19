import { DeliveryStatus } from './constants.js';
import { newId } from './ids.js';

/**
 * @typedef {object} AttemptRecord
 * @property {number} number 1-based, cumulative across replays.
 * @property {number} startedAt Epoch ms.
 * @property {number | null} statusCode
 * @property {number} durationMs
 * @property {string | null} error
 *
 * @typedef {object} DeliveryRecord
 * @property {string} id
 * @property {string} eventId
 * @property {string} subscriberId
 * @property {string} status One of DeliveryStatus.
 * @property {number} attemptCount Attempts in the current cycle (reset on replay).
 * @property {number} replayCount
 * @property {number | null} nextAttemptAt Epoch ms, null when not scheduled.
 * @property {AttemptRecord[]} attempts Full history.
 * @property {string | null} lastError
 * @property {string | null} deadReason
 * @property {number} createdAt
 * @property {number} updatedAt
 */

/**
 * @param {{ eventId: string, subscriberId: string, now: number }} params
 * @returns {DeliveryRecord}
 */
export function createPendingDelivery({ eventId, subscriberId, now }) {
  return {
    id: newId('dlv'),
    eventId,
    subscriberId,
    status: DeliveryStatus.PENDING,
    attemptCount: 0,
    replayCount: 0,
    nextAttemptAt: now,
    attempts: [],
    lastError: null,
    deadReason: null,
    createdAt: now,
    updatedAt: now,
  };
}
