/**
 * Reconcile the Google Places pull against what the campaign already holds.
 *
 * Nothing here writes to any existing campaign output. It produces a diff and a
 * decision surface; applying a decision is a separate, explicit act. That split
 * is the whole request — "don't overwrite any info, let's diff and decide".
 *
 * Four buckets per field:
 *   fill     — we're blank, Google has it. No decision needed; it's pure gain.
 *   agree    — both present and equivalent. Confidence signal only.
 *   refine   — same place, theirs is more precise (`Ste 100`, `Unit 7`). Not a
 *              conflict and not nothing: it is the *postal* form of an address
 *              whose customer-facing form we already hold, so it lands in a
 *              second field rather than overwriting the pretty-print one.
 *   conflict — both present and different. The only bucket that needs eyes.
 *
 * Match confidence is computed independently of the buckets, because a `fill`
 * from a row that matched the WRONG business is worse than no fill at all —
 * `Pelican Fish Co.` resolves to `Mr. Marlin Seafood Market & Grill`, which
 * may be a rebrand or may be a different restaurant entirely. Those are marked
 * `weak` and quarantined from the accept-all path.
 */

import { readFileSync, writeFileSync } from 'fs'
import { fileURLToPath } from 'node:url'
import { join } from 'path'

import { buildQuery, dig, norm, type CampaignRow, type Row } from './google-places.js'
import { loadCampaign } from './enrich-google.js'

const PULL = join('output', 'campaign', 'google-places.json')
const OUT_JSON = join('output', 'campaign', 'google-diff.json')
const OUT_HTML = join('output', 'google-diff.html')

// ─── value normalisation ────────────────────────────────────────────────────

/**
 * Google wraps outbound links in a redirect: `/url?q=<real>&opi=…&usg=…`.
 * The `q` param is the only part worth keeping — the rest is tracking that goes
 * stale within days. Some values arrive double-encoded (`%3F` for `?`).
 */
export function unwrapGoogleUrl(raw: string): string {
  let u = (raw || '').trim()
  if (!u) return ''
  if (u.startsWith('/url?') || u.startsWith('http') === false) {
    const m = /[?&]q=([^&]+)/.exec(u)
    if (m) u = decodeURIComponent(m[1])
  }
  // A bare `%3F`/`%26` in an otherwise-plain URL means the whole string was
  // encoded once too often; decoding twice would corrupt legitimate escapes,
  // so only unpick the query delimiters.
  if (!u.includes('?') && u.includes('%3F')) u = u.replace(/%3F/g, '?').replace(/%26/g, '&').replace(/%3D/g, '=')
  return u
}

/** Compare websites at the host level — `http` vs `https`, `www.`, and a
 *  trailing path are not disagreements worth an operator's attention. */
