/**
 * Tests for the calibration grid-search core.
 *
 * Run with: npm run test-calibrate
 */

import { tierAt, agreement, bestThresholds, confusion } from './calibrate.js';
import type { CalSample } from './calibrate.js';

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = '') {
  console.log(`${cond ? '✅' : '❌'} ${name}${cond ? '' : `  — ${detail}`}`);
  cond ? passed++ : failed++;
}

console.log('\n📐 Calibration harness tests\n');

// tierAt boundaries are inclusive at the cutoff.
check('tierAt: >= high → HIGH', tierAt(10, 10, 4) === 'HIGH');
check('tierAt: between → MID', tierAt(4, 10, 4) === 'MID');
check('tierAt: below mid → LOW', tierAt(3.9, 10, 4) === 'LOW');

// A cleanly separable set: LOW {1,2}, MID {4,5}, HIGH {10,12}.
const samples: CalSample[] = [
  { name: 'a', metric: 1, gut: 'LOW' },
  { name: 'b', metric: 2, gut: 'LOW' },
  { name: 'c', metric: 4, gut: 'MID' },
  { name: 'd', metric: 5, gut: 'MID' },
  { name: 'e', metric: 10, gut: 'HIGH' },
  { name: 'f', metric: 12, gut: 'HIGH' },
  { name: 'unlabeled', metric: 7, gut: null }, // ignored
  { name: 'no-metric', metric: null, gut: 'HIGH' }, // ignored
];

const best = bestThresholds(samples);
check('best fits all labeled rows', best.agree === 6 && best.total === 6, `${best.agree}/${best.total} @ HIGH≥${best.high} MID≥${best.mid}`);
check('best HIGH cutoff separates 5 from 10', best.high > 5 && best.high <= 10, `${best.high}`);
check('best MID cutoff separates 2 from 4', best.mid > 2 && best.mid <= 4, `${best.mid}`);

// A deliberately bad threshold should agree less than best.
const bad = agreement(samples, 100, 50); // everything → LOW
check('bad thresholds agree on LOW rows only', bad.agree === 2 && bad.total === 6, `${bad.agree}/${bad.total}`);

// Confusion at best is diagonal (perfect).
const cm = confusion(samples, best.high, best.mid);
check('confusion diagonal at best', cm.LOW.LOW === 2 && cm.MID.MID === 2 && cm.HIGH.HIGH === 2);
check('confusion off-diagonal zero at best', cm.LOW.HIGH === 0 && cm.HIGH.LOW === 0 && cm.MID.HIGH === 0);

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
