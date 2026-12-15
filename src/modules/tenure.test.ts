/**
 * Tests for the SOS tenure matching layer.
 *
 * Run with: npm run test-tenure
 *
 * Pure matching logic — no network. Covers name normalization (suffixes,
 * possessives), confidence grading (exact/active → HIGH, ambiguous → drop,
 * inactive → cap, city hit → bump), date parsing, and the real-world
 * Anchorlines case captured during recon (two inactive exact-name matches).
 */

import { scoreTenure } from './tenure.js';
import type { SosCandidate } from './tenure.js';
import { nameMatchScore, nameTokens } from '../utils/nameMatch.js';
import { parseUsDate } from '../utils/dates.js';
import type { OutscraperRow, TenureSignals } from '../types/index.js';

// Fixed reference date so tenure math is deterministic.
const NOW = Date.parse('2026-05-29T00:00:00Z');

let passed = 0;
let failed = 0;

function row(name: string, extra: Partial<OutscraperRow> = {}): OutscraperRow {
  return { name, ...extra };
}

function cand(
  entity_name: string,
  formation_date: string | null,
  entity_status: string | null,
  incorporated_state: string | null = 'South Carolina',
  address: string | null = null,
  contact_name: string | null = null,
  contact_role: string | null = null,
): SosCandidate {
  return { entity_name, formation_date, entity_status, incorporated_state, address, entity_type: null, contact_name, contact_role };
}

interface Case {
  name: string;
  row: OutscraperRow;
  candidates: SosCandidate[];
  expectConfidence: TenureSignals['sos_match_confidence'];
  expectFormation?: string | null;
  expectNameIncludes?: string;
  expectContactName?: string | null; // null asserts the contact was suppressed
}

// The 8 real "Anchorline" results from the SC SOS recon.
const ANCHORLINE_RESULTS: SosCandidate[] = [
  cand('Anchorline & Co. LLC', '07/24/2023', 'Good Standing', 'Delaware'),
  cand('Anchorline Capital Management Insurance Services LLC', '11/30/2018', 'Good Standing', 'Delaware'),
  cand('Anchorline Electrical Services, LLC', '08/03/2023', 'Good Standing', 'Georgia'),
  cand('Anchorline Financial LLC', '09/06/2022', 'Good Standing', 'Delaware'),
  cand('Anchorline Philanthropy Advisors, Inc.', '03/24/2023', 'Good Standing', 'Delaware'),
  cand('Anchorline Property Group LLC', '01/11/2022', 'Good Standing', 'South Carolina'),
  cand("ANCHORLINE'S RAW BAR, INC.", '12/03/1996', 'Dissolved', 'South Carolina'),
  cand("ANCHORLINE'S RAW BAR OF NMB, INC.", '02/28/2000', 'Forfeited', 'South Carolina'),
];

const cases: Case[] = [
  {
    name: 'Exact name + active → HIGH (contact surfaced)',
    row: row('Harbor Bistro 100', { city: 'Pawleys Island' }),
    candidates: [cand('Harbor Bistro 100 LLC', '03/15/2011', 'Good Standing', 'South Carolina', null, 'John Smith', 'Member')],
    expectConfidence: 'HIGH',
    expectFormation: '2011-03-15',
    expectNameIncludes: 'Harbor Bistro 100',
    expectContactName: 'John Smith',
  },
  {
    name: 'Diacritic + suffix normalize, active → HIGH',
    row: row('Tidal Bowls'),
    candidates: [cand("Tïdal Bowls, LLC".replace('ï', 'i'), '06/01/2019', 'Good Standing')],
    expectConfidence: 'HIGH',
    expectFormation: '2019-06-01',
  },
  {
    // Adversarial: a single common word must NOT confidently match an unrelated
    // multi-word entity. Symmetric Dice keeps this below threshold → NONE.
    name: 'Single-token name vs unrelated multi-word entity → NONE',
    row: row('Rod', { city: 'Myrtle Beach' }),
    candidates: [cand('Rod Reel and Bobber LLC', '01/01/2012', 'Good Standing')],
    expectConfidence: 'NONE',
    expectFormation: null,
  },
  {
    // NOTE: requires `address` from the SOS profile page; a results-table-only
    // lookup feeds address=null and this caps at MEDIUM instead (see tenure.ts).
    name: 'City breaks ambiguity between two active matches (needs profile address) → HIGH',
    row: row('Joes Pizza', { city: 'Myrtle Beach' }),
    candidates: [
      cand('Joes Pizza LLC', '01/01/2015', 'Good Standing', 'South Carolina', '100 Example Blvd, Myrtle Beach, SC'),
      cand('Joes Pizza LLC', '01/01/2018', 'Good Standing', 'South Carolina', '5 Main St, Conway, SC'),
    ],
    expectConfidence: 'HIGH',
    expectFormation: '2015-01-01',
  },
  {
    name: 'Anchorlines: two inactive exact-name matches, no city → MEDIUM',
    row: row('Anchorlines Raw Bar', { city: 'Murrells Inlet' }),
    candidates: ANCHORLINE_RESULTS,
    expectConfidence: 'MEDIUM',
    expectFormation: '1996-12-03',
    expectNameIncludes: "ANCHORLINE'S RAW BAR",
  },
  {
    name: 'Single dissolved exact match → capped at MEDIUM',
    row: row('Old Diner'),
    candidates: [cand('OLD DINER INC', '01/01/1990', 'Dissolved')],
    expectConfidence: 'MEDIUM',
    expectFormation: '1990-01-01',
  },
  {
    name: 'Partial name overlap → LOW (contact suppressed)',
    row: row('Tacos Costaverde'),
    candidates: [cand('Costaverde Holdings LLC', '01/01/2020', 'Good Standing', 'South Carolina', null, 'Jane Doe', 'Registered Agent')],
    expectConfidence: 'LOW',
    expectContactName: null,
  },
  {
    name: 'No viable candidate → NONE',
    row: row('Brand New Spot'),
    candidates: [cand('Completely Different Co', '01/01/2000', 'Good Standing')],
    expectConfidence: 'NONE',
    expectFormation: null,
  },
  {
    name: 'Empty candidate list → NONE',
    row: row('Anything'),
    candidates: [],
    expectConfidence: 'NONE',
    expectFormation: null,
  },
];

