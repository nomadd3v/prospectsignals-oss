/**
 * Tests for the curation + tracker-export helpers.
 *
 * Run with: npm run test-curate
 */

import { isCurated, toTrackerRecord } from './curate.js';
import type { Row } from './curate.js';

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = '') {
  console.log(`${cond ? '✅' : '❌'} ${name}${cond ? '' : `  — ${detail}`}`);
  cond ? passed++ : failed++;
}

console.log('\n🎯 Curation tests\n');

const HM = { tiers: ['HIGH', 'MID'], requireContact: false };

// ── Tier gate ──
check('HIGH kept', isCurated({ rv_revenue_tier: 'HIGH' } as Row, HM));
check('MID kept', isCurated({ rv_revenue_tier: 'MID' } as Row, HM));
check('LOW dropped', !isCurated({ rv_revenue_tier: 'LOW' } as Row, HM));
check('UNKNOWN dropped', !isCurated({ rv_revenue_tier: 'UNKNOWN' } as Row, HM));
check('case-insensitive tier', isCurated({ rv_revenue_tier: 'high' } as Row, HM));
check('custom tier set (HIGH only)', !isCurated({ rv_revenue_tier: 'MID' } as Row, { tiers: ['HIGH'], requireContact: false }));

// ── Contact requirement ──
const RC = { tiers: ['HIGH', 'MID'], requireContact: true };
check('require-contact: phone present → kept', isCurated({ rv_revenue_tier: 'HIGH', phone: '202-555-0100' } as Row, RC));
check('require-contact: email present → kept', isCurated({ rv_revenue_tier: 'HIGH', email_1: 'a@b.com' } as Row, RC));
check('require-contact: no contact → dropped', !isCurated({ rv_revenue_tier: 'HIGH', phone: '', email: '' } as Row, RC));

// ── Record shaping ──
const row: Row = {
  name: 'Harbor Bistro 100',
  city: 'Pawleys Island',
  rating: '4.5',
  reviews: '487',
  rv_revenue_tier: 'HIGH',
  rv_total_reviews: '487',
  sos_entity_name: 'HARBOR BISTRO 100, INC.',
  abc_license_type: 'Business Liquor by the Drink',
  enrichment_version: '0.2.0',
};
const rec = toTrackerRecord(row);
check('flat: Outscraper fields stay top-level', rec.name === 'Harbor Bistro 100' && rec.city === 'Pawleys Island');
check('flat: numeric coercion', rec.rating === 4.5 && rec.reviews === 487, `${rec.rating}/${rec.reviews}`);
const meta = rec.metadata as Record<string, unknown>;
check('signals nested under metadata', meta.rv_revenue_tier === 'HIGH' && meta.sos_entity_name === 'HARBOR BISTRO 100, INC.', JSON.stringify(meta));
check('metadata numeric coercion', meta.rv_total_reviews === 487);
check('signals NOT left flat', rec.rv_revenue_tier === undefined && rec.sos_entity_name === undefined);
check('empty → null', toTrackerRecord({ name: 'X', phone: '' } as Row).phone === null);

// full_address composition when only street/city/state/zip present
{
  const rec2 = toTrackerRecord({ name: 'Y', street: '100 Example Hwy', city: 'Murrells Inlet', state: 'South Carolina', postal_code: '29576' } as Row);
  check('composes full_address from parts', rec2.full_address === '100 Example Hwy, Murrells Inlet, South Carolina 29576', `${rec2.full_address}`);
}
// existing full_address is left intact
{
  const rec3 = toTrackerRecord({ name: 'Z', full_address: '1 Main St, Conway, SC', street: 'ignored' } as Row);
  check('keeps existing full_address', rec3.full_address === '1 Main St, Conway, SC', `${rec3.full_address}`);
}

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
