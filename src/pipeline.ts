/**
 * ProspectSignals pipeline orchestrator.
 *
 * Reads an Outscraper export (CSV / XLSX / JSON — auto-detected by extension),
 * runs each enabled enrichment module, writes an enriched CSV ready for Prospect
 * Tracker import.
 *
 * Usage:
 *   tsx src/pipeline.ts <input.csv|xlsx|json> <output.csv>
 *   tsx src/pipeline.ts input/restaurants.csv output/enriched.csv
 *
 * Modules run in order. Each is independent — failures in one module don't
 * block others, and each is env-gated:
 *   - Module 2 (reviews): fetches per-review data from Outscraper when
 *     OUTSCRAPER_API_KEY is set; else falls back to lifetime aggregates per-row.
 *   - Module 1 (SOS tenure): matches against a candidate CSV when
 *     SOS_CANDIDATES_CSV is set; else skipped (sos_* columns left blank).
 *   - Module 3 (ABC license): matches against a county license-export CSV when
 *     ABC_LICENSES_CSV is set; else skipped (abc_* columns left blank).
 *   - Module 5 (civic): chamber membership + MB city licenses from the in-repo
 *     pulls under input/civic — on by default when present; CIVIC_DISABLE=1 off.
 */

import 'dotenv/config';

import { scoreReviews } from './modules/reviews.js';
import { scoreTenure } from './modules/tenure.js';
import { loadSosCandidates, CsvSosSource } from './modules/sosSource.js';
import { scoreAbc } from './modules/abc.js';
import { loadAbcLicenses } from './modules/abcSource.js';
import { scoreEmail, ownDomain } from './modules/email.js';
import { buildCivicIndex, scoreCivic, type CivicIndex } from './modules/civic.js';
import { loadCivicSources } from './modules/civicSource.js';
import { writeEnrichedCsv, detectColumns } from './utils/csv.js';
import { readInputFile } from './utils/input.js';
import { fetchReviews } from './utils/outscraper.js';
import { fetchDomainSearch, type HunterResult } from './utils/hunter.js';
import { ENRICHMENT_VERSION } from './types/index.js';
import type { EnrichedRow, OutscraperRow, Review, TenureSignals, AbcSignals, EmailSignals, CivicSignals } from './types/index.js';
import type { AbcLicense } from './modules/abc.js';

const FETCH_CONCURRENCY = 5;
const COST_PER_1K = 3; // USD per 1000 review records (first 500/mo free)
const FREE_TIER = 500;