export function host(u: string): string {
  const s = unwrapGoogleUrl(u)
  if (!s) return ''
  return s.replace(/^https?:\/\//i, '').split('/')[0].replace(/^www\./i, '').toLowerCase()
}

/** Google returns `{"Monday":["11AM-10PM"],…}`; the board stores a flat string. */
export function hoursToText(wh: unknown): string {
  if (!wh || typeof wh !== 'object') return ''
  const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
  const o = wh as Record<string, string[]>
  return days.filter((d) => o[d]?.length).map((d) => `${d.slice(0, 3)} ${o[d].join(', ')}`).join(' | ')
}

// ─── match confidence ───────────────────────────────────────────────────────

export type Confidence = 'strong' | 'probable' | 'weak'

/**
 * `strong`  — phone digits match. Unambiguous; a shared 10-digit number is not
 *             a coincidence on a 139-row corpus.
 * `probable`— phones differ or are absent, but one name contains the other
 *             (`Summit Steakhouse & Seafood` → `Summit Steakhouse and Seafood`).
 * `weak`    — neither holds. Could be a rebrand, could be the wrong business.
 */
export function confidence(c: CampaignRow, p: Row): Confidence {
  const cp = dig(c.phone)
  const gp = dig(p.phone)
  if (cp && gp && cp === gp) return 'strong'
  const cn = nameKey(c.name)
  const gn = nameKey(p.name)
  if (cn && gn && (cn.includes(gn) || gn.includes(cn))) return 'probable'
  return 'weak'
}

/**
 * Name key for match confidence only — deliberately NOT the `norm()` used for
 * lookup, which must stay stable. Three differences are cosmetic on this corpus
 * and would otherwise force a real match down to `weak`:
 *   `&` vs `and`  — `Summit Steakhouse & Seafood` / `Summit Steakhouse and Seafood`
 *   accents       — `Market Square Crêpes of SC, LLC` / `Market Square Crepes`
 *   legal suffixes— `Gull Saloon LLC`, `Pelican Fish Co.`
 * Nothing descriptive is stripped: `Maple Blossom Restaurant and Bar` vs
 * `Maple Blossom Cafe` must stay weak — that is a genuine identity question.
 */
export function nameKey(s: unknown): string {
  return String(s ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(llc|l l c|inc|incorporated|co|corp|ltd|the|of)\b/g, ' ')
    .replace(/\s+/g, '')
}

/**
 * Street-address comparison key. The chamber writes `100 N. Demo Hwy.`; Google
 * writes `100 N Demo Hwy Ste 100`. Naive `norm()` calls that a conflict, and
 * did so 53 times out of 139 — more adjudication than phone and website
 * combined, most of it punctuation and suite numbers rather than disagreement.
 *
 * What this deliberately does NOT do: reconcile different street names for the
 * same road (`200 Hwy 17 N` vs `200 N Demo Hwy`). Those are left as
 * conflicts — a human knows they are the same road; a regex guessing that would
 * silently merge two genuinely different addresses somewhere else in the list.
 */
const ABBR: Record<string, string> = {
  highway: 'hwy', road: 'rd', street: 'st', avenue: 'ave', boulevard: 'blvd',
  drive: 'dr', lane: 'ln', court: 'ct', circle: 'cir', parkway: 'pkwy',
  place: 'pl', terrace: 'ter', trail: 'trl', route: 'rte', business: 'bus',
  north: 'n', south: 's', east: 'e', west: 'w',
  first: '1st', second: '2nd', third: '3rd', fourth: '4th', fifth: '5th',
  sixth: '6th', seventh: '7th', eighth: '8th', ninth: '9th', tenth: '10th',
}
const DIRS = new Set(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'])

/**
 * `addrKey` plus the designators it threw away. The residue is what makes the
 * postal form postal: `Ste 100`, `Unit 7`, `ANC-3`. Deriving it here rather
 * than with a second regex is deliberate — a standalone \b[a-z]{1,4}-\d+\b
 * pattern cannot tell `ANC-3` (a bay) from `US-17` (a road), and calls the
 * latter a suite. Here `US-17` never enters the residue because addrKey keeps
 * it, as `us17`.
 */
export function addrParts(s: unknown): { key: string; residue: string[] } {
  let t = String(s ?? '').toLowerCase()
  // "2000 Grand Mall Cir - Management Office" — a trailing aside, not an address.
  t = t.replace(/\s-\s.*$/, '')
  // Suite / unit designators, however written. Captured, not merely dropped —
  // and captured BEFORE the comma-segment pick below, because the chamber
  // writes them in their own segment ("3540 Sample Blvd., Unit C") and
  // that segment has no street number to survive the pick.
  const residue: string[] = []
  // "Ste 7", "Unit 7" and "#7" are one designator written three ways; the
  // marker word is noise, the identifier is the data.
  const keep = (m: string) => {
    const id = m.toLowerCase().replace(/\b(ste|suite|unit|apt|apartment|bldg|building|rm|room|fl|floor)\b/g, '').replace(/[^a-z0-9]+/g, '')
    if (id) residue.push(id)
    return ' '
  }
  t = t.replace(/\b(ste|suite|unit|apt|apartment|bldg|building|rm|room|fl|floor)\b.*$/, keep)
  t = t.replace(/#\s*\S+/g, keep)
  // Hyphenated bay/building codes Google appends: "ANC-3", "B-2".
  t = t.replace(/\s[a-z]{1,4}-\d+\s*$/, keep)
  // "Inside Luigi Pizzeria, 308 N Example Blvd" — Google prefixes descriptions.
  // Keep the last comma-segment that has both a number and a word.
  const segs = t.split(',').map((x) => x.trim()).filter(Boolean)
  const real = segs.filter((x) => /\d/.test(x) && /[a-z]{2}/.test(x))
  if (real.length) t = real[real.length - 1]
  t = t.replace(/&/g, ' ')
  t = t.replace(/[^a-z0-9]+/g, ' ').trim()
  // "US Hwy 17" and "US-17" are the same road.
  t = t.replace(/\bu s\b/g, 'us').replace(/\bus (?:hwy|highway|rte|route) /g, 'us ')
  let toks = t.split(' ').filter(Boolean).map((x) => ABBR[x] ?? x)
  // Trailing bare designators: "ANC-3", "A&B" -> "a b", "1401 S Demo Hwy B".
  // A trailing lone letter is a bay ("Demo Hwy B") unless it is a compass
  // direction, which is part of the address ("1205 Hwy 17 N").
  while (toks.length > 2 && /^[a-z]$/.test(toks[toks.length - 1]) && !DIRS.has(toks[toks.length - 1])) residue.push(toks.pop()!)
  // "16 S Example Blvd" and "16 Example Blvd S" are one address written two ways.
  const dirs = toks.filter((x) => DIRS.has(x)).sort()
  const rest = toks.filter((x) => !DIRS.has(x))
  return { key: [...rest, ...dirs].join(''), residue }
}

/** Normalised street-address key used to compare addresses. */
export function addrKey(s: unknown): string { return addrParts(s).key }

/**
 * True when both strings name the same place and `b` carries a designator `a`
 * lacks — Google's `Ste 100` on top of the chamber's street line. That is not a
 * conflict to adjudicate and not an agreement to discard; it is the deliverable
 * (postal) form of an address whose pretty-print form we already hold.
 */
export function isRefinement(a: string, b: string): boolean {
  const A = addrParts(a); const B = addrParts(b)
  if (A.key !== B.key) return false
  return B.residue.some((x) => !A.residue.includes(x))
}

/**
 * What a row's controls mean when more than one is set. Three controls can be
 * live at once on a conflict row — the ours/Google radio, the "keep both" tick,
 * and the free-text override — and the first version of this simply let the
 * text win, returning `{choice:'mine'}` and silently dropping the tick. The
 * checkbox stayed visibly ticked, so the page and the exported file disagreed,
 * and a reload restored the text without the tick: the page quietly changed its
 * own mind between sessions.
 *
 * They are not rivals. "Both of these are real AND here is the third value I
 * verified" is a coherent thing to say on a phone number, so `also` carries
 * whatever the other controls still assert. The simple cases keep their bare
 * string form — the export shape only grows when a row actually needs it.
 *
 * Serialized into the page with `.toString()` rather than reimplemented there,
 * so there is exactly one copy of this rule to get wrong.
 */
export function resolveChoice(i: { mine?: string; both?: boolean; checkbox?: boolean | null; radio?: string }): unknown {
  const mine = (i.mine || '').trim()
  if (mine) {
    const also = i.both ? 'both' : i.radio
    return also ? { choice: 'mine', value: mine, also } : { choice: 'mine', value: mine }
  }
  if (i.both) return 'both'
  if (i.checkbox !== undefined && i.checkbox !== null) return i.checkbox ? 'accept' : 'reject'
  return i.radio
}

// ─── the diff ───────────────────────────────────────────────────────────────

export type Bucket = 'fill' | 'agree' | 'conflict' | 'refine'

export interface FieldDiff {
  field: string
  ours: string
  theirs: string
  bucket: Bucket
}

export interface Entry {
  slug: string
  name: string
  google_name: string
  confidence: Confidence
  /** OPERATIONAL / CLOSED_TEMPORARILY / CLOSED_PERMANENTLY */
  status: string
  /** Set when >1 chamber row resolved to the same Google listing. */
  shared_place_with: string[]
  place_id: string
  cid: string
  fields: FieldDiff[]
  /** Ordering / reservation hosts — a vendor fingerprint the website never showed. */
  vendor_hints: string[]
}

const CMP: { field: string; ours: (c: CampaignRow) => string; theirs: (p: Row) => string; eq?: (a: string, b: string) => boolean; refines?: (a: string, b: string) => boolean }[] = [
  { field: 'website', ours: (c) => c.website, theirs: (p) => unwrapGoogleUrl(String(p.website ?? '')), eq: (a, b) => host(a) === host(b) },
  { field: 'phone', ours: (c) => c.phone, theirs: (p) => String(p.phone ?? ''), eq: (a, b) => dig(a) === dig(b) },
  { field: 'address', ours: (c) => c.address, theirs: (p) => String(p.street ?? ''), eq: (a, b) => addrKey(a) === addrKey(b), refines: isRefinement },
  { field: 'zip', ours: (c) => c.zip, theirs: (p) => String(p.postal_code ?? '') },
  { field: 'menu_link', ours: () => '', theirs: (p) => unwrapGoogleUrl(String(p.menu_link ?? '')) },
  { field: 'hours', ours: () => '', theirs: (p) => hoursToText(p.working_hours) },
  { field: 'rating', ours: () => '', theirs: (p) => (p.rating ? `${p.rating} (${p.reviews ?? 0} reviews)` : '') },
  { field: 'photos', ours: () => '', theirs: (p) => (p.photos_count ? String(p.photos_count) : '') },
]

/** Hosts in order/reservation links are POS-vendor tells the site never exposed. */
export function vendorHints(p: Row): string[] {
  const raw = [p.order_links, p.reservation_links, p.booking_appointment_link].flatMap((v) =>
    Array.isArray(v) ? v.map(String) : v ? [String(v)] : [],
  )
  const hosts = new Set<string>()
  for (const l of raw) {
    const h = host(unwrapGoogleUrl(l))
    if (h) hosts.add(h)
  }
  return [...hosts]
}

/** Compare each campaign row with its Google listing and bucket every field. */
export function buildDiff(campaign: CampaignRow[], pull: { rows: { slug: string; query: string; place: Row | null }[] }): Entry[] {
  const byQuery = new Map(pull.rows.map((r) => [r.query, r]))
  const placeUse = new Map<string, string[]>()
  for (const c of campaign) {
    const p = byQuery.get(buildQuery(c))?.place
    const id = String(p?.place_id ?? '')
    if (id) placeUse.set(id, [...(placeUse.get(id) ?? []), c.name])
  }

  const out: Entry[] = []
  for (const c of campaign) {
    const hit = byQuery.get(buildQuery(c))
    const p = hit?.place
    if (!p) continue
    const fields: FieldDiff[] = []
    for (const cmp of CMP) {
      const ours = (cmp.ours(c) || '').trim()
      const theirs = (cmp.theirs(p) || '').trim()
      if (!theirs) continue
      if (!ours) fields.push({ field: cmp.field, ours, theirs, bucket: 'fill' })
      else {
        const same = cmp.eq ? cmp.eq(ours, theirs) : norm(ours) === norm(theirs)
        const refined = same && cmp.refines?.(ours, theirs) === true
        fields.push({ field: cmp.field, ours, theirs, bucket: refined ? 'refine' : same ? 'agree' : 'conflict' })
      }
    }
    const id = String(p.place_id ?? '')
    out.push({
      slug: hit!.slug,
      name: c.name,
      google_name: String(p.name ?? ''),
      confidence: confidence(c, p),
      status: String(p.business_status ?? ''),
      shared_place_with: (placeUse.get(id) ?? []).filter((n) => n !== c.name),
      place_id: id,
      cid: String(p.cid ?? ''),
      fields,
      vendor_hints: vendorHints(p),
    })
  }
  return out
}

/**
 * Conflict fields where the two values are not necessarily rivals — a business
 * can legitimately hold both, and forcing a pick would destroy real data:
 *   phone   — chamber number is often the owner's cell or an old line, Google's
 *             is the one that rings the host stand. Both are worth dialling;
 *             27 of the 139 differ, several by area code.
 *   website — the marketing site and the ordering site are frequently distinct.
 *   address — a second location, which the board already models as `address2`.
 * Deliberately excluded: zip, rating, photos, hours. Two values there mean one
 * is simply wrong, so "keep both" would be a way to avoid deciding.
 */
export const KEEP_BOTH = new Set(['phone', 'website', 'address'])

// ─── HTML ───────────────────────────────────────────────────────────────────

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]!))

