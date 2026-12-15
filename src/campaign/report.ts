/**
 * Joins the chamber CSV rows to the crawled site profiles and the vendor
 * fingerprint, then writes the campaign artifacts.
 *
 * Row vs domain: site-level facts (menu, images, staff, vendor stack) belong to
 * the DOMAIN and are duplicated onto each of its chamber rows, with
 * `site_shared_with` naming the sibling locations so nobody mistakes seven
 * River City Cafe rows for seven distinct web presences.
 *
 * Usage: npm run campaign-report [-- --in input/campaign-input.csv]
 */
import { readFileSync, writeFileSync, mkdirSync } from 'fs'
import { parse } from 'csv-parse/sync'
import { stringify } from 'csv-stringify/sync'
import path from 'node:path'
import { loadCache, normDomain, type CachedPage, type CsvRow } from './crawl.js'
import { extractSite, type SiteProfile } from './extract.js'
import { fingerprint, type Fingerprint, type VendorHit } from '../modules/fingerprint.js'

const OUT_DIR = 'output/campaign'

export interface DomainProfile {
  domain: string
  rows: { name: string; city: string; phone: string; email: string; score: string; member_since: string; decision_level: string }[]
  site: SiteProfile
  stack: Fingerprint
  /** what the campaign can actually use, rolled up */
  assets: { images: number; menus: number; menu_items: number; staff: number; has_hours: boolean; socials: string[] }
}

const SOCIAL_ONLY = /^(facebook|instagram|m\.facebook|business\.site|linktr\.ee|sites\.google)\./i

/**
 * The campaign's most important cut. A prospect with no site of its own — no
 * domain, a Facebook page as their "website", or a domain that no longer
 * resolves — is a stronger POS pitch than any vendor detection, because there
 * is nothing incumbent to displace.
 */
export type WebPresence = 'site' | 'social-only' | 'domain-dead' | 'none' | 'blocked'
function classify(domain: string | null, site?: SiteProfile): WebPresence {
  if (!domain) return 'none'
  if (SOCIAL_ONLY.test(domain) || domain === 'facebook.com') return 'social-only'
  if (!site || !site.reachable) {
    if (/ERR_NAME_NOT_RESOLVED|ENOTFOUND|fetch failed|ERR_SSL/i.test(site?.error ?? '')) return 'domain-dead'
    return 'blocked'
  }
  return 'site'
}

const vendors = (h: VendorHit[]) => h.map((v) => v.vendor).join('; ')
const topEvidence = (h: VendorHit[]) => h.flatMap((v) => v.evidence.slice(0, 1)).slice(0, 3).join(' | ')

