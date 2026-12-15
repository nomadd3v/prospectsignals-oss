/**
 * Loader for SCDOR ABL county-export CSVs.
 *
 * The MyDORWAY "Active ABL Licenses" lookup is per-county with an "Export Data"
 * action; export the relevant counties (Grand Strand = Horry + Georgetown) and
 * concatenate them into one CSV. Column headers vary, so we map tolerantly.
 *
 * Recognized headers (case-insensitive; first match wins):
 *   license number : license_number | license no | license
 *   business name  : business_name | business name | name | license holder
 *   license type   : license_type | license type | type
 *   open/issue date: issue_date | open_date | open date | issue date
 *   city           : city | location city
 *   address        : address | location address | location | premise address
 *
 * IMPORTANT: the export's "Open Date" is the CURRENT license-term start (SC
 * renews biennially by county — a whole county shares one open date), NOT the
 * original first-licensed date. So abc_years_licensed derived from it measures
 * time-since-renewal, not tenure. See abc.ts / CLAUDE.md.
 */

import { readFileSync } from 'fs';
import { parse } from 'csv-parse/sync';

import type { AbcLicense } from './abc.js';

const HEADER_ALIASES: Record<keyof AbcLicense, string[]> = {
  license_number: ['license_number', 'license no', 'license number', 'license', 'licenseno'],
  business_name: ['business_name', 'business name', 'name', 'license holder', 'businessname'],
  license_type: ['license_type', 'license type', 'type', 'licensetype'],
  issue_date: ['issue_date', 'open_date', 'open date', 'issue date', 'opendate', 'issuedate'],
  city: ['city', 'location city'],
  address: ['address', 'location address', 'location', 'premise address', 'premises address'],
};

/** Load a licence export CSV, tolerating header and date variants. */
export function loadAbcLicenses(path: string): AbcLicense[] {
  const content = readFileSync(path, 'utf-8');
  const records = parse(content, {
    columns: (header: string[]) => header.map((h) => h.trim().toLowerCase()),
    skip_empty_lines: true,
    trim: true,
    relax_quotes: true,
    relax_column_count: true,
  }) as Record<string, string>[];

  return records
    .map((r) => ({
      license_number: pick(r, HEADER_ALIASES.license_number) ?? '',
      business_name: pick(r, HEADER_ALIASES.business_name) ?? '',
      license_type: decodeLicenseType(pick(r, HEADER_ALIASES.license_type)),
      issue_date: pick(r, HEADER_ALIASES.issue_date),
      city: pick(r, HEADER_ALIASES.city),
      address: pick(r, HEADER_ALIASES.address),
    }))
    .filter((l) => l.business_name.length > 0);
}

/**
 * Decode the SCDOR "License Type" column. The export gives raw ABL-prefixed
 * codes (e.g. "ABLPLB"), NOT the readable labels the on-screen lookup shows.
 * The License-Number suffix is NOT a reliable type indicator (e.g. a "-LOP"
 * number carries type code ABLLPW), so this column is authoritative.
 *
 * We map ONLY the codes we can defend from observed data; unknown codes pass
 * through as the de-prefixed code (e.g. "PBW") rather than guess a wrong label.
 * Fill in more mappings here as they're confirmed against the SCDOR source.
 */
const ABL_CODE_LABELS: Record<string, string> = {
  PLB: 'Business Liquor by the Drink',
  PLC: 'Nonprofit (Private Club) Liquor by the Drink',
  PLR: 'Liquor Producer/Importer Representative',
  PRL: 'Retail Liquor Store',
};

function decodeLicenseType(raw: string | null): string | null {
  if (!raw) return null;
  const v = raw.trim();
  // Only the export's ABL-prefixed codes get decoded; an already-readable label
  // (from the on-screen view or another source) passes through unchanged.
  if (!/^ABL[A-Z0-9]+$/i.test(v)) return v;
  const code = v.toUpperCase().replace(/^ABL/, '');
  return ABL_CODE_LABELS[code] ?? code;
}

/** First non-empty value among the recognized header aliases. */
function pick(row: Record<string, string>, aliases: string[]): string | null {
  for (const a of aliases) {
    const v = row[a];
    if (v !== undefined && v.trim() !== '') return v.trim();
  }
  return null;
}
