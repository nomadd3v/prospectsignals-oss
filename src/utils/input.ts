/**
 * Multi-format input reader for Outscraper exports.
 *
 * Outscraper can export CSV, XLSX, or JSON (and Parquet). This dispatches on
 * file extension so the pipeline accepts whichever you have — no manual
 * conversion. All formats normalize to OutscraperRow[] (loose objects keyed by
 * the export's column/field names).
 *
 *   .csv        → csv-parse (utils/csv.ts)
 *   .xlsx/.xls  → exceljs (first worksheet; row 1 = headers)
 *   .json       → Outscraper JSON (array of records, or {data:[...]}, possibly
 *                 nested one level per query)
 *   .parquet    → not supported (clear error; export CSV/XLSX/JSON instead)
 */

import { readFileSync } from 'fs';
import ExcelJS from 'exceljs';

import { readOutscraperCsv } from './csv.js';
import type { OutscraperRow } from '../types/index.js';

/** Read CSV, XLSX or JSON by extension into Outscraper rows. */
export async function readInputFile(path: string): Promise<OutscraperRow[]> {
  const ext = path.toLowerCase().split('.').pop() ?? '';
  switch (ext) {
    case 'csv':
      return readOutscraperCsv(path);
    case 'xlsx':
    case 'xls':
      return readXlsx(path);
    case 'json':
      return readJson(path);
    case 'parquet':
      throw new Error(
        'Parquet input is not supported yet — re-export as CSV, XLSX, or JSON from Outscraper (or ask to add a parquet reader).',
      );
    default:
      throw new Error(`Unsupported input format ".${ext}" for ${path} (expected csv, xlsx, or json).`);
  }
}

// ─── XLSX ────────────────────────────────────────────────────────────────────

async function readXlsx(path: string): Promise<OutscraperRow[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(path);
  const ws = wb.worksheets[0];
  if (!ws) return [];

  // exceljs row.values is 1-indexed (index 0 is empty).
  const headerRow = ws.getRow(1).values as unknown[];
  const headers = headerRow.slice(1).map((h) => String(h ?? '').trim());

  const rows: OutscraperRow[] = [];
  ws.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const values = row.values as unknown[];
    const obj: Record<string, string | number | null | undefined> = {};
    let any = false;
    headers.forEach((h, i) => {
      if (!h) return;
      const v = cellToValue(values[i + 1]);
      obj[h] = v;
      if (v !== undefined && v !== null && v !== '') any = true;
    });
    if (any) rows.push(obj as OutscraperRow);
  });
  return rows;
}

/** Coerce an exceljs cell value to a plain string/number. */
function cellToValue(v: unknown): string | number | null | undefined {
  if (v === null || v === undefined) return undefined;
  if (typeof v === 'number' || typeof v === 'string') return v;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (typeof o.text === 'string') return o.text; // hyperlink
    if (typeof o.result === 'number' || typeof o.result === 'string') return o.result; // formula
    if (Array.isArray(o.richText)) return o.richText.map((r) => (r as { text?: string }).text ?? '').join('');
    if (typeof o.hyperlink === 'string') return o.hyperlink;
  }
  return String(v);
}

// ─── JSON ────────────────────────────────────────────────────────────────────

function readJson(path: string): OutscraperRow[] {
  let data: unknown = JSON.parse(readFileSync(path, 'utf-8'));

  // Unwrap an Outscraper {data: [...]} envelope.
  if (data && !Array.isArray(data) && typeof data === 'object' && Array.isArray((data as { data?: unknown }).data)) {
    data = (data as { data: unknown }).data;
  }

  // Flatten the top container (records may be nested one level per query),
  // collecting record objects. We don't descend into a record's own fields.
  const records: OutscraperRow[] = [];
  const stack: unknown[] = Array.isArray(data) ? [...data] : [data];
  while (stack.length) {
    const item = stack.shift();
    if (Array.isArray(item)) stack.unshift(...item);
    else if (item && typeof item === 'object') records.push(item as OutscraperRow);
  }
  return records;
}
