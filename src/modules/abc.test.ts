/**
 * Tests for the ABC license matching layer + county-export loader.
 *
 * Run with: npm run test-abc
 *
 * Pure matching — no network. Covers conservative match-or-null behavior
 * (city-confirmed vs strict-name-only), license-type derivation from the
 * number suffix, earliest-open-date tiebreak, and tolerant CSV header mapping.
 * Business names are synthetic samples
 * (issue dates/cities are illustrative — the card view didn't expose them).
 */

import { writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { scoreAbc } from './abc.js';
import type { AbcLicense } from './abc.js';
import { loadAbcLicenses } from './abcSource.js';
import type { OutscraperRow } from '../types/index.js';

const NOW = Date.parse('2026-05-29T00:00:00Z');

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = '') {
  console.log(`${cond ? '✅' : '❌'} ${name}${cond ? '' : `  — ${detail}`}`);
  cond ? passed++ : failed++;
}

function lic(p: Partial<AbcLicense>): AbcLicense {
  return {
    license_number: '',
    business_name: '',
    license_type: null,
    issue_date: null,
    city: null,
    address: null,
    ...p,
  };
}

console.log('\n🍺 ProspectSignals — ABC License Matching tests\n');
console.log('─'.repeat(80));

const COUNTY: AbcLicense[] = [
  lic({ license_number: '100000001-PLB', business_name: 'PIER HOUSE RESTAURANT', issue_date: '05/10/2015', city: 'Murrells Inlet' }),
  lic({ license_number: '100000002-PLB', business_name: 'LOS FAROLES', issue_date: '03/01/2021', city: 'Pawleys Island' }),
  lic({ license_number: '100000003-LOP', business_name: "GULL'S ROOST", issue_date: '06/15/2009', city: 'Murrells Inlet' }),
  lic({ license_number: '100000004-PBW', business_name: 'CAPTAINS FLAGSHIP', issue_date: '01/01/2020', city: 'Georgetown' }),
];

// 1. Name + city match, with the license appending "RESTAURANT" (Dice ~0.8).
{
  const s = scoreAbc({ name: 'Pier House', city: 'Murrells Inlet' } as OutscraperRow, COUNTY, { now: NOW });
  check('city-confirmed match (X vs "X RESTAURANT")', s.abc_license_number === '100000001-PLB', `${s.abc_license_number}`);
  check('  issue date parsed', s.abc_issue_date === '2015-05-10', `${s.abc_issue_date}`);
  check('  years_licensed > 0', typeof s.abc_years_licensed === 'number' && s.abc_years_licensed > 10);
  check('  license_type from PLB suffix', s.abc_license_type === 'Business Liquor by the Drink', `${s.abc_license_type}`);
}

// 2. Name matches but wrong city → conservative reject (null).
{
  const s = scoreAbc({ name: 'Los Faroles', city: 'Conway' } as OutscraperRow, COUNTY, { now: NOW });
  check('name match, wrong city → no match', s.abc_license_number === null, `${s.abc_license_number}`);
}

// 3. No city on the row → requires near-exact name (possessive normalized).
{
  const s = scoreAbc({ name: 'Gulls Roost' } as OutscraperRow, COUNTY, { now: NOW });
  check('no-city near-exact name → match', s.abc_license_number === '100000003-LOP', `${s.abc_license_number}`);
}

// 4. Short unrelated name → no false positive even with same city.
{
  const s = scoreAbc({ name: 'Hunger', city: 'Murrells Inlet' } as OutscraperRow, COUNTY, { now: NOW });
  check('unrelated short name → no match', s.abc_license_number === null, `${s.abc_license_number}`);
}

// 4b. Real SCDOR open-date format (DD-Mon-YYYY) parses through to ISO.
{
  const real = [lic({ license_number: '100000005-PLB', business_name: 'CREEK HERON', issue_date: '01-Mar-2026', city: 'Murrells Inlet' })];
  const s = scoreAbc({ name: 'Creek Heron', city: 'Murrells Inlet' } as OutscraperRow, real, { now: NOW });
  check('DD-Mon-YYYY open date → ISO', s.abc_issue_date === '2026-03-01', `${s.abc_issue_date}`);
}