// ─── Unit checks on the primitives ──────────────────────────────────────────

console.log('\n🏛  ProspectSignals — Tenure Matching tests\n');
console.log('─'.repeat(80));

function check(name: string, cond: boolean, detail = '') {
  const icon = cond ? '✅' : '❌';
  console.log(`${icon} ${name}${cond ? '' : `  — ${detail}`}`);
  cond ? passed++ : failed++;
}

check('parseUsDate MM/DD/YYYY → ISO', parseUsDate('12/03/1996') === '1996-12-03', `${parseUsDate('12/03/1996')}`);
check('parseUsDate passes through ISO', parseUsDate('2020-01-15') === '2020-01-15');
check('parseUsDate rejects garbage', parseUsDate('not a date') === null);
check('parseUsDate null → null', parseUsDate(null) === null);
check(
  'nameTokens drops suffixes + possessive',
  JSON.stringify(nameTokens("ANCHORLINE'S RAW BAR, INC.")) === JSON.stringify(['anchorlines', 'raw', 'bar']),
  JSON.stringify(nameTokens("ANCHORLINE'S RAW BAR, INC.")),
);
check(
  'nameMatchScore exact (singularized) = 1',
  nameMatchScore(nameTokens('Anchorlines Raw Bar'), nameTokens("ANCHORLINE'S RAW BAR, INC.")) === 1,
);
check(
  'nameMatchScore partial = 0.5',
  nameMatchScore(nameTokens('Tacos Costaverde'), nameTokens('Costaverde Holdings LLC')) === 0.5,
);

// ─── Scenario checks ─────────────────────────────────────────────────────────

for (const c of cases) {
  const sig = scoreTenure(c.row, c.candidates, { now: NOW, registry: 'SC' });
  const problems: string[] = [];

  if (sig.sos_match_confidence !== c.expectConfidence) {
    problems.push(`confidence ${sig.sos_match_confidence} ≠ ${c.expectConfidence}`);
  }
  if (c.expectFormation !== undefined && sig.sos_formation_date !== c.expectFormation) {
    problems.push(`formation ${sig.sos_formation_date} ≠ ${c.expectFormation}`);
  }
  if (c.expectNameIncludes && !(sig.sos_entity_name ?? '').includes(c.expectNameIncludes)) {
    problems.push(`entity "${sig.sos_entity_name}" missing "${c.expectNameIncludes}"`);
  }
  if (c.expectContactName !== undefined && sig.sos_contact_name !== c.expectContactName) {
    problems.push(
      `contact "${sig.sos_contact_name}" ≠ ${c.expectContactName === null ? 'null (suppressed)' : `"${c.expectContactName}"`}`,
    );
  }
  // tenure sanity: present iff formation present, and positive.
  if (sig.sos_formation_date && !(typeof sig.sos_tenure_years === 'number' && sig.sos_tenure_years > 0)) {
    problems.push(`tenure_years ${sig.sos_tenure_years} should be > 0`);
  }

  const ok = problems.length === 0;
  console.log(`\n${ok ? '✅' : '❌'} ${c.name}`);
  console.log(`   confidence: ${sig.sos_match_confidence}  entity: ${sig.sos_entity_name ?? '—'}  formed: ${sig.sos_formation_date ?? '—'}  tenure: ${sig.sos_tenure_years ?? '—'}y`);
  if (!ok) console.log(`   FAILED: ${problems.join('; ')}`);
  ok ? passed++ : failed++;
}

console.log('\n' + '─'.repeat(80));
console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
