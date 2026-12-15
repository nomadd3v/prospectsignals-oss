/**
 * Apply a staged chain/category classification (ADR-003) to the universe.
 *
 * Reads a JSON map { "<lower-trim name>": { chain_scale, brand, category } } and
 * writes chain_scale / chain_brand / category onto every universe row sharing
 * that name, via the pinned supabase-js client (same write path as ingest/
 * reconcile). Used when the labels were produced out-of-band (e.g. classified on
 * the Claude subscription) rather than by classify-chains.ts's API call.
 *
 * Usage:  npm run apply-chain-labels -- /tmp/ps-classified.json
 */

import { readFileSync } from 'fs'
import { fileURLToPath } from 'node:url'
import { getClients, type AnyClient } from './client.js'

const PAGE = 1000

function k(name: string | null | undefined): string {
  return (name ?? '').toLowerCase().trim()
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

interface Label { name: string; chain_scale: string; brand: string | null; category: string }

async function main(): Promise<void> {
  const path = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? '/tmp/ps-classified.json'
  const labels = JSON.parse(readFileSync(path, 'utf-8')) as Record<string, Label>
  const clients = getClients()
  if (!clients) { console.error('✋ SUPABASE_* not set.'); process.exit(1) }
  const { psClient } = clients

  const rows = await selectAll<{ place_id: string; name: string }>(psClient, 'place_id,name')
  const now = new Date().toISOString()
  const updates = rows
    .map((r) => ({ r, l: labels[k(r.name)] }))
    .filter((x) => x.l)
    .map(({ r, l }) => ({
      place_id: r.place_id,
      name: r.name, // satisfy NOT NULL on the (untriggered) insert path; unchanged on update
      chain_scale: l!.chain_scale,
      chain_brand: l!.brand ?? null,
      category: l!.category,
      updated_at: now,
    }))

  console.log(`\n🏷  Applying labels: ${Object.keys(labels).length} names → ${updates.length} rows`)
  let done = 0
  for (let i = 0; i < updates.length; i += 500) {
    const chunk = updates.slice(i, i + 500)
    const { error } = await psClient.from('universe').upsert(chunk, { onConflict: 'place_id' })
    if (error) { console.error('❌ upsert:', error.message); process.exit(1) }
    done += chunk.length
  }
  console.log(`✅ Wrote chain_scale/chain_brand/category to ${done} rows.\n`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main()
}
