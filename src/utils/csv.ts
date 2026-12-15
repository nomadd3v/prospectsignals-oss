/**
 * CSV input/output utilities.
 *
 * Outscraper CSVs vary in column order and presence depending on the
 * query, so we parse loosely (all columns kept as strings, optional fields).
 * On output, we preserve every input column and append our signal columns.
 */

import { parse } from 'csv-parse/sync';
import { stringify } from 'csv-stringify/sync';
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { dirname } from 'path';

import type { OutscraperRow, EnrichedRow } from '../types/index.js';

/** Read an Outscraper CSV into rows. */
export function readOutscraperCsv(path: string): OutscraperRow[] {
  const content = readFileSync(path, 'utf-8');
  const records = parse(content, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    relax_quotes: true,
    relax_column_count: true, // Outscraper sometimes has ragged rows
  }) as Record<string, string>[];

  return records as unknown as OutscraperRow[];
}

/** Write enriched rows (original columns first, then signals), creating the directory. */
export function writeEnrichedCsv(
  path: string,
  rows: EnrichedRow[],
  inputColumns: string[],
): void {
  if (rows.length === 0) {
    writeFileSync(path, '', 'utf-8');
    return;
  }

  // Column order: all original Outscraper columns first, then our signal
  // columns in a stable grouped order. This makes the output readable in
  // Excel and predictable for Prospect Tracker ingestion.
  const signalColumns = [
    // Review velocity
    'rv_revenue_tier',
    'rv_est_monthly_revenue',
    'rv_total_reviews',
    'rv_avg_rating',
    'rv_reviews_last_90d',
    'rv_reviews_prior_90d',
    'rv_reviews_per_month_recent',
    'rv_reviews_per_month_lifetime',
    'rv_velocity_acceleration',
    'rv_first_review_date',
    'rv_last_review_date',
    'rv_data_source',
    // Tenure (future modules — keep columns reserved)
    'sos_state',
    'sos_entity_name',
    'sos_formation_date',
    'sos_tenure_years',
    'sos_match_confidence',
    'sos_entity_status',
    'sos_contact_name',
    'sos_contact_role',
    // ABC (future)
    'abc_license_number',
    'abc_issue_date',
    'abc_license_type',
    'abc_years_licensed',
    // Email / decision-maker contact (Module 4, Hunter)
    'hn_email',
    'hn_email_type',
    'hn_email_confidence',
    'hn_contact_name',
    'hn_contact_position',
    'hn_emails_found',
    'hn_data_source',
    // Civic (Module 5: chambers + city licenses)
    'civic_match',
    'civic_chambers',
    'civic_chamber_since',
    'civic_chamber_email',
    'civic_chamber_categories',
    'civic_license_month',
    'civic_license_desc',
    'civic_vertical',
    'civic_score',
    // Meta
    'enriched_at',
    'enrichment_version',
  ];

  const allColumns = [
    ...inputColumns,
    ...signalColumns.filter((c) => !inputColumns.includes(c)),
  ];

  const csv = stringify(rows, {
    header: true,
    columns: allColumns,
    cast: {
      boolean: (v) => (v ? 'true' : 'false'),
    },
  });

  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, csv, 'utf-8');
}

/**
 * Detect the input column set from the first row (for output ordering).
 */
export function detectColumns(rows: OutscraperRow[]): string[] {
  if (rows.length === 0) return [];
  return Object.keys(rows[0]);
}
