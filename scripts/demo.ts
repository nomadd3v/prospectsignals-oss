// End-to-end demo and regression check. Runs the enrichment pipeline on the synthetic
// input/sample.csv with the SOS and ABC example sources, then compares the result to
// examples/expected-enriched.csv. Columns that depend on the run date (enriched_at,
// tenure and licence years) are ignored in the comparison.
//   npm run demo            compare against the expected file
//   npm run demo -- --update  rewrite the expected file

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { parse } from 'csv-parse/sync';
import { stringify } from 'csv-stringify/sync';

const OUT = 'output/demo-enriched.csv';
const EXPECTED = 'examples/expected-enriched.csv';
const VOLATILE = new Set(['enriched_at', 'sos_tenure_years', 'abc_years_licensed']);

mkdirSync('output', { recursive: true });
const run = spawnSync('npx', ['tsx', 'src/pipeline.ts', 'input/sample.csv', OUT], {
  stdio: 'inherit',
  env: {
    ...process.env,
    OUTSCRAPER_API_KEY: '',
    CIVIC_DISABLE: '1',
    SOS_CANDIDATES_CSV: 'examples/sos-candidates.csv',
    ABC_LICENSES_CSV: 'examples/abc-licenses.csv',
  },
});
if (run.status !== 0) process.exit(run.status ?? 1);

/** Parse a CSV and blank the date-dependent columns. */
function stable(path: string): Record<string, string>[] {
  const rows = parse(readFileSync(path, 'utf8'), { columns: true }) as Record<string, string>[];
  return rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, VOLATILE.has(k) ? '' : v])));
}

if (process.argv.includes('--update')) {
  const rows = stable(OUT);
  writeFileSync(EXPECTED, stringify(rows, { header: true }));
  console.log(`wrote ${EXPECTED}`);
  process.exit(0);
}

const got = JSON.stringify(stable(OUT));
const want = JSON.stringify(stable(EXPECTED));
if (got !== want) {
  console.error(`demo output differs from ${EXPECTED} (run "npm run demo -- --update" if the change is intended)`);
  process.exit(1);
}
console.log(`demo output matches ${EXPECTED}`);