/**
 * Cards that must not be applied on the strength of the match alone. A weak
 * match may be a rebrand or may be a different restaurant; a shared listing
 * means one of two rows is definitely wrong; a closed listing needs a look
 * before anyone drips it. Each gets an explicit same/different/unsure verdict,
 * and weak-match fills start UNTICKED so nothing lands by default.
 */
export function needsVerdict(e: Entry): boolean {
  return e.confidence === 'weak' || e.shared_place_with.length > 0 || (!!e.status && e.status !== 'OPERATIONAL')
}

/**
 * Page order, shared with the seed loader so "how far did they get" can be
 * computed against the order they actually saw.
 */
export function partition(entries: Entry[]): { needEyes: Entry[]; clean: Entry[] } {
  const needEyes = entries.filter((e) => e.fields.some((f) => f.bucket === 'conflict') || needsVerdict(e))
  return { needEyes, clean: entries.filter((e) => !needEyes.includes(e)) }
}

function html(entries: Entry[], seed: Record<string, unknown> = {}): string {
  const count = (b: Bucket, f?: string) => entries.reduce((n, e) => n + e.fields.filter((x) => x.bucket === b && (!f || x.field === f)).length, 0)
  const { needEyes, clean } = partition(entries)

  const card = (e: Entry) => {
    const conf = e.fields.filter((f) => f.bucket === 'conflict')
    const fill = e.fields.filter((f) => f.bucket === 'fill')
    const refine = e.fields.filter((f) => f.bucket === 'refine')
    const flags: string[] = []
    if (e.confidence === 'weak') flags.push(`<span class="flag bad">weak match — Google returned “${esc(e.google_name)}”; confirm it is the same business before accepting anything</span>`)
    else if (e.confidence === 'probable') flags.push(`<span class="flag warn">probable match — “${esc(e.google_name)}”, name-based (phones differ)</span>`)
    if (e.status && e.status !== 'OPERATIONAL') flags.push(`<span class="flag bad">Google says ${esc(e.status.replace('_', ' ').toLowerCase())} — verify before any outreach</span>`)
    if (e.shared_place_with.length) flags.push(`<span class="flag bad">same Google listing as ${esc(e.shared_place_with.join(', '))} — one of these rows is matched wrong</span>`)
    return `<article class=card data-slug="${esc(e.slug)}">
  <h3>${esc(e.name)}${e.google_name && norm(e.google_name) !== norm(e.name) ? ` <span class=alias>→ ${esc(e.google_name)}</span>` : ''}</h3>
  ${flags.join('')}
  ${e.vendor_hints.length ? `<p class=hint>ordering/booking via <b>${esc(e.vendor_hints.join(', '))}</b> — vendor tell the website never showed</p>` : ''}
  ${needsVerdict(e) ? `<div class="sec verdict">
    <h4>Verify first — is this the same business?</h4>
    <div class=vrow>
      ${[['same', 'yes, same business'], ['different', 'no, wrong business'], ['unsure', 'could not tell']].map(([v, label]) => `
      <label class="opt vopt v-${v}"><input type=radio name="${esc(e.slug)}:_verdict" value="${v}"> <em>${label}</em></label>`).join('')}
    </div>
  </div>` : ''}
  ${conf.length ? `<div class=sec><h4>Conflicts — pick one${conf.some((f) => KEEP_BOTH.has(f.field)) ? ', tick “keep both”' : ''}, or type your own</h4>${conf.map((f) => `
    <div class=row><span class=fld>${esc(f.field)}</span>
      <label class=opt><input type=radio name="${esc(e.slug)}:${esc(f.field)}" value="ours" checked> <span class=v>${esc(f.ours)}</span> <em>ours</em></label>
      <label class=opt><input type=radio name="${esc(e.slug)}:${esc(f.field)}" value="theirs"> <span class=v>${esc(f.theirs)}</span> <em>Google</em></label>
      ${KEEP_BOTH.has(f.field) ? `<label class="opt both" title="Google's value is the published, customer-facing one; ours came off a chamber membership form and is often the owner's direct line"><input type=checkbox data-both="${esc(e.slug)}:${esc(f.field)}"> <em>keep both</em> <span class=note>ours → owner/filing contact</span></label>` : ''}
      <input class=mine data-mine="${esc(e.slug)}:${esc(f.field)}" placeholder="or the correct ${esc(f.field)} you verified">
    </div>`).join('')}</div>` : ''}
  ${refine.length ? `<div class="sec refine"><h4>More precise — keep as the postal form</h4>${refine.map((f) => `
    <div class=row><span class=fld>${esc(f.field)}_postal</span>
      <label class=opt><input type=checkbox name="${esc(e.slug)}:${esc(f.field)}_postal" checked> <span class=v>${esc(f.theirs)}</span></label>
      <span class=note>same place as <b>${esc(f.ours)}</b>, which stays the customer-facing form</span>
    </div>`).join('')}</div>` : ''}
  ${fill.length ? `<div class=sec><h4>Fills — we had nothing</h4>${fill.map((f) => `
    <div class=row><span class=fld>${esc(f.field)}</span>
      <label class=opt><input type=checkbox name="${esc(e.slug)}:${esc(f.field)}"${e.confidence === 'weak' ? '' : ' checked'}> <span class=v>${esc(f.theirs)}</span></label>
      <input class=mine data-mine="${esc(e.slug)}:${esc(f.field)}" placeholder="or the correct ${esc(f.field)} you verified">
    </div>`).join('')}</div>` : ''}
  <div class=sec><h4>Anything else you found</h4>
    <textarea data-note="${esc(e.slug)}" rows=2 placeholder="owner name, gate code, who to ask for, why this listing is wrong — free text, exported with the rest"></textarea>
  </div>
  ${e.place_id ? `<p class=links><a href="https://www.google.com/maps/place/?q=place_id:${esc(e.place_id)}" target=_blank>listing</a>${e.cid ? ` · <a href="https://maps.google.com/?cid=${esc(e.cid)}" target=_blank>photos</a>` : ''}</p>` : ''}
</article>`
  }

  return `<!doctype html><meta charset=utf-8><title>Google reconcile — chamber campaign</title>
<meta name=viewport content="width=device-width,initial-scale=1">
<style>
:root{--bg:#0e1116;--card:#161b22;--line:#2a313c;--ink:#e6edf3;--dim:#8b949e;--ok:#3fb950;--warn:#d29922;--bad:#f85149;--acc:#58a6ff}
*{box-sizing:border-box}body{margin:0;padding:18px;background:var(--bg);color:var(--ink);font:14px/1.5 ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
h1{font-size:19px;margin:0 0 4px}
.sub{color:var(--dim);margin:0 0 16px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px;margin-bottom:20px}
.tile{background:var(--card);border:1px solid var(--line);border-radius:9px;padding:10px 12px}
.tile b{display:block;font-size:22px;line-height:1.15}
.tile span{color:var(--dim);font-size:12px}
h2{font-size:15px;margin:22px 0 8px;padding-bottom:6px;border-bottom:1px solid var(--line)}
h2 small{color:var(--dim);font-weight:400}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px 14px;margin-bottom:10px}
.card h3{font-size:14px;margin:0 0 6px}
.alias{color:var(--dim);font-weight:400}
.flag{display:block;font-size:12px;margin:4px 0;padding:5px 8px;border-radius:6px}
.flag.bad{background:#3d1418;color:#ff9b95;border:1px solid #5c1d22}
.flag.warn{background:#3a2c08;color:#e3b341;border:1px solid #5c470f}
.hint{font-size:12px;color:var(--acc);margin:6px 0}
.note{font-size:11px;color:var(--dim)}
.sec.refine h4{color:var(--dim)}
.sec{margin-top:8px}
.sec h4{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--dim);margin:8px 0 4px;font-weight:600}
.row{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px;padding:4px 0;border-top:1px solid #20262e}
.fld{min-width:74px;color:var(--dim);font-size:12px}
.opt{display:flex;align-items:baseline;gap:5px;cursor:pointer;max-width:100%}
.opt .v{word-break:break-all}
.opt em{color:var(--dim);font-size:11px;font-style:normal}
.opt.both{margin-left:auto;white-space:nowrap}
.opt.both em{color:var(--ok)}
/* When "keep both" is on, the either/or radios are moot — grey them so the row
   reads as settled rather than as a pick you still owe. */
.row.kept .opt:not(.both){opacity:.45}
.row.kept .opt:not(.both) input{pointer-events:none}
.links{margin:8px 0 0;font-size:12px}
.links a{color:var(--acc)}
/* Free-text override. Takes precedence over every other control on its row —
   what the operator verified on the phone beats both stored guesses. */
.mine{flex:1 1 190px;min-width:150px;background:#0d1117;color:var(--ink);border:1px solid var(--line);border-radius:6px;padding:4px 7px;font:inherit;font-size:12px}
.mine::placeholder{color:#5c6470}
.mine:not(:placeholder-shown){border-color:var(--ok);background:#0d1a10}
.row.overridden .opt{opacity:.4}
.row.overridden .opt input{pointer-events:none}
textarea[data-note]{width:100%;background:#0d1117;color:var(--ink);border:1px solid var(--line);border-radius:6px;padding:6px 8px;font:inherit;font-size:12px;resize:vertical}
textarea[data-note]:not(:placeholder-shown){border-color:var(--ok)}
.verdict{border:1px solid #5c470f;background:#241c07;border-radius:8px;padding:8px 10px;margin-top:8px}
.verdict h4{margin-top:0;color:#e3b341}
.vrow{display:flex;flex-wrap:wrap;gap:14px}
.vopt em{font-size:12px}
.vopt input:checked+em{color:var(--ink);font-weight:600}
.v-same input:checked+em{color:var(--ok)}
.v-different input:checked+em{color:var(--bad)}
.card.unresolved{border-left:3px solid var(--warn)}
.card.resolved{border-left:3px solid var(--ok)}
/* An untouched card is NOT a decided one. Say so on its face, so a full-looking
   export can never be mistaken for a completed pass. */
.card:not(.reviewed){opacity:.72}
.card:not(.reviewed) h3::after{content:'not reviewed';margin-left:8px;padding:1px 6px;border-radius:20px;background:#3a2c08;color:#e3b341;font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;vertical-align:middle}
.bar{position:sticky;bottom:0;display:flex;gap:8px;padding:10px 0;background:linear-gradient(transparent,var(--bg) 25%)}
button{background:#21262d;color:var(--ink);border:1px solid var(--line);border-radius:7px;padding:8px 13px;font:inherit;cursor:pointer}
button.p{background:#1f6feb;border-color:#1f6feb}
.imp{background:#21262d;border:1px solid var(--line);border-radius:7px;padding:8px 13px;cursor:pointer;font-size:14px}
.prog{align-self:center;color:var(--dim);font-size:12px}
</style>
<h1>Google reconcile — chamber campaign</h1>
<p class=sub>${entries.length} businesses pulled from Google Places. <b>Nothing has been written to the campaign.</b> Every box saves as you type — close the tab and come back.</p>
<div class=tiles>
  <div class=tile><b>${count('fill')}</b><span>fills — we were blank</span></div>
  <div class=tile><b>${count('conflict')}</b><span>conflicts — need a pick</span></div>
  <div class=tile><b>${count('agree')}</b><span>agree — confirms what we hold</span></div>
  <div class=tile><b>${count('fill', 'website')}</b><span>new websites</span></div>
  <div class=tile><b>${count('fill', 'menu_link')}</b><span>menu links</span></div>
  <div class=tile><b>${entries.filter(needsVerdict).length}</b><span>need verifying</span></div>
</div>
<h2>Needs your eyes <small>${needEyes.length} of ${entries.length}</small></h2>
${needEyes.map(card).join('')}
<h2>Clean — fills only, strong match <small>${clean.length}</small></h2>
${clean.map(card).join('')}
<div class=bar>
  <button class=p id=next>Next unreviewed</button>
  <button id=dl>Download decisions</button>
  <label class=imp><input type=file id=imp accept=".json" hidden>Load a file</label>
  <button id=all>Accept all fills</button>
  <button id=none>Reject all fills</button>
  <span id=prog class=prog></span>
</div>
<script>
const q=s=>document.querySelectorAll(s);
const KEY='ps:google-reconcile';
// Work is saved on every keystroke and restored on load. Before this existed, a
// reload mid-review threw the session away — the operator got 138 businesses in
// and had to trust a downloaded file to not be lost.
const SEED=${JSON.stringify(seed).replace(/</g, '\\u003c')};
let state=(()=>{try{return JSON.parse(localStorage.getItem(KEY))||SEED}catch(e){return SEED}})();
const save=()=>{try{localStorage.setItem(KEY,JSON.stringify(state))}catch(e){console.warn('save failed',e)}};
const put=(s,f,v)=>{(state[s]??={})[f]=v;save();paint()};

// Resolve one field from its controls. Order is the precedence rule: a typed
// override beats "keep both", which beats the either/or pick.
const resolveChoice=${resolveChoice.toString()};
function readField(slug,field){
 const sel=s=>document.querySelector(s+'="'+slug+':'+field+'"]');
 const mine=sel('[data-mine'),both=sel('[data-both'),cb=sel('input[type=checkbox][name');
 const r=document.querySelector('input[type=radio][name="'+slug+':'+field+'"]:checked');
 return resolveChoice({mine:mine?mine.value:'',both:!!(both&&both.checked),checkbox:cb?cb.checked:undefined,radio:r?r.value:undefined})}

function sync(el){
 const key=el.dataset.mine||el.dataset.both||el.name;
 if(el.dataset.note!==undefined){put(el.dataset.note,'_note',el.value.trim());return}
 if(!key)return;
 const[slug,field]=key.split(':');
 // Touching anything on a card counts as having read it — including a
 // deliberate "leave it on ours". Without this the export cannot tell a
 // decision from a default.
 (state[slug]??={})._reviewed=true;
 if(field==='_verdict'){put(slug,'_verdict',el.value);return}
 put(slug,field,readField(slug,field))}

// Restore every control from state.
function hydrate(){
 for(const[slug,fields]of Object.entries(state)){
  for(const[field,v]of Object.entries(fields||{})){
   if(field==='_note'){const t=document.querySelector('[data-note="'+slug+'"]');if(t)t.value=v||'';continue}
   if(field==='_verdict'){const r=document.querySelector('input[name="'+slug+':_verdict"][value="'+v+'"]');if(r)r.checked=true;continue}
   if(v&&typeof v==='object'&&v.choice==='mine'){
    const m=document.querySelector('[data-mine="'+slug+':'+field+'"]');if(m)m.value=v.value||'';
    if(v.also==='both'){const b=document.querySelector('[data-both="'+slug+':'+field+'"]');if(b)b.checked=true}
    else if(v.also){const rr=document.querySelector('input[type=radio][name="'+slug+':'+field+'"][value="'+v.also+'"]');if(rr)rr.checked=true}
    continue}
   if(v==='both'){const b=document.querySelector('[data-both="'+slug+':'+field+'"]');if(b)b.checked=true;continue}
   if(v==='accept'||v==='reject'){const c=document.querySelector('input[type=checkbox][name="'+slug+':'+field+'"]');if(c)c.checked=(v==='accept');continue}
   const r=document.querySelector('input[type=radio][name="'+slug+':'+field+'"][value="'+v+'"]');if(r)r.checked=true}}
 paint()}

// Row/card affordances + the progress readout.
function paint(){
 q('.row').forEach(row=>{
  const m=row.querySelector('.mine');
  row.classList.toggle('overridden',!!(m&&m.value.trim()));
  const b=row.querySelector('[data-both]');
  row.classList.toggle('kept',!!(b&&b.checked))});
 let need=0,done=0,seen=0,total=0;
 q('.card').forEach(c=>{
  total++;
  const slug=c.dataset.slug;
  const reviewed=!!state[slug]?._reviewed;
  if(reviewed)seen++;
  c.classList.toggle('reviewed',reviewed);
  const v=c.querySelector('input[name$=":_verdict"]');
  if(!v)return;
  need++;
  const picked=c.querySelector('input[name$=":_verdict"]:checked');
  if(picked)done++;
  c.classList.toggle('unresolved',!picked);
  c.classList.toggle('resolved',!!picked)});
 const notes=Object.values(state).filter(x=>x&&x._note).length;
 const mine=Object.values(state).reduce((n,x)=>n+Object.values(x||{}).filter(v=>v&&v.choice==='mine').length,0);
 document.getElementById('prog').textContent=seen+'/'+total+' reviewed · '+done+'/'+need+' verified · '+mine+' typed in · '+notes+' notes — saved automatically'}

// Resume where you stopped: the first card you have not touched.
document.getElementById('next').onclick=()=>{
 const c=[...q('.card')].find(x=>!state[x.dataset.slug]?._reviewed);
 if(!c)return alert('Every card has been reviewed.');
 c.scrollIntoView({behavior:'smooth',block:'center'});
 c.style.outline='2px solid var(--acc)';setTimeout(()=>c.style.outline='',1800)};

document.addEventListener('input',e=>sync(e.target));
document.addEventListener('change',e=>sync(e.target));
document.getElementById('all').onclick=()=>{q('input[type=checkbox][name]').forEach(c=>{c.checked=true;sync(c)})};
document.getElementById('none').onclick=()=>{q('input[type=checkbox][name]').forEach(c=>{c.checked=false;sync(c)})};
document.getElementById('imp').onchange=async e=>{
 const f=e.target.files[0];if(!f)return;
 try{const merged=JSON.parse(await f.text());
  for(const[s,fields]of Object.entries(merged))state[s]={...(state[s]||{}),...fields};
  save();hydrate();alert('Loaded '+Object.keys(merged).length+' businesses.')}
 catch(err){alert('Could not read that file: '+err.message)}};
document.getElementById('dl').onclick=()=>{
 const b=new Blob([JSON.stringify(state,null,2)],{type:'application/json'});
 const a=document.createElement('a');a.href=URL.createObjectURL(b);a.download='google-reconcile-decisions.json';a.click()};

// Seed any field the operator has never touched with its default, so the export
// is complete rather than sparse.
q('input[type=radio]:checked,input[type=checkbox][name]').forEach(el=>{
 const[slug,field]=el.name.split(':');
 if(state[slug]?.[field]===undefined)(state[slug]??={})[field]=readField(slug,field)});
save();hydrate();
</script>`
}

