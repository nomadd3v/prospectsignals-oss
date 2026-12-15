/**
 * Module 2: Review Velocity Scoring
 *
 * Goal: Bucket each restaurant into LOW/MID/HIGH revenue tier using Google
 * review signals as a volume proxy.
 *
 * Why this works:
 * - Review count correlates with foot traffic over the restaurant's lifetime
 * - Recent review velocity (last 90d) correlates with current monthly volume
 * - Acceleration (recent vs prior) flags trending-up vs trending-down places
 *
 * Data sources, in priority order:
 *   1. Per-review timestamps from Outscraper's reviews endpoint (best)
 *   2. Lifetime aggregate stats (rating + total count) from Outscraper's
 *      places endpoint (fallback — no velocity signal, just volume)
 *   3. None — flag for manual review
 *
 * Calibration:
 * The LOW/MID/HIGH thresholds below are starting points for a coastal market
 * market. Calibrate by hand-scoring ~20 restaurants you know personally and
 * back-fitting the thresholds. See README for the calibration workflow.
 */

import type { OutscraperRow, Review, ReviewSignals } from '../types/index.js';

// ─── Configuration ────────────────────────────────────────────────────────

/**
 * Revenue tier thresholds based on recent review velocity (reviews/month
 * over trailing 90 days).
 *
 * Heuristic basis: a casual-dining restaurant doing $80-100k/month tends
 * to generate ~8-15 Google reviews/month organically; a $30k/month spot
 * generates ~2-4. These bands are wide on purpose — we want robust buckets,
 * not precise estimates.
 *
 * IMPORTANT: Calibrate to your market before trusting these.
 */
export const RECENT_VELOCITY_THRESHOLDS = {
  // Calibrated to a coastal market from operator gut-labels on ~45
  // per-review-enriched restaurants (several coastal towns): the
  // operator's cutoffs were "HIGH ≥ 9/mo, MID 5–9, LOW < 5." Raised from the
  // generic 8/3 starting point.
  HIGH: 9, // 9+ reviews/month trailing 90d
  MID: 5, // 5–9 reviews/month
  // below MID → LOW
};

/**
 * Fallback thresholds when we only have lifetime data (no per-review timestamps).
 * Uses lifetime reviews/month average instead.
 *
 * Calibrated against 20 hand-labeled coastal-market restaurants
 * (~80% agreement, the ceiling for this single metric — local knowledge beats
 * review counts for a handful). HIGH was raised 5→20: this coastal market is a
 * tourist market where reviews run high relative to revenue, so the generic
 * cutoff put ~47% of restaurants in HIGH; HIGH≥20/mo lands ~15-18% (≈ p83).
 */
export const LIFETIME_VELOCITY_THRESHOLDS = {
  HIGH: 20,
  MID: 1.5,
};

/**
 * Conservative, clearly-labeled monthly-revenue band per tier — a rep-facing
 * dollar estimate derived from the tier (the calibrated revenue proxy).
 *
 * Derived from the velocity→revenue heuristic above (casual-dining ~8-15
 * reviews/mo ≈ $80-100k/mo) but adjusted DOWN: this coastal market is a tourist
 * market where review volume runs high relative to revenue, so a generic
 * mapping overstates. These are ROUGH estimate bands for rep context, NOT
 * audited figures — anchor them to known operator revenue before quoting a
 * number to a prospect. Tunable; mirrors the threshold constants.
 */
export const REVENUE_BANDS: Record<ReviewSignals['rv_revenue_tier'], string | null> = {
  HIGH: '$50k–100k+/mo (rough est.)',
  MID: '$25k–50k/mo (rough est.)',
  LOW: 'under $25k/mo (rough est.)',
  UNKNOWN: null,
};

const NINETY_DAYS_SECONDS = 90 * 24 * 60 * 60;
const ONE_MONTH_SECONDS = 30 * 24 * 60 * 60;

// ─── Public API ───────────────────────────────────────────────────────────

/**
 * Compute review velocity signals for a single restaurant.
 *
 * Pass per-review data if available (best signal). Falls back to lifetime
 * aggregates from the Outscraper row if not.
 */
