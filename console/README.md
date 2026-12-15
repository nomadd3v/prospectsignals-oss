# ProspectSignals — Operator Console

Local Vite + React operator GUI over the durable-universe DB
(`prospectsignals.universe`, ADR-001). Reads the live universe via `supabase-js`
(anon key, `prospectsignals` schema) and runs the same pure tuning logic
client-side. 

## Run

```bash
cd console
npm install
npm run dev          # serves on port 5189 (loopback only)
```

Open `http://localhost:5189` .
Needs `console/.env.local` with `VITE_SUPABASE_URL` + `VITE_SUPABASE_ANON_KEY`
(the same project as `../.env`).

## Stages (Slice 1 — read-side)

- **DATA** — browse all universe rows: tier chips, velocity + accel glyph, source
  (`~lifetime`/`per_review`/`⊘none`), sos/abc presence, `tracker_status`. Filters,
  search, sort, responsive (cards on mobile), row-click detail drawer.
- **CALIBRATE** — sliders re-bucket all rows live (zero network); confusion 3×3,
  agreement gauge, inline gut-labeling, overfit guard. Pure fns ported verbatim from
  `../src/calibrate.ts` (`src/lib/calibrate.ts` — keep in sync).
- **CURATE preview** — keep-tier toggles + require-contact; live kept/dropped count
  + histogram (default HIGH+MID = 472 kept, matches the DB).

## Deferred (need a backend)

EXPORT-write (curated.json), ENRICH (billable run), threshold write-back to
`reviews.ts`. Those buttons render disabled. ENRICH stage is a disabled stub.