async function main() {
  const args = process.argv.slice(2);

  // Spend cap for the billable Module-2 fetch. `--max-usd N` is the friendly
  // form (converted to a fresh-record budget); `--max-fresh N` caps raw
  // billable review records. The fetch hard-stops once the budget is hit and
  // remaining rows fall back to the free lifetime path — so a run can't
  // silently overspend (today the pipeline only *reported* cost after the run).
  const usdIdx = args.indexOf('--max-usd');
  const freshIdx = args.indexOf('--max-fresh');
  let maxFresh = Infinity;
  if (usdIdx !== -1) {
    const usd = Number(args[usdIdx + 1]);
    if (!Number.isFinite(usd) || usd <= 0) {
      console.error('❌ --max-usd needs a positive number (e.g. --max-usd 20)');
      process.exit(1);
    }
    maxFresh = FREE_TIER + Math.ceil((usd / COST_PER_1K) * 1000);
  } else if (freshIdx !== -1) {
    maxFresh = Number(args[freshIdx + 1]);
    if (!Number.isFinite(maxFresh) || maxFresh <= 0) {
      console.error('❌ --max-fresh needs a positive number (e.g. --max-fresh 7000)');
      process.exit(1);
    }
  }
  // Cap on billable Hunter domain-searches (Module 4). Cache hits don't count.
  const hunterIdx = args.indexOf('--max-hunter');
  let maxHunter = Infinity;
  if (hunterIdx !== -1) {
    maxHunter = Number(args[hunterIdx + 1]);
    if (!Number.isFinite(maxHunter) || maxHunter <= 0) {
      console.error('❌ --max-hunter needs a positive number (e.g. --max-hunter 100)');
      process.exit(1);
    }
  }
  // Positionals = non-flag args, excluding each flag's value.
  const skip = new Set([usdIdx, freshIdx, hunterIdx].filter((i) => i !== -1).map((i) => i + 1));
  const positionals = args.filter((a, i) => !a.startsWith('--') && !skip.has(i));
  const inputPath = positionals[0] ?? 'input/restaurants.csv';
  const outputPath = positionals[1] ?? 'output/enriched.csv';

  console.log(`\n📥 Reading: ${inputPath}`);
  const rows = await readInputFile(inputPath);
  const columns = detectColumns(rows);
  console.log(`   ${rows.length} rows, ${columns.length} columns detected\n`);

  const enrichedAt = new Date().toISOString();

  // ── Module 2: Review velocity ──────────────────────────────────────────
  const apiKey = process.env.OUTSCRAPER_API_KEY;
  let reviewsByIndex: (Review[] | undefined)[];
  let freshReviews = 0; // billable — excludes cache hits
  let cachedReviews = 0;

  let runCapped = false;
  if (apiKey) {
    console.log('🔄 Module 2: fetching reviews from Outscraper (recent window)...');
    if (maxFresh < Infinity) {
      const capUsd = (Math.max(0, maxFresh - FREE_TIER) * COST_PER_1K / 1000).toFixed(2);
      console.log(`   💰 spend cap: ${maxFresh} fresh review records (~$${capUsd} max) — fetch hard-stops at the cap`);
    }
    const fetched = await fetchAllReviews(rows, apiKey, maxFresh);
    reviewsByIndex = fetched.perRow;
    freshReviews = fetched.fresh;
    cachedReviews = fetched.cached;
    runCapped = fetched.aborted;
  } else {
    console.log(
      '🔄 Module 2: OUTSCRAPER_API_KEY not set — using lifetime-estimate fallback for all rows.',
    );
    reviewsByIndex = rows.map(() => undefined);
  }

  // ── Module 1: SOS tenure ───────────────────────────────────────────────
  // Gated on a candidate CSV gathered out-of-band (SC SOS is reCAPTCHA-gated).
  const sosCsvPath = process.env.SOS_CANDIDATES_CSV;
  let sosSource: CsvSosSource | null = null;
  if (sosCsvPath) {
    const byKey = loadSosCandidates(sosCsvPath);
    sosSource = new CsvSosSource(byKey);
    console.log(`🔄 Module 1: SOS tenure matching from ${sosCsvPath} (${byKey.size} keyed queries)`);
  }
  const sosCounts = { HIGH: 0, MEDIUM: 0, LOW: 0, NONE: 0 };

  // ── Module 3: ABC liquor license ───────────────────────────────────────
  // Gated on a county-export CSV (SCDOR MyDORWAY active-license export).
  const abcCsvPath = process.env.ABC_LICENSES_CSV;
  let abcLicenses: AbcLicense[] | null = null;
  if (abcCsvPath) {
    abcLicenses = loadAbcLicenses(abcCsvPath);
    console.log(`🔄 Module 3: ABC license matching from ${abcCsvPath} (${abcLicenses.length} active licenses)`);
  }
  let abcMatched = 0;

  // ── Module 4: Email / decision-maker contact (Hunter.io) ───────────────
  // Gated on HUNTER_API_KEY. Only searches a restaurant's OWN domain (ownDomain
  // rejects social/aggregator/ordering hosts); results cache to disk so re-runs
  // never re-bill. --max-hunter caps billable searches.
  const hunterKey = process.env.HUNTER_API_KEY;
  let emailByIndex: (HunterResult | undefined)[] = [];
  let hunterFresh = 0;
  let hunterCached = 0;
  let hunterCapped = false;
  let hunterRan = false;
  if (hunterKey) {
    hunterRan = true;
    const domains = rows.map((r) => ownDomain(r));
    const withDomain = domains.filter(Boolean).length;
    console.log(`🔄 Module 4: Hunter email lookup — ${withDomain}/${rows.length} rows have an own domain`);
    if (maxHunter < Infinity) console.log(`   💰 cap: ${maxHunter} fresh domain-searches`);
    const fetched = await fetchAllDomains(domains, hunterKey, maxHunter);
    emailByIndex = fetched.perRow;
    hunterFresh = fetched.fresh;
    hunterCached = fetched.cached;
    hunterCapped = fetched.aborted;
  }
  let hunterEmailFound = 0;

  // ── Module 5: Civic (chambers + city licenses) ─────────────────────────
  // Offline, in-repo pulls (input/civic). On by default when the files exist.
  const civic = loadCivicSources();
  let civicIndex: CivicIndex | null = null;
  const civicCounts = { HIGH: 0, MEDIUM: 0, NONE: 0 };
  if (civic) {
    civicIndex = buildCivicIndex(civic.businesses);
    console.log(`🔄 Module 5: civic matching — ${civic.businesses.length} chamber/license businesses from ${civic.chamberPath ?? civic.licensePath}`);
  } else {
    console.log('🔄 Module 5: no civic sources found (input/civic) or CIVIC_DISABLE=1 — skipped.');
  }

  const tierCounts = { HIGH: 0, MID: 0, LOW: 0, UNKNOWN: 0 };
  const sourceCounts = { per_review: 0, lifetime_estimate: 0, none: 0 };

  const enriched: EnrichedRow[] = rows.map((row, i) => {
    const reviews = reviewsByIndex[i];
    const reviewSignals = scoreReviews(row, reviews);
    tierCounts[reviewSignals.rv_revenue_tier]++;
    sourceCounts[reviewSignals.rv_data_source]++;

    // Module 1: only attach tenure signals if the module ran (source present).
    let tenureSignals: Partial<TenureSignals> = {};
    if (sosSource) {
      // Match candidates by place_id first, then fall back to the name key.
      let candidates = sosSource.lookup(String(row.place_id ?? ''));
      if (candidates.length === 0) candidates = sosSource.lookup(String(row.name ?? ''));
      const tenure = scoreTenure(row, candidates, { registry: 'SC' });
      sosCounts[tenure.sos_match_confidence]++;
      tenureSignals = tenure;
    }

    // Module 3: only attach ABC signals if the module ran (license pool present).
    let abcSignals: Partial<AbcSignals> = {};
    if (abcLicenses) {
      const abc = scoreAbc(row, abcLicenses);
      if (abc.abc_license_number) abcMatched++;
      abcSignals = abc;
    }

    // Module 4: only attach email signals if the module ran (Hunter key set).
    let emailSignals: Partial<EmailSignals> = {};
    if (hunterRan) {
      const em = scoreEmail(emailByIndex[i]);
      if (em.hn_email) hunterEmailFound++;
      emailSignals = em;
    }

    // Module 5: only attach civic signals if sources loaded.
    let civicSignals: Partial<CivicSignals> = {};
    if (civicIndex) {
      const cv = scoreCivic(row, civicIndex);
      civicCounts[cv.civic_match]++;
      civicSignals = cv;
    }

    return {
      ...row,
      ...reviewSignals,
      ...tenureSignals,
      ...abcSignals,
      ...emailSignals,
      ...civicSignals,
      enriched_at: enrichedAt,
      enrichment_version: ENRICHMENT_VERSION,
    };
  });

  console.log(
    `   tiers   HIGH:${tierCounts.HIGH}  MID:${tierCounts.MID}  LOW:${tierCounts.LOW}  UNKNOWN:${tierCounts.UNKNOWN}`,
  );
  console.log(
    `   source  per_review:${sourceCounts.per_review}  lifetime_estimate:${sourceCounts.lifetime_estimate}  none:${sourceCounts.none}`,
  );
  if (freshReviews > 0 || cachedReviews > 0) {
    const billable = Math.max(0, freshReviews - FREE_TIER);
    const est = ((billable * COST_PER_1K) / 1000).toFixed(2);
    console.log(
      `   reviews ${freshReviews} fetched fresh, ${cachedReviews} from cache (free) — ` +
        `est ~$${est} at $${COST_PER_1K}/1k, first ${FREE_TIER}/mo free`,
    );
  }
  if (runCapped) {
    console.log(
      '   ⛔ spend cap reached — remaining rows used the free lifetime fallback.\n' +
        '      Re-run with a higher --max-usd to enrich the rest (cache makes prior places free).',
    );
  }
  if (sosSource) {
    console.log(
      `   sos     HIGH:${sosCounts.HIGH}  MEDIUM:${sosCounts.MEDIUM}  LOW:${sosCounts.LOW}  NONE:${sosCounts.NONE}`,
    );
  }
  if (abcLicenses) {
    console.log(`   abc     matched:${abcMatched}  no-match:${rows.length - abcMatched}`);
  }
  if (hunterRan) {
    console.log(
      `   email   found:${hunterEmailFound}  (${hunterFresh} fresh search(es), ${hunterCached} cached)`,
    );
    if (hunterCapped) {
      console.log('   ⛔ Hunter cap reached — remaining domains not searched. Raise --max-hunter to continue (cached free).');
    }
  }
  if (civicIndex) {
    console.log(`   civic   HIGH:${civicCounts.HIGH}  MEDIUM:${civicCounts.MEDIUM}  NONE:${civicCounts.NONE}`);
  }
  console.log();

  console.log(`📤 Writing: ${outputPath}`);
  writeEnrichedCsv(outputPath, enriched, columns);
  console.log(`   ${enriched.length} enriched rows written\n`);

  if (sourceCounts.per_review > 0) {
    console.log(
      '⚠️  RECALIBRATION NEEDED: rows tiered from per-review data use\n' +
        '   RECENT_VELOCITY_THRESHOLDS (recent reviews/month), not the\n' +
        '   LIFETIME_VELOCITY_THRESHOLDS your earlier runs used. Those recent\n' +
        '   thresholds were never tuned — run the 20-restaurant gut-check\n' +
        '   (README) and adjust RECENT_VELOCITY_THRESHOLDS in reviews.ts.\n',
    );
  }

  console.log('✅ Done\n');
}