export function scoreReviews(
  row: OutscraperRow,
  reviews?: Review[],
): ReviewSignals {
  // Path 1: A review fetch was attempted. Score from the (possibly recent-
  // window) array, reusing the row's lifetime aggregates for total/rating.
  // An empty array is meaningful — the fetch succeeded but found no reviews in
  // the window, i.e. no current velocity → LOW. That is distinct from
  // `undefined` (no fetch attempted), which falls through to the lifetime path.
  if (reviews !== undefined) {
    return scoreFromReviews(reviews, row);
  }

  // Path 2: Fall back to lifetime aggregates from the row itself.
  const totalReviews = parseNumeric(row.reviews);
  const avgRating = parseNumeric(row.rating);

  if (totalReviews !== null && totalReviews > 0) {
    return scoreFromLifetimeOnly(totalReviews, avgRating);
  }

  // Path 3: Nothing usable.
  return emptySignals();
}

// ─── Path 1: Full per-review analysis ─────────────────────────────────────

/**
 * Score from a per-review array. The array may be a recent-window subset (the
 * pipeline fetches only ~last 200 days to control cost), so lifetime fields
 * come from the row when present:
 *
 * - Recent-window fields (last/prior 90d counts, recent rate, acceleration,
 *   tier) are always computed from the array — accurate as long as the window
 *   covers ≥180 days.
 * - rv_total_reviews / rv_avg_rating prefer the row's lifetime aggregate (the
 *   Outscraper places export, already paid for) and fall back to the array.
 * - Lifetime-depth fields (lifetime monthly rate, first-review date) are only
 *   trustworthy with a full history; when the array is a window subset
 *   (row total > fetched count) they're nulled rather than reported wrong.
 */
function scoreFromReviews(reviews: Review[], row?: OutscraperRow): ReviewSignals {
  const sorted = [...reviews].sort((a, b) => a.timestamp - b.timestamp);
  const now = Math.floor(Date.now() / 1000);

  // Window slicing — always from the array.
  const recentCutoff = now - NINETY_DAYS_SECONDS;
  const priorCutoff = now - 2 * NINETY_DAYS_SECONDS;

  const recentCount = sorted.filter((r) => r.timestamp >= recentCutoff).length;
  const priorCount = sorted.filter(
    (r) => r.timestamp >= priorCutoff && r.timestamp < recentCutoff,
  ).length;

  // Recent velocity: trailing 90d count expressed as monthly rate.
  const recentVelocity = recentCount / 3; // 90 days = 3 months

  // Acceleration: recent / prior. Guard against div-by-zero.
  // If prior was 0 and recent is positive, acceleration is "infinite" — clamp to 5.
  let acceleration: number;
  if (priorCount === 0 && recentCount === 0) {
    acceleration = 1; // no signal either way
  } else if (priorCount === 0) {
    acceleration = 5; // emerging signal
  } else {
    acceleration = Math.min(recentCount / priorCount, 5);
  }

  // Lifetime total/rating: prefer the row aggregate over the (maybe windowed)
  // array.
  const rowTotal = row ? parseNumeric(row.reviews) : null;
  const rowRating = row ? parseNumeric(row.rating) : null;
  const totalReviews = rowTotal ?? sorted.length;
  const arrayAvg = sorted.length
    ? sorted.reduce((sum, r) => sum + r.rating, 0) / sorted.length
    : null;
  const avgRating = rowRating ?? arrayAvg;

  // The array is a recent-window subset (not full history) when the row's
  // lifetime count exceeds what we fetched.
  const windowed = rowTotal !== null && rowTotal > sorted.length;

  const firstTs = sorted.length ? sorted[0].timestamp : null;
  const lastTs = sorted.length ? sorted[sorted.length - 1].timestamp : null;

  let lifetimeVelocity: number | null = null;
  let firstReviewDate: string | null = null;
  if (!windowed && firstTs !== null) {
    const lifespanMonths =
      Math.max(now - firstTs, ONE_MONTH_SECONDS) / ONE_MONTH_SECONDS;
    lifetimeVelocity = totalReviews / lifespanMonths;
    firstReviewDate = isoDate(firstTs);
  }

  return {
    rv_total_reviews: totalReviews,
    rv_avg_rating: avgRating !== null ? round(avgRating, 2) : null,
    rv_reviews_last_90d: recentCount,
    rv_reviews_prior_90d: priorCount,
    rv_reviews_per_month_lifetime:
      lifetimeVelocity !== null ? round(lifetimeVelocity, 2) : null,
    rv_reviews_per_month_recent: round(recentVelocity, 2),
    rv_velocity_acceleration: round(acceleration, 2),
    rv_revenue_tier: tierFromRecentVelocity(recentVelocity),
    rv_est_monthly_revenue: REVENUE_BANDS[tierFromRecentVelocity(recentVelocity)],
    rv_data_source: 'per_review',
    rv_first_review_date: firstReviewDate,
    rv_last_review_date: lastTs !== null ? isoDate(lastTs) : null,
  };
}

