/**
 * Tests for the universe ingest mapping (toUniverseRow).
 *
 * Pure — no DB. Verifies the enriched-row → universe-row shape: the place_id
 * fallback chain, the flat/signal split (reused from curate), curation_status,
 * and type coercion.
 *
 * Run with: npm run test-ingest
 */

import { toUniverseRow } from './ingest.js';
import { hubFields } from './import-tracker.js';
import type { Row } from '../curate.js';

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = '') {
  console.log(`${cond ? '✅' : '❌'} ${name}${cond ? '' : `  — ${detail}`}`);
  cond ? passed++ : failed++;
}

console.log('\n🌐 Universe ingest tests\n');

// ── place_id key + fallback chain ──
check('place_id from place_id', toUniverseRow({ name: 'A', place_id: 'ChIJ_abc' } as Row).place_id === 'ChIJ_abc');
check('place_id falls back to google_id', toUniverseRow({ name: 'A', google_id: 'g123' } as Row).place_id === 'g123');
check('place_id falls back to query_place_id', toUniverseRow({ name: 'A', query_place_id: 'q9' } as Row).place_id === 'q9');
{
  const u = toUniverseRow({ name: "Lighthouse Galley", city: 'Myrtle Beach' } as Row);
  check('place_id slug fallback when no id', u.place_id === 'lighthouse-galley-myrtle-beach', u.place_id);
}

// ── core field mapping + coercion ──
{
  const u = toUniverseRow({
    name: 'Harbor Bistro 100',
    city: 'Pawleys Island',
    state: 'SC',
    phone: '202-555-0100',
    site: 'https://harborbistro.example',
    type: 'Restaurant',
    rating: '4.5',
    reviews: '487',
    place_id: 'p1',
  } as Row);
  check('name/city/state mapped', u.name === 'Harbor Bistro 100' && u.city === 'Pawleys Island' && u.state === 'SC');
  check('phone/site/type mapped', u.phone === '202-555-0100' && u.site === 'https://harborbistro.example' && u.type === 'Restaurant');
  check('rating numeric', u.rating === 4.5, `${u.rating}`);
  check('reviews numeric', u.reviews === 487, `${u.reviews}`);
}

// ── tier uppercased + denormalized ──
check('tier uppercased', toUniverseRow({ name: 'A', place_id: 'p', rv_revenue_tier: 'high' } as Row).tier === 'HIGH');
check('tier null when absent', toUniverseRow({ name: 'A', place_id: 'p' } as Row).tier === null);

// ── signals split (reused from curate) ──
{
  const u = toUniverseRow({
    name: 'A',
    place_id: 'p',
    rv_revenue_tier: 'MID',
    rv_total_reviews: '300',
    sos_entity_name: 'A INC',
    abc_license_type: 'Beer & Wine',
    enrichment_version: '0.2.0',
  } as Row);
  check('signals hold rv_/sos_/abc_', u.signals.rv_revenue_tier === 'MID' && u.signals.sos_entity_name === 'A INC' && u.signals.abc_license_type === 'Beer & Wine');
  check('signals numeric coercion', u.signals.rv_total_reviews === 300);
  check('flat fields NOT in signals', u.signals.name === undefined && u.signals.place_id === undefined);
}

// ── curation_status ──
check('HIGH → kept', toUniverseRow({ name: 'A', place_id: 'p', rv_revenue_tier: 'HIGH' } as Row).curation_status === 'kept');
check('MID → kept', toUniverseRow({ name: 'A', place_id: 'p', rv_revenue_tier: 'MID' } as Row).curation_status === 'kept');
check('LOW → dropped', toUniverseRow({ name: 'A', place_id: 'p', rv_revenue_tier: 'LOW' } as Row).curation_status === 'dropped');
check('UNKNOWN → dropped', toUniverseRow({ name: 'A', place_id: 'p', rv_revenue_tier: 'UNKNOWN' } as Row).curation_status === 'dropped');
check('missing tier → dropped', toUniverseRow({ name: 'A', place_id: 'p' } as Row).curation_status === 'dropped');

