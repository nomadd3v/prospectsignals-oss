/**
 * Server-side chain blacklist (ADR-003), mirroring console/src/lib/chains.ts.
 *
 * The console derives the prospect blacklist in the browser; the exporter needs
 * the same rule server-side. Kept as a small standalone copy rather than shared
 * — the console builds against its own tsconfig/types. If this drifts, a shared
 * module is the right later refactor.
 *
 * Blacklisted = a national/corporate chain OR a non-food-service category.
 */

/** Categories that ARE restaurant POS prospects; everything else is a bad match. */
export const FOOD_CATEGORIES = new Set([
  'restaurant', 'bar', 'cafe', 'bakery', 'brewery', 'caterer', 'food_truck', 'ice_cream', 'deli', 'food_market',
]);

/** True for chain-scale or category values that are not independent prospects. */
export function isBlacklisted(row: { chain_scale: string | null; category: string | null }): boolean {
  if (row.chain_scale === 'national_corporate') return true;
  if (row.category && !FOOD_CATEGORIES.has(row.category)) return true;
  return false;
}
