/**
 * Outscraper Google Maps Reviews API client.
 *
 * Fetches per-review data (timestamps + ratings) so Module 2 can compute the
 * real review-velocity signal instead of the lifetime-aggregate fallback.
 *
 * Cost model: Outscraper bills per review record returned ($3/1k, first 500/mo
 * free). To minimize spend we fetch only a recent window (`cutoff`, ~200 days)
 * rather than full history — that covers the recent + prior 90d velocity
 * windows the tier depends on, while the lifetime total/rating are reused from
 * the Outscraper places row (already paid for). A busy place returns ~tens of
 * recent reviews instead of thousands.
 *
 * Caching: every successful fetch is cached to disk
 * (cache/reviews/<place_id>.json) so re-running the pipeline — e.g. during
 * threshold calibration — never re-bills. Delete the cache file (or the whole
 * cache/ dir) to force a refetch. NOTE: cached reviews are point-in-time; the
 * recent-window counts drift stale as days pass, so clear cache/ for a fresh
 * velocity read after significant time. If you change WINDOW_DAYS, clear the
 * cache too (the key doesn't encode the window).
 *
 * Gating: the caller is responsible for checking OUTSCRAPER_API_KEY before
 * using this module. If the key is absent, don't call fetchReviews — fall back
 * to the lifetime path in reviews.ts.
 *
 * API contract (reviews-v3):
 *   GET https://api.app.outscraper.com/maps/reviews-v3
 *     ?query=<place_id|name>&reviewsLimit=<n>&sort=newest
 *   header: X-API-KEY: <key>
 *   → 200 { status: "Success", data: [...] }                  (inline)
 *   → 202 { id, status: "Pending", results_location }         (async; poll)
 *   Each entry in `reviews_data`: review_id, review_rating,
 *   review_timestamp (unix seconds), review_text, author_title.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';

import type { Review } from '../types/index.js';

const API_BASE = 'https://api.app.outscraper.com';
const REVIEWS_ENDPOINT = `${API_BASE}/maps/reviews-v3`;
const CACHE_DIR = join('cache', 'reviews');

const POLL_INTERVAL_MS = 3000;
const POLL_TIMEOUT_MS = 180_000;

/**
 * How far back to fetch reviews. Must comfortably exceed the scorer's prior
 * window (90-180 days ago) so acceleration is computed on full data — 200 gives
 * a ~20-day buffer. Lifetime totals come from the row, not from this window.
 */
const WINDOW_DAYS = 200;
const SECONDS_PER_DAY = 24 * 60 * 60;

/** Logged once per process so a field-name surprise is visible on first run. */
let loggedRawSample = false;

export interface FetchReviewsOptions {
  apiKey: string;
  /**
   * Backstop cap on reviews per place, newest-first. The `cutoff` window
   * normally limits the count well below this; it only binds on places with a
   * huge recent burst. Default 500.
   */
  reviewsLimit?: number;
  /** Skip the on-disk cache and force a fresh (billed) fetch. */
  noCache?: boolean;
}

export interface FetchResult {
  reviews: Review[];
  /** True when served from the on-disk cache (no API call, no billing). */
  cached: boolean;
}

/**
 * Fetch reviews for a single place. `query` should be a Google place_id when
 * available (most precise); a name+address string also works but is fuzzier.
 *
 * `cacheKey` is used for the on-disk cache filename — pass the place_id so the
 * cache is stable even if the query string changes.
 *
 * Returns reviews sorted as the API returned them (newest-first). Throws on
 * HTTP / parse / timeout errors so the caller can decide per-row fallback.
 */
export async function fetchReviews(
  query: string,
  cacheKey: string,
  opts: FetchReviewsOptions,
): Promise<FetchResult> {
  const reviewsLimit = opts.reviewsLimit ?? 500;

  if (!opts.noCache) {
    const cached = readCache(cacheKey);
    if (cached) return { reviews: cached, cached: true };
  }

  // Only fetch reviews newer than the cutoff — this is the cost lever.
  const cutoff = Math.floor(Date.now() / 1000) - WINDOW_DAYS * SECONDS_PER_DAY;

  const url = new URL(REVIEWS_ENDPOINT);
  url.searchParams.set('query', query);
  url.searchParams.set('reviewsLimit', String(reviewsLimit));
  url.searchParams.set('sort', 'newest');
  url.searchParams.set('cutoff', String(cutoff));
  url.searchParams.set('async', 'false');

  const payload = await requestWithPolling(url.toString(), opts.apiKey);
  const reviews = extractReviews(payload);

  writeCache(cacheKey, reviews);
  return { reviews, cached: false };
}