// 5. Multiple licenses same business → earliest open date wins.
{
  const dup: AbcLicense[] = [
    lic({ license_number: 'B-PLB', business_name: 'SAND DOLLAR SALOON', issue_date: '07/01/2018', city: 'Murrells Inlet' }),
    lic({ license_number: 'A-PLB', business_name: 'SAND DOLLAR SALOON', issue_date: '02/01/2005', city: 'Murrells Inlet' }),
  ];
  const s = scoreAbc({ name: 'Sand Dollar Saloon', city: 'Murrells Inlet' } as OutscraperRow, dup, { now: NOW });
  check('earliest open date wins (longest licensed)', s.abc_issue_date === '2005-02-01', `${s.abc_issue_date}`);
}

// 5b. City-abbreviation match (SCDOR "Murrells Inlt" vs prospect "Murrells Inlet").
{
  const abbr = [lic({ license_number: '100000005-PLB', business_name: 'CREEK HERON', issue_date: '2026-03-01', city: 'MURRELLS INLT', address: '100 EXAMPLE HIGHWAY BUSINESS MURRELLS INLT SC' })];
  const s = scoreAbc({ name: 'Creek Heron', city: 'Murrells Inlet' } as OutscraperRow, abbr, { now: NOW });
  check('city abbrev "Inlt" matches prospect "Inlet"', s.abc_license_number === '100000005-PLB', `${s.abc_license_number}`);
}

// 6. Empty pool → null.
{
  const s = scoreAbc({ name: 'Anything', city: 'Anywhere' } as OutscraperRow, [], { now: NOW });
  check('empty pool → no match', s.abc_license_number === null);
}

// 7. Loader: tolerant header mapping.
{
  const path = join(tmpdir(), `ps-abc-${process.pid}.csv`);
  // Real SCDOR export headers (incl. "Location Address" + DD-Mon date).
  writeFileSync(
    path,
    [
      'License Number,Business Name,Legal Name,Location Address,City,License Type,Open Date,Close/Extension Date',
      '100000006-PBW,R. MARSH GRILL & BAR,RMA ENTERPRISES LLC,100 EXAMPLE HIGHWAY BUSINESS MURRELLS INLET SC,MURRELLS INLET,On-Premises Beer & Wine,01-Mar-2026,29-Feb-2028',
    ].join('\n'),
    'utf-8',
  );
  try {
    const rows = loadAbcLicenses(path);
    check('loader maps real export headers', rows.length === 1 && rows[0].license_number === '100000006-PBW', JSON.stringify(rows[0]));
    check('loader maps "Location Address" → address', (rows[0].address ?? '').includes('MURRELLS INLET'), `${rows[0]?.address}`);
    check('loader passes through readable License Type', rows[0].license_type === 'On-Premises Beer & Wine', `${rows[0]?.license_type}`);
    check('loader keeps raw DD-Mon open date', rows[0].issue_date === '01-Mar-2026', `${rows[0]?.issue_date}`);
  } finally {
    rmSync(path, { force: true });
  }
}

// 8. Loader decodes ABL-prefixed type codes from the real export.
{
  const path = join(tmpdir(), `ps-abl-${process.pid}.csv`);
  writeFileSync(
    path,
    [
      'License Number,Business Name,Location Address,City,License Type,Open Date',
      '100000007-PLB,NORTH PIER BISTRO,200 SAMPLE HWY PAWLEYS ISL SC,PAWLEYS ISL,ABLPLB,2026-03-01',
      '100000008-LOP,MARLOWS GRILL,300 DEMO HWY MURRELLS INLT SC,MURRELLS INLT,ABLLPW,2026-03-01',
    ].join('\n'),
    'utf-8',
  );
  try {
    const rows = loadAbcLicenses(path);
    check('decodes ABLPLB → readable label', rows[0].license_type === 'Business Liquor by the Drink', `${rows[0]?.license_type}`);
    check('unknown code passes through de-prefixed (ABLLPW→LPW)', rows[1].license_type === 'LPW', `${rows[1]?.license_type}`);
  } finally {
    rmSync(path, { force: true });
  }
}

console.log('\n' + '─'.repeat(80));
console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