// ─── CLI ────────────────────────────────────────────────────────────────────

/**
 * A decisions file the operator has already exported. Rebuilding the page must
 * not cost them the pass they already made — the browser's localStorage wins if
 * it has anything, and this is the fallback for a fresh browser or a new node.
 */
const SEED = join('input', 'google-reconcile-decisions.json')

/** Defaults the page ships with, per bucket. A value equal to its default is
 *  indistinguishable from "never looked at". */
/** Values each bucket's controls can actually emit. Anything else is a
 * leftover from a previous diff shape, not a decision. */
const LEGAL: Record<Bucket, Set<string>> = {
  conflict: new Set(['ours', 'theirs', 'both']),
  fill: new Set(['accept', 'reject', 'both']),
  refine: new Set(['accept', 'reject']),
  agree: new Set([]),
}
const DEFAULT: Record<Bucket, string> = { conflict: 'ours', fill: 'accept', refine: 'accept', agree: '' }

/**
 * Mark how far the operator actually got.
 *
 * The export writes every field including untouched defaults, so a file with
 * 138 businesses in it can represent 22 minutes of work — which is exactly what
 * happened. The only positive evidence of attention is a value that DIFFERS
 * from its default ('theirs', 'both', 'reject', or a typed override).
 *
 * Review runs top-to-bottom, so everything above the last such card was seen
 * too — including cards deliberately left on their default. We mark that prefix
 * `_reviewed` and leave the remainder unmarked, so the page can show honest
 * progress and the apply step can refuse to act on a default nobody read.
 */
