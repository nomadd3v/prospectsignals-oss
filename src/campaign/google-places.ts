/**
 * Outscraper Google-Maps *places* enrichment for the chamber campaign.
 *
 * Why this exists: the campaign crawler starts from the chamber CSV's `website`
 * column. A row with a blank cell (10 of 139, one among them) was never
 * handed to the crawler at all — it didn't fail, it was never attempted. Google
 * knows those websites, but Google Maps is robots-disallowed, so the licensed
 * API is the only compliant path to them.
 *
 * Scope: per-business lookups, NOT the zip×category sweep in `scrape.ts`. One
 * query per campaign row, capped at ONE result each — `River City Cafe` carries
 * 7 chamber rows and would otherwise return 7 locations per query, inflating
 * both spend and match ambiguity.
 *
 * NOT `utils/outscraper.ts` — that client is `maps/reviews-v3`, billed per
 * *review record* ($3/1k reviews, hundreds per busy restaurant). This is
 * places-level only: 139 places, one billed record each.
 *
 * Never overwrites: the pull lands in `output/campaign/google-places.json` and
 * nothing else. Reconciliation against what we already hold is a separate,
 * explicit step (`google-diff.ts`) — see the `fill`/`agree`/`conflict` buckets
 * there. In particular this does NOT write `recrawl-google.csv`, which is the
 * *output* of `apply-feedback --recrawl` and holds operator-captured sites.
 *
 * Spend gate: submitting requires an explicit `--go`. A dry run prints the
 * query count and cost estimate and exits. Every successful task is cached to
 * `cache/places/` so a re-run never re-bills.
 */

import 'dotenv/config'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'path'

const API_BASE = 'https://api.outscraper.cloud'
const POLL_MS = 8000
const MAX_POLLS = 90 // ~12 min ceiling

/** Outscraper places billing, first tier. Used only for the pre-flight estimate. */
const USD_PER_1K_PLACES = 3

const CACHE_DIR = join('cache', 'places')

export type Row = Record<string, unknown>

export interface CampaignRow {
  name: string
  address: string
  city: string
  zip: string
  phone: string
  website: string
  [k: string]: string
}

// Same semantics as links-html.ts:56-57 so the pulled rows slot straight into
// the board's existing `googleRow()` phone-then-name lookup with no board change.
export const dig = (x: unknown) => String(x ?? '').replace(/\D/g, '').slice(-10)
/** Lowercase alphanumerics only, for loose name comparison. */
export const norm = (x: unknown) => String(x ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')

/**
 * One query per business. Address is included because name alone is ambiguous
 * on a resort strip — there are three "Crab Shack"-alikes inside five miles.
 */
export function buildQuery(r: CampaignRow): string {
  return [r.name, r.address, r.city, 'SC'].map((s) => (s || '').trim()).filter(Boolean).join(', ')
}

/** Cache filename for a query — stable across runs, independent of row order. */
export function cacheKey(r: CampaignRow): string {
  return norm(`${r.name}-${r.city}-${dig(r.phone)}`).slice(0, 80)
}

// ─── HTTP ───────────────────────────────────────────────────────────────────

/**
 * Submit an async maps/search-v3 task. `perQuery` caps results per query — 1
 * for named-business lookups. Returns the task id.
 */
export async function submitSearch(apiKey: string, queries: string[], perQuery = 1): Promise<string> {
  const res = await fetch(`${API_BASE}/maps/search-v3`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-KEY': apiKey },
    body: JSON.stringify({
      query: queries,
      async: true,
      language: 'en',
      region: 'US',
      organizationsPerQueryLimit: perQuery,
      limit: perQuery * queries.length,
    }),
  })
  if (!res.ok) throw new Error(`submit ${res.status}: ${(await res.text()).slice(0, 300)}`)
  return ((await res.json()) as { id: string }).id
}

/** Poll an Outscraper task until its rows are ready. */
export async function pollTask(apiKey: string, taskId: string): Promise<Row[]> {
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

// ─── cache ──────────────────────────────────────────────────────────────────

function cachePath(key: string) { return join(CACHE_DIR, `${key}.json`) }

/** Read a cached place lookup (null when cached as no-match). */
export function readCached(key: string): Row | null {
  const p = cachePath(key)
  if (!existsSync(p)) return null
  try { return JSON.parse(readFileSync(p, 'utf-8')) as Row } catch { return null }
}

/** Cache a place lookup so re-runs never re-bill. */
export function writeCached(key: string, row: Row | null): void {
  mkdirSync(dirname(cachePath(key)), { recursive: true })
  writeFileSync(cachePath(key), JSON.stringify(row, null, 2), 'utf-8')
}

// ─── matching ───────────────────────────────────────────────────────────────

/**
 * Tie a returned place back to the campaign row that asked for it. Outscraper
 * echoes the submitted string in `query`, which is the only exact link — name
 * and phone can both differ from what the chamber has (that difference is the
 * whole point of the diff). Fall back to phone, then normalized name.
 */
export function indexReturned(rows: Row[], campaign: CampaignRow[]): Map<string, Row> {
  const byQuery = new Map<string, Row>()
  const byPhone = new Map<string, Row>()
  const byName = new Map<string, Row>()
  for (const row of rows) {
    const q = String(row.query ?? '').trim()
    if (q && !byQuery.has(q)) byQuery.set(q, row)
    const p = dig(row.phone)
    if (p && !byPhone.has(p)) byPhone.set(p, row)
    const n = norm(row.name)
    if (n && !byName.has(n)) byName.set(n, row)
  }
  const out = new Map<string, Row>()
  for (const r of campaign) {
    const hit = byQuery.get(buildQuery(r)) ?? byPhone.get(dig(r.phone)) ?? byName.get(norm(r.name))
    if (hit) out.set(cacheKey(r), hit)
  }
  return out
}
