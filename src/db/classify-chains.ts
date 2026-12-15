/**
 * AI chain-scale + category classification (ADR-003).
 *
 * Dedups the universe to distinct names, classifies each via Claude Haiku
 * (single-shot, chunked), and writes chain_scale / chain_brand / category onto
 * every universe row sharing that name. The blacklist (national_corporate OR
 * non-food category) is derived downstream — this just stores the labels.
 *
 * Idempotent: by default only classifies names that are still null; pass --all
 * to reclassify everything.
 *
 * Usage:  npm run classify-chains          (needs ANTHROPIC_API_KEY)
 *         npm run classify-chains -- --all
 */

import { fileURLToPath } from 'node:url'
import { getClients, type AnyClient } from './client.js'
import { classifyChunk, anthropicConfigured, type NameInput, type ChainResult } from '../utils/anthropic.js'

const PAGE = 1000
const CHUNK = 80

function key(name: string | null | undefined): string {
  // Normalize so a row's name matches the name Haiku echoes back, even when the
  // model swaps a typographic apostrophe/quote for an ASCII one (or vice versa).
  // Without this, names like "Iggy’s" never match the API result → stay null.
  return (name ?? '')
    .toLowerCase()
    .replace(/[‘’ʼ′]/g, "'")
    .replace(/[“”″]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
}

async function selectAll<T>(client: AnyClient, columns: string): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await client.from('universe').select(columns).range(from, from + PAGE - 1)
    if (error) { console.error('❌ select universe:', error.message); process.exit(1) }
    const batch = (data ?? []) as T[]
    out.push(...batch)
    if (batch.length < PAGE) break
  }
  return out
}

interface Row { place_id: string; name: string; city: string | null; type: string | null; chain_scale: string | null; chain_brand: string | null; category: string | null }

interface Label { chain_scale: string; chain_brand: string | null; category: string | null }

async function main(): Promise<void> {
  if (!anthropicConfigured()) {
    console.error('✋ ANTHROPIC_API_KEY not set in .env — add it, then re-run.')
    process.exit(1)
  }
  const all = process.argv.includes('--all')
  const clients = getClients()
  if (!clients) { console.error('✋ SUPABASE_* not set.'); process.exit(1) }
  const { psClient } = clients

  const rows = await selectAll<Row>(psClient, 'place_id,name,city,type,chain_scale,chain_brand,category')

  // Distinct names → representative input + market_count.
  const byName = new Map<string, NameInput & { classified: boolean }>()
  for (const r of rows) {
    const k = key(r.name)
    if (!k) continue
    const e = byName.get(k)
    if (e) { e.market_count = (e.market_count ?? 1) + 1; if (r.chain_scale) e.classified = true }
    else byName.set(k, { name: r.name, city: r.city, type: r.type, market_count: 1, classified: Boolean(r.chain_scale) })
  }

  const targets = [...byName.entries()].filter(([, v]) => all || !v.classified).map(([k, v]) => ({ k, input: v }))
  console.log(`\n🏷  Classify chains: ${byName.size} distinct names, ${targets.length} to classify (${all ? 'all' : 'unclassified only'})`)

  // Classify in chunks, build name→result map.
  const result = new Map<string, ChainResult>()
  for (let i = 0; i < targets.length; i += CHUNK) {
    const chunk = targets.slice(i, i + CHUNK)
    try {
      const res = await classifyChunk(chunk.map((t) => t.input))
      for (const r of res) result.set(key(r.name), r)
      console.log(`   chunk ${i / CHUNK + 1}/${Math.ceil(targets.length / CHUNK)} → ${res.length} classified`)
    } catch (e) {
      console.error(`   ⚠ chunk ${i / CHUNK + 1} failed: ${e instanceof Error ? e.message : String(e)} (skipped, re-run to retry)`)
    }
  }

  // Complete name→label map: labels already in the universe PLUS the names
  // classified this run. A name can be labeled on some rows but null on others
  // — e.g. a chain present in two metros, labeled when the first was ingested.
  // Those null rows must be backfilled from the known label, not just the names
  // (re)classified this run, or new-metro chain locations leak through unlabeled.
  const label = new Map<string, Label>()
  for (const r of rows) {
    if (r.chain_scale) label.set(key(r.name), { chain_scale: r.chain_scale, chain_brand: r.chain_brand, category: r.category })
  }
  for (const r of result.values()) label.set(key(r.name), { chain_scale: r.chain_scale, chain_brand: r.brand ?? null, category: r.category })

  // Write every still-unlabeled row whose name we now know (this run's results
  // OR an existing label for the same name). `name` is NOT NULL, so the upsert
  // must carry it or the candidate-insert NOT-NULL check trips before ON CONFLICT.
  const now = new Date().toISOString()
  const updates = rows
    .filter((r) => !r.chain_scale && label.has(key(r.name)))
    .map((r) => {
      const l = label.get(key(r.name))!
      return { place_id: r.place_id, name: r.name, chain_scale: l.chain_scale, chain_brand: l.chain_brand, category: l.category, updated_at: now }
    })

  for (let i = 0; i < updates.length; i += 500) {
    const chunk = updates.slice(i, i + 500)
    const { error } = await psClient.from('universe').upsert(chunk, { onConflict: 'place_id' })
    if (error) { console.error('❌ upsert:', error.message); process.exit(1) }
  }

  // Report (over rows actually written this run).
  const dist: Record<string, number> = {}
  const cat: Record<string, number> = {}
  for (const u of updates) {
    dist[u.chain_scale] = (dist[u.chain_scale] ?? 0) + 1
    if (u.category) cat[u.category] = (cat[u.category] ?? 0) + 1
  }
  console.log(`\n✅ Wrote ${updates.length} rows (${result.size} names classified via API this run; rest backfilled from existing labels).`)
  console.log(`   chain_scale: ${Object.entries(dist).map(([k, v]) => `${k}:${v}`).join('  ')}`)
  console.log(`   category:    ${Object.entries(cat).map(([k, v]) => `${k}:${v}`).join('  ')}\n`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main()
}
