/**
 * Tests for the CSV-backed SOS candidate source.
 *
 * Run with: npm run test-sos
 *
 * Covers loading + grouping by query key, case-insensitive lookup, the empty
 * miss, and an end-to-end match through scoreTenure (the wiring the pipeline
 * uses for Module 1).
 */

import { writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { loadSosCandidates, CsvSosSource, normalizeKey } from './sosSource.js';
import { scoreTenure } from './tenure.js';

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = '') {
  console.log(`${cond ? '✅' : '❌'} ${name}${cond ? '' : `  — ${detail}`}`);
  cond ? passed++ : failed++;
}

console.log('\n📑 SOS candidate source tests\n');

const path = join(tmpdir(), `ps-sos-${process.pid}.csv`);
writeFileSync(
  path,
  [
    'query,entity_name,formation_date,entity_type,entity_status,incorporated_state,address',
    'Harbor Bistro 100,"HARBOR BISTRO 100, INC.",04/29/2004,Corporation,Good Standing,South Carolina,',
    'Anchorlines Raw Bar,"ANCHORLINE\'S RAW BAR, INC.",12/03/1996,Corporation,Dissolved,South Carolina,',
    'Anchorlines Raw Bar,"ANCHORLINE\'S RAW BAR OF NMB, INC.",02/28/2000,Corporation,Forfeited,South Carolina,',
  ].join('\n'),
  'utf-8',
);

try {
  const byKey = loadSosCandidates(path);
  check('two distinct query keys loaded', byKey.size === 2, `size ${byKey.size}`);
  check('grouping: 2 candidates under one query', (byKey.get('anchorlines raw bar')?.length ?? 0) === 2);
  check('normalizeKey lowercases + trims', normalizeKey('  Harbor Bistro 100 ') === 'harbor bistro 100');

  const src = new CsvSosSource(byKey);
  check('lookup is case-insensitive', src.lookup('HARBOR BISTRO 100').length === 1);
  check('lookup miss → []', src.lookup('nonexistent').length === 0);

  // raw fields parsed through
  const bistro = src.lookup('Harbor Bistro 100')[0];
  check('candidate fields parsed', bistro.entity_name === 'HARBOR BISTRO 100, INC.' && bistro.formation_date === '04/29/2004');

  // end-to-end: same path the pipeline takes
  const sig = scoreTenure({ name: 'Harbor Bistro 100', city: 'Pawleys Island' }, src.lookup('Harbor Bistro 100'), {
    registry: 'SC',
    now: Date.parse('2026-05-29T00:00:00Z'),
  });
  check('end-to-end match → HIGH', sig.sos_match_confidence === 'HIGH', sig.sos_match_confidence);
  check('end-to-end formation parsed to ISO', sig.sos_formation_date === '2004-04-29', `${sig.sos_formation_date}`);
} finally {
  rmSync(path, { force: true });
}

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
