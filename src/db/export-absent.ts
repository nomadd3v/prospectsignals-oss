/**
 * Export the not-yet-imported vetted prospects (ADR-001 follow-on).
 *
 * Closes the scrape→enrich→curate→import loop: the universe knows which prospects
 * are already in the tracker (reconcile stamps `tracker_status`). This pulls the
 * ones that are BOTH curated (HIGH/MID) AND absent from the tracker, and writes a
 * tracker-import JSON of exactly those gaps — the vetted leads worth importing next.
 *
 * Shape matches src/curate.ts `toTrackerRecord`: flat Outscraper fields + signals
 * nested under `metadata` (lands in the tracker's metadata JSONB unchanged).
 *
 * Usage:
 *   npm run export-absent                         # → output/absent-leads.json
 *   npm run export-absent -- output/gaps.json     # custom path
 */

import { writeFileSync } from 'fs'
import { fileURLToPath } from 'node:url'
import { getClients } from './client.js'

interface UniverseReadRow {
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
  signals: Record<string, unknown> | null
}

/** Universe row → tracker-import record (curate's toTrackerRecord shape). */
function toTrackerRecord(u: UniverseReadRow): Record<string, unknown> {
  return {
    name: u.name,
    full_address: u.full_address,
    city: u.city,
    state: u.state,
    phone: u.phone,
    site: u.site,
    type: u.type,
    rating: u.rating,
    reviews: u.reviews,
    place_id: u.place_id,
    metadata: u.signals ?? {},
  }
}

const COLS = 'place_id,name,full_address,city,state,phone,site,type,rating,reviews,signals,tier'

async function exportAbsent(outputPath: string): Promise<void> {
  const clients = getClients()
  if (!clients) {
    console.error('✋ SUPABASE_URL / SUPABASE_ANON_KEY not set — cannot export. See .env.example.')
    process.exit(1)
  }

  // curated (kept) AND not yet in the tracker (absent) = the actionable gap.
  const { data, error } = await clients.psClient
    .from('universe')
    .select(COLS)
    .eq('curation_status', 'kept')
    .eq('tracker_status', 'absent')
  if (error) {
    console.error('❌ query failed:', error.message)
    process.exit(1)
  }

  const rows = (data ?? []) as UniverseReadRow[]
  const records = rows.map(toTrackerRecord)
  writeFileSync(outputPath, JSON.stringify(records, null, 2), 'utf-8')

  const byTier = rows.reduce<Record<string, number>>((acc, r) => {
    const t = String((r as UniverseReadRow & { tier?: string }).tier ?? 'UNKNOWN')
    acc[t] = (acc[t] ?? 0) + 1
    return acc
  }, {})

  console.log(`\n📤 Export absent: ${records.length} curated prospects not yet in the tracker`)
  console.log(`   tiers: ${Object.entries(byTier).map(([t, n]) => `${t}:${n}`).join('  ')}`)
  console.log(`   → ${outputPath}  (import via the tracker's "Import curated leads")\n`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const outputPath = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'output/absent-leads.json'
  exportAbsent(outputPath)
}
