/**
 * Review-velocity threshold calibration harness.
 *
 * Makes the README's "20-restaurant gut-check" executable. You hand-label
 * restaurants you know with a gut tier (LOW/MID/HIGH); this grid-searches the
 * (HIGH, MID) cutoffs that best agree with your labels, and shows the
 * disagreements so you can sanity-check the boundary.
 *
 * It does NOT invent labels — calibration is only as good as the ground truth
 * you provide. With no labels it just writes a template for you to fill.
 *
 * Usage:
 *   # 1. produce an enriched CSV (lifetime path is fine; key not required)
 *   npm run enrich -- input/grand-strand.csv output/gs.csv
 *   # 2. emit a labeling template (adds an empty gut_tier column)
 *   npm run calibrate -- output/gs.csv
 *   # 3. fill gut_tier (LOW/MID/HIGH) for ~20 places you know, then re-run
 *   npm run calibrate -- output/gs-calibration-template.csv
 *
 * Flags:
 *   --mode lifetime|recent   which path to calibrate (default lifetime — the
 *                            key-less live path; use recent if you run with
 *                            OUTSCRAPER_API_KEY set)
 */

import { readFileSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'csv-parse/sync';
import { stringify } from 'csv-stringify/sync';

import { RECENT_VELOCITY_THRESHOLDS, LIFETIME_VELOCITY_THRESHOLDS } from './modules/reviews.js';

export type Tier = 'LOW' | 'MID' | 'HIGH';

export interface CalSample {
  name: string;
  metric: number | null; // reviews/month (recent or lifetime)
  gut: Tier | null;
}

// ─── Pure scoring (exported for tests) ──────────────────────────────────────

/** Tier for a metric under the given HIGH/MID cutoffs. */
export function tierAt(metric: number, high: number, mid: number): Tier {
  if (metric >= high) return 'HIGH';
  if (metric >= mid) return 'MID';
  return 'LOW';
}

/** Fraction of labeled, metric-bearing samples whose tier@(high,mid) == gut. */
export function agreement(
  samples: CalSample[],
  high: number,
  mid: number,
): { agree: number; total: number } {
  const labeled = samples.filter((s) => s.gut !== null && s.metric !== null);
  let agree = 0;
  for (const s of labeled) {
    if (tierAt(s.metric as number, high, mid) === s.gut) agree++;
  }
  return { agree, total: labeled.length };
}

/**
 * Grid-search the (high, mid) pair maximizing agreement. Candidate cutoffs are
 * the observed metric values (exact, data-driven), constrained to high > mid.
 * Ties broken toward wider spacing (more robust buckets).
 */
export function bestThresholds(samples: CalSample[]): { high: number; mid: number; agree: number; total: number } {
  const metrics = Array.from(
    new Set(samples.filter((s) => s.metric !== null).map((s) => s.metric as number)),
  ).sort((a, b) => a - b);
  // candidate cutoffs: each observed value and just-above it
  const cuts = Array.from(new Set(metrics.flatMap((m) => [m, m + 0.0001]))).sort((a, b) => a - b);

  let best = { high: NaN, mid: NaN, agree: -1, total: 0 };
  for (const mid of cuts) {
    for (const high of cuts) {
      if (high <= mid) continue;
      const { agree, total } = agreement(samples, high, mid);
      if (agree > best.agree || (agree === best.agree && high - mid > best.high - best.mid)) {
        best = { high, mid, agree, total };
      }
    }
  }
  return best;
}

/** 3×3 confusion matrix [gut][computed]. */
export function confusion(samples: CalSample[], high: number, mid: number): Record<Tier, Record<Tier, number>> {
  const tiers: Tier[] = ['LOW', 'MID', 'HIGH'];
  const m = Object.fromEntries(tiers.map((g) => [g, Object.fromEntries(tiers.map((c) => [c, 0]))])) as Record<Tier, Record<Tier, number>>;
  for (const s of samples) {
    if (s.gut === null || s.metric === null) continue;
    m[s.gut][tierAt(s.metric, high, mid)]++;
  }
  return m;
}

// ─── CLI ──────────────────────────────────────────────────────────────────

function isTier(v: string): v is Tier {
  return v === 'LOW' || v === 'MID' || v === 'HIGH';
}

function main() {
  const args = process.argv.slice(2);
  const csvPath = args.find((a) => !a.startsWith('--')) ?? 'output/enriched.csv';
  const mode = (args.includes('--mode') ? args[args.indexOf('--mode') + 1] : 'lifetime') as 'lifetime' | 'recent';

  const current = mode === 'recent' ? RECENT_VELOCITY_THRESHOLDS : LIFETIME_VELOCITY_THRESHOLDS;
  const constName = mode === 'recent' ? 'RECENT_VELOCITY_THRESHOLDS' : 'LIFETIME_VELOCITY_THRESHOLDS';

  const rows = parse(readFileSync(csvPath, 'utf-8'), { columns: true, skip_empty_lines: true, trim: true }) as Record<string, string>[];

  // Accept either the enriched-CSV column or this tool's template column.
  const metricCandidates =
    mode === 'recent'
      ? ['rv_reviews_per_month_recent', 'recent_reviews_per_month']
      : ['rv_reviews_per_month_lifetime', 'lifetime_reviews_per_month'];
  const cols = rows.length ? Object.keys(rows[0]) : [];
  const metricCol = metricCandidates.find((c) => cols.includes(c)) ?? metricCandidates[0];

  const samples: CalSample[] = rows.map((r) => {
    const raw = r[metricCol];
    const gutRaw = (r.gut_tier ?? '').toUpperCase();
    return {
      name: r.name ?? '(unnamed)',
      metric: raw !== undefined && raw !== '' ? Number(raw) : null,
      gut: isTier(gutRaw) ? gutRaw : null,
    };
  });

  const labeled = samples.filter((s) => s.gut !== null);

  // No labels yet → emit a template to fill.
  if (labeled.length === 0) {
    const outPath = csvPath.replace(/\.csv$/, '') + '-calibration-template.csv';
    const template = samples.map((s) => ({
      name: s.name,
      [`${mode}_reviews_per_month`]: s.metric ?? '',
      computed_tier: s.metric !== null ? tierAt(s.metric, current.HIGH, current.MID) : 'UNKNOWN',
      gut_tier: '',
    }));
    writeFileSync(outPath, stringify(template, { header: true }), 'utf-8');
    console.log(`\nNo gut_tier labels found in ${csvPath}.`);
    console.log(`📝 Wrote labeling template: ${outPath}`);
    console.log(`   Fill the gut_tier column (LOW/MID/HIGH) for places you know, then re-run:`);
    console.log(`   npm run calibrate -- ${outPath} --mode ${mode}\n`);
    return;
  }

  console.log(`\n📐 Calibrating ${constName} against ${labeled.length} labeled rows (metric: ${metricCol})\n`);

  const cur = agreement(samples, current.HIGH, current.MID);
  console.log(`Current thresholds  HIGH≥${current.HIGH}  MID≥${current.MID}  →  ${cur.agree}/${cur.total} agree (${pct(cur)})`);

  const best = bestThresholds(samples);
  console.log(`Best-fit thresholds HIGH≥${round(best.high)}  MID≥${round(best.mid)}  →  ${best.agree}/${best.total} agree (${pct(best)})`);

  console.log(`\nConfusion @ best (rows = your gut, cols = computed):`);
  printConfusion(confusion(samples, best.high, best.mid));

  console.log(`\nDisagreements @ best:`);
  for (const s of samples) {
    if (s.gut === null || s.metric === null) continue;
    const c = tierAt(s.metric, best.high, best.mid);
    if (c !== s.gut) console.log(`  ${s.name}: gut ${s.gut} vs computed ${c} (metric ${round(s.metric)})`);
  }

  if (!Number.isNaN(best.high) && (best.high !== current.HIGH || best.mid !== current.MID)) {
    console.log(`\n💡 To adopt: set ${constName} = { HIGH: ${round(best.high)}, MID: ${round(best.mid)} } in src/modules/reviews.ts`);
  } else {
    console.log(`\n✅ Current thresholds already fit best on this data.`);
  }
  console.log();
}

function pct(r: { agree: number; total: number }): string {
  return r.total ? `${Math.round((100 * r.agree) / r.total)}%` : 'n/a';
}
function round(n: number): number {
  return Math.round(n * 100) / 100;
}
function printConfusion(m: Record<Tier, Record<Tier, number>>) {
  const tiers: Tier[] = ['LOW', 'MID', 'HIGH'];
  console.log(`           ${tiers.map((t) => t.padStart(5)).join(' ')}`);
  for (const g of tiers) {
    console.log(`  ${g.padEnd(5)}   ${tiers.map((c) => String(m[g][c]).padStart(5)).join(' ')}`);
  }
}

// Run only when invoked directly (not when imported by the test).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
