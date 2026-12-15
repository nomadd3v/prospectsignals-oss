/**
 * Tests for the Outscraper response → Review[] mapper.
 *
 * Run with: npm run test-outscraper
 *
 * These lock the parsing behavior we could NOT confirm from Outscraper's docs
 * (JS-rendered, unfetchable): the reviews_data field mapping, both response
 * nesting shapes, defensive field-name fallbacks, and dropping unusable rows.
 * The live API run is still the real test of the field names — but if the
 * contract is as expected, these guard the mapping against regressions.
 */

import { extractReviews } from './outscraper.js';
import type { Review } from '../types/index.js';

let passed = 0;
let failed = 0;

function check(name: string, cond: boolean, detail = '') {
  const icon = cond ? '✅' : '❌';
  console.log(`${icon} ${name}${cond ? '' : `  — ${detail}`}`);
  cond ? passed++ : failed++;
}

console.log('\n📦 Outscraper extractReviews tests\n');

// A canonical reviews-v3 review object.
const rawReview = {
  review_id: 'r1',
  review_rating: 5,
  review_timestamp: 1_700_000_000,
  review_text: 'Great spot',
  author_title: 'Jane D',
};

// 1. data: [place] (flat) — standard shape, maps every field.
{
  const out = extractReviews({ data: [{ name: 'X', reviews_data: [rawReview] }] });
  const r = out[0] as Review | undefined;
  check('flat data:[place] maps one review', out.length === 1, `got ${out.length}`);
  check('  review_rating → rating', r?.rating === 5, `${r?.rating}`);
  check('  review_timestamp → timestamp', r?.timestamp === 1_700_000_000, `${r?.timestamp}`);
  check('  review_text → text', r?.text === 'Great spot', `${r?.text}`);
  check('  author_title → author_name', r?.author_name === 'Jane D', `${r?.author_name}`);
  check('  review_id → review_id', r?.review_id === 'r1', `${r?.review_id}`);
}

// 2. data: [[place]] (double-nested) — reviews-v3 also returns this.
{
  const out = extractReviews({ data: [[{ name: 'X', reviews_data: [rawReview, rawReview] }]] });
  check('nested data:[[place]] is found', out.length === 2, `got ${out.length}`);
}

// 3. Defensive field-name fallbacks (rating/timestamp/text/author_name/id).
{
  const out = extractReviews({
    data: [{ reviews_data: [{ id: 'r9', rating: 4, timestamp: 123, text: 'hi', author_name: 'A' }] }],
  });
  const r = out[0] as Review | undefined;
  check('fallback names map', out.length === 1 && r?.rating === 4 && r?.timestamp === 123, JSON.stringify(r));
  check('  fallback id → review_id', r?.review_id === 'r9', `${r?.review_id}`);
  check('  fallback author_name', r?.author_name === 'A', `${r?.author_name}`);
}

// 4. Drop unusable rows (missing timestamp or rating → can't compute velocity).
{
  const out = extractReviews({
    data: [
      {
        reviews_data: [
          rawReview, // good
          { review_id: 'no_ts', review_rating: 5 }, // missing timestamp → drop
          { review_id: 'no_rating', review_timestamp: 123 }, // missing rating → drop
        ],
      },
    ],
  });
  check('drops reviews missing timestamp/rating', out.length === 1, `kept ${out.length}`);
}

// 5. Empty / absent reviews_data → [].
{
  check('empty reviews_data → []', extractReviews({ data: [{ reviews_data: [] }] }).length === 0);
  check('no place with reviews_data → []', extractReviews({ data: [{ name: 'X' }] }).length === 0);
  check('no data key → []', extractReviews({}).length === 0);
}

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
