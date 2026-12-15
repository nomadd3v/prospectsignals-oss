/**
 * Caches prospectsignals.universe to disk so the campaign build is offline.
 *
 * The universe is the system-of-record for the prospect corpus (ADR-001/002):
 * 3,519 rows carrying rep work — tracker_data.current_pos, notes with decision
 * makers and hours, work_status — plus the enrichment signals. 35 of the
 * the campaign list are in it, and that is data we already paid for and a rep
 * already verified.
 *
 * Usage: npx tsx src/campaign/universe-pull.ts
 */
import 'dotenv/config'
import { writeFileSync, mkdirSync } from 'fs'
import { createClient } from '@supabase/supabase-js'

const OUT = 'output/campaign/universe.json'

async function main() {
  // The universe is closed to anon since migration 20260926120000 — the CLI
  // must use the service_role key (server-side only, never shipped).
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) { console.error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set — see .env'); process.exit(1) }
  const c = createClient(url, key, { db: { schema: 'prospectsignals' } })
  let all: any[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await c.from('universe').select('*').range(from, from + 999)
    if (error) { console.error('pull failed:', error.message); process.exit(1) }
    all = all.concat(data ?? [])
    if (!data?.length || data.length < 1000) break
  }
  mkdirSync('output/campaign', { recursive: true })
  writeFileSync(OUT, JSON.stringify({ pulled_at: new Date().toISOString(), count: all.length, rows: all }))
  console.log(`${all.length} universe rows → ${OUT}`)
}
main()
