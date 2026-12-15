/**
 * Hunter.io Domain Search client.
 *
 * Module 4 (email) uses this to find owner/manager email addresses for a
 * restaurant from its OWN website domain — higher precision than Outscraper's
 * scraped emails, which tend to attach a loosely-associated person. Hunter is
 * the contact-email source the operator already pays for.
 *
 * Cost model: Hunter bills per domain-search (monthly plan quota). To control
 * spend the caller (a) only ever passes a restaurant's own registrable domain
 * — never a social/aggregator/ordering host (see modules/email.ts ownDomain),
 * and (b) every successful search is cached to disk
 * (cache/hunter/<domain>.json) so re-runs never re-bill. Delete the cache file
 * (or cache/hunter/) to force a refetch.
 *
 * Gating: the caller checks HUNTER_API_KEY before using this — if absent, don't
 * call fetchDomainSearch (Module 4 is skipped, hn_* columns left blank).
 *
 * API contract (v2 domain-search):
 *   GET https://api.hunter.io/v2/domain-search?domain=<d>&api_key=<key>&limit=10
 *   → 200 { data: { domain, organization, emails: [ ... ] }, meta }
 *   → 4xx { errors: [{ id, code, details }] }
 *   Each email: value, type (personal|generic), confidence (0-100),
 *               first_name, last_name, position, department, seniority.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';

const ENDPOINT = 'https://api.hunter.io/v2/domain-search';
const CACHE_DIR = join('cache', 'hunter');
const DEFAULT_LIMIT = 10; // emails per domain — enough to find an owner without bloating

/** One email record from Hunter's domain-search. */
export interface HunterEmail {
  value: string;
  type: 'personal' | 'generic' | null;
  confidence: number | null; // 0-100
  first_name: string | null;
  last_name: string | null;
  position: string | null;
}

export interface HunterResult {
  domain: string;
  organization: string | null;
  emails: HunterEmail[];
}

export interface FetchDomainOptions {
  apiKey: string;
  limit?: number;
  /** Skip the on-disk cache and force a fresh (billed) search. */
  noCache?: boolean;
}

export interface DomainFetchResult {
  result: HunterResult;
  /** True when served from the on-disk cache (no API call, no billing). */
  cached: boolean;
}

/**
 * Search a single domain. Returns the normalized result (possibly with an empty
 * `emails` array — a domain Hunter knows nothing about). Throws on HTTP / API
 * errors so the caller can fall back per-row.
 */
export async function fetchDomainSearch(
  domain: string,
  opts: FetchDomainOptions,
): Promise<DomainFetchResult> {
  if (!opts.noCache) {
    const cached = readCache(domain);
    if (cached) return { result: cached, cached: true };
  }

  const url = new URL(ENDPOINT);
  url.searchParams.set('domain', domain);
  url.searchParams.set('limit', String(opts.limit ?? DEFAULT_LIMIT));
  url.searchParams.set('api_key', opts.apiKey);

  const res = await fetch(url.toString(), { headers: { Accept: 'application/json' } });
  const body = (await res.json().catch(() => ({}))) as Record<string, any>;

  if (!res.ok || body.errors) {
    const detail = Array.isArray(body.errors)
      ? body.errors.map((e: any) => e.details ?? e.code).join('; ')
      : await safeStatus(res);
    throw new Error(`Hunter HTTP ${res.status}: ${detail}`.slice(0, 300));
  }

  const result = normalize(domain, body.data);
  writeCache(domain, result);
  return { result, cached: false };
}

// ─── Response → HunterResult ──────────────────────────────────────────────────

function normalize(domain: string, data: any): HunterResult {
  const rawEmails = Array.isArray(data?.emails) ? data.emails : [];
  const emails: HunterEmail[] = rawEmails.map((e: any) => ({
    value: String(e?.value ?? ''),
    type: e?.type === 'personal' || e?.type === 'generic' ? e.type : null,
    confidence: typeof e?.confidence === 'number' ? e.confidence : num(e?.confidence),
    first_name: strOrNull(e?.first_name),
    last_name: strOrNull(e?.last_name),
    position: strOrNull(e?.position),
  })).filter((e: HunterEmail) => e.value.includes('@'));

  return {
    domain: String(data?.domain ?? domain),
    organization: strOrNull(data?.organization),
    emails,
  };
}

// ─── Disk cache ─────────────────────────────────────────────────────────────

function cachePath(domain: string): string {
  const safe = domain.replace(/[^A-Za-z0-9_.-]/g, '_');
  return join(CACHE_DIR, `${safe}.json`);
}

function readCache(domain: string): HunterResult | null {
  const path = cachePath(domain);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf-8')) as HunterResult;
  } catch {
    return null; // corrupt cache → refetch
  }
}

function writeCache(domain: string, result: HunterResult): void {
  const path = cachePath(domain);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(result), 'utf-8');
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function strOrNull(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
}

async function safeStatus(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 200);
  } catch {
    return res.statusText;
  }
}
