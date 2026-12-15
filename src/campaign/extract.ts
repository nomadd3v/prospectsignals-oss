/**
 * Pure extraction from cached pages → a site profile. No network, no fs, so it
 * can be re-run over output/campaign/pages.jsonl as many times as the campaign
 * needs without touching a single prospect's server again.
 *
 * JSON-LD first for everything it covers (hours, images, menu, cuisine, geo) —
 * it is the only structured contract restaurant sites reliably publish. Text
 * heuristics are the fallback and are labelled as such.
 */
import * as cheerio from 'cheerio'
import type { CachedPage } from './crawl.js'

export interface Hours { day: string; opens: string; closes: string }
export interface Person { name: string; role: string; source_url: string }
export interface MenuRef { url: string; kind: 'page' | 'pdf' | 'image' | 'external'; label: string }

export interface SiteProfile {
  domain: string
  home_url: string | null
  reachable: boolean
  http_status: number | null
  error: string | null
  pages_crawled: number
  title: string | null
  description: string | null
  cuisines: string[]
  price_range: string | null
  hours: Hours[]
  hours_source: 'json-ld' | 'text' | null
  hours_text: string[]
  logo: string | null
  images: string[]
  menus: MenuRef[]
  menu_items: string[]
  staff: Person[]
  emails: string[]
  phones: string[]
  socials: Record<string, string>
  address: string | null
  geo: { lat: number; lng: number } | null
  rating: { value: number; count: number } | null
  sameAs: string[]
  copyright_year: string | null
  last_modified: string | null
}

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const SOCIAL: [string, RegExp][] = [
  ['facebook', /facebook\.com\/[^"'\s?]+/i], ['instagram', /instagram\.com\/[^"'\s?]+/i],
  ['twitter', /(?:twitter|x)\.com\/[^"'\s?]+/i], ['tiktok', /tiktok\.com\/@[^"'\s?]+/i],
  ['youtube', /youtube\.com\/(?:c|channel|user|@)[^"'\s?]+/i], ['yelp', /yelp\.com\/biz\/[^"'\s?]+/i],
  ['tripadvisor', /tripadvisor\.com\/[^"'\s?]+/i], ['linkedin', /linkedin\.com\/(?:company|in)\/[^"'\s?]+/i],
]
const ROLE = /\b(owner|co[- ]?owner|proprietor|founder|co[- ]?founder|president|general manager|gm|managing partner|partner|executive chef|head chef|sous chef|chef de cuisine|chef|manager|director of operations|operations manager|bar manager|kitchen manager|pitmaster|baker|dietitian)\b/i
const JUNK_IMG = /(spacer|pixel|blank|1x1|tracking|facebook\.com\/tr|google-analytics|doubleclick|\.svg$|icon|favicon|badge|logo-?sprite)/i

const abs = (src: string, base: string): string | null => { try { return new URL(src, base).toString() } catch { return null } }
const uniq = (a: string[]) => [...new Set(a.filter(Boolean))]

/** Every JSON-LD node on a page, @graph flattened. */
export function jsonLd(html: string): any[] {
  const out: any[] = []
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) {
    try {
      const parsed = JSON.parse(m[1].trim().replace(/^﻿/, ''))
      for (const node of Array.isArray(parsed) ? parsed : [parsed]) {
        if (node && typeof node === 'object' && Array.isArray((node as any)['@graph'])) out.push(...(node as any)['@graph'])
        else if (node) out.push(node)
      }
    } catch { /* malformed JSON-LD is the norm; skip the block */ }
  }
  return out
}

const typeOf = (n: any): string[] => { const t = n?.['@type']; return (Array.isArray(t) ? t : [t]).filter(Boolean).map(String) }
const isBiz = (n: any) => typeOf(n).some((t) => /Restaurant|LocalBusiness|FoodEstablishment|BarOrPub|CafeOrCoffeeShop|Bakery|Organization/i.test(t))

function hoursFromLd(node: any): Hours[] {
  const spec = node?.openingHoursSpecification
  const out: Hours[] = []
  for (const s of (Array.isArray(spec) ? spec : spec ? [spec] : [])) {
    const days = Array.isArray(s?.dayOfWeek) ? s.dayOfWeek : s?.dayOfWeek ? [s.dayOfWeek] : []
    for (const d of days) {
      const day = String(d).split('/').pop() ?? String(d)
      if (s?.opens && s?.closes) out.push({ day, opens: String(s.opens), closes: String(s.closes) })
    }
  }
  // the string form: "Mo-Su 11:00-22:00"
  const oh = node?.openingHours
  for (const s of (Array.isArray(oh) ? oh : oh ? [oh] : [])) {
    const m = /([A-Za-z,\-]+)\s+(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/.exec(String(s))
    if (m) out.push({ day: m[1], opens: m[2], closes: m[3] })
  }
  return out
}

function imgsFromLd(node: any): string[] {
  const collect = (v: any): string[] =>
    !v ? [] : typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(collect) : v.url ? [String(v.url)] : []
  return collect(node?.image).concat(collect(node?.photo))
}

function addressFromLd(node: any): string | null {
  const a = node?.address
  if (!a) return null
  if (typeof a === 'string') return a
  const p = [a.streetAddress, a.addressLocality, a.addressRegion, a.postalCode].filter(Boolean)
  return p.length ? p.join(', ') : null
}

/** "Mon-Thu 11am-9pm" style lines, when the site publishes no JSON-LD. */
export function hoursFromText(text: string): string[] {
  const re = /((?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)[a-z]*\.?(?:\s*(?:-|–|—|through|to|,|&|and)\s*(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)[a-z]*\.?)*)\s*:?\s*((?:1[0-2]|0?[1-9])(?::[0-5][0-9])?\s*(?:am|pm|a\.m\.|p\.m\.)?\s*(?:-|–|—|to|until|till)\s*(?:1[0-2]|0?[1-9])(?::[0-5][0-9])?\s*(?:am|pm|a\.m\.|p\.m\.))/gi
  const out: string[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) && out.length < 20) out.push(`${m[1].trim()} ${m[2].trim()}`.replace(/\s+/g, ' '))
  return uniq(out)
}

/** Role-bearing names off about/team pages. Public business roles only. */
export function staffFrom($: cheerio.CheerioAPI, url: string): Person[] {
  const out: Person[] = []
  const seen = new Set<string>()
  const add = (name: string, role: string) => {
    name = name.replace(/\s+/g, ' ').trim().replace(/[,.]$/, '')
    if (!/^[A-Z][A-Za-z'’.-]+(?:\s+[A-Z][A-Za-z'’.-]+){1,3}$/.test(name)) return
    if (name.split(/\s+/).length > 4 || name.length > 48) return
    const k = name.toLowerCase()
    if (seen.has(k)) return
    seen.add(k)
    out.push({ name, role: role.trim().replace(/\s+/g, ' ').slice(0, 60), source_url: url })
  }
  // "Jane Doe, Owner" / "Owner: Jane Doe" / "Jane Doe — Executive Chef"
  const text = $('body').text().replace(/\s+/g, ' ')
  const pats = [
    /([A-Z][A-Za-z'’.-]+(?:\s+[A-Z][A-Za-z'’.-]+){1,3})\s*(?:,|—|–|-|\||•)\s*((?:co[- ]?)?(?:owner|founder|proprietor|president|general manager|executive chef|head chef|sous chef|chef|manager|pitmaster))/gi,
    /((?:co[- ]?)?(?:owner|founder|proprietor|president|general manager|executive chef|head chef|sous chef|chef|manager|pitmaster))\s*(?::|is|—|–|-)\s*([A-Z][A-Za-z'’.-]+(?:\s+[A-Z][A-Za-z'’.-]+){1,3})/gi,
  ]
  let m: RegExpExecArray | null
  while ((m = pats[0].exec(text)) && out.length < 25) add(m[1], m[2])
  while ((m = pats[1].exec(text)) && out.length < 25) add(m[2], m[1])
  // card layouts: a heading that is a name with a role in the sibling text
  $('h1,h2,h3,h4,h5,figcaption,.team-member,.staff,[class*=team],[class*=staff]').each((_, el) => {
    const name = $(el).text().trim()
    const near = `${$(el).next().text()} ${$(el).parent().text()}`.slice(0, 300)
    const r = ROLE.exec(near)
    if (r && name) add(name, r[0])
  })
  return out.slice(0, 25)
}

/** Pure: cached pages for one domain to a SiteProfile. */
export function extractSite(domain: string, pages: CachedPage[]): SiteProfile {
  const ok = pages.filter((p) => p.status >= 200 && p.status < 400 && p.html)
  const home = ok.find((p) => p.depth === 0) ?? ok[0] ?? null
  // a domain the fetch pass got a 403 on and the browser pass then read has BOTH
  // records cached; report the successful one, not the first attempt
  const first = home ?? pages.find((p) => p.depth === 0) ?? pages[0]

  const P: SiteProfile = {
    domain, home_url: home?.final_url ?? null, reachable: !!home,
    http_status: first?.status ?? null, error: home ? null : (first?.error ?? null), pages_crawled: ok.length,
    title: null, description: null, cuisines: [], price_range: null,
    hours: [], hours_source: null, hours_text: [], logo: null, images: [], menus: [], menu_items: [],
    staff: [], emails: [], phones: [], socials: {}, address: null, geo: null, rating: null,
    sameAs: [], copyright_year: null, last_modified: null,
  }
  if (!home) return P

  const images: string[] = [], menus: MenuRef[] = [], emails: string[] = [], phones: string[] = []
  const menuItems: string[] = [], sameAs: string[] = [], hoursText: string[] = []
  let staff: Person[] = []

  for (const page of ok) {
    const base = page.final_url
    const $ = cheerio.load(page.html)
    const isHome = page === home
    const isMenuPage = /menu|food|drink/i.test(new URL(base).pathname)
    const isAbout = /about|team|staff|story|people|chef|contact/i.test(new URL(base).pathname)

    if (isHome) {
      P.title = ($('title').first().text() || '').trim().slice(0, 200) || null
      P.description = ($('meta[name=description]').attr('content') || $('meta[property="og:description"]').attr('content') || '').trim().slice(0, 500) || null
      P.last_modified = page.headers['last-modified'] ?? null
      const cr = /(?:©|&copy;|copyright)\s*(?:\d{4}\s*[-–]\s*)?(20\d{2})/i.exec($('body').text())
      P.copyright_year = cr ? cr[1] : null
    }

    // --- JSON-LD ---------------------------------------------------------
    for (const node of jsonLd(page.html)) {
      if (isBiz(node)) {
        const h = hoursFromLd(node)
        if (h.length && !P.hours.length) { P.hours = h; P.hours_source = 'json-ld' }
        P.address ??= addressFromLd(node)
        P.price_range ??= node.priceRange ? String(node.priceRange) : null
        if (node.servesCuisine) P.cuisines.push(...(Array.isArray(node.servesCuisine) ? node.servesCuisine : [node.servesCuisine]).map(String))
        if (node.geo?.latitude && node.geo?.longitude) P.geo ??= { lat: Number(node.geo.latitude), lng: Number(node.geo.longitude) }
        if (node.aggregateRating?.ratingValue) P.rating ??= { value: Number(node.aggregateRating.ratingValue), count: Number(node.aggregateRating.reviewCount ?? node.aggregateRating.ratingCount ?? 0) }
        if (node.sameAs) sameAs.push(...(Array.isArray(node.sameAs) ? node.sameAs : [node.sameAs]).map(String))
        if (node.telephone) phones.push(String(node.telephone))
        if (node.email) emails.push(String(node.email).replace(/^mailto:/i, ''))
        for (const i of imgsFromLd(node)) { const a = abs(i, base); if (a) images.push(a) }
        const hm = node.hasMenu ?? node.menu
        for (const mu of (Array.isArray(hm) ? hm : hm ? [hm] : [])) {
          const href = typeof mu === 'string' ? mu : mu?.url
          const a = href ? abs(String(href), base) : null
          if (a) menus.push({ url: a, kind: /\.pdf(\?|$)/i.test(a) ? 'pdf' : 'page', label: 'schema:hasMenu' })
        }
      }
      if (typeOf(node).some((t) => /MenuItem|MenuSection/i.test(t)) && node.name) menuItems.push(String(node.name).slice(0, 120))
      if (typeOf(node).includes('ImageObject') && node.url) { const a = abs(String(node.url), base); if (a) images.push(a) }
    }

    // --- OpenGraph + images ---------------------------------------------
    $('meta[property="og:image"],meta[name="twitter:image"]').each((_, el) => { const a = abs($(el).attr('content') ?? '', base); if (a) images.push(a) })
    $('img').each((_, el) => {
      const src = $(el).attr('src') || $(el).attr('data-src') || ($(el).attr('srcset') ?? '').split(/\s|,/)[0]
      if (!src || src.startsWith('data:')) return
      const a = abs(src, base); if (!a || JUNK_IMG.test(a)) return
      const alt = ($(el).attr('alt') ?? '').toLowerCase()
      if (!P.logo && (/logo/.test(a.toLowerCase()) || /logo/.test(alt))) P.logo = a
      images.push(a)
    })
    if (!P.logo) { const ic = $('link[rel*=icon]').attr('href'); if (ic) P.logo = abs(ic, base) }

    // --- menus, socials, contacts ---------------------------------------
    $('a[href]').each((_, el) => {
      const href = $(el).attr('href') ?? ''
      const label = ($(el).text() || $(el).attr('aria-label') || '').trim().slice(0, 60)
      if (/^mailto:/i.test(href)) { emails.push(href.replace(/^mailto:/i, '').split('?')[0]); return }
      if (/^tel:/i.test(href)) { phones.push(href.replace(/^tel:/i, '')); return }
      const a = abs(href, base); if (!a) return
      const hay = `${a} ${label}`
      if (/\.pdf(\?|$)/i.test(a) && /menu|food|drink|wine|lunch|dinner|brunch/i.test(hay)) menus.push({ url: a, kind: 'pdf', label: label || 'PDF menu' })
      else if (/menu/i.test(hay) && !/menu(-|_)?(toggle|icon|button|nav)/i.test(hay)) {
        const external = new URL(a).hostname.replace(/^www\./, '') !== domain
        menus.push({ url: a, kind: external ? 'external' : 'page', label: label || 'menu' })
      }
      for (const [k, re] of SOCIAL) if (!P.socials[k] && re.test(a)) P.socials[k] = a
    })
    $('iframe[src]').each((_, el) => { const a = abs($(el).attr('src') ?? '', base); if (a && /menu|order/i.test(a)) menus.push({ url: a, kind: 'external', label: 'embedded menu/ordering' }) })

    const text = $('body').text()
    for (const e of text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? []) emails.push(e)
    if (isHome || /hours|contact|location|visit/i.test(new URL(base).pathname)) hoursText.push(...hoursFromText(text.replace(/\s+/g, ' ')))
    if (isAbout) staff = staff.concat(staffFrom($, base))
    if (isMenuPage) {
      // nav labels ("Menus", "Gallery", "Contact Us") are links; a real dish is
      // not. Anything that is also anchor text is dropped unless it carries a
      // price, which no nav item does.
      const navText = new Set<string>()
      $('nav a, header a, footer a, [class*=nav] a, [class*=menu-toggle]').each((_, el) => { navText.add($(el).text().replace(/\s+/g, " ").trim().toLowerCase()) })
      $('a').each((_, el) => { const t = $(el).text().replace(/\s+/g, ' ').trim(); if (t && t.length < 30) navText.add(t.toLowerCase()) })
      $('h2,h3,h4,li,p,.menu-item,[class*=menu-item],[class*=menuItem],[class*=dish],[class*=product]').each((_, el) => {
        const t = $(el).clone().children('ul,ol,div,nav').remove().end().text().replace(/\s+/g, ' ').trim()
        if (t.length < 4 || t.length > 160 || !/[a-z]/.test(t)) return
        const priced = /(\$\s?\d|\b\d{1,3}(\.\d{2})?\s*$)/.test(t)
        if (!priced && navText.has(t.toLowerCase())) return
        if (/^(home|menus?|about|contact|order|hours?|location|gallery|events?|catering|reservations?|shop|blog|careers|privacy|terms|follow us|sign up|read more|learn more|view menu|order now|book now)$/i.test(t)) return
        if (/(cookie|javascript|copyright|all rights reserved|powered by|©)/i.test(t)) return
        menuItems.push(t)
      })
    }
  }

  const seenStaff = new Set<string>()
  P.staff = staff.filter((s) => { const k = s.name.toLowerCase(); if (seenStaff.has(k)) return false; seenStaff.add(k); return true }).slice(0, 20)
  P.images = uniq(images).slice(0, 60)
  P.menus = [...new Map(menus.map((m) => [m.url, m])).values()].slice(0, 25)
  P.menu_items = uniq(menuItems).slice(0, 200)
  P.emails = uniq(emails.map((e) => e.toLowerCase())).filter((e) => !/\.(png|jpe?g|gif|webp)$/i.test(e) && !/^(example|test|your|email|name|user)@/i.test(e)).slice(0, 15)
  P.phones = uniq(phones.map((p) => p.replace(/[^\d+]/g, ''))).filter((p) => p.replace(/\D/g, '').length >= 10).slice(0, 10)
  P.cuisines = uniq(P.cuisines).slice(0, 15)
  P.sameAs = uniq(sameAs).slice(0, 20)
  P.hours_text = uniq(hoursText).slice(0, 20)
  if (!P.hours.length && P.hours_text.length) P.hours_source = 'text'
  for (const s of P.sameAs) for (const [k, re] of SOCIAL) if (!P.socials[k] && re.test(s)) P.socials[k] = s
  return P
}
