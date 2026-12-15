/**
 * Tests for the universe join — pure, no network, no DB.
 * Run: npm run test-universe
 */
import { parseNote, buildUniverseIndex, universeFacts } from './universe.js'

let passed = 0, failed = 0
function check(name: string, cond: boolean, detail = '') { console.log(`${cond ? '✅' : '❌'} ${name}${cond ? '' : `  — ${detail}`}`); cond ? passed++ : failed++ }

// Sample note shapes (synthetic).
const N1 = '[INTEL 2026-05-21] HRS: Sat 11:00 am - close | DM: Dana (events coordinator, per reviews)'
const N2 = '[INTEL 2026-05-21] HRS: verify on-site (food truck schedule varies) | DM: Sam Rivers (owner)'

const a = parseNote(N1)
check('hours from HRS:', a.hours === 'Sat 11:00 am - close', String(a.hours))
check('decision maker from DM:', a.dm === 'Dana', String(a.dm))
check('role kept, sourcing aside dropped', a.role === 'events coordinator', String(a.role))

const b = parseNote(N2)
check('full name parsed', b.dm === 'Sam Rivers' && b.role === 'owner', JSON.stringify(b))
check('parenthesised hours do not break the DM split', b.hours === 'verify on-site (food truck schedule varies)', String(b.hours))

check('DM only, no HRS', parseNote('DM: Tom (GM)').dm === 'Tom')
check('HRS only, no DM', parseNote('HRS: Mon-Fri 9-5').hours === 'Mon-Fri 9-5' && !parseNote('HRS: Mon-Fri 9-5').dm)
check('empty note', Object.keys(parseNote('')).length === 0)
check('note with neither label', Object.keys(parseNote('called twice, no answer')).length === 0)
check('junk DM rejected', !parseNote('DM: 12345').dm, JSON.stringify(parseNote('DM: 12345')))

// --- the join ------------------------------------------------------------
const rows = [
  { name: 'Waterside Local', phone: '+1 202-555-0101', place_id: 'pid-1', rating: 4.5, reviews: 812,
    work_status: 'in_canvass', signals: { rv_revenue_tier: 'HIGH', rv_est_monthly_revenue: 91000 },
    tracker_data: { current_pos: 'Toast', website: 'http://localwater.example', notes: N1, status: 'in_canvass' } },
  { name: 'Cold Prospect', phone: '2025550202', signals: { rv_revenue_tier: 'MID' }, tracker_data: { status: 'unworked' }, work_status: 'unworked' },
  // tracker_status is PROVENANCE, not work state — this row is untouched
  { name: 'Imported Only', phone: '2025550303', tracker_status: 'imported', work_status: 'unworked', tracker_data: { status: 'unworked' } },
]
const idx = buildUniverseIndex(rows)

const f = universeFacts({ name: 'WATERSIDE LOCAL', phone: '(202) 555-0101' }, idx)
check('matches on phone despite formatting', f.matched)
check('rep-verified POS surfaced', f.current_pos === 'Toast')
check('decision maker lifted out of notes', f.decision_maker === 'Dana' && f.dm_role === 'events coordinator')
check('hours lifted out of notes', f.hours === 'Sat 11:00 am - close')
check('revenue tier + estimate', f.revenue_tier === 'HIGH' && f.est_monthly_revenue === 91000)
check('already_worked is true for in_canvass', f.already_worked)

const cold = universeFacts({ name: 'Cold Prospect', phone: '202-555-0202' }, idx)
check('`unworked` is NOT already_worked', cold.matched && !cold.already_worked, String(cold.work_status))

// The bug this caught in the live data: 33 of 35 were flagged as worked because
// tracker_status='imported' is not "new", when it only records how the row
// arrived. Worked is now an explicit set, never a negation.
const imp = universeFacts({ name: 'Imported Only', phone: '2025550303' }, idx)
check('tracker_status=imported does NOT mean worked', imp.matched && !imp.already_worked, String(imp.tracker_status))

const byName = universeFacts({ name: 'waterside local!!', phone: '' }, idx)
check('falls back to a normalised name match', byName.matched)

const miss = universeFacts({ name: 'Nobody', phone: '9995550000' }, idx)
check('no match returns matched:false, never throws', !miss.matched && !miss.already_worked)
check('empty input does not throw', !universeFacts({}, idx).matched)

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
