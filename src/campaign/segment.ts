/**
 * Assigns each prospect a campaign ANGLE — the one thing the first touch is
 * about. Pure: takes the scrape output, returns the segmentation.
 *
 * A drip only works if every prospect is in exactly one story. These angles are
 * ordered by how much we can prove: "your domain is dead" is a fact we can show
 * them, "you probably have no POS" is a guess we should not lead with.
 */
import type { SiteProfile } from './extract.js'
import type { Fingerprint, VendorHit } from '../modules/fingerprint.js'

/**
 * Structural, not imported: `probe.ts` is a sibling module and segmentation
 * only needs this much of it. Keeping the shape local means the angle logic
 * compiles and is testable whether or not the probe has run.
 */
export interface ProbeLike {
  verdict: 'likely-none' | 'ordering-elsewhere' | 'inconclusive'
  ordering_targets: string[]
  signals: { pdf_menu_only: boolean; call_to_order: boolean }
}

export type Angle =
  | 'no-web'             // no website at all
  | 'dead-domain'        // the chamber listing points at a domain that no longer resolves
  | 'social-only'        // a Facebook page IS their website
  | 'ordering-elsewhere' // ordering happens on a third party we can name
  | 'greenfield'         // live site, menu is a PDF, ordering is a phone number
  | 'displace-toast'     // running Toast — a rate/fee conversation
  | 'displace-other'     // running a different named POS or ordering vendor
  | 'verify'             // we could not tell; a human looks before we send

export interface Segmented {
  angle: Angle
  /** 1 = strongest, lead the campaign with these */
  priority: number
  /** the single provable fact the first touch opens on */
  hook: string
  /** what to build for them before the first send */
  assets: ('order-site' | 'demo-menu' | 'pos-demo' | 'none')[]
  /** true when the angle rests on absence of evidence rather than evidence */
  needs_human_check: boolean
}

const ANGLES: Record<Angle, Omit<Segmented, 'angle' | 'hook'>> = {
  'no-web':             { priority: 1, assets: ['order-site', 'demo-menu'], needs_human_check: false },
  'dead-domain':        { priority: 1, assets: ['order-site', 'demo-menu'], needs_human_check: false },
  'social-only':        { priority: 2, assets: ['order-site', 'demo-menu'], needs_human_check: false },
  'greenfield':         { priority: 2, assets: ['order-site', 'demo-menu', 'pos-demo'], needs_human_check: true },
  'ordering-elsewhere': { priority: 3, assets: ['demo-menu', 'pos-demo'], needs_human_check: false },
  'displace-toast':     { priority: 4, assets: ['pos-demo'], needs_human_check: false },
  'displace-other':     { priority: 4, assets: ['pos-demo'], needs_human_check: false },
  verify:               { priority: 5, assets: ['none'], needs_human_check: true },
}

const names = (h: VendorHit[]) => [...new Set(h.map((v) => v.vendor))].join(' and ')

/** Assign a prospect to an outreach segment from its profile and fingerprint. */
export function segment(input: {
  name: string
  web_presence: 'site' | 'social-only' | 'domain-dead' | 'none' | 'blocked'
  site?: SiteProfile
  stack?: Fingerprint
  probe?: ProbeLike
}): Segmented {
  const { web_presence: wp, site, stack, probe } = input
  let angle: Angle
  let hook: string

  if (wp === 'none') {
    angle = 'no-web'
    hook = 'The chamber directory lists no website for them at all.'
  } else if (wp === 'domain-dead') {
    angle = 'dead-domain'
    hook = `Their chamber listing points at a domain that no longer resolves${site?.domain ? ` (${site.domain})` : ''} — anyone looking them up finds nothing.`
  } else if (wp === 'social-only') {
    angle = 'social-only'
    hook = 'Their listed website is a Facebook page — they have no site of their own.'
  } else if (wp === 'blocked') {
    angle = 'verify'
    hook = 'Their site blocked automated reads; a human needs to look before we send anything.'
  } else if (stack?.pos.some((v) => v.vendor === 'Toast')) {
    angle = 'displace-toast'
    hook = `They run Toast${stack.online_ordering.length ? ' for both POS and online ordering' : ''} — the conversation is what that costs them per order.`
  } else if (stack && (stack.pos.length || stack.online_ordering.length)) {
    angle = 'displace-other'
    hook = `They run ${names([...stack.pos, ...stack.online_ordering])}.`
  } else if (probe?.verdict === 'ordering-elsewhere') {
    angle = 'ordering-elsewhere'
    hook = `Their ordering lives on ${probe.ordering_targets.slice(0, 2).join(' and ') || 'a third-party site'}, not on their own.`
  } else if (probe?.verdict === 'likely-none') {
    angle = 'greenfield'
    const bits: string[] = []
    if (probe.signals.pdf_menu_only) bits.push('their menu is a PDF')
    if (probe.signals.call_to_order) bits.push('ordering is a phone call')
    hook = `Live site with no ordering path${bits.length ? ` — ${bits.join(' and ')}` : ''}.`
  } else {
    angle = 'verify'
    hook = 'Nothing conclusive from the public site; a human should look before we send.'
  }

  return { angle, hook, ...ANGLES[angle] }
}

/** Rollup for planning the sends. */
export function segmentCounts(rows: Segmented[]): { angle: Angle; n: number; priority: number }[] {
  const c = new Map<Angle, number>()
  for (const r of rows) c.set(r.angle, (c.get(r.angle) ?? 0) + 1)
  return [...c.entries()]
    .map(([angle, n]) => ({ angle, n, priority: ANGLES[angle].priority }))
    .sort((a, b) => a.priority - b.priority || b.n - a.n)
}
