/**
 * Export the "winnable" cohort as a flat, enrich-ready Outscraper-shaped CSV.
 *
 * The existing exporters (export-universe / export-absent) filter on `tier`
 * ONLY and emit the nested tracker-import JSON shape — so they'd send the
 * billable per-review enrich at national chains + hotels/gas/grocery that the
 * ADR-003 blacklist exists to exclude. This emits exactly the cohort the
 * Outscraper spend should hit and in the flat column shape `pipeline.ts`
 * (reviewQuery / cacheKey) expects.
 *
 * Winnable == NOT isBlacklisted (console/src/lib/chains.ts) AND tier in {HIGH,MID}:
 *   tier IN ('HIGH','MID')
 *   AND (chain_scale IS NULL OR chain_scale <> 'national_corporate')
 *   AND (category IS NULL OR category IN (<food set>))
 * The NULL-tolerant predicates mirror isBlacklisted precisely: a row is only
 * blacklisted when chain_scale is explicitly national_corporate, or category is
 * explicitly set to a non-food kind. Unclassified rows stay in the cohort.
 *
 * Usage:
 *   npm run export-enrich-input -- [output/enrich-targets.csv]
 * Prints COUNT + tier breakdown so it doubles as the pre-flight dry-count
 * (a free DB read — no Outscraper spend).
 */

import { writeFileSync } from 'fs'
import { fileURLToPath } from 'node:url'
import { stringify } from 'csv-stringify/sync'
import { getClients } from './client.js'

// Mirror console/src/lib/chains.ts FOOD_CATEGORIES (kept in sync by hand —
// both define the food-service prospect set).
const FOOD_CATEGORIES = [
  'restaurant', 'bar', 'cafe', 'bakery', 'brewery',
  'caterer', 'food_truck', 'ice_cream', 'deli', 'food_market',
]

// Grand Strand cities (mirrors console/src/lib/regions.ts CITY_REGION). Used by
// the optional --region grand-strand filter so a calibration sample stays in
// one market the operator actually knows.
const GRAND_STRAND = new Set([
  'myrtle beach', 'north myrtle beach', 'pawleys island', 'murrells inlet',
  'surfside beach', 'garden city', 'conway', 'loris', 'aynor', 'little river',
  'longs', 'georgetown', 'socastee',
])

// Flat Outscraper-shaped columns the enrich pipeline reads (reviewQuery keys on
// place_id first; reviews/rating feed the velocity scorer). Extra classification
// columns are pulled for the dry-count breakdown but NOT written to the CSV.
const OUTSCRAPER_COLS = [
  'place_id', 'name', 'full_address', 'city', 'state',
  'phone', 'site', 'type', 'rating', 'reviews',
] as const
const SELECT = [...OUTSCRAPER_COLS, 'tier', 'chain_scale', 'category'].join(',')

interface Row {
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
  chain_scale: string | null
  category: string | null
}

/** Export universe rows that still need enrichment as pipeline input. */
export async function exportEnrichInput(
  out: string,
  tiers: string[] = ['HIGH', 'MID'],
  opts: { region?: 'grand-strand'; limit?: number } = {},
): Promise<Row[]> {
  const clients = getClients()
  if (!clients) throw new Error('SUPABASE_URL / SUPABASE_ANON_KEY not set — see .env.example')

  const { data, error } = await clients.psClient
    .from('universe')
    .select(SELECT)
    .in('tier', tiers)
    .or('chain_scale.is.null,chain_scale.neq.national_corporate')
    .or(`category.is.null,category.in.(${FOOD_CATEGORIES.join(',')})`)
  if (error) throw new Error(error.message)

  let rows = (data ?? []) as unknown as Row[]
  if (opts.region === 'grand-strand') {
    rows = rows.filter((r) => GRAND_STRAND.has(String(r.city ?? '').trim().toLowerCase()))
  }
  if (opts.limit && rows.length > opts.limit) rows = rows.slice(0, opts.limit)
  const flat = rows.map((r) =>
    Object.fromEntries(OUTSCRAPER_COLS.map((c) => [c, r[c]])),
  )
  writeFileSync(out, stringify(flat, { header: true }), 'utf-8')
  return rows
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2)
  const flagVal = (f: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined)
  const tierArg = flagVal('--tier') ?? 'HIGH,MID'
  const tiers = tierArg.split(',').map((t) => t.trim().toUpperCase()).filter(Boolean)
  const region = flagVal('--region') === 'grand-strand' ? 'grand-strand' as const : undefined
  const limitArg = flagVal('--limit')
  const limit = limitArg ? Number(limitArg) : undefined
  const flagVals = new Set([tierArg, flagVal('--region'), limitArg].filter(Boolean) as string[])
  const out = argv.find((a) => !a.startsWith('--') && !flagVals.has(a)) ?? 'input/enrich-targets.csv'
  exportEnrichInput(out, tiers, { region, limit })
    .then((rows) => {
      const byTier = rows.reduce<Record<string, number>>((a, r) => {
        const t = String(r.tier ?? '?'); a[t] = (a[t] ?? 0) + 1; return a
      }, {})
      const nullCat = rows.filter((r) => !r.category).length
      const nullScale = rows.filter((r) => !r.chain_scale).length
      // ~$ at $3/1k review records after 500/mo free, assuming ~$0.05/windowed place
      const estUsd = (rows.length * 0.05).toFixed(2)
      console.log(`\n📤 Enrich targets: ${rows.length} winnable HIGH/MID food independents → ${out}`)
      console.log(`   tiers: ${Object.entries(byTier).map(([t, n]) => `${t}:${n}`).join('  ')}`)
      console.log(`   unclassified kept: category=${nullCat}  chain_scale=${nullScale}`)
      console.log(`   rough enrich cost ~$${estUsd} (at ~$0.05/windowed place; cap the run with --max-fresh)`)
      console.log(`COUNT=${rows.length}`) // parseable line, matches export-universe convention
    })
    .catch((e) => {
      console.error('❌ export-enrich-input failed:', e instanceof Error ? e.message : String(e))
      process.exit(1)
    })
}
