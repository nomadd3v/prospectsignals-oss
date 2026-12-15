/**
 * Ingest an enriched CSV into prospectsignals.universe (ADR-001).
 *
 * Source is the ENRICHED CSV (output of the pipeline), not curated.json — the
 * enriched CSV holds every row including the ones curate drops, so the universe
 * captures the dropped "junk" too. For each row we reuse the curate helpers so
 * the universe can never disagree with what the tracker import would store:
 *   - toTrackerRecord  → splits flat Outscraper fields from rv_/sos_/abc_ signals
 *   - isCurated        → the kept/dropped decision (HIGH+MID, no contact gate)
 * The flat half of that split is ALSO stored whole in `flat` jsonb (plus
 * first-class latitude/longitude/postal_code/email) so the universe is a complete
 * hub record — consumers never need the CSV (ADR-001 addendum, 2026-09-24).
 *
 * Upserts on `place_id`, so re-running is idempotent (updates in place).
 *
 * Usage:
 *   npm run ingest -- output/grand-strand-enriched.csv
 */

import { readFileSync } from 'fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'csv-parse/sync';
import { isCurated, toTrackerRecord, type Row } from '../curate.js';
import { getClients } from './client.js';

/** Curation gate the universe records as `curation_status` — same default as curate.ts. */
const CURATION_OPTS = { tiers: ['HIGH', 'MID'], requireContact: false };

export interface UniverseRow {
  place_id: string;
  name: string;
  full_address: string | null;
  city: string | null;
  state: string | null;
  phone: string | null;
  site: string | null;
  type: string | null;
  rating: number | null;
  reviews: number | null;
  tier: string | null;
  signals: Record<string, unknown>;
  curation_status: 'kept' | 'dropped';
  enrichment_version: string | null;
  enriched_at: string | null;
  /** Geo + contact, first-class so hub consumers never need the CSV (ADR-001 addendum). */
  latitude: number | null;
  longitude: number | null;
  postal_code: string | null;
  email: string | null;
  /** The full flat (non-signal) record from toTrackerRecord, minus `metadata` (== signals). */
  flat: Record<string, unknown>;
}

function str(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
}

function num(v: unknown): number | null {
  const s = str(v);
  if (s === null) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** A coordinate; an exact 0 is a "not geocoded" placeholder, not a place. */
function geo(v: unknown): number | null {
  const n = num(v);
  return n === 0 ? null : n;
}

/**
 * Map one enriched CSV row to a universe row. Pure — no DB — so the test can
 * verify the shape. `place_id` falls back across Google id fields, then a
 * name+city slug, so a row never loses its primary key.
 */
export function toUniverseRow(row: Row): UniverseRow {
  // toTrackerRecord gives us the flat/signal split for free; metadata == signals.
  const rec = toTrackerRecord(row) as Record<string, unknown>;
  const signals = (rec.metadata ?? {}) as Record<string, unknown>;
  // `flat` is everything toTrackerRecord kept flat — the complete hub record.
  const { metadata: _metadata, ...flat } = rec;

  const placeId =
    str(row.place_id) ??
    str(row.google_id) ??
    str(row.query_place_id) ??
    slug(`${str(row.name) ?? 'unknown'}-${str(row.city) ?? ''}`);

  return {
    place_id: placeId,
    name: str(row.name) ?? '(unnamed)',
    full_address: (str(rec.full_address) ?? str(rec.address)),
    city: str(row.city),
    state: str(row.state),
    phone: str(row.phone),
    site: str(row.site),
    type: str(row.type),
    rating: num(row.rating),
    reviews: num(row.reviews),
    tier: str(row.rv_revenue_tier)?.toUpperCase() ?? null,
    signals,
    curation_status: isCurated(row, CURATION_OPTS) ? 'kept' : 'dropped',
    enrichment_version: str(row.enrichment_version),
    enriched_at: str(row.enriched_at),
    latitude: geo(row.latitude),
    longitude: geo(row.longitude),
    postal_code: str(row.postal_code),
    email: str(row.email_1) ?? str(row.email),
    flat,
  };
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

const BATCH = 500;

async function ingest(inputPath: string): Promise<void> {
  const clients = getClients();
  if (!clients) {
    console.error('✋ SUPABASE_URL / SUPABASE_ANON_KEY not set — cannot ingest. See .env.example.');
    process.exit(1);
  }

  const rows = parse(readFileSync(inputPath, 'utf-8'), {
    columns: true,
    skip_empty_lines: true,
    trim: true,
  }) as Row[];

  // Dedupe on place_id (the PK). Outscraper exports can repeat a place, and
  // Postgres rejects an upsert that hits the same conflict key twice in one
  // statement. Last occurrence wins.
  const byKey = new Map<string, UniverseRow>();
  for (const u of rows.map(toUniverseRow)) byKey.set(u.place_id, u);
  const universe = [...byKey.values()];
  const dupes = rows.length - universe.length;

  const counts = universe.reduce<Record<string, number>>((acc, u) => {
    acc[u.curation_status] = (acc[u.curation_status] ?? 0) + 1;
    return acc;
  }, {});

  console.log(`\n🌐 Ingest: ${rows.length} enriched rows → prospectsignals.universe`);
  console.log(`   ${universe.length} unique place_id${dupes ? ` (${dupes} duplicate row${dupes > 1 ? 's' : ''} collapsed)` : ''}`);
  console.log(`   kept:${counts.kept ?? 0}  dropped:${counts.dropped ?? 0}`);

  const now = new Date().toISOString();
  let written = 0;
  for (let i = 0; i < universe.length; i += BATCH) {
    const chunk = universe.slice(i, i + BATCH).map((u) => ({ ...u, updated_at: now }));
    const { error } = await clients.psClient.from('universe').upsert(chunk, { onConflict: 'place_id' });
    if (error) {
      console.error(`❌ upsert failed at batch ${i / BATCH}:`, error.message);
      process.exit(1);
    }
    written += chunk.length;
  }

  console.log(`✅ Upserted ${written} rows (idempotent on place_id).\n`);
}

// ─── CLI ──────────────────────────────────────────────────────────────────

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const inputPath = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'output/enriched.csv';
  ingest(inputPath);
}
