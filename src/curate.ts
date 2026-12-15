/**
 * Curation + tracker-export step.
 *
 * The architecture is scrape → enrich → CURATE → import only quality leads, so
 * the Prospect Tracker stays a lean book of vetted prospects instead of a dump
 * of every scraped row. This reads an enriched CSV (output of the pipeline),
 * filters it to a curated set, and writes JSON in the shape the field tracker
 * imports (Outscraper field names), with the enrichment signals tucked under a
 * `metadata` object so they can land in the tracker's `metadata` JSONB without
 * a schema change.
 *
 * Usage:
 *   npm run curate -- output/grand-strand-enriched.csv output/curated.json
 *   npm run curate -- <enriched.csv> <out.json> [--tiers HIGH,MID] [--require-contact]
 *
 * Defaults: keep revenue tier HIGH+MID (drop LOW/UNKNOWN); contact not required.
 * Chain filtering is intentionally left to the tracker's blocklist on import.
 */

import { readFileSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'csv-parse/sync';

export type Row = Record<string, string>;

export interface CurateOptions {
  tiers: string[]; // revenue tiers to keep, e.g. ['HIGH','MID']
  requireContact: boolean; // require a phone or email
}

/** A column is an enrichment signal (→ metadata) vs a passthrough Outscraper field. */
function isSignalColumn(key: string): boolean {
  return /^(rv_|sos_|abc_|hn_|civic_)/.test(key) || key === 'enriched_at' || key === 'enrichment_version';
}

const CONTACT_FIELDS = ['phone', 'phone_number', 'email', 'email_1'];

/** Does this enriched row pass the curation gate? */
export function isCurated(row: Row, opts: CurateOptions): boolean {
  const tier = (row.rv_revenue_tier ?? '').trim().toUpperCase();
  if (!opts.tiers.includes(tier)) return false;
  if (opts.requireContact) {
    const hasContact = CONTACT_FIELDS.some((f) => (row[f] ?? '').trim() !== '');
    if (!hasContact) return false;
  }
  return true;
}

/**
 * Split an enriched row into a tracker import record: Outscraper fields stay
 * flat (what processOutscraperRows reads), enrichment signals nest under
 * `metadata`. Numeric-looking values are coerced to numbers; empty → null.
 */
export function toTrackerRecord(row: Row): Record<string, unknown> {
  const flat: Record<string, unknown> = {};
  const metadata: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    (isSignalColumn(k) ? metadata : flat)[k] = coerce(v);
  }
  // Ensure a `full_address` the tracker's importer can read: some Outscraper
  // exports carry `street` (+ city/state/zip) instead of a composed
  // full_address/address. Compose one when absent so records never import with
  // an empty address.
  if (!flat.full_address && !flat.address) {
    const composed = [row.street, row.city, [row.state, row.postal_code].filter(Boolean).join(' ')]
      .map((s) => (s ?? '').trim())
      .filter(Boolean)
      .join(', ');
    if (composed) flat.full_address = composed;
  }
  flat.metadata = metadata;
  return flat;
}

function coerce(v: string): string | number | null {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  if (s === '') return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  return s;
}

// ─── CLI ──────────────────────────────────────────────────────────────────

function main() {
  const args = process.argv.slice(2);
  const positional = args.filter((a) => !a.startsWith('--'));
  const inputPath = positional[0] ?? 'output/enriched.csv';
  const outputPath = positional[1] ?? 'output/curated.json';

  const tiersArg = args.includes('--tiers') ? args[args.indexOf('--tiers') + 1] : 'HIGH,MID';
  const tiers = tiersArg.split(',').map((t) => t.trim().toUpperCase()).filter(Boolean);
  const requireContact = args.includes('--require-contact');

  const rows = parse(readFileSync(inputPath, 'utf-8'), {
    columns: true,
    skip_empty_lines: true,
    trim: true,
  }) as Row[];

  const tierCounts: Record<string, number> = {};
  const curated: Record<string, unknown>[] = [];
  for (const r of rows) {
    const tier = (r.rv_revenue_tier ?? 'UNKNOWN').trim().toUpperCase() || 'UNKNOWN';
    tierCounts[tier] = (tierCounts[tier] ?? 0) + 1;
    if (isCurated(r, { tiers, requireContact })) curated.push(toTrackerRecord(r));
  }

  writeFileSync(outputPath, JSON.stringify(curated, null, 2), 'utf-8');

  console.log(`\n🎯 Curate: ${rows.length} enriched → ${curated.length} kept`);
  console.log(`   keep tiers: ${tiers.join('+')}${requireContact ? ' + has-contact' : ''}`);
  console.log(`   tier breakdown: ${Object.entries(tierCounts).map(([t, n]) => `${t}:${n}`).join('  ')}`);
  console.log(`📤 Wrote tracker-import JSON: ${outputPath}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
