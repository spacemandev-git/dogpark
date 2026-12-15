/** Bounds every implementation of the client contract keeps, so the client and the hub agree on them. */

/** Largest `limit` (or `perGroup`) a paged view honours. A larger one is treated as this. */
export const VIEW_LIMIT_MAX = 500;

/** A view's `limit` argument as the view applies it: a whole number from 0 to `VIEW_LIMIT_MAX`. */
export function viewLimit(limit: number): number {
  return Math.min(Math.max(0, Math.floor(limit)), VIEW_LIMIT_MAX);
}
