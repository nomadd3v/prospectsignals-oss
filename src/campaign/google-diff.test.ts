/**
 * Tests for the Google reconcile — pure, no network, no spend.
 * Run: npm run test-google-diff
 */
import { addrKey, addrParts, buildDiff, confidence, KEEP_BOTH, markReviewed, needsVerdict, partition, resolveChoice, host, hoursToText, isRefinement, unwrapGoogleUrl, vendorHints, type Entry } from './google-diff.js'
import { buildQuery, type CampaignRow, type Row } from './google-places.js'

let passed = 0, failed = 0
function check(name: string, cond: boolean, detail = '') { console.log(`${cond ? '✅' : '❌'} ${name}${cond ? '' : `  — ${detail}`}`); cond ? passed++ : failed++ }

// ─── URL unwrapping ─────────────────────────────────────────────────────────
// Menu redirect shape (synthetic host).
const MENU = '/url?q=https://azure-demo.example/full-menu&opi=79508299&sa=U&ved=0ahUKEwj07&usg=AOvVaw0'
check('menu redirect unwrapped to the real URL', unwrapGoogleUrl(MENU) === 'https://azure-demo.example/full-menu', unwrapGoogleUrl(MENU))
check('plain URL passes through untouched', unwrapGoogleUrl('https://casaverdevip.example/') === 'https://casaverdevip.example/')
check('empty stays empty', unwrapGoogleUrl('') === '')
// Website redirect shape (Pelican Fish/Mr. Marlin) — encoded query.
const ENC = 'https://www.mrmarlin.example/%3Futm_source%3Dgooglemybusiness'
check('over-encoded query delimiters unpicked', unwrapGoogleUrl(ENC) === 'https://www.mrmarlin.example/?utm_source=googlemybusiness', unwrapGoogleUrl(ENC))
// A legitimately-escaped path must NOT be mangled by that same rule.
const KEEP = 'https://x.com/a%20b?q=1'
check('escapes inside a URL that already has ? are preserved', unwrapGoogleUrl(KEEP) === KEEP, unwrapGoogleUrl(KEEP))

// ─── host comparison ────────────────────────────────────────────────────────
check('scheme differences are not conflicts', host('http://www.maple-grille.example') === host('https://maple-grille.example/menu'))
check('genuinely different hosts still differ', host('http://www.maple-grille.example') !== host('http://www.maplegrille.example/'))

// ─── address keys ───────────────────────────────────────────────────────────
// 53 of 139 addresses read as conflicts before this — more adjudication than
// phone and website combined, and 21 of them were punctuation and suite numbers.
const same = (a: string, b: string) => addrKey(a) === addrKey(b)
check('trailing suite is not a different address', same('2710 N. Example Blvd.', '2710 N Example Blvd Ste 100'))
check('hyphenated bay code stripped', same('10177 N. Demo Hwy.', '10177 N Demo Hwy ANC-3'))
check('A&B bay designator stripped', same('3401 N. Demo Hwy.', '3401 N Demo Hwy A&B'))
check('spelled ordinal equals numeric', same('800 Third Ave.', '800 3rd Ave'))
check('direction may sit either side of the street', same('16 S Example Blvd', '16 Example Blvd S'))
check('US Hwy 17 Business equals US-17 BUS', same('4139 US Hwy. 17 Business', '4139 US-17 BUS'))
check('trailing aside after a dash is dropped', same('2000 Grand Mall Cir - Management Office', '2000 Grand Mall Cir'))
// The whole point of the normalizer is to leave REAL disagreement visible. A
// looser key that also collapsed these would hide two different buildings.
check('different street numbers stay a conflict', !same('400 S. Demo Hwy.', '6307 N Demo Hwy B'))
check('different streets stay a conflict', !same('300 Pond Rd.', '600 River Rd'))
check('a Google description prefix does not make 308 equal 400', !same('400 N. Example Blvd.', 'Inside Luigi Pizzeria, 308 N Example Blvd'))
// A lone compass letter is part of the address; a lone bay letter is not.
check('trailing direction is preserved, not popped as a bay', addrKey('1205 Hwy 17 N') !== addrKey('1205 Hwy 17'))
check('trailing bay letter is popped', same('1401 S. Demo Hwy.', '1401 S Demo Hwy B'))

