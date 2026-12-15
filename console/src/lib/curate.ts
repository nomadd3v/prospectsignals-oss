// Pure curation filter: which universe rows survive a tier / contact selection.

import type { UniverseRow } from './universe'
import { normTier, type Tier } from './tiers'

/**
 * Curation gate — mirrors src/curate.ts `isCurated`, over a UniverseRow.
 * Default keeps HIGH+MID, contact not required. NOTE: the universe stores `phone`
 * but no email column, so the contact check is phone-only here (the CLI also
 * checks email_1, which isn't persisted to the universe).
 */
export interface CurateOpts {
  tiers: Tier[]
  requireContact: boolean
}

/** True when a row passes the selected tiers and contact requirement. */
export function isCuratedRow(row: UniverseRow, opts: CurateOpts): boolean {
  if (!opts.tiers.includes(normTier(row.tier))) return false
  if (opts.requireContact && !(row.phone && row.phone.trim() !== '')) return false
  return true
}
