/**
 * Tests for the multi-format input reader (csv / xlsx / json dispatch).
 *
 * Run with: npm run test-input
 */

import { writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import ExcelJS from 'exceljs';

import { readInputFile } from './input.js';

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = '') {
  console.log(`${cond ? '✅' : '❌'} ${name}${cond ? '' : `  — ${detail}`}`);
  cond ? passed++ : failed++;
}

console.log('\n📂 Multi-format input reader tests\n');

const tmp = (ext: string) => join(tmpdir(), `ps-input-${process.pid}.${ext}`);

async function run() {
  // ── CSV dispatch ──
  {
    const p = tmp('csv');
    writeFileSync(p, 'name,reviews,rating\nHarbor Bistro 100,487,4.5\n', 'utf-8');
    try {
      const rows = await readInputFile(p);
      check('csv: row parsed', rows.length === 1 && rows[0].name === 'Harbor Bistro 100', JSON.stringify(rows[0]));
    } finally { rmSync(p, { force: true }); }
  }

  // ── XLSX dispatch (write a real workbook, read it back) ──
  {
    const p = tmp('xlsx');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Sheet1');
    ws.addRow(['name', 'reviews', 'rating', 'city']);
    ws.addRow(['Anchorlines Raw Bar', 1247, 4.4, 'Murrells Inlet']);
    ws.addRow(['Tidal Bowls', 95, 4.7, 'Pawleys Island']);
    await wb.xlsx.writeFile(p);
    try {
      const rows = await readInputFile(p);
      check('xlsx: both rows parsed', rows.length === 2, `${rows.length}`);
      check('xlsx: header→key mapping', rows[0].name === 'Anchorlines Raw Bar' && rows[0].city === 'Murrells Inlet', JSON.stringify(rows[0]));
      check('xlsx: numeric cells stay numeric', rows[0].reviews === 1247 && rows[0].rating === 4.4, `${rows[0].reviews}/${rows[0].rating}`);
    } finally { rmSync(p, { force: true }); }
  }

  // ── JSON: flat array ──
  {
    const p = tmp('json');
    writeFileSync(p, JSON.stringify([{ name: 'A', reviews: 10 }, { name: 'B', reviews: 20 }]), 'utf-8');
    try {
      const rows = await readInputFile(p);
      check('json flat array', rows.length === 2 && rows[1].name === 'B');
    } finally { rmSync(p, { force: true }); }
  }

  // ── JSON: {data:[[...]]} nested envelope (Outscraper shape) ──
  {
    const p = tmp('json');
    writeFileSync(p, JSON.stringify({ data: [[{ name: 'C', reviews: 30 }]] }), 'utf-8');
    try {
      const rows = await readInputFile(p);
      check('json nested {data:[[...]]}', rows.length === 1 && rows[0].name === 'C', JSON.stringify(rows));
    } finally { rmSync(p, { force: true }); }
  }

  // ── Parquet: clear unsupported error ──
  {
    let threw = false;
    try { await readInputFile('foo.parquet'); } catch (e) { threw = /parquet/i.test((e as Error).message); }
    check('parquet → helpful error', threw);
  }

  // ── Unknown extension → error ──
  {
    let threw = false;
    try { await readInputFile('foo.txt'); } catch { threw = true; }
    check('unknown ext → error', threw);
  }

  console.log(`\n${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

run();
