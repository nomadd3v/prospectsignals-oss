/**
 * Tests for Module 5 (civic) — pure logic, no files, no network.
 * Run with: npm run test-civic
 */
import { buildCivicIndex, scoreCivic } from './civic.js';
import { phoneDigits, type CivicBusiness } from './civicSource.js';

let passed = 0, failed = 0;
function check(name: string, cond: boolean, detail = '') { console.log(`${cond ? '✅' : '❌'} ${name}${cond ? '' : `  — ${detail}`}`); cond ? passed++ : failed++; }
function biz(b: Partial<CivicBusiness>): CivicBusiness {
  return { source: 'chamber', name: 'X', phone_digits: null, city: null, email: null, chambers: [], member_since: null, categories: null, license_month: null, license_desc: null, vertical: null, score: null, ...b };
}
const idx = buildCivicIndex([
  biz({ name: "Anchorline's Raw Bar", phone_digits: '2025550144', city: 'Myrtle Beach', email: 'owner@anchorline.example', chambers: ['myrtle-beach'], member_since: '2019', categories: 'Restaurant; Restaurant - Seafood', vertical: 'restaurant', score: 12 }),
  biz({ name: 'Rod Reel and Bobber LLC', city: 'Conway', chambers: ['conway'], vertical: 'retail', score: 8 }),
  biz({ source: 'license', name: 'Saffron Table Kitchen', city: 'Myrtle Beach', license_month: '2026-07', license_desc: 'Restaurant', vertical: 'restaurant', score: 15 }),
  biz({ name: 'Saffron Table Kitchen', city: 'Myrtle Beach', chambers: ['north-myrtle-beach'], member_since: '2026', vertical: 'restaurant', score: 13 }),
]);

check('phoneDigits normalizes', phoneDigits('+1 (202) 555-0144') === '2025550144');
check('phoneDigits rejects short', phoneDigits('555-0144') === null);

const r1 = scoreCivic({ name: 'Anchorlines Raw Bar Inc', phone: '(202) 555-0144', city: 'Surfside Beach' }, idx);
check('phone match → HIGH', r1.civic_match === 'HIGH', r1.civic_match);
check('chamber + email surfaced', r1.civic_chambers === 'myrtle-beach' && r1.civic_chamber_email === 'owner@anchorline.example');

const r2 = scoreCivic({ name: 'Anchorlines Raw Bar', city: 'Myrtle Beach' }, idx);
check('name+city match → HIGH', r2.civic_match === 'HIGH' && r2.civic_chamber_since === '2019');

const r3 = scoreCivic({ name: 'Rod', city: 'Conway' }, idx);
check('single-token name does not match longer name', r3.civic_match === 'NONE', r3.civic_match);

const r4 = scoreCivic({ name: 'Anchorlines Raw Bar' }, idx);
check('no city, near-exact name → MEDIUM', r4.civic_match === 'MEDIUM', r4.civic_match);

const r5 = scoreCivic({ name: 'Saffron Table Kitchen', city: 'Myrtle Beach' }, idx);
check('chamber + license rows merge', r5.civic_match === 'HIGH' && r5.civic_license_month === '2026-07' && r5.civic_chambers === 'north-myrtle-beach' && r5.civic_score === 15, JSON.stringify(r5));

const idx2 = buildCivicIndex([
  biz({ source: 'license', name: 'El Faro Bar & Grill (Food)', city: 'Myrtle Beach', license_month: '2026-07', license_desc: 'Restaurant with Alcohol', vertical: 'restaurant', score: 20 }),
  biz({ name: 'Isla Bar & Grill', city: 'North Myrtle Beach', email: 'isla@x.example', chambers: ['myrtle-beach'], vertical: 'restaurant', score: 10 }),
]);
const r7 = scoreCivic({ name: "Joe's Bar & Grill", city: 'North Myrtle Beach' }, idx2);
check('generic-only overlap (bar & grill) does not match', r7.civic_match === 'NONE', JSON.stringify(r7));
const r8 = scoreCivic({ name: 'El Faro Bar & Grill', city: 'North Myrtle Beach' }, idx2);
check('North Myrtle Beach is not Myrtle Beach', r8.civic_license_month === null, JSON.stringify(r8));
const r9 = scoreCivic({ name: 'El Faro Bar and Grill', city: 'Myrtle Beach' }, idx2);
check('real license match still works', r9.civic_license_month === '2026-07', JSON.stringify(r9));

const r6 = scoreCivic({ name: 'Totally Unrelated Tacos', city: 'Loris' }, idx);
check('no match → NONE with nulls', r6.civic_match === 'NONE' && r6.civic_score === null);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