// ─── refinement, not agreement ──────────────────────────────────────────────
// A suite number is the difference between the pretty-print address on a menu
// and the one the post office wants. Folding it into `agree` throws it away.
check('added suite is a refinement', isRefinement('2710 N. Example Blvd.', '2710 N Example Blvd Ste 100'))
check('added unit is a refinement', isRefinement('500 Laurel St.', '500 Laurel St Unit 108'))
check('added hash number is a refinement', isRefinement('201 Sample Rd.', '201 Sample Rd #110'))
check('added bay code is a refinement', isRefinement('10177 N. Demo Hwy.', '10177 N Demo Hwy ANC-3'))
// The road name US-17 must never read as a bay code — a lone regex for
// [a-z]{1,4}-\d+ cannot tell them apart, so the residue is derived from what
// addrKey actually dropped instead.
check('US-17 is a road, not a suite', !isRefinement('4139 US Hwy. 17 Business', '4139 US-17 BUS'), JSON.stringify(addrParts('4139 US-17 BUS')))
// The chamber puts the unit in its own comma segment, which has no street
// number and so does not survive the segment pick — capture it first or every
// one of these reads as Google adding a unit we already had.
check('a unit in its own comma segment still counts as ours', !isRefinement('700 Sample Blvd., Unit C', '700 Sample Blvd Unit C'))
check('Ste 7 and Unit 7 are the same designator', !isRefinement('719 N Beach Blvd Ste 7', '719 North Beach Boulevard Unit 7'))
check('#140 and unit #140 are the same designator', !isRefinement('7931 N. Demo Hwy. #140', '7931 N Demo Hwy unit #140'))
check('a description prefix does not hide our unit', !isRefinement('400 Shore Hwy., Unit D', 'Indoor + Courtyard Dining + Take Out, 400 Shore Hwy unit D'))
check('pure formatting is not a refinement', !isRefinement('800 Third Ave.', '800 3rd Ave'))
check('a different address is not a refinement', !isRefinement('400 S. Demo Hwy.', '6307 N Demo Hwy B'))
check('losing detail is not a refinement', !isRefinement('2710 N Example Blvd Ste 100', '2710 N. Example Blvd.'))

// ─── hours ──────────────────────────────────────────────────────────────────
const WH = { Monday: ['11AM-10PM'], Thursday: ['11AM-11PM'], Sunday: ['11AM-10PM'] }
const ht = hoursToText(WH)
check('hours render in week order, not object order', ht === 'Mon 11AM-10PM | Thu 11AM-11PM | Sun 11AM-10PM', ht)
check('absent hours yield empty string', hoursToText(null) === '' && hoursToText(undefined) === '')

// ─── match confidence ───────────────────────────────────────────────────────
const row = (o: Partial<CampaignRow>) => ({ name: '', address: '', city: 'Myrtle Beach', zip: '', phone: '', website: '', vertical: 'restaurant', ...o }) as CampaignRow
check('matching phone ⇒ strong', confidence(row({ name: 'A', phone: '(202) 555-0111' }), { name: 'Totally Different', phone: '+1 202-555-0111' }) === 'strong')
check('name containment with differing phone ⇒ probable', confidence(row({ name: 'Summit Steakhouse & Seafood', phone: '(202) 555-0113' }), { name: 'Summit Steakhouse and Seafood', phone: '+1 202-555-0114' }) === 'probable')
// The Pelican Fish → Mr. Marlin case: neither phone nor name agrees. Must NOT be
// silently accepted — a fill from the wrong business is worse than no fill.
check('no phone and no name overlap ⇒ weak', confidence(row({ name: 'Pelican Fish Co.', phone: '(202) 555-0115' }), { name: 'Mr. Marlin Seafood Market & Grill', phone: '+1 202-555-0116' }) === 'weak')

// ─── vendor hints ───────────────────────────────────────────────────────────
const vh = vendorHints({ order_links: ['https://demo.spotapps.example/reservations?spot_id=1000001&source=google'], reservation_links: null, booking_appointment_link: 'https://demo.spotapps.example/reservations?spot_id=1000001' })
check('ordering host extracted once, deduped', vh.length === 1 && vh[0] === 'demo.spotapps.example', JSON.stringify(vh))
check('no links ⇒ no hints', vendorHints({}).length === 0)

// ─── bucketing ──────────────────────────────────────────────────────────────
const c1 = row({ name: 'Casa Verde', address: '900 9th Ave N', zip: '29577', phone: '(202) 555-0111', website: '' })
const c2 = row({ name: 'Maple', address: '5101 N Demo', zip: '29577', phone: '(202) 555-0112', website: 'http://www.maple-grille.example' })
const p1: Row = { name: 'Casa Verde VIP', phone: '+1 202-555-0111', website: 'https://casaverdevip.example/', street: '900 9th Ave N', postal_code: '29577', place_id: 'P1', rating: 4.8, reviews: 591 }
const p2: Row = { name: 'Maple Grille', phone: '+1 202-555-0112', website: 'http://www.maplegrille.example/', street: '5101 N Demo', postal_code: '29577', place_id: 'P2' }
const pull = { rows: [{ slug: 's1', query: buildQuery(c1), place: p1 }, { slug: 's2', query: buildQuery(c2), place: p2 }] }
const entries: Entry[] = buildDiff([c1, c2], pull)

