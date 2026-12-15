/**
 * Outscraper cost calibration (one-off).
 *
 * Measures what a real per-review enrich actually BILLS — does the ~200-day
 * `cutoff` window limit returned records (cheap), or does each place return
 * min(reviews, reviewsLimit) newest (expensive)? Fetches reviews for 10
 * representative HIGH/MID places and reports per-place counts +
 * the window span, then projects the full-run cost both ways.
 *
 * SAFETY: hard cumulative-record cap (CALIB_CAP, default 1000 ≈ $1.50 after the
 * free 500/mo) aborts the loop before it can overspend. Results cache to
 * cache/reviews/ — re-runs are free.
 *
 * Run (needs OUTSCRAPER_API_KEY in .env):
 *   npm run calibrate-cost                 # reviewsLimit 500, cap 1000 records
 *   CALIB_LIMIT=500 CALIB_CAP=1500 npm run calibrate-cost
 */

import 'dotenv/config'
import { fetchReviews } from '../utils/outscraper.js'

// 10 representative places (place_id, name, lifetime reviews) spanning sizes:
// 3 huge (the windowing test), 4 mid (~587), 3 low (~150).
const PLACES: { place_id: string; name: string; lifetime: number }[] = [
  { place_id: 'sample-place-01', name: 'Sample Seafood Buffet', lifetime: 18735 },
  { place_id: 'sample-place-02', name: 'Sample Saloon', lifetime: 9413 },
  { place_id: 'sample-place-03', name: 'Sample House', lifetime: 7533 },
  { place_id: 'sample-place-04', name: 'Sample Pizza A', lifetime: 593 },
  { place_id: 'sample-place-05', name: 'Sample Burgers', lifetime: 587 },
  { place_id: 'sample-place-06', name: 'Sample Pizza B', lifetime: 587 },
  { place_id: 'sample-place-07', name: 'Sample Grill', lifetime: 586 },
  { place_id: 'sample-place-08', name: 'Sample Provisions', lifetime: 150 },
  { place_id: 'sample-place-09', name: 'Sample Pizza C', lifetime: 149 },
  { place_id: 'sample-place-10', name: 'Sample Cantina', lifetime: 148 },
]

const PRICE_PER_1K = 3 // $3 / 1,000 review records
const FREE_PER_MONTH = 500
// Full-run worst-case billed records (Σ min(reviews,500)), illustrative figures from one dataset:
const WORST = { 'HIGH+MID (472)': 174664, 'scrape (637)': 186780, 'everything (2071)': 648646 }

function dateOf(ts: number): string {
  return new Date(ts * 1000).toISOString().slice(0, 10)
}
function cost(records: number): number {
  return (Math.max(0, records - FREE_PER_MONTH) * PRICE_PER_1K) / 1000
}

async function main(): Promise<void> {
  const apiKey = process.env.OUTSCRAPER_API_KEY
  if (!apiKey) {
    console.error('✋ OUTSCRAPER_API_KEY not set in .env — add the key, then re-run.')
    process.exit(1)
  }
  const reviewsLimit = Number(process.env.CALIB_LIMIT ?? 500)
  const cap = Number(process.env.CALIB_CAP ?? 1000)

  console.log(`\n📐 Outscraper cost calibration — reviewsLimit=${reviewsLimit}, hard cap=${cap} records`)
  console.log(`   ${PLACES.length} places; aborts when cumulative billed ≥ cap. Cached fetches are free.\n`)
  console.log('   fetched / lifetime   window (oldest→newest)     verdict             place')
  console.log('   ' + '─'.repeat(82))

  let total = 0
  let capped = false
  const fetchedCounts: number[] = []
  for (const p of PLACES) {
    if (total >= cap) { capped = true; break }
    let res
    try {
      res = await fetchReviews(p.place_id, p.place_id, { apiKey, reviewsLimit })
    } catch (e) {
      console.log(`   ERR ${p.name}: ${e instanceof Error ? e.message : String(e)}`)
      continue
    }
    const n = res.reviews.length
    if (!res.cached) total += n
    fetchedCounts.push(n)
    const ts = res.reviews.map((r) => r.timestamp).filter((t) => Number.isFinite(t))
    const span = ts.length ? `${dateOf(Math.min(...ts))}→${dateOf(Math.max(...ts))}` : '—'
    // verdict: returned < limit AND lifetime >> returned ⇒ the cutoff window cut it (cheap path)
    const windowed = n < reviewsLimit && p.lifetime > n + 50
    const verdict = res.cached ? 'cached' : windowed ? 'WINDOWED (cheap)' : 'cap/limit-bound'
    console.log(
      `   ${String(n).padStart(7)} / ${String(p.lifetime).padStart(6)}   ${span.padEnd(24)} ${verdict.padEnd(18)} ${p.name}`,
    )
  }

  const avg = fetchedCounts.length ? fetchedCounts.reduce((a, b) => a + b, 0) / fetchedCounts.length : 0
  console.log('   ' + '─'.repeat(82))
  console.log(`\n   billed this run: ${total} records  (cost ${total <= FREE_PER_MONTH ? '$0 — within free 500/mo' : '$' + cost(total).toFixed(2)})${capped ? '  ⚠ CAP HIT — stopped early' : ''}`)
  console.log(`   measured avg fetched/place: ${avg.toFixed(0)}\n`)

  console.log('   FULL-RUN PROJECTION:')
  console.log('   cohort               measured (avg×places)        worst-case (Σ min(rev,500))')
  const cohorts: { label: string; places: number; worst: number }[] = [
    { label: 'HIGH+MID', places: 472, worst: WORST['HIGH+MID (472)'] },
    { label: 'scrape', places: 637, worst: WORST['scrape (637)'] },
    { label: 'everything', places: 2035, worst: WORST['everything (2071)'] },
  ]
  for (const c of cohorts) {
    const measuredRecords = Math.round(avg * c.places)
    console.log(
      `   ${c.label.padEnd(20)} $${cost(measuredRecords).toFixed(2).padStart(8)}  (${measuredRecords} rec)   $${cost(c.worst).toFixed(2).padStart(8)}  (${c.worst} rec)`,
    )
  }
  console.log(`\n   → If "WINDOWED" above, trust the measured column. If "cap/limit-bound", the worst-case column.\n`)
}

main()
