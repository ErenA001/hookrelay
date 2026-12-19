/**
 * Serialises an event into the exact JSON body sent to subscribers.
 * The body is produced once per attempt and the very same string is signed
 * and sent, so the receiver can verify the signature over the raw bytes.
 *
 * @param {{ id: string, type: string, createdAt: number, data: object }} event
 * @returns {string}
 */
export function serializeEvent(event) {
  return JSON.stringify({
    id: event.id,
    type: event.type,
    createdAt: new Date(event.createdAt).toISOString(),
    data: event.data,
  });
}