// ─── Path 2: Lifetime aggregates only ─────────────────────────────────────

/**
 * Fallback when we only have total review count and average rating, no
 * per-review timestamps.
 *
 * Big limitation: we can't compute velocity or acceleration. We approximate
 * by assuming the business is 5 years old on average (which is roughly the
 * median age of operating independent restaurants). This is a coarse signal —
 * good enough for tier bucketing, bad enough that we mark data_source so
 * the user knows.
 */
function scoreFromLifetimeOnly(
  totalReviews: number,
  avgRating: number | null,
): ReviewSignals {
  // Assume 5-year median lifespan when we don't know — 60 months
  const ASSUMED_LIFESPAN_MONTHS = 60;
  const lifetimeVelocity = totalReviews / ASSUMED_LIFESPAN_MONTHS;

  return {
    rv_total_reviews: totalReviews,
    rv_avg_rating: avgRating !== null ? round(avgRating, 2) : null,
    rv_reviews_last_90d: null,
    rv_reviews_prior_90d: null,
    rv_reviews_per_month_lifetime: round(lifetimeVelocity, 2),
    rv_reviews_per_month_recent: null,
    rv_velocity_acceleration: null,
    rv_revenue_tier: tierFromLifetimeVelocity(lifetimeVelocity),
    rv_est_monthly_revenue: REVENUE_BANDS[tierFromLifetimeVelocity(lifetimeVelocity)],
    rv_data_source: 'lifetime_estimate',
    rv_first_review_date: null,
    rv_last_review_date: null,
  };
}

// ─── Tier assignment ──────────────────────────────────────────────────────

function tierFromRecentVelocity(
  recentPerMonth: number,
): ReviewSignals['rv_revenue_tier'] {
  if (recentPerMonth >= RECENT_VELOCITY_THRESHOLDS.HIGH) return 'HIGH';
  if (recentPerMonth >= RECENT_VELOCITY_THRESHOLDS.MID) return 'MID';
  return 'LOW';
}

function tierFromLifetimeVelocity(
  lifetimePerMonth: number,
): ReviewSignals['rv_revenue_tier'] {
  if (lifetimePerMonth >= LIFETIME_VELOCITY_THRESHOLDS.HIGH) return 'HIGH';
  if (lifetimePerMonth >= LIFETIME_VELOCITY_THRESHOLDS.MID) return 'MID';
  return 'LOW';
}

// ─── Helpers ──────────────────────────────────────────────────────────────

function emptySignals(): ReviewSignals {
  return {
    rv_total_reviews: null,
    rv_avg_rating: null,
    rv_reviews_last_90d: null,
    rv_reviews_prior_90d: null,
    rv_reviews_per_month_lifetime: null,
    rv_reviews_per_month_recent: null,
    rv_velocity_acceleration: null,
    rv_revenue_tier: 'UNKNOWN',
    rv_est_monthly_revenue: null,
    rv_data_source: 'none',
    rv_first_review_date: null,
    rv_last_review_date: null,
  };
}

function parseNumeric(v: string | number | undefined): number | null {
  if (v === undefined || v === null || v === '') return null;
  const n = typeof v === 'number' ? v : parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

function round(n: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(n * factor) / factor;
}

function isoDate(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toISOString().split('T')[0];
}