// ── Review fetching ────────────────────────────────────────────────────────

interface FetchAllResult {
  perRow: (Review[] | undefined)[];
  fresh: number; // billable review records pulled from the API
  cached: number; // review records served from disk cache (free)
  aborted: boolean; // true if the --max budget stopped the fetch early
}

/** Lifetime count above which an empty recent window is suspicious (see guard). */
const EMPTY_WINDOW_SUSPICION = 50;

/**
 * Fetch reviews for every row with bounded concurrency. A failed fetch (or a
 * row with no usable identifier) yields `undefined` for that row, so the scorer
 * falls back to the lifetime path — one bad row never blocks the run.
 */
async function fetchAllReviews(
  rows: OutscraperRow[],
  apiKey: string,
  maxFresh: number = Infinity,
): Promise<FetchAllResult> {
  const perRow: (Review[] | undefined)[] = new Array(rows.length);
  let cursor = 0;
  let failures = 0;
  let fresh = 0;
  let freshPlaces = 0; // billable fetches, for the running per-place average
  let cached = 0;
  let suspectEmpty = 0;
  let aborted = false;

  async function worker() {
    while (cursor < rows.length) {
      // Predictive stop: don't dispatch a fetch likely to cross the budget.
      // Estimate the next place's size from the running average (a conservative
      // default until one is measured), so the cap is a near-true ceiling
      // instead of overshooting by a busy place's worth of reviews.
      const estPerPlace = freshPlaces > 0 ? fresh / freshPlaces : 300;
      if (fresh >= maxFresh || fresh + estPerPlace > maxFresh) { aborted = true; break; }
      const i = cursor++;
      const row = rows[i];
      const query = reviewQuery(row);
      if (!query) {
        perRow[i] = undefined; // no identifier → lifetime fallback
        continue;
      }
      try {
        const result = await fetchReviews(query, cacheKey(row, query), { apiKey });
        perRow[i] = result.reviews;
        if (result.cached) {
          cached += result.reviews.length;
        } else {
          fresh += result.reviews.length;
          freshPlaces++;
        }

        // Guard: a high-lifetime place returning zero recent reviews usually
        // means the cutoff/place_id is misbehaving, not that it's truly dead.
        // This silently tiers LOW otherwise — flag it so the first keyed run
        // surfaces a broken `cutoff` or a place_id mismatch immediately.
        const lifetime = Number(row.reviews);
        if (
          result.reviews.length === 0 &&
          Number.isFinite(lifetime) &&
          lifetime > EMPTY_WINDOW_SUSPICION
        ) {
          suspectEmpty++;
          console.warn(
            `   ⚠️  "${row.name ?? query}" has ${lifetime} lifetime reviews but 0 in the recent window → will tier LOW. Check cutoff / place_id if widespread.`,
          );
        }
      } catch (err) {
        failures++;
        perRow[i] = undefined; // per-row fallback, keep going
        console.warn(
          `   ⚠️  fetch failed for "${row.name ?? query}": ${(err as Error).message}`,
        );
      }
    }
  }

  // A spend cap tightens concurrency: fewer in-flight fetches = a smaller
  // worst-case overshoot past the budget (the tail is bounded by the in-flight
  // count × a place's review volume).
  const concurrency =
    maxFresh < Infinity ? Math.min(2, rows.length) : Math.min(FETCH_CONCURRENCY, rows.length);
  await Promise.all(Array.from({ length: concurrency }, worker));

  if (failures > 0) {
    console.log(`   ${failures} fetch(es) failed → those rows used lifetime fallback`);
  }
  if (suspectEmpty > 0) {
    console.log(
      `   ${suspectEmpty} high-lifetime place(s) had an empty recent window — if this is most rows, the cutoff window or identifiers are likely wrong`,
    );
  }
  if (aborted) {
    console.log(
      `   ⛔ spend cap reached (~${fresh} fresh records vs cap ${maxFresh}) — ` +
        `${rows.length - cursor} row(s) not fetched, used lifetime fallback`,
    );
  }
  return { perRow, fresh, cached, aborted };
}

