/**
 * Calibration pure functions — PORTED VERBATIM from src/calibrate.ts and the
 * threshold constants from src/modules/reviews.ts. KEEP IN SYNC with those.
 *
 * Copied rather than imported because src/calibrate.ts pulls `fs` + `csv-parse`
 * at module top (CLI), which can't run in the browser. These functions are pure.
 */

export type CalTier = 'LOW' | 'MID' | 'HIGH'

export interface CalSample {
  name: string
  metric: number | null // reviews/month (recent or lifetime)
  gut: CalTier | null
}

// Current production thresholds (src/modules/reviews.ts). LIFETIME calibrated
// 2026-05-29 (HIGH 5→20, MID 1.5); RECENT not yet calibrated.
export const LIFETIME_VELOCITY_THRESHOLDS = { HIGH: 20, MID: 1.5 }
export const RECENT_VELOCITY_THRESHOLDS = { HIGH: 8, MID: 3 }

/** Tier for a metric under the given HIGH/MID cutoffs. */
export function tierAt(metric: number, high: number, mid: number): CalTier {
  if (metric >= high) return 'HIGH'
  if (metric >= mid) return 'MID'
  return 'LOW'
}

/** Fraction of labeled, metric-bearing samples whose tier@(high,mid) == gut. */
export function agreement(
  samples: CalSample[],
  high: number,
  mid: number,
): { agree: number; total: number } {
  const labeled = samples.filter((s) => s.gut !== null && s.metric !== null)
  let agree = 0
  for (const s of labeled) {
    if (tierAt(s.metric as number, high, mid) === s.gut) agree++
  }
  return { agree, total: labeled.length }
}

/**
 * Grid-search the (high, mid) pair maximizing agreement. Candidate cutoffs are
 * the observed metric values, constrained to high > mid. Ties → wider spacing.
 */
export function bestThresholds(
  samples: CalSample[],
): { high: number; mid: number; agree: number; total: number } {
  const metrics = Array.from(
    new Set(samples.filter((s) => s.metric !== null).map((s) => s.metric as number)),
  ).sort((a, b) => a - b)
  const cuts = Array.from(new Set(metrics.flatMap((m) => [m, m + 0.0001]))).sort((a, b) => a - b)

  let best = { high: NaN, mid: NaN, agree: -1, total: 0 }
  for (const mid of cuts) {
    for (const high of cuts) {
      if (high <= mid) continue
      const { agree, total } = agreement(samples, high, mid)
      if (agree > best.agree || (agree === best.agree && high - mid > best.high - best.mid)) {
        best = { high, mid, agree, total }
      }
    }
  }
  return best
}

/** 3×3 confusion matrix [gut][computed]. */
export function confusion(
  samples: CalSample[],
  high: number,
  mid: number,
): Record<CalTier, Record<CalTier, number>> {
  const tiers: CalTier[] = ['LOW', 'MID', 'HIGH']
  const m = Object.fromEntries(
    tiers.map((g) => [g, Object.fromEntries(tiers.map((c) => [c, 0]))]),
  ) as Record<CalTier, Record<CalTier, number>>
  for (const s of samples) {
    if (s.gut === null || s.metric === null) continue
    m[s.gut][tierAt(s.metric, high, mid)]++
  }
  return m
}

/** Agreement as a whole-number percentage string. */
export function pct(r: { agree: number; total: number }): string {
  return r.total ? `${Math.round((100 * r.agree) / r.total)}%` : 'n/a'
}

/** Round to two decimals for display. */
export function round(n: number): number {
  return Math.round(n * 100) / 100
}
