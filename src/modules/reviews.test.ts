/**
 * Sanity tests for the reviews module.
 *
 * Run with: npm run test-reviews
 *
 * These aren't unit tests in the formal sense — they're calibration
 * scenarios. The goal is to eyeball that the tier assignments match
 * intuition before running on real data.
 */

import { scoreReviews, REVENUE_BANDS } from './reviews.js';
import type { OutscraperRow, Review } from '../types/index.js';

// ─── Helpers ──────────────────────────────────────────────────────────────

const NOW = Math.floor(Date.now() / 1000);
const DAY = 86400;
const MONTH = 30 * DAY;

function daysAgo(days: number): number {
  return NOW - days * DAY;
}

/**
 * Build a synthetic review history with a given rate per month over a given
 * number of months. Used to construct test scenarios.
 */
function buildReviews(opts: {
  monthsOfHistory: number;
  reviewsPerMonth: number;
  recentMonthsReviewsPerMonth?: number; // override the last 3 months for acceleration tests
  avgRating?: number;
}): Review[] {
  const reviews: Review[] = [];
  const rating = opts.avgRating ?? 4.3;

  for (let m = opts.monthsOfHistory; m >= 0; m--) {
    const monthlyRate =
      m < 3 && opts.recentMonthsReviewsPerMonth !== undefined
        ? opts.recentMonthsReviewsPerMonth
        : opts.reviewsPerMonth;

    for (let i = 0; i < monthlyRate; i++) {
      reviews.push({
        rating,
        timestamp: NOW - m * MONTH - Math.floor(Math.random() * MONTH),
      });
    }
  }
  return reviews;
}

function dummyRow(name: string): OutscraperRow {
  return { name };
}

// ─── Scenarios ────────────────────────────────────────────────────────────

interface Scenario {
  name: string;
  expectedTier: 'LOW' | 'MID' | 'HIGH' | 'UNKNOWN';
  reviews?: Review[];
  rowOverrides?: Partial<OutscraperRow>;
  // Windowed-fetch expectations (per-review array is a recent subset of a
  // larger lifetime history carried on the row).
  expectTotalReviews?: number; // rv_total_reviews should equal the row lifetime
  expectFirstReviewDateNull?: boolean; // can't know first review from a window
}

const scenarios: Scenario[] = [
  {
    name: 'Busy beach bar — 12 reviews/month sustained, 5 years',
    expectedTier: 'HIGH',
    reviews: buildReviews({ monthsOfHistory: 60, reviewsPerMonth: 12 }),
  },
  {
    name: 'Steady neighborhood spot — 5 reviews/month, 3 years',
    expectedTier: 'MID',
    reviews: buildReviews({ monthsOfHistory: 36, reviewsPerMonth: 5 }),
  },
  {
    name: 'Sleepy diner — 1 review/month, 4 years',
    expectedTier: 'LOW',
    reviews: buildReviews({ monthsOfHistory: 48, reviewsPerMonth: 1 }),
  },
  {
    name: 'Trending up — was 2/mo, now 10/mo (new ownership?)',
    expectedTier: 'HIGH',
    reviews: buildReviews({
      monthsOfHistory: 36,
      reviewsPerMonth: 2,
      recentMonthsReviewsPerMonth: 10,
    }),
  },
  {
    name: 'Trending down — was 8/mo, now 2/mo (declining)',
    expectedTier: 'LOW',
    reviews: buildReviews({
      monthsOfHistory: 36,
      reviewsPerMonth: 8,
      recentMonthsReviewsPerMonth: 2,
    }),
  },
  {
    name: 'Brand new spot — only 3 months old, 6 reviews/month',
    expectedTier: 'MID',
    reviews: buildReviews({ monthsOfHistory: 3, reviewsPerMonth: 6 }),
  },
  {
    name: 'Lifetime fallback — 1300 reviews, no per-review data',
    expectedTier: 'HIGH', // 1300 / 60 = 21.7/mo ≥ calibrated HIGH (20) → HIGH
    rowOverrides: { reviews: 1300, rating: 4.4 },
  },
  {
    name: 'Lifetime fallback — 600 reviews → MID after calibration',
    expectedTier: 'MID', // 600 / 60 = 10/mo: was HIGH, now MID (HIGH raised 5→20)
    rowOverrides: { reviews: 600, rating: 4.4 },
  },
  {
    name: 'Lifetime fallback — 80 reviews total, no per-review data',
    expectedTier: 'LOW', // 80 / 60 = 1.33/mo → below the 1.5 LIFETIME MID threshold
    rowOverrides: { reviews: 80, rating: 4.1 },
  },
  {
    name: 'Lifetime fallback — 150 reviews total, no per-review data',
    expectedTier: 'MID', // 150 / 60 = 2.5/mo → above MID threshold
    rowOverrides: { reviews: 150, rating: 4.2 },
  },
  {
    name: 'No data at all',
    expectedTier: 'UNKNOWN',
  },

  // ── Windowed fetch: recent reviews array + lifetime total on the row ──────
  // (mirrors production: pipeline fetches only ~last 200 days, lifetime stats
  //  come from the Outscraper places row)
  {
    name: 'Windowed HIGH — busy spot, 800 lifetime, 10/mo in recent window',
    expectedTier: 'HIGH',
    reviews: buildReviews({ monthsOfHistory: 4, reviewsPerMonth: 10 }),
    rowOverrides: { reviews: 800, rating: 4.5 },
    expectTotalReviews: 800, // from row, not the ~40 fetched
    expectFirstReviewDateNull: true, // window can't reveal the true first review
  },
  {
    name: 'Windowed LOW — 1200 lifetime but zero recent reviews (declining)',
    expectedTier: 'LOW',
    reviews: [], // fetch succeeded, nothing in the window → no current velocity
    rowOverrides: { reviews: 1200, rating: 4.2 },
    expectTotalReviews: 1200,
    expectFirstReviewDateNull: true,
  },
  {
    name: 'Windowed MID — 300 lifetime, 5/mo in recent window',
    expectedTier: 'MID',
    reviews: buildReviews({ monthsOfHistory: 4, reviewsPerMonth: 5 }),
    rowOverrides: { reviews: 300, rating: 4.3 },
    expectTotalReviews: 300,
    expectFirstReviewDateNull: true,
  },
];

