/**
 * Reconcile the universe against the tracker (ADR-001).
 *
 * Reads the tracker's db_records table (id, name) via the read-only trackerRead client
 * and stamps each prospectsignals.universe row with whether it already landed in
 * the tracker:
 *   - match by place_id == db_records.id      (the natural key)
 *   - fallback: normalized exact name match    (the tracker dedupes by name)
 * Sets `tracker_status` ('imported' | 'absent') and `tracker_id`. Writes only to
 * the universe; the tracker is never mutated.
 *
 * Usage:
 *   npm run reconcile
 */

import { fileURLToPath } from 'node:url';
import { getClients, type AnyClient } from './client.js';

const BATCH = 500;
const PAGE = 1000;

function norm(name: string | null | undefined): string {
  return (name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * Name-fallback key = normalized name + city. City is REQUIRED so chain names
 * ("Waffle House", "Domino's Pizza" in both Pawleys Island and Loris) don't
 * cross-match — a false name match would mark a truly-absent prospect as
 * imported and hide it from the "needs importing" set.
 */
function nameCityKey(name: string | null | undefined, city: string | null | undefined): string {
  return `${norm(name)}|${norm(city)}`;
}

/** Page through an entire table (Supabase caps a single select at 1000 rows). */
async function selectAll<T>(client: AnyClient, table: string, columns: string): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await client.from(table).select(columns).range(from, from + PAGE - 1);
    if (error) {
      console.error(`❌ select ${table} failed:`, error.message);
      process.exit(1);
    }
    const batch = (data ?? []) as T[];
    out.push(...batch);
    if (batch.length < PAGE) break;
  }
  return out;
}

interface UniRef { place_id: string; name: string; city: string | null }
interface TrackerRef { id: string; business_name: string; city: string | null }

async function reconcile(): Promise<void> {
  const clients = getClients();
  if (!clients) {
    console.error('✋ SUPABASE_URL / SUPABASE_ANON_KEY not set — cannot reconcile. See .env.example.');
    process.exit(1);
  }
  const { psClient, trackerRead } = clients;

  const universe = await selectAll<UniRef>(psClient, 'universe', 'place_id,name,city');
  const tracker = await selectAll<TrackerRef>(trackerRead, 'db_records', 'id,business_name,city');

  const idSet = new Set(tracker.map((t) => t.id));
  const nameMap = new Map<string, string>();
  for (const t of tracker) {
    const k = nameCityKey(t.business_name, t.city);
    if (k !== '|' && !nameMap.has(k)) nameMap.set(k, t.id);
  }

  // Ambiguity guard (2026-09-30 dedupe lesson): when several universe rows share
  // one name+city key (chains — 3 Wendy's in Florence), a single UUID db_record
  // cannot be attributed to any of them by name. Name-match only unique keys.
  const universeKeyCount = new Map<string, number>();
  for (const u of universe) {
    const k = nameCityKey(u.name, u.city);
    universeKeyCount.set(k, (universeKeyCount.get(k) ?? 0) + 1);
  }

  const now = new Date().toISOString();
  const updates = universe.map((u) => {
    const k = nameCityKey(u.name, u.city);
    const tid = idSet.has(u.place_id)
      ? u.place_id
      : (universeKeyCount.get(k) ?? 0) === 1 ? nameMap.get(k) ?? null : null;
    // name is re-sent to satisfy the NOT NULL column on the (unused) insert path;
    // these rows already exist, so upsert takes the on-conflict UPDATE branch and
    // only the provided columns change — signals/tier/curation_status are untouched.
    return {
      place_id: u.place_id,
      name: u.name,
      tracker_status: tid ? 'imported' : 'absent',
      tracker_id: tid,
      updated_at: now,
    };
  });

  const imported = updates.filter((u) => u.tracker_status === 'imported').length;
  console.log(`\n🔗 Reconcile: ${universe.length} universe rows vs ${tracker.length} tracker records`);
  console.log(`   imported:${imported}  absent:${updates.length - imported}`);

  for (let i = 0; i < updates.length; i += BATCH) {
    const chunk = updates.slice(i, i + BATCH);
    const { error } = await psClient.from('universe').upsert(chunk, { onConflict: 'place_id' });
    if (error) {
      console.error(`❌ stamp failed at batch ${i / BATCH}:`, error.message);
      process.exit(1);
    }
  }
  console.log(`✅ Stamped tracker_status on ${updates.length} universe rows.\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  reconcile();
}
