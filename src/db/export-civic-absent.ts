/**
 * Export civic businesses (chamber members + MB city licensees) that are NOT in
 * the universe yet — the net-new prospects the scrapers haven't seen.
 *
 * Matches each civic business against prospectsignals.universe on phone (exact
 * 10-digit) then name+city (Dice ≥ 0.6, same city). Unmatched rows are written
 * sorted by civic score, with vertical + source, ready to seed an Outscraper
 * query list or a tracker import.
 *
 * Usage:
 *   npm run export-civic-absent -- [output/civic-absent.csv] [--min-score N] [--vertical restaurant,retail]
 *   npm run export-civic-absent -- --from-outputs   # offline: match against output/*-enriched.csv instead of the DB
 */
import 'dotenv/config';
import { readdirSync, readFileSync, writeFileSync } from 'fs';
import { parse } from 'csv-parse/sync';
import { stringify } from 'csv-stringify/sync';
import { getClients } from './client.js';
import { loadCivicSources, phoneDigits, type CivicBusiness } from '../modules/civicSource.js';
import { nameTokens, nameMatchScore } from '../utils/nameMatch.js';

interface Known { name: string; city: string | null; phone: string | null; tokens: string[] }

async function loadKnownFromDb(): Promise<Known[]> {
  const c = getClients();
  if (!c) { console.error('✋ SUPABASE_URL / SUPABASE_ANON_KEY not set — use --from-outputs for offline mode.'); process.exit(1); }
  const out: Known[] = []; const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await c.psClient.from('universe').select('name, city, phone').range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    for (const r of data ?? []) out.push({ name: r.name, city: r.city, phone: phoneDigits(r.phone), tokens: nameTokens(r.name ?? '') });
    if (!data || data.length < PAGE) break;
  }
  return out;
}

function loadKnownFromOutputs(): Known[] {
  const out: Known[] = [];
  for (const f of readdirSync('output').filter((f) => f.endsWith('-enriched.csv'))) {
    const rows = parse(readFileSync(`output/${f}`, 'utf-8'), { columns: true, skip_empty_lines: true, relax_quotes: true, relax_column_count: true }) as Record<string, string>[];
    for (const r of rows) out.push({ name: r.name, city: r.city ?? null, phone: phoneDigits(r.phone), tokens: nameTokens(r.name ?? '') });
  }
  return out;
}

const norm = (s: string | null | undefined) => String(s ?? '').toLowerCase().replace(/[^a-z ]/g, '').trim();

function isKnown(b: CivicBusiness, known: Known[], byPhone: Map<string, true>): boolean {
  if (b.phone_digits && byPhone.has(b.phone_digits)) return true;
  const t = nameTokens(b.name); if (!t.length) return false;
  const bc = norm(b.city);
  for (const k of known) {
    const s = nameMatchScore(t, k.tokens); if (s < 0.6) continue;
    const kc = norm(k.city);
    if (bc && kc) { if (bc === kc || bc.includes(kc) || kc.includes(bc)) return true; }
    else if (s >= 0.9) return true;
  }
  return false;
}

async function main() {
  const args = process.argv.slice(2);
  const offline = args.includes('--from-outputs');
  const msIdx = args.indexOf('--min-score'); const minScore = msIdx !== -1 ? Number(args[msIdx + 1]) : -Infinity;
  const vIdx = args.indexOf('--vertical'); const verts = vIdx !== -1 ? new Set(args[vIdx + 1].split(',')) : null;
  const skip = new Set([msIdx, vIdx].filter((i) => i !== -1).map((i) => i + 1));
  const outPath = args.filter((a, i) => !a.startsWith('--') && !skip.has(i))[0] ?? 'output/civic-absent.csv';

  const civic = loadCivicSources();
  if (!civic) { console.error('✋ no civic sources under input/civic'); process.exit(1); }
  const known = offline ? loadKnownFromOutputs() : await loadKnownFromDb();
  const byPhone = new Map<string, true>(); for (const k of known) if (k.phone) byPhone.set(k.phone, true);
  console.log(`civic ${civic.businesses.length} · known ${known.length} (${offline ? 'output/*-enriched.csv' : 'universe DB'})`);

  const absent = civic.businesses
    .filter((b) => (b.score ?? -Infinity) >= minScore && (!verts || (b.vertical && verts.has(b.vertical))))
    .filter((b) => !isKnown(b, known, byPhone))
    .sort((a, b) => (b.score ?? -99) - (a.score ?? -99) || a.name.localeCompare(b.name));
  const total = civic.businesses.filter((b) => (b.score ?? -Infinity) >= minScore && (!verts || (b.vertical && verts.has(b.vertical)))).length;
  console.log(`absent ${absent.length} / ${total} (${Math.round(100 * absent.length / Math.max(1, total))}% not yet in ${offline ? 'outputs' : 'universe'})`);
  const byV: Record<string, number> = {}; for (const b of absent) byV[b.vertical ?? '?'] = (byV[b.vertical ?? '?'] ?? 0) + 1;
  console.log(byV);

  const csv = stringify(absent.map((b) => ({
    score: b.score, vertical: b.vertical, source: b.source, name: b.name, city: b.city, phone: b.phone_digits ? `(${b.phone_digits.slice(0,3)}) ${b.phone_digits.slice(3,6)}-${b.phone_digits.slice(6)}` : '', email: b.email,
    chambers: b.chambers.join('; '), member_since: b.member_since, categories: b.categories, license_month: b.license_month, license_desc: b.license_desc,
  })), { header: true });
  writeFileSync(outPath, csv, 'utf-8');
  console.log(`📤 ${outPath}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
