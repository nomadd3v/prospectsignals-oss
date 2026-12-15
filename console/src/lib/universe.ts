import { getSupabase } from './supabase'

/**
 * A universe row — mirrors prospectsignals.universe (src/db/ingest.ts UniverseRow).
 * Top-level identity/columns are first-class; the rv_/sos_/abc_/enriched_* signals
 * live in `signals` (JSONB == the tracker's metadata shape).
 */
export interface UniverseRow {
  place_id: string
  name: string
  full_address: string | null
  city: string | null
  state: string | null
  phone: string | null
  site: string | null
  type: string | null
  rating: number | null
  reviews: number | null
  tier: string | null
  signals: Record<string, unknown>
  curation_status: string | null
  tracker_status: string | null
  tracker_id: string | null
  enrichment_version: string | null
  enriched_at: string | null
  ingested_at?: string | null
  updated_at?: string | null
  // Rep-work capture (ADR-002)
  origin?: string | null
  work_status?: string | null
  inactive?: boolean | null
  priority?: string | null
  tracker_data?: Record<string, unknown> | null
  // Chain/category classification (ADR-003)
  chain_scale?: string | null
  chain_brand?: string | null
  category?: string | null
}

const PAGE = 1000

/** Hydrate the entire universe into memory (Supabase caps a select at 1000). */
export async function fetchUniverse(): Promise<UniverseRow[]> {
  const sb = getSupabase()
  if (!sb) throw new Error('Supabase not configured — set VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY in console/.env.local')
  const out: UniverseRow[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb.from('universe').select('*').range(from, from + PAGE - 1)
    if (error) throw new Error(error.message)
    const batch = (data ?? []) as UniverseRow[]
    out.push(...batch)
    if (batch.length < PAGE) break
  }
  return out
}

/** Read a numeric signal field (handles number or numeric-string). */
export function sigNum(row: UniverseRow, key: string): number | null {
  const v = row.signals?.[key]
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  return null
}

/** Read a string signal field. */
export function sigStr(row: UniverseRow, key: string): string | null {
  const v = row.signals?.[key]
  return v === null || v === undefined || v === '' ? null : String(v)
}

/** Dominant rv_data_source across the set (for the header). */
export function dominantSource(rows: UniverseRow[]): string {
  const counts: Record<string, number> = {}
  for (const r of rows) {
    const s = sigStr(r, 'rv_data_source') ?? 'none'
    counts[s] = (counts[s] ?? 0) + 1
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'none'
}
