/**
 * Import the Prospect Tracker into the universe (ADR-002).
 *
 * Pulls the tracker's db_records table (read-only) and captures the reps' work into the
 * universe — deduped — so the universe is the true system-of-record. Matched rows
 * keep their scrape-side fields (enrichment is never clobbered); the tracker work
 * layers on top via tracker_data JSONB + denormalized origin/work_status/inactive/
 * priority. Unmatched db_records (manual / tracker-native) become new universe rows
 * with origin='tracker'. The tracker is NEVER written.
 *
 * Hub columns (ADR-001 addendum, 2026-09-24): lat/lng → latitude/longitude,
 * zip → postal_code, verified_email||scraped_email → email. Scrape-side values
 * already set on a matched row are never clobbered; `flat` is left alone.
 *
 * Usage:  npm run import-tracker
 */

import { fileURLToPath } from 'node:url'
import { getClients, type AnyClient } from './client.js'

const BATCH = 500
const PAGE = 1000

function norm(s: string | null | undefined): string {
  return (s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}
function nameCityKey(name: string | null | undefined, city: string | null | undefined): string {
  return `${norm(name)}|${norm(city)}`
}
function str(v: unknown): string | null {
  if (v === undefined || v === null) return null
  const s = String(v).trim()
  return s === '' ? null : s
}
function num(v: unknown): number | null {
  const s = str(v)
  if (s === null) return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}
/** A coordinate; the tracker stores 0 for "not geocoded", which is not a place. */
function geo(v: unknown): number | null {
  const n = num(v)
  return n === 0 ? null : n
}

async function selectAll<T>(client: AnyClient, table: string, columns: string): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await client.from(table).select(columns).range(from, from + PAGE - 1)
    if (error) { console.error(`❌ select ${table}:`, error.message); process.exit(1) }
    const batch = (data ?? []) as T[]
    out.push(...batch)
    if (batch.length < PAGE) break
  }
  return out
}

// The full universe column set every upsert row carries — uniform keys so a mixed
// batch (matched + new) never nulls a scrape field on the on-conflict update.
interface UniverseRow {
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
  origin: string
  enrichment_version: string | null
  enriched_at: string | null
  // Hub columns (ADR-001 addendum): scrape-side values win when set; tracker
  // lat/lng/zip/email fill the gaps. `flat` is deliberately NOT carried — it is
  // scrape-owned (ingest.ts) and omitting the key leaves it untouched on upsert.
  latitude: number | null
  longitude: number | null
  postal_code: string | null
  email: string | null
  tracker_data: Record<string, unknown>
  work_status: string | null
  inactive: boolean
  priority: string | null
  tracker_status: string
  tracker_id: string
  updated_at: string
}

// Tracker fields snapshotted into tracker_data (the full rep-work record).
const SNAPSHOT_FIELDS = [
  'status', 'priority', 'score', 'notes', 'day_assigned', 'cooldown_date', 'dropped_count',
  'tags', 'list_ids', 'inactive', 'area', 'zip', 'website', 'menu_link',
  'scraped_contact_name', 'verified_contact_name', 'scraped_contact_title', 'verified_contact_title',
  'scraped_email', 'verified_email', 'scraped_phone', 'verified_phone',
  'current_pos', 'contract_expires_date', 'referral_source',
  'ai_score', 'ai_rationale', 'ai_tier', 'created_at', 'updated_at', 'metadata',
]
function snapshot(d: Record<string, unknown>): Record<string, unknown> {
  const o: Record<string, unknown> = {}
  for (const k of SNAPSHOT_FIELDS) if (d[k] !== undefined) o[k] = d[k]
  return o
}

/** Extract the rv_/sos_/abc_/enriched_* enrichment signals from a tracker metadata blob. */
function metaSignals(metadata: unknown): Record<string, unknown> {
  const sig: Record<string, unknown> = {}
  if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
    for (const [k, v] of Object.entries(metadata as Record<string, unknown>)) {
      if (/^(rv_|sos_|abc_|hn_)/.test(k) || k === 'enriched_at' || k === 'enrichment_version') sig[k] = v
    }
  }
  return sig
}

export type HubFields = Pick<UniverseRow, 'latitude' | 'longitude' | 'postal_code' | 'email'>

/**
 * Hub columns for one db_record (ADR-001 addendum). Tracker lat/lng/zip/email are
 * used whole for a new (tracker-native) row and only gap-fill a matched row —
 * scrape-side values already on the universe row are never clobbered. Pure.
 */