// ─── Runner ───────────────────────────────────────────────────────────────

let passed = 0;
let failed = 0;

console.log('\n📊 ProspectSignals — Reviews Module Calibration Run\n');
console.log('─'.repeat(80));

for (const scenario of scenarios) {
  const row = { ...dummyRow(scenario.name), ...(scenario.rowOverrides ?? {}) };
  const signals = scoreReviews(row, scenario.reviews);

  const checks: string[] = [];
  if (signals.rv_revenue_tier !== scenario.expectedTier) {
    checks.push(
      `tier ${signals.rv_revenue_tier} ≠ expected ${scenario.expectedTier}`,
    );
  }
  if (
    scenario.expectTotalReviews !== undefined &&
    signals.rv_total_reviews !== scenario.expectTotalReviews
  ) {
    checks.push(
      `total ${signals.rv_total_reviews} ≠ expected ${scenario.expectTotalReviews}`,
    );
  }
  if (
    scenario.expectFirstReviewDateNull &&
    signals.rv_first_review_date !== null
  ) {
    checks.push(
      `first_review_date ${signals.rv_first_review_date} should be null (windowed)`,
    );
  }

  // Invariant: the est. revenue band must always match the tier's band.
  if (signals.rv_est_monthly_revenue !== REVENUE_BANDS[signals.rv_revenue_tier]) {
    checks.push(
      `revenue band ${signals.rv_est_monthly_revenue} ≠ ${REVENUE_BANDS[signals.rv_revenue_tier]} for tier ${signals.rv_revenue_tier}`,
    );
  }

  const ok = checks.length === 0;
  const icon = ok ? '✅' : '❌';

  console.log(`\n${icon} ${scenario.name}`);
  console.log(`   Expected tier: ${scenario.expectedTier}`);
  console.log(`   Actual tier:   ${signals.rv_revenue_tier}`);
  console.log(`   Data source:   ${signals.rv_data_source}`);
  if (!ok) console.log(`   FAILED:        ${checks.join('; ')}`);

  if (signals.rv_total_reviews !== null) {
    console.log(`   Total reviews: ${signals.rv_total_reviews}`);
  }
  if (signals.rv_reviews_per_month_recent !== null) {
    console.log(
      `   Recent rate:   ${signals.rv_reviews_per_month_recent}/mo (last 90d)`,
    );
  }
  if (signals.rv_reviews_per_month_lifetime !== null) {
    console.log(
      `   Lifetime rate: ${signals.rv_reviews_per_month_lifetime}/mo`,
    );
  }
  if (signals.rv_velocity_acceleration !== null) {
    console.log(
      `   Acceleration:  ${signals.rv_velocity_acceleration}x (recent vs prior 90d)`,
    );
  }

  if (ok) passed++;
  else failed++;
}

console.log('\n' + '─'.repeat(80));
console.log(`\n${passed} passed, ${failed} failed\n`);

if (failed > 0) {
  console.log(
    '⚠️  Failures usually mean the thresholds in reviews.ts need calibration\n' +
      '   for your market. Adjust RECENT_VELOCITY_THRESHOLDS and re-run.\n',
  );
  process.exit(1);
}
