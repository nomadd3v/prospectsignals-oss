/**
 * Joins the campaign rows to prospectsignals.universe — the corpus we already
 * own — so the board stops asking an operator to re-enter what a rep already
 * recorded.
 *
 * What it recovers, measured against the sample campaign list:
 *   tracker_data.current_pos  4  rep-verified POS. Ground truth, and it agrees
 *                                with fingerprint 4/4 — the first external
 *                                check that module has had.
 *   tracker_data.notes       25  free text carrying "DM: <name> (<role>)" and
 *                                "HRS: <hours>" — the decision maker and hours
 *                                fields, already filled in by a human.
 *   tracker_data.website     30  one of them a site the chamber does not list.
 *   signals.rv_revenue_tier  35  HIGH 19 / MID 15 / LOW 1.
 *   work_status / status     33  whether a rep has already worked them, which
 *                                decides whether a cold drip is even right.
 *
 * Pure: takes the cached rows, returns the join. Pull with universe-pull.ts.
 */

export interface UniverseFacts {
  matched: boolean
  place_id?: string
  website?: string
  current_pos?: string
  decision_maker?: string
  dm_role?: string
  hours?: string
  notes?: string
  revenue_tier?: string
  est_monthly_revenue?: number
  rating?: number
  reviews?: number
  work_status?: string
  tracker_status?: string
  already_worked: boolean
}

const dig = (s: unknown) => String(s ?? '').replace(/\D/g, '').slice(-10)
const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')

/**
 * Rep notes look like:
 *   [INTEL 2026-05-21] HRS: Sat 11:00 am - close | DM: Dana (events coordinator, per reviews)
 * Segments are `|`-separated and labelled, so this reads the labels rather than
 * guessing at position — a note with only one of the two still parses.
 */
export function parseNote(note: string): { dm?: string; role?: string; hours?: string } {
  const out: { dm?: string; role?: string; hours?: string } = {}
  if (!note) return out
  const hrs = /\bHRS:\s*([^|]+)/i.exec(note)
  if (hrs) out.hours = hrs[1].trim().replace(/\s+/g, ' ').slice(0, 120)
  const dm = /\bDM:\s*([^|]+)/i.exec(note)
  if (dm) {
    const raw = dm[1].trim()
    const m = /^([^(]+?)\s*\(([^)]*)\)/.exec(raw)
    if (m) {
      out.dm = m[1].trim()
      // "(owner, per reviews)" — keep the role, drop the sourcing aside
      out.role = m[2].split(',')[0].trim()
    } else {
      out.dm = raw.split(/\s{2,}|,/)[0].trim()
    }
    if (out.dm && (out.dm.length > 48 || !/[a-z]/i.test(out.dm))) delete out.dm
  }
  return out
}

/** Index universe rows by phone digits and normalised name. */
export function buildUniverseIndex(rows: any[]) {
  const byPhone = new Map<string, any>(), byName = new Map<string, any>()
  for (const r of rows) {
    if (r.phone) byPhone.set(dig(r.phone), r)
    if (r.name) byName.set(norm(r.name), r)
  }
  return { byPhone, byName }
}

/** Look up what the universe already knows about a campaign row. */
export function universeFacts(
  row: { name?: string; phone?: string },
  idx: { byPhone: Map<string, any>; byName: Map<string, any> },
): UniverseFacts {
  const u = idx.byPhone.get(dig(row.phone)) || idx.byName.get(norm(row.name))
  if (!u) return { matched: false, already_worked: false }
  const td = u.tracker_data ?? {}
  const sg = u.signals ?? {}
  const note = typeof td.notes === 'string' ? td.notes : ''
  const parsed = parseNote(note)
  // An explicit set, not a negation. The live vocabulary is
  // work_status ∈ {unworked, in_canvass, canvassed, converted, lead} — so
  // "anything that isn't new/none" wrongly counted `unworked` (1,805 rows) as
  // worked. And tracker_status ∈ {imported, absent} is PROVENANCE — how the row
  // got here — not work state; it must not drive this at all.
  const WORKED = /^(in_canvass|canvassed|converted|lead|contacted|won|lost)$/i
  const worked = WORKED.test(String(u.work_status ?? '')) || WORKED.test(String(td.status ?? ''))
  return {
    matched: true,
    place_id: u.place_id || undefined,
    website: td.website || u.site || undefined,
    current_pos: td.current_pos || undefined,
    decision_maker: parsed.dm,
    dm_role: parsed.role,
    hours: parsed.hours,
    notes: note || undefined,
    revenue_tier: sg.rv_revenue_tier || undefined,
    est_monthly_revenue: typeof sg.rv_est_monthly_revenue === 'number' ? sg.rv_est_monthly_revenue : undefined,
    rating: typeof u.rating === 'number' ? u.rating : undefined,
    reviews: typeof u.reviews === 'number' ? u.reviews : undefined,
    work_status: u.work_status || undefined,
    tracker_status: u.tracker_status || td.status || undefined,
    already_worked: worked,
  }
}