export function markReviewed(seed: Record<string, any>, entries: Entry[]): Record<string, any> {
  const bucketOf = new Map(entries.map((e) => [e.slug, new Map(e.fields.map((f) => [f.field, f.bucket]))]))
  const order = [...partition(entries).needEyes, ...partition(entries).clean].map((e) => e.slug)
  const pos = new Map(order.map((s, i) => [s, i]))

  let last = -1
  for (const [slug, fields] of Object.entries(seed)) {
    const b = bucketOf.get(slug)
    if (!b) continue
    const moved = Object.entries(fields ?? {}).some(([f, v]) => {
      if (f.startsWith('_')) return true
      // `address_postal` is the refine control for `address`; its bucket lives
      // under the base field name.
      const bk = b.get(f.replace(/_postal$/, ''))
      // An `agree` field renders no control, so a stored value for one is a
      // leftover from an earlier diff — not evidence anybody looked. Counting
      // it claimed 138 of 139 reviewed the moment the address normalizer
      // turned 21 conflicts into agreements.
      if (!bk || bk === 'agree') return false
      // …and neither is a value the current bucket cannot produce. An address
      // that used to be a `conflict` and is now a `refine` still carries the
      // stored string 'ours', which is not one of this bucket's options.
      if (typeof v === 'string' && !LEGAL[bk].has(v)) return false
      return v !== DEFAULT[bk]
    })
    if (moved) last = Math.max(last, pos.get(slug) ?? -1)
  }
  if (last < 0) return seed
  for (const [slug, i] of pos) if (i <= last && seed[slug]) seed[slug]._reviewed = true
  return seed
}

