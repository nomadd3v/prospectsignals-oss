import type { UniverseRow } from './universe'

// Chain-scale + category classification (ADR-003) + the derived prospect blacklist.

export const CHAIN_SCALES = ['independent', 'small_local', 'regional', 'national_corporate'] as const
export type ChainScale = (typeof CHAIN_SCALES)[number]

export const CHAIN_SCALE_COLOR: Record<string, string> = {
  independent: 'var(--color-chain-independent)',
  small_local: 'var(--color-chain-small-local)',
  regional: 'var(--color-chain-regional)',
  national_corporate: 'var(--color-chain-national)',
}

// Categories that ARE restaurant POS prospects; everything else is a bad match.
export const FOOD_CATEGORIES = new Set([
  'restaurant', 'bar', 'cafe', 'bakery', 'brewery', 'caterer', 'food_truck', 'ice_cream', 'deli', 'food_market',
])

/** Blacklisted = a national/corporate chain OR a non-food-service category. */
export function isBlacklisted(row: UniverseRow): boolean {
  if (row.chain_scale === 'national_corporate') return true
  if (row.category && !FOOD_CATEGORIES.has(row.category)) return true
  return false
}

/** Why a row is excluded as a chain/non-prospect, or null when it is a candidate. */
export function blacklistReason(row: UniverseRow): string | null {
  if (row.chain_scale === 'national_corporate') return 'national chain'
  if (row.category && !FOOD_CATEGORIES.has(row.category)) return row.category
  return null
}
