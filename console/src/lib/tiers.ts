// Tier vocabulary + palette — cited to src/types/index.ts (ReviewSignals.rv_revenue_tier)
//.
export type Tier = 'HIGH' | 'MID' | 'LOW' | 'UNKNOWN'
export const TIERS: Tier[] = ['HIGH', 'MID', 'LOW', 'UNKNOWN']

/** CSS var per tier (defined in index.css @theme). */
export const TIER_VAR: Record<Tier, string> = {
  HIGH: 'var(--color-high)',
  MID: 'var(--color-mid)',
  LOW: 'var(--color-low)',
  UNKNOWN: 'var(--color-unknown)',
}

/** Normalise a raw tier string to a known Tier (UNKNOWN otherwise). */
export function normTier(t: string | null | undefined): Tier {
  const u = (t ?? '').toUpperCase()
  return u === 'HIGH' || u === 'MID' || u === 'LOW' ? (u as Tier) : 'UNKNOWN'
}

/** Count rows per tier. */
export function tierCounts(rows: { tier: string | null }[]): Record<Tier, number> {
  const c: Record<Tier, number> = { HIGH: 0, MID: 0, LOW: 0, UNKNOWN: 0 }
  for (const r of rows) c[normTier(r.tier)]++
  return c
}
