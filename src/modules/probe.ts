/**
 * Splits the "no vendor detected" segment into what it actually is.
 *
 * fingerprint() found no POS and no online ordering on 56 of 104 reachable
 * restaurant sites. That segment is either gold (nothing to displace) or a trap
 * — a Toast terminal leaves no trace on a homepage that has no online ordering
 * at all. This module looks for the signals fingerprint deliberately does not
 * chase, so a rep is never told "no POS" when the truth is "not visible".
 *
 * PURE — reads only HTML already in the page cache. No network, no fs.
 */
import { VENDOR_SIGNATURES } from './fingerprint.js'
import type { CachedPage } from '../campaign/crawl.js'

export type ProbeVerdict = 'likely-none' | 'ordering-elsewhere' | 'inconclusive'

export interface ProbeResult {
  verdict: ProbeVerdict
  evidence: string[]
  ordering_targets: string[]
  signals: {
    order_cta: boolean
    offdomain_order: boolean
    pdf_menu_only: boolean
    call_to_order: boolean
    social_order: boolean
    ecommerce_form: boolean
  }
}

/** Order-shaped BUTTON TEXT. A URL containing "order" is not a CTA — /reorder-gift-cards isn't ordering. */
const CTA_TEXT = /\b(order (?:online|now|here|ahead|pickup|pick-?up|delivery|takeout|take-?out)|start (?:your )?order|place (?:an )?order|online ordering|order food)\b/i
const CALL_TO_ORDER = /\b(call (?:us )?(?:to|for) order|call ahead|phone orders?|call to place|order by phone|please call|call for (?:pickup|takeout|take-?out)|to order,? call)\b/i
const CART_FORM = /(add[- _]?to[- _]?cart|class=["'][^"']*\b(cart|checkout|basket)\b|id=["'](cart|checkout)|data-(?:cart|checkout))/i
const SOCIAL_HOST = /(facebook\.com|instagram\.com|m\.facebook\.com)/i
const MENU_LINKISH = /\b(menu|menus|food|drinks?|wine|lunch|dinner|brunch|breakfast)\b/i
const DOCLIKE = /\.(pdf|jpe?g|png|webp|gif)(\?|$)/i

/** Hosts already covered by the signature catalogue — a hit there is fingerprint's job, not ours. */
function knownHosts(): RegExp[] {
  const out: RegExp[] = []
  for (const sig of VENDOR_SIGNATURES) for (const list of Object.values(sig.matchers)) for (const re of list ?? []) out.push(re)
  return out
}
const KNOWN = knownHosts()
const isKnownVendor = (url: string) => KNOWN.some((re) => { re.lastIndex = 0; return re.test(url) })

const strip = (html: string) =>
  html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')

/** Every <a>, as {href, text}. Cheap enough to regex; we only need attributes and label. */
function anchors(html: string): { href: string; text: string }[] {
  const out: { href: string; text: string }[] = []
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) && out.length < 800) {
    const href = /href\s*=\s*["']([^"']+)["']/i.exec(m[1])?.[1] ?? ''
    const aria = /aria-label\s*=\s*["']([^"']+)["']/i.exec(m[1])?.[1] ?? ''
    const text = `${strip(m[2])} ${aria}`.replace(/\s+/g, ' ').trim()
    if (href) out.push({ href, text })
  }
  return out
}

const clip = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 160)
const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase() } catch { return '' } }

/** Pure: what ordering/contact options a site offers, from cached pages. */
export function probe(input: { domain: string; pages: CachedPage[]; socials?: Record<string, string> }): ProbeResult {
  const { domain, pages, socials } = input
  const ok = (pages ?? []).filter((p) => p.status >= 200 && p.status < 400 && p.html)

  const signals = { order_cta: false, offdomain_order: false, pdf_menu_only: false, call_to_order: false, social_order: false, ecommerce_form: false }
  const evidence: string[] = []
  const targets = new Set<string>()
  let menuLinks = 0
  let menuDocs = 0

  for (const page of ok) {
    const base = page.final_url || `https://${domain}/`
    const prose = strip(page.html)

    if (!signals.call_to_order) {
      const m = CALL_TO_ORDER.exec(prose)
      if (m) { signals.call_to_order = true; evidence.push(clip(prose.slice(Math.max(0, m.index - 40), m.index + 90))) }
    }
    if (!signals.ecommerce_form && CART_FORM.test(page.html)) {
      signals.ecommerce_form = true
      evidence.push(clip(CART_FORM.exec(page.html)?.[0] ?? 'cart/checkout markup'))
    }

    for (const a of anchors(page.html)) {
      let abs: string
      try { abs = new URL(a.href, base).toString() } catch { continue }
      const host = hostOf(abs)

      if (MENU_LINKISH.test(`${a.text} ${abs}`)) {
        menuLinks++
        if (DOCLIKE.test(abs)) menuDocs++
      }

      if (!CTA_TEXT.test(a.text)) continue
      signals.order_cta = true
      if (host && host !== domain && !host.endsWith(`.${domain}`)) {
        signals.offdomain_order = true
        if (SOCIAL_HOST.test(host)) signals.social_order = true
        // a known vendor is fingerprint's finding, not a new one
        if (!isKnownVendor(abs)) targets.add(host)
        evidence.push(clip(`"${a.text}" → ${abs}`))
      }
    }
  }

  // ordering reached through their own social profiles
  for (const url of Object.values(socials ?? {})) {
    if (SOCIAL_HOST.test(url) && signals.order_cta && signals.offdomain_order) { signals.social_order = true; break }
  }

  signals.pdf_menu_only = menuLinks > 0 && menuDocs === menuLinks

  let verdict: ProbeVerdict
  if (signals.offdomain_order && (targets.size > 0 || signals.social_order)) {
    verdict = 'ordering-elsewhere'
  } else if (!signals.order_cta && !signals.ecommerce_form && (signals.pdf_menu_only || signals.call_to_order)) {
    verdict = 'likely-none'
    if (signals.pdf_menu_only) evidence.unshift(`every menu link is a document (${menuDocs}/${menuLinks}); no ordering control anywhere on the site`)
  } else {
    verdict = 'inconclusive'
  }

  return {
    verdict,
    evidence: [...new Set(evidence)].slice(0, 6),
    ordering_targets: [...targets].slice(0, 6),
    signals,
  }
}