function loadSeed(entries: Entry[]): Record<string, unknown> {
  try {
    const s = markReviewed(JSON.parse(readFileSync(SEED, 'utf-8')), entries)
    const seen = Object.values(s).filter((x: any) => x?._reviewed).length
    console.log(`seeded from ${SEED} — ${seen} of ${entries.length} actually reviewed (${Object.keys(s).length} in file, rest are untouched defaults)`)
    return s
  } catch {
    return {}
  }
}

function main() {
  const pull = JSON.parse(readFileSync(PULL, 'utf-8'))
  const campaign = loadCampaign().filter((r) => r.vertical === 'restaurant')
  const entries = buildDiff(campaign, pull)
  writeFileSync(OUT_JSON, JSON.stringify({ built_at: new Date().toISOString(), entries }, null, 2), 'utf-8')
  writeFileSync(OUT_HTML, html(entries, loadSeed(entries)), 'utf-8')
  const n = (b: Bucket) => entries.reduce((a, e) => a + e.fields.filter((f) => f.bucket === b).length, 0)
  console.log(`${entries.length} matched · ${n('fill')} fills · ${n('refine')} refinements · ${n('conflict')} conflicts · ${n('agree')} agreements`)
  console.log(`weak matches: ${entries.filter((e) => e.confidence === 'weak').length} · not operational: ${entries.filter((e) => e.status && e.status !== 'OPERATIONAL').length}`)
  console.log(`→ ${OUT_JSON}\n→ ${OUT_HTML}`)
}

const invoked = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
if (invoked) main()
