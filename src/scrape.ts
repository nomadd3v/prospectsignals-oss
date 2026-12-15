/**
 * Outscraper Google-Maps places scrape — the funnel's own scraper.
 *
 * Ported from the field tracker's outscraper lib (which is being
 * deprecated) so prospectsignals owns scrape→enrich→classify→curate end-to-end.
 * Submits zip×category queries to maps/search-v3 (async), polls, returns the raw
 * Outscraper place rows — the exact shape utils/input.ts already ingests.
 *
 * Usage (needs OUTSCRAPER_API_KEY):
 *   npm run scrape -- "Mount Pleasant,SC"                    # dry run — plan + cost, no spend
 *   npm run scrape -- "Mount Pleasant,SC" --go               # submit (bills)
 *   npm run scrape -- "Florence,SC" --categories "restaurant,bar" --go --out input/florence.json
 *
 * Spend gate: submitting requires an explicit `--go`, the same shape the
 * campaign client uses (`campaign/enrich-google.ts`). This is the wider of the
 * two callers by an order of magnitude — a single area can bill up to
 * `limit: 500` place records, where the campaign client bills one per named
 * business — and it ran ungated while the narrow one did not. Zip lookup and
 * query planning are free, so the dry run does the real planning and prints
 * the actual query count rather than a guess.
 */

import 'dotenv/config'
import { writeFileSync } from 'fs'
import { fileURLToPath } from 'node:url'

const API_BASE = 'https://api.outscraper.cloud'
const POLL_MS = 8000
const MAX_POLLS = 60 // ~8 min ceiling per task

type Row = Record<string, unknown>

/** Outscraper places billing, first tier. Pre-flight estimate only. */
const USD_PER_1K_PLACES = 3

/** Zips for a US city via zippopotam (free). */
export async function lookupZips(city: string, stateAbbr: string): Promise<string[]> {
  const url = `https://api.zippopotam.us/us/${stateAbbr.toLowerCase()}/${encodeURIComponent(city.toLowerCase())}`
  const res = await fetch(url)
  if (!res.ok) return []
  const data = (await res.json()) as { places?: { 'post code': string }[] }
  return (data.places ?? []).map((p) => p['post code'])
}

/** Cross zip codes and categories into Outscraper search queries. */
export function buildQueries(zips: string[], city: string, state: string, categories: string[]): string[] {
  const out: string[] = []
  for (const zip of zips) for (const cat of categories) out.push(`${cat}, ${zip}, ${city}, ${state}, US`)
  return out
}

/** Submit an async maps/search-v3 scrape; returns the task id. */
async function submitScrape(apiKey: string, queries: string[]): Promise<string> {
  const res = await fetch(`${API_BASE}/maps/search-v3`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-KEY': apiKey },
    body: JSON.stringify({
      query: queries,
      async: true,
      language: 'en',
      region: 'US',
      organizationsPerQueryLimit: 100, // cap per query → bounds cost
      limit: 500,
    }),
  })
  if (!res.ok) throw new Error(`submit ${res.status}: ${(await res.text()).slice(0, 200)}`)
  const data = (await res.json()) as { id: string }
  return data.id
}

async function pollTask(apiKey: string, taskId: string): Promise<Row[]> {
  for (let i = 0; i < MAX_POLLS; i++) {
    await new Promise((r) => setTimeout(r, POLL_MS))
    const res = await fetch(`${API_BASE}/requests/${taskId}`, { headers: { 'X-API-KEY': apiKey } })
    if (!res.ok) {
      if (res.status === 404) throw new Error('task expired')
      throw new Error(`status ${res.status}`)
    }
    const body = (await res.json()) as { status: string; data?: unknown[]; error?: string }
    if (body.status === 'Pending') { process.stdout.write('.'); continue }
    if (body.status === 'Error') throw new Error(`task failed: ${body.error ?? 'unknown'}`)
    return ((body.data ?? []) as unknown[]).flat() as Row[]
  }
  throw new Error('poll timeout')
}

export interface AreaPlan { city: string; state: string; zips: string[]; queries: string[] }