// ─── HTTP + async polling ───────────────────────────────────────────────────

async function requestWithPolling(url: string, apiKey: string): Promise<unknown> {
  const headers = { 'X-API-KEY': apiKey, Accept: 'application/json' };

  const res = await fetch(url, { headers });
  if (!res.ok && res.status !== 202) {
    throw new Error(`Outscraper HTTP ${res.status}: ${await safeText(res)}`);
  }

  let body = (await res.json()) as Record<string, unknown>;

  // Inline success.
  if (body.status === 'Success' && body.data) return body;

  // Async: poll results_location until Success or timeout.
  const resultsUrl =
    (body.results_location as string | undefined) ??
    (body.id ? `${API_BASE}/requests/${body.id}` : undefined);
  if (!resultsUrl) {
    throw new Error(
      `Outscraper returned no data and no results_location: ${JSON.stringify(body).slice(0, 300)}`,
    );
  }

  const deadline = elapsed(POLL_TIMEOUT_MS);
  while (!deadline()) {
    await sleep(POLL_INTERVAL_MS);
    const pollRes = await fetch(resultsUrl, { headers });
    if (!pollRes.ok) {
      throw new Error(`Outscraper poll HTTP ${pollRes.status}: ${await safeText(pollRes)}`);
    }
    body = (await pollRes.json()) as Record<string, unknown>;
    const status = String(body.status ?? '');
    if (status === 'Success' && body.data) return body;
    if (status === 'Error' || status === 'Failed') {
      throw new Error(`Outscraper task ${status}: ${JSON.stringify(body).slice(0, 300)}`);
    }
    // else Pending/Running — keep polling.
  }
  throw new Error(`Outscraper poll timed out after ${POLL_TIMEOUT_MS / 1000}s`);
}

// ─── Response → Review[] ──────────────────────────────────────────────────────

/**
 * Pull reviews_data out of the response, tolerating the two nesting shapes
 * reviews-v3 uses (`data: [place]` and `data: [[place]]`), and map each raw
 * review to our normalized Review. Defensive on field names — logs the first
 * raw review's keys once so a contract drift is visible immediately.
 */
export function extractReviews(payload: unknown): Review[] {
  const place = findPlaceWithReviews(payload);
  if (!place) return [];

  const raw = (place.reviews_data as Record<string, unknown>[]) ?? [];

  if (!loggedRawSample && raw.length > 0) {
    loggedRawSample = true;
    console.log(
      `   ↳ Outscraper review fields: ${Object.keys(raw[0]).join(', ')}`,
    );
  }

  const reviews: Review[] = [];
  for (const r of raw) {
    const timestamp = num(r.review_timestamp ?? r.timestamp);
    const rating = num(r.review_rating ?? r.rating);
    if (timestamp === null || rating === null) continue; // unusable for velocity
    reviews.push({
      review_id: str(r.review_id ?? r.id),
      rating,
      text: str(r.review_text ?? r.text),
      timestamp,
      author_name: str(r.author_title ?? r.author_name),
    });
  }
  return reviews;
}

/** Walk the (possibly nested) data array to find the first object with reviews_data. */
function findPlaceWithReviews(payload: unknown): Record<string, unknown> | null {
  const data = (payload as { data?: unknown })?.data;
  const stack: unknown[] = Array.isArray(data) ? [...data] : [data];
  while (stack.length) {
    const item = stack.shift();
    if (Array.isArray(item)) {
      stack.unshift(...item);
    } else if (item && typeof item === 'object' && 'reviews_data' in item) {
      return item as Record<string, unknown>;
    }
  }
  return null;
}

// ─── Disk cache ───────────────────────────────────────────────────────────────

function cachePath(key: string): string {
  const safe = key.replace(/[^A-Za-z0-9_-]/g, '_');
  return join(CACHE_DIR, `${safe}.json`);
}

function readCache(key: string): Review[] | null {
  const path = cachePath(key);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf-8')) as Review[];
  } catch {
    return null; // corrupt cache → refetch
  }
}

function writeCache(key: string, reviews: Review[]): void {
  const path = cachePath(key);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(reviews), 'utf-8');
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function str(v: unknown): string | undefined {
  return v === null || v === undefined ? undefined : String(v);
}

async function safeText(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 300);
  } catch {
    return '<unreadable body>';
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Returns a fn that reports whether `ms` have elapsed since this call. */
function elapsed(ms: number): () => boolean {
  const start = Date.now();
  return () => Date.now() - start >= ms;
}
