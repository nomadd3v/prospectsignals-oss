# ProspectSignals

[![CI](https://github.com/nomadd3v/prospectsignals-oss/actions/workflows/ci.yml/badge.svg)](https://github.com/nomadd3v/prospectsignals-oss/actions/workflows/ci.yml)

Restaurant prospect enrichment pipeline. Takes an Outscraper export in (CSV, XLSX or JSON, detected by extension) and writes an enriched CSV ready to import into a field-sales prospect tracker. A small operator console (`console/`) tunes the scoring thresholds against a durable Supabase "universe" table.

## Run it in one command

No API keys, no network:

```bash
npm install
npm run demo
```

This enriches the synthetic `input/sample.csv` (eight fictional restaurants) using the example SOS-candidate and licence files in `examples/`, writes `output/demo-enriched.csv`, and checks it against `examples/expected-enriched.csv` (date-dependent columns are ignored). Open the expected file to see what the output looks like: revenue tier and review velocity per row, matched business-registry entity and tenure, and liquor-licence presence and type.

To run on your own export:

```bash
npm run enrich -- input/your-export.csv output/your-enriched.csv
```

## What each module adds

| Module | Columns | Source | On by default |
|---|---|---|---|
| Review velocity | `rv_*` (tier, review counts, monthly rate, acceleration) | the export itself; per-review fetch with `OUTSCRAPER_API_KEY` | yes |
| Registry tenure | `sos_*` (entity, formation date, tenure, match confidence) | a candidates CSV you supply (`SOS_CANDIDATES_CSV`) | when set |
| Liquor licence | `abc_*` (number, type, term start) | a licence-export CSV you supply (`ABC_LICENSES_CSV`) | when set |
| Civic signals | `civic_*` (chamber membership, new-business licence) | CSVs under `input/civic/` | when present |

Modules are independent and fail-isolated: one failing never blocks the others, and a module with no configuration is skipped. Full column lists, matching rules, calibration workflow and known limitations are in [docs/MODULES.md](docs/MODULES.md).

The registry and licence modules are written against South Carolina's public sources because that is the market this was built for; the matching logic (name normalisation, city confirmation, confidence tiers) is generic, and the loaders tolerate varying header names, so another state's export can be mapped onto the same columns.

## Tests

```bash
npm test                                   # 17 pure unit-test scripts, no network
cd console && npm install && npm run build # operator console type-check and bundle
```

Tests are plain `tsx` scripts with assertions (no test framework); `npm test` chains them and stops on the first failure. CI runs the same.

## Operator console

`console/` is a local Vite + React tool: browse the universe table, re-bucket tiers with sliders against labelled "gut" tiers, preview a curated export, and write chosen thresholds back to `src/modules/reviews.ts`. See [console/README.md](console/README.md), including its access controls (loopback-only, optional token).

## Stack

TypeScript (Node 20+, `tsx`), `csv-parse`/`csv-stringify`/`exceljs`, `cheerio`, Playwright (optional JS crawl), Supabase (`@supabase/supabase-js`), optional Outscraper / Hunter / Anthropic APIs; console is Vite + React + Tailwind.

## Notes on this public copy

Real prospect data, internal planning docs and vendor-specific campaign builders were removed, and the scripts that pull chamber and licence lists are not included (you supply the CSVs). Comments that mention "ADR-00x" refer to design notes that are not included. Database setup is `supabase/bb/001_prospectsignals_universe.sql` and expects a companion tracker schema (`bb_prospect`) that provides `current_rep_id()`.

## Development history

This public copy starts with a fresh history. The product was built in a private repository; this card is generated from that repository's git log (all branches) and GitHub's language stats on 2026-12-14.

![Development history](docs/development-history.svg)

## License

All rights reserved; source shown for portfolio review.
