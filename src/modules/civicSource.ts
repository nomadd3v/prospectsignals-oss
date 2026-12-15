/**
 * Loader for the civic pulls (Module 5).
 *
 * Two in-repo CSVs, both produced by the your own pulls under input/civic:
 *   - chamber master   input/civic/chamber/all-chambers-<date>.csv
 *       one row per business across the 10 serving-area chambers, deduped,
 *       with `chamber` ("; "-joined slugs), `member_since`, `email`,
 *       `categories`, `decision_level`, `vertical`, `score`. Rows whose
 *       `chamber` is `city-licenses` are the city-license feed already merged
 *       in — they are re-tagged as source 'license' here.
 *   - ranked licenses  input/civic/city-licenses/new-licenses-ranked-<date>.csv
 *       (optional) one row per City of Myrtle Beach new-license filing with
 *       `source` (YYYY-MM), `description`, `vertical`, `score`.
 *
 * Paths come from CIVIC_CHAMBER_CSV / CIVIC_LICENSES_CSV, defaulting to the
 * newest matching file in the repo so the module is on by default when the
 * pulls are present. Set CIVIC_DISABLE=1 to switch it off.
 */

import { existsSync, readdirSync, readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'node:url';
import { parse } from 'csv-parse/sync';

export interface CivicBusiness {
  source: 'chamber' | 'license';
  name: string;
  phone_digits: string | null;   // 10-digit, for exact matching
  city: string | null;
  email: string | null;
  chambers: string[];            // chamber slugs (empty for license rows)
  member_since: string | null;   // YYYY
  categories: string | null;
  license_month: string | null;  // YYYY-MM
  license_desc: string | null;
  vertical: string | null;
  score: number | null;
}

const SOURCES = join(process.cwd(), 'input', 'civic');

/** Newest file in `dir` whose name starts with `prefix` (date-suffixed files sort naturally). */
export function newestFile(dir: string, prefix: string): string | null {
  if (!existsSync(dir)) return null;
  // prefix + date: `all-chambers-2026-08-25.csv`, never the `-independents-` variant
  const hits = readdirSync(dir).filter((f) => new RegExp(`^${prefix}\\d{4}-\\d{2}-\\d{2}\\.csv$`).test(f)).sort();
  return hits.length ? join(dir, hits[hits.length - 1]) : null;
}

/** Newest chamber CSV under input/civic, or null. */
export function defaultChamberCsv(): string | null {
  return newestFile(join(SOURCES, 'chamber'), 'all-chambers-');
}
/** Newest ranked licences CSV under input/civic, or null. */
export function defaultLicensesCsv(): string | null {
  return newestFile(join(SOURCES, 'city-licenses'), 'new-licenses-ranked-');
}

/** 10-digit US phone from free text, or null. */
export function phoneDigits(v: unknown): string | null {
  let d = String(v ?? '').replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('1')) d = d.slice(1);
  return d.length === 10 ? d : null;
}

function readCsv(path: string): Record<string, string>[] {
  return parse(readFileSync(path, 'utf-8'), {
    columns: true, skip_empty_lines: true, trim: true, relax_quotes: true, relax_column_count: true,
  }) as Record<string, string>[];
}

const nz = (s: string | undefined) => (s && s.trim() ? s.trim() : null);

/** Load the merged chamber directory CSV. */
export function loadChamberMaster(path: string): CivicBusiness[] {
  return readCsv(path).map((r): CivicBusiness => {
    const isLicense = (r.chamber ?? '').startsWith('city-licenses');
    const chambers = (r.chamber ?? '').split(';').map((c) => c.trim()).filter((c) => c && c !== 'city-licenses');
    // license rows carry "Licensed YYYY-MM · <desc> · licensee …" in description
    const m = isLicense ? /Licensed (\d{4}-\d{2}) · ([^·]+)/.exec(r.description ?? '') : null;
    return {
      source: isLicense ? 'license' as const : 'chamber' as const,
      name: r.name,
      phone_digits: phoneDigits(r.phone),
      city: nz(r.city),
      email: nz(r.email),
      chambers,
      member_since: isLicense ? null : nz(r.member_since),
      categories: isLicense ? null : nz(r.categories),
      license_month: m ? m[1] : null,
      license_desc: m ? m[2].trim() : null,
      vertical: nz(r.vertical),
      score: r.score !== undefined && r.score !== '' ? Number(r.score) : null,
    };
  }).filter((b) => b.name);
}

/** Load the ranked new-licence CSV. */
export function loadRankedLicenses(path: string): CivicBusiness[] {
  return readCsv(path).map((r) => ({
    source: 'license' as const,
    name: r.name,
    phone_digits: null,
    city: /MYRTLE BEACH/i.test(r.address ?? '') ? 'Myrtle Beach' : (r.in_city === '1' ? 'Myrtle Beach' : null),
    email: null,
    chambers: [],
    member_since: null,
    categories: null,
    license_month: nz(r.source),
    license_desc: nz(r.description),
    vertical: nz(r.vertical),
    score: r.score !== undefined && r.score !== '' ? Number(r.score) : null,
  })).filter((b) => b.name && b.vertical !== 'rental');
}

/** Load whatever civic sources are configured/present. Returns null when disabled or nothing found. */
export function loadCivicSources(): { businesses: CivicBusiness[]; chamberPath: string | null; licensePath: string | null } | null {
  if (process.env.CIVIC_DISABLE === '1') return null;
  const chamberPath = process.env.CIVIC_CHAMBER_CSV || defaultChamberCsv();
  const licensePath = process.env.CIVIC_LICENSES_CSV || defaultLicensesCsv();
  if (!chamberPath && !licensePath) return null;
  const businesses: CivicBusiness[] = [];
  if (chamberPath && existsSync(chamberPath)) businesses.push(...loadChamberMaster(chamberPath));
  // The chamber master already contains the last-24-month license rows; only add
  // the ranked file when the master is absent, to avoid double-counting.
  if (licensePath && existsSync(licensePath) && !(chamberPath && existsSync(chamberPath))) businesses.push(...loadRankedLicenses(licensePath));
  return businesses.length ? { businesses, chamberPath, licensePath } : null;
}
