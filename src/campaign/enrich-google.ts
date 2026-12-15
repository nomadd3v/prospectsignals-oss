/**
 * CLI: pull Google Places rows for the chamber campaign, one per business.
 *
 *   npx tsx src/campaign/enrich-google.ts              # dry run — count + cost, no spend
 *   npx tsx src/campaign/enrich-google.ts --go         # submit (bills)
 *   npx tsx src/campaign/enrich-google.ts --go --only-noweb
 *
 * The dry run is the default on purpose. This is the only script in the repo
 * that spends money without a human in the loop, and a spend that fires as a
 * side effect of some other script is how the cost gate gets quietly broken.
 * Cached rows are free and are always reused; `--refresh` forces a re-bill.
 *
 * Writes ONLY `output/campaign/google-places.json`. It does not touch
 * `recrawl-google.csv` (operator-captured sites) or any existing campaign
 * output — reconciliation is `google-diff.ts`, deliberately a separate step.
 */

import 'dotenv/config'
import { mkdirSync, readFileSync, writeFileSync } from 'fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'path'

import { buildQuery, cacheKey, indexReturned, pollTask, readCached, submitSearch, writeCached, type CampaignRow, type Row } from './google-places.js'

const CSV = join('input', 'campaign-input.csv')
const OUT = join('output', 'campaign', 'google-places.json')

/** Outscraper places billing, first tier — pre-flight estimate only. */
const USD_PER_1K = 3
/** One task per chunk: a failure costs one chunk, not the whole pull. */
const CHUNK = 25

// ─── campaign rows ──────────────────────────────────────────────────────────

/** Minimal CSV reader — the chamber export quotes fields containing commas. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++ }
      else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"') quoted = true
    else if (c === ',') { row.push(cell); cell = '' }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = '' }
    else if (c !== '\r') cell += c
  }
  if (cell || row.length) { row.push(cell); rows.push(row) }
  const [head, ...body] = rows
  return body
    .filter((r) => r.some((x) => x.trim()))
    .map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? '').trim()])))
}

/** Load the campaign CSV into typed rows. */
export function loadCampaign(csvPath = CSV): CampaignRow[] {
  return parseCsv(readFileSync(csvPath, 'utf-8')) as CampaignRow[]
}

// ─── main ───────────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2)
  const go = args.includes('--go')
  const refresh = args.includes('--refresh')
  const onlyNoweb = args.includes('--only-noweb')

  const all = loadCampaign()
  // Every row in this export is vertical=restaurant — the chamber explorer
  // already filtered. There is no non-restaurant subset to carve out.
  const nonRestaurant = all.filter((r) => r.vertical !== 'restaurant')
  if (nonRestaurant.length) {
    console.warn(`⚠ ${nonRestaurant.length} non-restaurant row(s) present — excluding`)
  }
  let rows = all.filter((r) => r.vertical === 'restaurant')
  if (onlyNoweb) rows = rows.filter((r) => !r.website?.trim())

  const cached = new Map<string, Row>()
  const todo: CampaignRow[] = []
  for (const r of rows) {
    const hit = refresh ? null : readCached(cacheKey(r))
    if (hit) cached.set(cacheKey(r), hit)
    else todo.push(r)
  }

  console.log(`campaign rows:      ${rows.length}${onlyNoweb ? ' (no-website only)' : ''}`)
  console.log(`already cached:     ${cached.size} (free)`)
  console.log(`to fetch:           ${todo.length}`)
  console.log(`estimated cost:     $${((todo.length / 1000) * USD_PER_1K).toFixed(2)} at $${USD_PER_1K}/1k places`)

  if (!todo.length) console.log('\nnothing to fetch — cache covers every row')
  else if (!go) {
    console.log('\n✋ dry run. Re-run with --go to submit and bill.')
    return writeOut(rows, cached)
  }

  const apiKey = process.env.OUTSCRAPER_API_KEY
  if (todo.length && !apiKey) {
    // LOUD: this is a silent-no-op hazard — without the key the pull produces
    // an empty diff that looks like "Google knows nothing", not "we never asked".
    console.error('\n❌ OUTSCRAPER_API_KEY not set — cannot fetch. Nothing was billed.')
    console.error('   The key lives in prospectsignals/.env (gitignored, per-node).')
    process.exit(1)
  }

  for (let i = 0; i < todo.length; i += CHUNK) {
    const chunk = todo.slice(i, i + CHUNK)
    const n = Math.floor(i / CHUNK) + 1
    const total = Math.ceil(todo.length / CHUNK)
    process.stdout.write(`\nchunk ${n}/${total} (${chunk.length} queries) `)
    try {
      const id = await submitSearch(apiKey!, chunk.map(buildQuery), 1)
      process.stdout.write(`task ${id} `)
      const got = await pollTask(apiKey!, id)
      const idx = indexReturned(got, chunk)
      for (const r of chunk) {
        const hit = idx.get(cacheKey(r)) ?? null
        // Cache the miss too — a business Google genuinely has no listing for
        // should not be re-billed on every run.
        writeCached(cacheKey(r), hit)
        if (hit) cached.set(cacheKey(r), hit)
      }
      console.log(`→ ${idx.size}/${chunk.length} matched`)
    } catch (e) {
      // Graceful to the operator, loud to the log: one chunk failing must not
      // discard the chunks that already succeeded.
      console.error(`\n❌ chunk ${n} FAILED: ${e instanceof Error ? e.message : String(e)}`)
      console.error('   continuing with remaining chunks; re-run to retry this one (cached rows are free)')
    }
  }

  writeOut(rows, cached)
}

function writeOut(rows: CampaignRow[], cached: Map<string, Row>) {
  const out = rows
    .map((r) => ({ slug: cacheKey(r), chamber_name: r.name, query: buildQuery(r), place: cached.get(cacheKey(r)) ?? null }))
  mkdirSync(dirname(OUT), { recursive: true })
  writeFileSync(OUT, JSON.stringify({ pulled_at: new Date().toISOString(), count: out.length, matched: out.filter((o) => o.place).length, rows: out }, null, 2), 'utf-8')
  console.log(`\n✅ ${out.filter((o) => o.place).length}/${out.length} matched → ${OUT}`)
  console.log('   next: npx tsx src/campaign/google-diff.ts   (reconcile — nothing is overwritten)')
}

const invoked = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
if (invoked) main().catch((e) => { console.error('❌ enrich-google failed:', e); process.exit(1) })