// ── Hunter domain fetching ───────────────────────────────────────────────────

interface DomainFetchAll {
  perRow: (HunterResult | undefined)[];
  fresh: number; // billable domain-searches
  cached: number; // disk-cache hits (free)
  aborted: boolean; // --max-hunter stopped the fetch early
}

/**
 * Fetch Hunter results for each row's own domain. Dedups by domain (a domain is
 * searched at most once per run, so rows sharing one never double-bill), bounds
 * concurrency, and stops dispatching once `maxFresh` billable searches are hit.
 * A failed search yields `undefined` for that row (no email) — one bad domain
 * never blocks the run.
 */
async function fetchAllDomains(
  domains: (string | null)[],
  apiKey: string,
  maxFresh: number = Infinity,
): Promise<DomainFetchAll> {
  const unique = [...new Set(domains.filter((d): d is string => Boolean(d)))];
  const byDomain = new Map<string, HunterResult>();
  let fresh = 0;
  let cached = 0;
  let failures = 0;
  let cursor = 0;
  let aborted = false;

  async function worker() {
    while (cursor < unique.length) {
      if (fresh >= maxFresh) { aborted = true; break; }
      const domain = unique[cursor++];
      try {
        const { result, cached: wasCached } = await fetchDomainSearch(domain, { apiKey });
        if (wasCached) cached++;
        else fresh++;
        byDomain.set(domain, result);
      } catch (err) {
        failures++;
        console.warn(`   ⚠️  Hunter failed for ${domain}: ${(err as Error).message}`);
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(FETCH_CONCURRENCY, unique.length) }, worker),
  );

  if (failures > 0) {
    console.log(`   ${failures} Hunter search(es) failed → those rows have no email`);
  }

  const perRow = domains.map((d) => (d ? byDomain.get(d) : undefined));
  return { perRow, fresh, cached, aborted };
}

/** Best available query for the reviews endpoint — place_id is most precise. */
function reviewQuery(row: OutscraperRow): string | null {
  const id = row.place_id || row.google_id || row.query_place_id;
  if (id) return String(id);
  if (row.name) {
    const addr = row.full_address || [row.street, row.city, row.state].filter(Boolean).join(', ');
    return addr ? `${row.name}, ${addr}` : String(row.name);
  }
  return null;
}

/** Stable cache key — prefer an id so the cache survives query-string changes. */
function cacheKey(row: OutscraperRow, query: string): string {
  return String(row.place_id || row.google_id || row.query_place_id || query);
}

main().catch((err) => {
  console.error('\n❌ Pipeline failed:', err);
  process.exit(1);
});
