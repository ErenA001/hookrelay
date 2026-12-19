import { MATCH_ALL_EVENTS } from './constants.js';

const PREFIX_WILDCARD_SUFFIX = '.*';

/**
 * Checks whether an event type matches any subscriber filter.
 * Supported filters: `*` (everything), `order.*` (prefix) and exact names.
 *
 * @param {string[]} filters
 * @param {string} type
 * @returns {boolean}
 */
export function matchesEventType(filters, type) {
  return filters.some((filter) => {
    if (filter === MATCH_ALL_EVENTS || filter === type) return true;
    if (filter.endsWith(PREFIX_WILDCARD_SUFFIX)) {
      // "order.*" -> "order."
      return type.startsWith(filter.slice(0, -1));
    }
    return false;
  });
}