// ── provenance + full_address composition ──
{
  const u = toUniverseRow({ name: 'A', place_id: 'p', enrichment_version: '0.2.0', enriched_at: '2026-05-29T00:00:00Z' } as Row);
  check('enrichment_version passthrough', u.enrichment_version === '0.2.0');
  check('enriched_at passthrough', u.enriched_at === '2026-05-29T00:00:00Z');
}
{
  const u = toUniverseRow({ name: 'Y', place_id: 'p', street: '100 Example Hwy', city: 'Murrells Inlet', state: 'South Carolina', postal_code: '29576' } as Row);
  check('full_address composed from parts', u.full_address === '100 Example Hwy, Murrells Inlet, South Carolina 29576', `${u.full_address}`);
}
check('empty optional → null', toUniverseRow({ name: 'A', place_id: 'p', phone: '' } as Row).phone === null);

// ── hub columns: geo + contact + flat (ADR-001 addendum) ──
{
  const u = toUniverseRow({
    name: 'A', place_id: 'p', city: 'Conway', latitude: '33.8360', longitude: '-79.0478',
    postal_code: '29526', email: 'owner@a.com', rv_revenue_tier: 'MID', rv_total_reviews: '12',
  } as Row);
  check('latitude/longitude numeric', u.latitude === 33.836 && u.longitude === -79.0478, `${u.latitude},${u.longitude}`);
  check('postal_code mapped', u.postal_code === '29526');
  check('email from email', u.email === 'owner@a.com');
  check('flat holds non-signal fields (coerced like the tracker import: zip → number)', u.flat.name === 'A' && u.flat.city === 'Conway' && u.flat.postal_code === 29526);
  check('flat coerces numerics', u.flat.latitude === 33.836);
  check('flat excludes signals + metadata', u.flat.rv_revenue_tier === undefined && u.flat.rv_total_reviews === undefined && u.flat.metadata === undefined);
}
check('ingest 0,0 → null', (() => { const u = toUniverseRow({ name: 'A', place_id: 'p', latitude: '0', longitude: '0' } as Row); return u.latitude === null && u.longitude === null; })());
check('email prefers email_1', toUniverseRow({ name: 'A', place_id: 'p', email_1: 'one@a.com', email: 'two@a.com' } as Row).email === 'one@a.com');
check('geo null when absent', (() => { const u = toUniverseRow({ name: 'A', place_id: 'p', latitude: '' } as Row); return u.latitude === null && u.longitude === null && u.postal_code === null && u.email === null; })());
{
  const u = toUniverseRow({ name: 'Y', place_id: 'p', street: '1 Main St', city: 'Loris', state: 'SC', postal_code: '29569' } as Row);
  check('flat carries composed full_address', u.flat.full_address === '1 Main St, Loris, SC 29569', `${u.flat.full_address}`);
}

// ── import-tracker hubFields: tracker fills, never clobbers scrape geo ──
{
  const d = { lat: 33.7, lng: -78.9, zip: '29577', verified_email: 'v@x.com', scraped_email: 's@x.com' };
  const fresh = hubFields(null, d);
  check('tracker-native row takes lat/lng/zip/email', fresh.latitude === 33.7 && fresh.longitude === -78.9 && fresh.postal_code === '29577' && fresh.email === 'v@x.com');
  check('email falls back to scraped_email', hubFields(null, { ...d, verified_email: '' }).email === 's@x.com');
  const merged = hubFields({ latitude: 33.1, longitude: -79.1, postal_code: null, email: null }, d);
  check('matched row keeps scrape lat/lng', merged.latitude === 33.1 && merged.longitude === -79.1);
  check('matched row gap-fills zip/email from tracker', merged.postal_code === '29577' && merged.email === 'v@x.com');
  check('matched row keeps scrape email', hubFields({ email: 'scrape@x.com' }, d).email === 'scrape@x.com');
  check('0,0 placeholder → null (tracker not-geocoded)', (() => { const h = hubFields(null, { lat: 0, lng: 0 }); return h.latitude === null && h.longitude === null; })());
  check('0,0 on the scrape row does not block tracker gap-fill', hubFields({ latitude: 0, longitude: 0 }, d).latitude === 33.7);
  check('null-safe when tracker has nothing', (() => { const h = hubFields(null, {}); return h.latitude === null && h.longitude === null && h.postal_code === null && h.email === null; })());
}

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