export function hubFields(hit: Record<string, unknown> | null, d: Record<string, unknown>): HubFields {
  const fromTracker: HubFields = {
    latitude: geo(d.lat),
    longitude: geo(d.lng),
    postal_code: str(d.zip),
    email: str(d.verified_email) ?? str(d.scraped_email),
  }
  if (!hit) return fromTracker
  return {
    latitude: geo(hit.latitude) ?? fromTracker.latitude,
    longitude: geo(hit.longitude) ?? fromTracker.longitude,
    postal_code: str(hit.postal_code) ?? fromTracker.postal_code,
    email: str(hit.email) ?? fromTracker.email,
  }
}

async function importTracker(): Promise<void> {
  const clients = getClients()
  if (!clients) {
    console.error('✋ SUPABASE_URL / SUPABASE_ANON_KEY not set. See .env.example.')
    process.exit(1)
  }
  const { psClient, trackerRead } = clients

  // Existing universe rows (full core) for dedup + scrape-field preservation.
  const existing = await selectAll<Record<string, unknown>>(
    psClient, 'universe',
    'place_id,name,full_address,city,state,phone,site,type,rating,reviews,tier,signals,curation_status,origin,enrichment_version,enriched_at,latitude,longitude,postal_code,email',
  )
  const byId = new Map<string, Record<string, unknown>>()
  const byNameCity = new Map<string, Record<string, unknown>>()
  for (const u of existing) {
    byId.set(u.place_id as string, u)
    const k = nameCityKey(u.name as string, u.city as string)
    if (k !== '|' && !byNameCity.has(k)) byNameCity.set(k, u)
  }

  const records = await selectAll<Record<string, unknown>>(trackerRead, 'db_records', '*')
  const now = new Date().toISOString()

  // Build uniform rows, deduped on the resolved place_id (last wins).
  const out = new Map<string, UniverseRow>()
  let matched = 0
  for (const d of records) {
    const id = String(d.id)
    const hit = byId.get(id) ?? byNameCity.get(nameCityKey(d.business_name as string, d.city as string)) ?? null
    if (hit) matched++
    const placeId = hit ? (hit.place_id as string) : id

    let core: Pick<UniverseRow, 'name' | 'full_address' | 'city' | 'state' | 'phone' | 'site' | 'type' | 'rating' | 'reviews' | 'tier' | 'signals' | 'curation_status' | 'origin' | 'enrichment_version' | 'enriched_at'>
    const hub = hubFields(hit, d)
    if (hit) {
      core = {
        name: (str(hit.name) ?? '(unnamed)'),
        full_address: str(hit.full_address),
        city: str(hit.city),
        state: str(hit.state),
        phone: str(hit.phone),
        site: str(hit.site),
        type: str(hit.type),
        rating: num(hit.rating),
        reviews: num(hit.reviews),
        tier: str(hit.tier),
        signals: (hit.signals as Record<string, unknown>) ?? {},
        curation_status: str(hit.curation_status),
        origin: str(hit.origin) ?? 'scrape',
        enrichment_version: str(hit.enrichment_version),
        enriched_at: str(hit.enriched_at),
      }
    } else {
      const signals = metaSignals(d.metadata)
      const tier = signals.rv_revenue_tier ? String(signals.rv_revenue_tier).toUpperCase() : null
      core = {
        name: str(d.business_name) ?? '(unnamed)',
        full_address: str(d.address),
        city: str(d.city),
        state: null,
        phone: str(d.verified_phone) ?? str(d.scraped_phone),
        site: str(d.website),
        type: str(d.type),
        rating: num(d.rating),
        reviews: num(d.reviews),
        tier,
        signals,
        curation_status: tier ? (tier === 'HIGH' || tier === 'MID' ? 'kept' : 'dropped') : null,
        origin: 'tracker',
        enrichment_version: str((d.metadata as Record<string, unknown> | null)?.enrichment_version),
        enriched_at: str((d.metadata as Record<string, unknown> | null)?.enriched_at),
      }
    }

    out.set(placeId, {
      place_id: placeId,
      ...core,
      ...hub,
      tracker_data: snapshot(d),
      work_status: str(d.status),
      inactive: d.inactive === true,
      priority: str(d.priority),
      tracker_status: 'imported',
      tracker_id: id,
      updated_at: now,
    })
  }

  const rows = [...out.values()]
  const created = rows.filter((r) => r.origin === 'tracker').length
  console.log(`\n🔗 Import tracker: ${records.length} db_records → universe`)
  console.log(`   matched existing:${matched}  new universe rows:${created}  upserts:${rows.length}`)

  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH)
    const { error } = await psClient.from('universe').upsert(chunk, { onConflict: 'place_id' })
    if (error) { console.error(`❌ upsert batch ${i / BATCH}:`, error.message); process.exit(1) }
  }
  console.log(`✅ Imported ${rows.length} tracker records (idempotent on place_id).\n`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  importTracker()
}
