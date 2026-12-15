/**
 * CSV-backed SOS candidate source.
 *
 * The SC SOS search is reCAPTCHA-gated (see CLAUDE.md), so candidate entities
 * are gathered out-of-band via a browser and dropped into a CSV. This loads
 * that CSV into a lookup keyed by `query`, which the pipeline matches against
 * each restaurant row (by place_id, then by name).
 *
 * Expected columns (one row per candidate entity; multiple rows per query):
 *   query,entity_name,formation_date,entity_type,entity_status,incorporated_state,address,contact_name,contact_role
 *
 * `query` should be the same identifier the pipeline keys on — the restaurant's
 * place_id when known, otherwise its exact name. `formation_date` may be raw
 * MM/DD/YYYY (the matcher parses it). `address` is optional (from the entity
 * profile page) and only used for city disambiguation. `contact_name` /
 * `contact_role` are also optional and come from the profile page (registered
 * agent / officer / organizer — the owner for most independents); the matcher
 * surfaces them only on a HIGH/MEDIUM match. Older CSVs without these two
 * columns still load (the parser tolerates missing columns) and leave them null.
 */

import { readFileSync } from 'fs';
import { parse } from 'csv-parse/sync';

import type { SosCandidate, SosSource } from './tenure.js';

interface RawSosRow {
  query?: string;
  entity_name?: string;
  formation_date?: string;
  entity_type?: string;
  entity_status?: string;
  incorporated_state?: string;
  address?: string;
  contact_name?: string;
  contact_role?: string;
}

/** Load the candidate CSV into a map of normalized query key → candidates. */
export function loadSosCandidates(path: string): Map<string, SosCandidate[]> {
  const content = readFileSync(path, 'utf-8');
  const rows = parse(content, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    relax_quotes: true,
    relax_column_count: true,
  }) as RawSosRow[];

  const byKey = new Map<string, SosCandidate[]>();
  for (const r of rows) {
    const key = normalizeKey(r.query ?? '');
    if (!key || !r.entity_name) continue;
    const candidate: SosCandidate = {
      entity_name: r.entity_name,
      formation_date: r.formation_date?.trim() || null,
      entity_type: r.entity_type?.trim() || null,
      entity_status: r.entity_status?.trim() || null,
      incorporated_state: r.incorporated_state?.trim() || null,
      address: r.address?.trim() || null,
      contact_name: r.contact_name?.trim() || null,
      contact_role: r.contact_role?.trim() || null,
    };
    const list = byKey.get(key);
    if (list) list.push(candidate);
    else byKey.set(key, [candidate]);
  }
  return byKey;
}

/** Normalize a key (place_id or name) for stable matching. */
export function normalizeKey(key: string): string {
  return key.trim().toLowerCase();
}

/** A SosSource backed by a pre-loaded candidate map (lookup by query key). */
export class CsvSosSource implements SosSource {
  constructor(private readonly byKey: Map<string, SosCandidate[]>) {}

  /** Synchronous in spirit, async to satisfy the interface. */
  async search(query: string): Promise<SosCandidate[]> {
    return this.lookup(query);
  }

  lookup(query: string): SosCandidate[] {
    return this.byKey.get(normalizeKey(query)) ?? [];
  }
}
