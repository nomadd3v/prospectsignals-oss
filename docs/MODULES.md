# Module reference

Detail for each enrichment module, the calibration workflow and known limitations. The short version is in the [README](../README.md).

## Modules

For each restaurant in the input CSV, appends signal columns:

**Module 2: Review velocity** (implemented in v0.1)
- `rv_revenue_tier` — `HIGH` / `MID` / `LOW` / `UNKNOWN`
- `rv_total_reviews` — lifetime Google review count
- `rv_reviews_last_90d` — recent volume (requires per-review data)
- `rv_reviews_per_month_recent` — current monthly rate
- `rv_reviews_per_month_lifetime` — average monthly rate over lifetime
- `rv_velocity_acceleration` — recent/prior ratio (>1 means trending up)
- `rv_data_source` — `per_review` / `lifetime_estimate` / `none`

**Module 1: SOS tenure** (live, gated on `SOS_CANDIDATES_CSV`)
- `sos_entity_name`, `sos_formation_date`, `sos_tenure_years`, `sos_match_confidence`, `sos_entity_status`, `sos_state`
- The SC SOS site is reCAPTCHA-gated with no free API/bulk feed, so candidate
  entities are gathered out-of-band via a browser into a CSV, which the matcher
  (`src/modules/tenure.ts`) scores against each restaurant. Run with:
  `SOS_CANDIDATES_CSV=input/sos-candidates.csv npm run enrich`. Unset → module skips.
  Confidence: exact name + active → HIGH; ambiguous/partial/inactive → MEDIUM/LOW;
  no match → NONE.

**Module 3: ABC license** (live, gated on `ABC_LICENSES_CSV`)
- `abc_license_number`, `abc_issue_date`, `abc_license_type`, `abc_years_licensed`
- SCDOR's MyDORWAY active-license lookup is free + CAPTCHA-free but a stateful SPA,
  so export the relevant counties (pick your market) to a CSV and
  match locally: `ABC_LICENSES_CSV=input/abc-licenses.csv npm run enrich`. Matching
  is conservative (city-confirmed or near-exact name) — no match leaves `abc_*` blank.
- **Caveat:** the export's "Open Date" is the current 2-year term start (SC renews
  biennially by county), not original licensure — so `abc_years_licensed` is ~0–2
  for all, **not** a tenure signal. The useful outputs are license **presence** and
  **`abc_license_type`** (Beer & Wine vs Liquor-by-the-Drink vs Retail Liquor).

**Module 5: Civic signals** (live, on by default when CSVs are present under `input/civic`)
- `civic_match` (HIGH/MEDIUM/NONE), `civic_chambers`, `civic_chamber_since`, `civic_chamber_email`,
  `civic_chamber_categories`, `civic_license_month`, `civic_license_desc`, `civic_vertical`, `civic_score`
- Sources: chamber-of-commerce directory exports and city new-business-license lists you supply as CSVs under `input/civic/{chamber,city-licenses}` (the pull scripts are not part of this public copy). `CIVIC_DISABLE=1` skips; `CIVIC_CHAMBER_CSV` / `CIVIC_LICENSES_CSV` override the files.
- `npm run export-civic-absent -- [out.csv] [--min-score 8] [--vertical restaurant,retail] [--from-outputs]`
  → chamber/license businesses not yet in the universe, sorted by prospect score (the next scrape list).


## Calibration workflow

The revenue tier thresholds in `src/modules/reviews.ts` are starting points. To calibrate to your own market:

1. Pick 20 restaurants you know personally — a mix of busy, average, slow
2. Manually assign each one your gut LOW/MID/HIGH based on what you know about their volume
3. Run the pipeline on those 20 records
4. Compare your gut tier to the computed tier
5. If most disagreements are on the boundary, adjust `RECENT_VELOCITY_THRESHOLDS` in `reviews.ts`
6. Re-run until the disagreements are noise, not systematic

The `calibrate` tool automates steps 3–6:
```bash
# emit a labeling template (adds an empty gut_tier column)
npm run calibrate -- output/gs.csv
# fill gut_tier (LOW/MID/HIGH) for places you know, then:
npm run calibrate -- output/gs-calibration-template.csv --mode lifetime
```
It grid-searches the (HIGH, MID) cutoffs that best match your gut labels, prints a
confusion matrix + the disagreements, and suggests the threshold edit. Use
`--mode recent` if you run with `OUTSCRAPER_API_KEY` set.

Run the synthetic test cases to sanity-check the math:
```bash
npm run test-reviews
```

## Architecture notes

Each module is independent. Failure in one module doesn't block others. Modules with external API calls (SOS scraper, ABC) are gated by env vars and skip if not configured.

Output column order: all original Outscraper columns first, then signals grouped by module. This makes the CSV readable in Excel and stable for Prospect Tracker ingestion.

## Per-review fetching

Module 2 fetches real per-review data from Outscraper when `OUTSCRAPER_API_KEY`
is set (copy `.env.example` → `.env`), unlocking velocity + acceleration. To
control cost ($3/1k reviews, first 500/mo free) it pulls only a recent ~200-day
window per place and reuses the lifetime total/rating already in the row;
results cache to `cache/` so re-runs never re-bill. Without the key, Module 2
falls back to lifetime aggregates (assumes a 5-year median lifespan) — fine for
tier bucketing but no trending signal.

**Recalibration:** with the key set, tiering uses `RECENT_VELOCITY_THRESHOLDS`
instead of `LIFETIME_VELOCITY_THRESHOLDS` — a separate calibration. The pipeline
prints a notice when any row used the per-review path.

## Known limitations

- **Windowed fetch loses lifetime depth.** With the ~200-day window, lifetime
  monthly rate and first-review date are nulled for high-volume places (the row
  total still reports). Widen `WINDOW_DAYS` in `outscraper.ts` and clear
  `cache/` to fetch deeper history (costs more).

