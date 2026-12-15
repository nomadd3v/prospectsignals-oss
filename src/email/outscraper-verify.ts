/**
 * Outscraper Emails Validator — the paid verifier (billed $0.003/email, first
 * 100/mo free; receipt OS70A2F6B3-0005 shows 557 run in Apr 2026).
 *
 * Reads output/emails-on-file.json, submits in async batches of 100 to
 * GET /email-validator, polls /requests/<id>, caches each result under
 * cache/email-outscraper/<email>.json (re-runs never re-bill) and writes
 * output/emails-outscraper.csv. Merge with the local SMTP results via
 * `npm run verify-emails-merge` (see merge.ts).
 */
import 'dotenv/config';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { stringify } from 'csv-stringify/sync';

const API = 'https://api.app.outscraper.com';
const CACHE = join('cache', 'email-outscraper');
const BATCH = 100;

interface OsResult { query: string; status: string; status_details: string | null; checked_at: string }

const key = process.env.OUTSCRAPER_API_KEY;
if (!key) { console.error('OUTSCRAPER_API_KEY unset'); process.exit(2); }
const headers = { 'X-API-KEY': key, Accept: 'application/json' };
const arg = (k: string, d: string) => { const i = process.argv.indexOf(k); return i > -1 ? process.argv[i + 1] : d; };
const input = arg('--input', 'output/emails-on-file.json');
const out = arg('--out', 'output/emails-outscraper.csv');

const cp = (e: string) => join(CACHE, e.replace(/[^a-z0-9@._+-]/gi, '_') + '.json');
const rows: { email: string; sources: string; refs: string }[] = JSON.parse(readFileSync(input, 'utf-8'));
const emails = [...new Set(rows.map((r) => r.email.trim().toLowerCase()))];
const results = new Map<string, OsResult>();
const todo: string[] = [];
for (const e of emails) {
  if (existsSync(cp(e))) { try { results.set(e, JSON.parse(readFileSync(cp(e), 'utf-8'))); continue; } catch { /* refetch */ } }
  todo.push(e);
}
console.log(`emails ${emails.length}, cached ${results.size}, to submit ${todo.length} (~$${(todo.length * 0.003).toFixed(2)})`);
mkdirSync(CACHE, { recursive: true });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function submit(batch: string[]): Promise<string> {
  const url = new URL(`${API}/email-validator`);
  for (const e of batch) url.searchParams.append('query', e);
  url.searchParams.set('async', 'true');
  const res = await fetch(url, { headers });
  const body: any = await res.json();
  if (!res.ok || !body.id) throw new Error(`submit ${res.status}: ${JSON.stringify(body).slice(0, 200)}`);
  return body.id;
}
async function poll(id: string): Promise<any[]> {
  for (let i = 0; i < 120; i++) {
    const res = await fetch(`${API}/requests/${id}`, { headers });
    const body: any = await res.json();
    if (body.status === 'Success') return body.data ?? [];
    if (body.status === 'Error' || body.status === 'Failed') throw new Error(`request ${id} ${body.status}`);
    await sleep(5000);
  }
  throw new Error(`request ${id} timed out`);
}

const ids: { id: string; batch: string[] }[] = [];
for (let i = 0; i < todo.length; i += BATCH) { const b = todo.slice(i, i + BATCH); ids.push({ id: await submit(b), batch: b }); }
console.log(`submitted ${ids.length} batches`);
for (const { id, batch } of ids) {
  const data = await poll(id);
  const now = new Date().toISOString();
  for (const d of data) {
    const e = String(d.query ?? '').toLowerCase(); if (!e) continue;
    const r: OsResult = { query: e, status: String(d.status ?? ''), status_details: d.status_details ?? null, checked_at: now };
    results.set(e, r); writeFileSync(cp(e), JSON.stringify(r));
  }
  for (const e of batch) if (!results.has(e)) results.set(e, { query: e, status: 'MISSING', status_details: null, checked_at: now });
  process.stderr.write(`  batch ${id} done (${data.length})\n`);
}

const meta = new Map(rows.map((r) => [r.email.toLowerCase(), r]));
const outRows = emails.map((e) => { const r = results.get(e)!; return { email: e, os_status: r.status, os_details: r.status_details, sources: meta.get(e)?.sources ?? '', refs: meta.get(e)?.refs ?? '' }; });
writeFileSync(out, stringify(outRows, { header: true }));
const tally: Record<string, number> = {};
for (const r of outRows) { const k = `${r.os_status} / ${r.os_details}`; tally[k] = (tally[k] ?? 0) + 1; }
console.log(`wrote ${out}`); console.table(tally);