function main() {
  const argv = process.argv.slice(2)
  const i = argv.indexOf('--in')
  const inFile = i >= 0 ? argv[i + 1] : 'input/campaign-input.csv'
  mkdirSync(OUT_DIR, { recursive: true })

  const rows = parse(readFileSync(inFile, 'utf8'), { columns: true, skip_empty_lines: true }) as CsvRow[]
  const pagesByDomain = new Map<string, CachedPage[]>()
  for (const p of loadCache()) {
    if (!pagesByDomain.has(p.domain)) pagesByDomain.set(p.domain, [])
    pagesByDomain.get(p.domain)!.push(p)
  }

  const byDomain = new Map<string, CsvRow[]>()
  const noWeb: CsvRow[] = []
  for (const r of rows) {
    const d = normDomain(r.website)
    if (!d) { noWeb.push(r); continue }
    if (!byDomain.has(d)) byDomain.set(d, [])
    byDomain.get(d)!.push(r)
  }

  const profiles: DomainProfile[] = []
  for (const [domain, drows] of byDomain) {
    const pages = pagesByDomain.get(domain) ?? []
    const site = extractSite(domain, pages)
    // fingerprint every fetched page, merge — the ordering vendor often only
    // shows up on the menu page, not the homepage
    const merged: Fingerprint = { pos: [], online_ordering: [], reservations: [], delivery: [], website_platform: [], payments: [], loyalty: [], analytics: [], all: [] }
    const rank = { high: 0, medium: 1, low: 2 } as const
    // keep the STRONGEST hit per (category, vendor). A prose mention on the
    // homepage must not shadow a real embed on the menu page, and the evidence
    // we quote has to be the one that earned the confidence.
    const best = new Map<string, VendorHit>()
    for (const p of pages) {
      if (!p.html) continue
      const f = fingerprint({ url: p.final_url, html: p.html, headers: p.headers })
      for (const hit of f.all) {
        const k = `${hit.category}:${hit.vendor}`
        const prev = best.get(k)
        if (!prev) { best.set(k, hit); continue }
        if (rank[hit.confidence] < rank[prev.confidence]) best.set(k, { ...hit, evidence: [...new Set([...hit.evidence, ...prev.evidence])].slice(0, 4) })
        else prev.evidence = [...new Set([...prev.evidence, ...hit.evidence])].slice(0, 4)
      }
    }
    for (const hit of best.values()) { (merged[hit.category] as VendorHit[]).push(hit); merged.all.push(hit) }
    for (const k of Object.keys(merged) as (keyof Fingerprint)[]) (merged[k] as VendorHit[]).sort((a, b) => rank[a.confidence] - rank[b.confidence] || a.vendor.localeCompare(b.vendor))

    profiles.push({
      domain,
      rows: drows.map((r) => ({ name: r.name, city: r.city, phone: r.phone, email: r.email, score: r.score, member_since: r.member_since, decision_level: r.decision_level })),
      site,
      stack: merged,
      assets: {
        images: site.images.length, menus: site.menus.length, menu_items: site.menu_items.length,
        staff: site.staff.length, has_hours: !!(site.hours.length || site.hours_text.length),
        socials: Object.keys(site.socials),
      },
    })
  }

  writeFileSync(path.join(OUT_DIR, 'profiles.json'), JSON.stringify({ generated_at: new Date().toISOString(), input: inFile, domains: profiles.length, rows: rows.length, no_website: noWeb.map((r) => r.name), profiles }, null, 2))

  // row-level CSV: the original columns, plus everything the scrape found
  const out = rows.map((r) => {
    const d = normDomain(r.website)
    const p = d ? profiles.find((x) => x.domain === d) : undefined
    const s = p?.site, f = p?.stack
    const siblings = p && p.rows.length > 1 ? p.rows.filter((x) => x.name !== r.name).map((x) => `${x.name} (${x.city})`).join('; ') : ''
    return {
      ...r,
      domain: d ?? '',
      web_presence: classify(d, s),
      site_shared_with: siblings,
      reachable: s ? (s.reachable ? 'yes' : 'no') : 'no-website',
      http_status: s?.http_status ?? '',
      site_error: s?.error ?? '',
      pages_crawled: s?.pages_crawled ?? 0,
      site_title: s?.title ?? '',
      site_description: s?.description ?? '',
      cuisines: s?.cuisines.join('; ') ?? '',
      price_range: s?.price_range ?? '',
      hours_source: s?.hours_source ?? '',
      hours: s?.hours.map((h) => `${h.day} ${h.opens}-${h.closes}`).join('; ') ?? '',
      hours_text: s?.hours_text.join(' | ') ?? '',
      logo_url: s?.logo ?? '',
      image_count: s?.images.length ?? 0,
      images_top: s?.images.slice(0, 5).join(' ') ?? '',
      menu_count: s?.menus.length ?? 0,
      menu_urls: s?.menus.slice(0, 5).map((m) => `${m.kind}:${m.url}`).join(' ') ?? '',
      menu_item_count: s?.menu_items.length ?? 0,
      menu_items_sample: s?.menu_items.slice(0, 12).join('; ') ?? '',
      staff_count: s?.staff.length ?? 0,
      staff: s?.staff.map((x) => `${x.name} — ${x.role}`).join('; ') ?? '',
      site_emails: s?.emails.join('; ') ?? '',
      site_phones: s?.phones.join('; ') ?? '',
      facebook: s?.socials.facebook ?? '', instagram: s?.socials.instagram ?? '',
      yelp: s?.socials.yelp ?? '', tripadvisor: s?.socials.tripadvisor ?? '',
      rating: s?.rating ? `${s.rating.value} (${s.rating.count})` : '',
      copyright_year: s?.copyright_year ?? '',
      // the sales-relevant part
      pos_vendor: f ? vendors(f.pos) : '',
      online_ordering: f ? vendors(f.online_ordering) : '',
      reservations: f ? vendors(f.reservations) : '',
      delivery: f ? vendors(f.delivery) : '',
      website_platform: f ? vendors(f.website_platform) : '',
      payments: f ? vendors(f.payments) : '',
      loyalty: f ? vendors(f.loyalty) : '',
      stack_evidence: f ? topEvidence([...f.pos, ...f.online_ordering]) : '',
    }
  })
  const csvPath = path.join(OUT_DIR, 'campaign-enriched.csv')
  writeFileSync(csvPath, stringify(out, { header: true }))

  // --- summary ----------------------------------------------------------
  const reach = profiles.filter((p) => p.site.reachable).length
  const tally = (pick: (p: DomainProfile) => VendorHit[]) => {
    const c = new Map<string, number>()
    for (const p of profiles) for (const v of new Set(pick(p).map((x) => x.vendor))) c.set(v, (c.get(v) ?? 0) + 1)
    return [...c.entries()].sort((a, b) => b[1] - a[1])
  }
  console.log(`${rows.length} rows · ${byDomain.size} domains · ${noWeb.length} with no website`)
  console.log(`reachable: ${reach}/${byDomain.size}`)
  console.log(`hours: ${profiles.filter((p) => p.assets.has_hours).length} · menus: ${profiles.filter((p) => p.assets.menus > 0).length} · menu items: ${profiles.filter((p) => p.assets.menu_items > 0).length} · images: ${profiles.filter((p) => p.assets.images > 0).length} · staff: ${profiles.filter((p) => p.assets.staff > 0).length}`)
  console.log(`\nPOS:            ${tally((p) => p.stack.pos).map(([v, n]) => `${v} ${n}`).join(' · ') || '(none detected)'}`)
  console.log(`Online ordering:${tally((p) => p.stack.online_ordering).map(([v, n]) => `${v} ${n}`).join(' · ') || ' (none)'}`)
  console.log(`Reservations:   ${tally((p) => p.stack.reservations).map(([v, n]) => `${v} ${n}`).join(' · ') || '(none)'}`)
  console.log(`Delivery:       ${tally((p) => p.stack.delivery).map(([v, n]) => `${v} ${n}`).join(' · ') || '(none)'}`)
  console.log(`Platform:       ${tally((p) => p.stack.website_platform).map(([v, n]) => `${v} ${n}`).join(' · ') || '(none)'}`)
  const noStack = profiles.filter((p) => p.site.reachable && !p.stack.pos.length && !p.stack.online_ordering.length)
  console.log(`\nno POS/ordering vendor detected on a reachable site: ${noStack.length} domains`)

  const pres = new Map<string, string[]>()
  for (const r of out) { const k = String(r.web_presence); if (!pres.has(k)) pres.set(k, []); pres.get(k)!.push(String((r as unknown as CsvRow).name)) }
  console.log('\nweb presence:')
  for (const [k, names] of [...pres.entries()].sort((a, b) => a[1].length - b[1].length)) {
    console.log(`  ${k.padEnd(12)} ${String(names.length).padStart(3)}${k === 'site' ? '' : `  — ${names.join(', ')}`}`)
  }
  console.log(`\nwrote ${csvPath} and ${path.join(OUT_DIR, 'profiles.json')}`)
  if (noWeb.length) console.log(`no web presence: ${noWeb.map((r) => r.name).join(', ')}`)
}

main()
