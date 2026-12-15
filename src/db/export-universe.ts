/**
 * Parameterized universe → tracker-import exporter (console Slice 2 EXPORT).
 *
 * Generalizes export-absent.ts: pick tiers, optionally require contact, optionally
 * restrict to not-yet-imported (absent). Writes curate's toTrackerRecord shape
 * (flat Outscraper fields + signals under `metadata`). The console's CURATE EXPORT
 * button drives this via /api/export.
 *
 * Usage:
 *   npm run export-universe -- --tiers HIGH,MID [--require-contact] [--absent-only]
 *     [--exclude-blacklisted] [--cities "Charleston,North Charleston"] [--out output/curated.json]
 *
 *   --exclude-blacklisted  drop national chains / non-food categories (ADR-003)
 *   --cities               restrict to these exact universe `city` values
 *   --place-ids            export exactly these place_ids (e.g. a hand-picked
 *                          route); authoritative — bypasses the tier filter
 */

import { writeFileSync } from 'fs'
import { fileURLToPath } from 'node:url'
import { getClients } from './client.js'
import { isBlacklisted } from './chains.js'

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
  tier: string | null
  chain_scale: string | null
  category: string | null
}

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

const COLS = 'place_id,name,full_address,city,state,phone,site,type,rating,reviews,signals,tier,chain_scale,category'

export interface ExportOpts {
  tiers: string[]
  requireContact: boolean
  absentOnly: boolean
  /** Drop national-chain / non-food rows (ADR-003 blacklist). */
  excludeBlacklisted: boolean
  /** Restrict to these exact `city` values (empty → all cities). */
  cities: string[]
  /** Restrict to these exact place_ids — authoritative, bypasses the tier filter. */
  placeIds: string[]
  out: string
}

/** Run the export; returns the records written (also writes the file). */
export async function exportUniverse(opts: ExportOpts): Promise<Record<string, unknown>[]> {
  const clients = getClients()
  if (!clients) throw new Error('SUPABASE_URL / SUPABASE_ANON_KEY not set')

  let query = clients.psClient.from('universe').select(COLS)
  // place_ids is an explicit hand-picked set (e.g. today's route) — authoritative,
  // so it replaces the tier gate rather than ANDing with it.
  if (opts.placeIds.length) query = query.in('place_id', opts.placeIds)
  else query = query.in('tier', opts.tiers)
  if (opts.absentOnly) query = query.eq('tracker_status', 'absent')
  if (opts.cities.length) query = query.in('city', opts.cities)
  const { data, error } = await query
  if (error) throw new Error(error.message)

  let rows = (data ?? []) as UniverseReadRow[]
  if (opts.requireContact) rows = rows.filter((r) => r.phone && r.phone.trim() !== '')
  if (opts.excludeBlacklisted) rows = rows.filter((r) => !isBlacklisted(r))

  const records = rows.map(toTrackerRecord)
  writeFileSync(opts.out, JSON.stringify(records, null, 2), 'utf-8')
  return records
}

function parseArgs(argv: string[]): ExportOpts {
  const get = (flag: string) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined)
  const tiers = (get('--tiers') ?? 'HIGH,MID').split(',').map((t) => t.trim().toUpperCase()).filter(Boolean)
  const cities = (get('--cities') ?? '').split(',').map((c) => c.trim()).filter(Boolean)
  const placeIds = (get('--place-ids') ?? '').split(',').map((p) => p.trim()).filter(Boolean)
  return {
    tiers,
    placeIds,
    requireContact: argv.includes('--require-contact'),
    absentOnly: argv.includes('--absent-only'),
    excludeBlacklisted: argv.includes('--exclude-blacklisted'),
    cities,
    out: get('--out') ?? 'output/curated.json',
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const opts = parseArgs(process.argv.slice(2))
  exportUniverse(opts)
    .then((records) => {
      console.log(`\n📤 Export universe: ${records.length} records → ${opts.out}`)
      console.log(
        `   tiers: ${opts.tiers.join('+')}` +
          `${opts.requireContact ? ' +contact' : ''}` +
          `${opts.absentOnly ? ' +absent-only' : ''}` +
          `${opts.excludeBlacklisted ? ' +no-chains' : ''}` +
          `${opts.cities.length ? ` +cities(${opts.cities.length})` : ''}`,
      )
      console.log(`COUNT=${records.length}`) // parseable line for the API handler
    })
    .catch((e) => {
      console.error('❌ export failed:', e instanceof Error ? e.message : String(e))
      process.exit(1)
    })
}