const f = (e: Entry, field: string) => e.fields.find((x) => x.field === field)
check('blank ours + present theirs ⇒ fill', f(entries[0], 'website')?.bucket === 'fill', JSON.stringify(f(entries[0], 'website')))
check('the fill carries the actual value', f(entries[0], 'website')?.theirs === 'https://casaverdevip.example/')
check('equal phones ⇒ agree, not conflict', f(entries[0], 'phone')?.bucket === 'agree')
check('different hosts ⇒ conflict', f(entries[1], 'website')?.bucket === 'conflict', JSON.stringify(f(entries[1], 'website')))
// Positional: a field Google left blank must produce no row at all, rather than
// a fill with an empty value that would render as an empty accept-checkbox.
check('field absent from Google ⇒ no diff row emitted', f(entries[1], 'rating') === undefined)
check('rating emitted as a fill when present', f(entries[0], 'rating')?.bucket === 'fill' && f(entries[0], 'rating')?.theirs === '4.8 (591 reviews)', JSON.stringify(f(entries[0], 'rating')))

// ─── shared-listing detection ───────────────────────────────────────────────
// Wild Whisk: two chamber rows collapsed onto one Google listing. Exactly one
// of them is wrong, and the diff must say so rather than fill both.
const m1 = row({ name: 'Wild Whisk Milkshake Bar', address: '1 A St', phone: '(202) 555-0001' })
const m2 = row({ name: 'The Wild Whisk Express', address: '2 B St', phone: '(202) 555-0002' })
const shared: Row = { name: 'The Wild Whisk Milkshake Bar Harborview', place_id: 'SAME', website: 'https://ww.example' }
const dup = buildDiff([m1, m2], { rows: [{ slug: 'm1', query: buildQuery(m1), place: shared }, { slug: 'm2', query: buildQuery(m2), place: shared }] })
check('both rows flag the shared listing', dup[0].shared_place_with[0] === m2.name && dup[1].shared_place_with[0] === m1.name, JSON.stringify(dup.map((d) => d.shared_place_with)))
check('a row does not list itself as a collision', dup[0].shared_place_with.includes(m1.name) === false)

// ─── no-match safety ────────────────────────────────────────────────────────
check('unmatched row produces no entry', buildDiff([c1], { rows: [{ slug: 's1', query: buildQuery(c1), place: null }] }).length === 0)


// A bucket with no DEFAULT entry makes every stored value read as "moved",
// which is exactly how the progress footer claimed 138 of 139 once before.
const rc = row({ name: 'X', address: '2710 N. Example Blvd.', phone: '(202) 555-0009' })
const rp: Row = { name: 'X', place_id: 'R', street: '2710 N Example Blvd Ste 100', phone: '+1 202-555-0009' }
const rd = buildDiff([rc], { rows: [{ slug: 'r1', query: buildQuery(rc), place: rp }] })
check('a more precise address buckets as refine, not conflict', rd[0].fields.find((x) => x.field === 'address')?.bucket === 'refine', JSON.stringify(rd[0].fields))
check('a refinement does not pull the card into the eyes-first queue', partition(rd).clean.length === 1)
check('accepting the postal form counts as reviewed', markReviewed({ r1: { address_postal: 'reject' } }, rd).r1._reviewed === true)
check('an untouched refine default is not counted as reviewed', markReviewed({ r1: { address: 'accept' } }, rd).r1._reviewed === undefined)

// ─── control precedence ─────────────────────────────────────────────────────
// Three controls can be live on one conflict row. Letting the text simply win
// dropped the tick from the record while leaving it ticked on screen, and a
// reload then restored the text without the tick.
check('text alone is an override', JSON.stringify(resolveChoice({ mine: '202-555-0000', radio: 'ours' })) === JSON.stringify({ choice: 'mine', value: '202-555-0000', also: 'ours' }))
check('text plus keep-both keeps the tick', JSON.stringify(resolveChoice({ mine: 'x', both: true, radio: 'ours' })) === JSON.stringify({ choice: 'mine', value: 'x', also: 'both' }))
check('keep-both alone stays the bare string', resolveChoice({ both: true, radio: 'ours' }) === 'both')
check('whitespace is not an override', resolveChoice({ mine: '   ', radio: 'theirs' }) === 'theirs')
check('a radio alone stays the bare string', resolveChoice({ radio: 'theirs' }) === 'theirs')
check('an unticked fill is a reject, not undefined', resolveChoice({ checkbox: false }) === 'reject')
check('a ticked fill is accept', resolveChoice({ checkbox: true }) === 'accept')
check('text beats an unticked fill checkbox', (resolveChoice({ mine: 'y', checkbox: false }) as any).choice === 'mine')
check('nothing set is undefined', resolveChoice({}) === undefined)
// The page serializes this exact function, so a browser-only reimplementation
// cannot drift from what these assertions pin.
check('the rule is serializable into the page', /function resolveChoice/.test(resolveChoice.toString()))