/**
 * Resolve every area to its queries WITHOUT spending anything — zippopotam is
 * free. Separated from the scrape so the dry run can report the true plan.
 */
export async function planAreas(areas: { city: string; state: string }[], categories: string[]): Promise<AreaPlan[]> {
  const out: AreaPlan[] = []
  for (const { city, state } of areas) {
    const zips = await lookupZips(city, state)
    if (!zips.length) { console.warn(`  ⚠ no zips for ${city}, ${state} — skipping`); continue }
    out.push({ city, state, zips, queries: buildQueries(zips, city, state, categories) })
  }
  return out
}

/**
 * Worst-case billable records for a plan. Each query returns up to
 * `organizationsPerQueryLimit`, and each task is additionally capped by
 * `limit`, so an area bills at most the smaller of the two.
 */
export function estimateRecords(plan: AreaPlan[], perQuery = 100, perTask = 500): number {
  return plan.reduce((n, a) => n + Math.min(a.queries.length * perQuery, perTask), 0)
}

/** Scrape one or more "City,ST" areas; returns deduped place rows (by place_id/name). */
export async function scrapeAreas(plan: AreaPlan[]): Promise<Row[]> {
  const apiKey = process.env.OUTSCRAPER_API_KEY
  if (!apiKey) throw new Error('OUTSCRAPER_API_KEY not set')
  const byKey = new Map<string, Row>()
  for (const { city, state, zips, queries } of plan) {
    console.log(`\n🔎 ${city}, ${state}: ${zips.length} zips × ${queries.length / (zips.length || 1)} cats = ${queries.length} queries`)
    const taskId = await submitScrape(apiKey, queries)
    process.stdout.write(`   task ${taskId} polling`)
    const rows = await pollTask(apiKey, taskId)
    console.log(` ${rows.length} places`)
    for (const r of rows) {
      const k = String(r.place_id ?? r.google_id ?? `${r.name}|${r.full_address}`).trim()
      if (k && !byKey.has(k)) byKey.set(k, r)
    }
  }
  return [...byKey.values()]
}

// ─── CLI ──────────────────────────────────────────────────────────────────
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2)
  const get = (f: string) => (args.includes(f) ? args[args.indexOf(f) + 1] : undefined)
  const out = get('--out') ?? 'input/scrape.json'
  const categories = (get('--categories') ?? 'restaurant').split(',').map((s) => s.trim()).filter(Boolean)
  const areas = args
    .filter((a) => !a.startsWith('--') && a !== out && !categories.includes(a) && a.includes(','))
    .map((a) => {
      const [city, state] = a.split(',').map((s) => s.trim())
      return { city, state }
    })
  if (!areas.length) { console.error('✋ pass at least one "City,ST" area'); process.exit(1) }
  const go = args.includes('--go')

  planAreas(areas, categories)
    .then(async (plan) => {
      const queries = plan.reduce((n, a) => n + a.queries.length, 0)
      const records = estimateRecords(plan)
      console.log(`\nareas:            ${plan.length}`)
      console.log(`queries:          ${queries}`)
      console.log(`max records:      ${records}  (worst case — 100/query, 500/area)`)
      console.log(`estimated cost:   up to $${((records / 1000) * USD_PER_1K_PLACES).toFixed(2)} at $${USD_PER_1K_PLACES}/1k places`)
      if (!go) {
        console.log('\n✋ dry run. Re-run with --go to submit and bill.')
        return []
      }
      if (!process.env.OUTSCRAPER_API_KEY) {
        // LOUD: without the key this would otherwise write an empty file that
        // reads as "the area has no restaurants" rather than "we never asked".
        console.error('\n❌ OUTSCRAPER_API_KEY not set — cannot scrape. Nothing was billed.')
        process.exit(1)
      }
      return scrapeAreas(plan)
    })
    .then((rows) => {
      if (!rows.length && !go) return
      writeFileSync(out, JSON.stringify(rows, null, 2), 'utf-8')
      console.log(`\n✅ ${rows.length} unique places → ${out}\n   next: enrich (lifetime, free) → classify → export leads`)
    })
    .catch((e) => { console.error('❌ scrape failed:', e instanceof Error ? e.message : String(e)); process.exit(1) })
}