// ─── keep-both eligibility ──────────────────────────────────────────────────
// Two phone numbers can both be real; two zips cannot. "Keep both" must not
// become a way to dodge a decision on fields where one value is simply wrong.
check('phone/website/address offer keep-both', ['phone', 'website', 'address'].every((f) => KEEP_BOTH.has(f)))
check('zip/rating/hours/photos do not', ['zip', 'rating', 'hours', 'photos'].every((f) => !KEEP_BOTH.has(f)))


// ─── verify-first gate ──────────────────────────────────────────────────────
const mk = (o: Partial<Entry>) => ({ slug: 'x', name: 'x', google_name: 'x', confidence: 'strong', status: 'OPERATIONAL', shared_place_with: [], place_id: 'p', cid: '', fields: [], vendor_hints: [], ...o }) as Entry
check('weak match demands a verdict', needsVerdict(mk({ confidence: 'weak' })))
check('shared listing demands a verdict', needsVerdict(mk({ shared_place_with: ['Other'] })))
check('closed listing demands a verdict', needsVerdict(mk({ status: 'CLOSED_TEMPORARILY' })))
// A clean strong match must NOT be gated — 125 of 139 would otherwise sit in a
// queue demanding an answer to a question nobody asked.
check('strong + operational + unshared needs no verdict', needsVerdict(mk({})) === false)
check('probable alone does not gate', needsVerdict(mk({ confidence: 'probable' })) === false)


// ─── reviewed-vs-default ────────────────────────────────────────────────────
// The export writes untouched defaults too, so a 138-business file can be 22
// minutes of work. Only a value that DIFFERS from its default proves attention.
const rEntry = (slug: string, extra: Partial<Entry> = {}) => mk({ slug, fields: [{ field: 'website', ours: 'a', theirs: 'b', bucket: 'conflict' }, { field: 'hours', ours: '', theirs: 'h', bucket: 'fill' }], ...extra })
// Page order is needEyes (anything with a conflict) first, then clean.
const ents = ['e0', 'e1', 'e2', 'e3'].map((s) => rEntry(s))
const seeded = markReviewed({
  e0: { website: 'ours', hours: 'accept' },   // pure defaults
  e1: { website: 'theirs', hours: 'accept' }, // moved ⇒ definitely read
  e2: { website: 'ours', hours: 'accept' },   // defaults, but AFTER e1…
  e3: { website: 'ours', hours: 'accept' },
}, ents)
check('a card left entirely on defaults before the last touched one counts as read', seeded.e0._reviewed === true)
check('the touched card is marked', seeded.e1._reviewed === true)
check('defaults after the last touched card are NOT read', seeded.e2._reviewed === undefined && seeded.e3._reviewed === undefined, JSON.stringify(seeded))
// A rejected fill and a typed override are both positive evidence.
check('reject counts as touched', markReviewed({ e0: { hours: 'reject' } }, ents).e0._reviewed === true)
check('typed override counts as touched', markReviewed({ e0: { website: { choice: 'mine', value: 'x' } } }, ents).e0._reviewed === true)
// Nothing touched at all must not mark the whole file read.
const none = markReviewed({ e0: { website: 'ours', hours: 'accept' } }, ents)
// A field that used to be a conflict and is now an agreement renders no control;
// a value left over from the earlier diff must not read as attention.
const agreeEnt = mk({ slug: 'e0', fields: [{ field: 'address', ours: 'a', theirs: 'a', bucket: 'agree' }] })
check('a stale value on a now-agreeing field is not evidence', markReviewed({ e0: { address: 'ours' } }, [agreeEnt]).e0._reviewed === undefined)
// 'ours' is a conflict-bucket answer. On a field that is now a refinement it is
// a leftover from the previous diff shape, and counting it re-inflated the
// progress footer to 138 of 139 the moment `refine` was introduced.
check('a conflict-era answer on a refine field is not evidence', markReviewed({ r1: { address: 'ours' } }, rd).r1._reviewed === undefined)
check('an all-default file marks nothing reviewed', none.e0._reviewed === undefined, JSON.stringify(none))

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
