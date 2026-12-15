/**
 * Campaign site crawler — fetches the public web presence of the chamber
 * restaurant list so the campaign can be built from real page content.
 *
 * The scrape unit is the DOMAIN, not the CSV row: example-cafe.example carries
 * several chamber rows, and site-level facts (menu, images, vendor stack) belong
 * to the domain while address/phone stay per row. Rows are re-joined in
 * report.ts.
 *
 * Every fetch is cached to output/campaign/pages.jsonl and the crawl is
 * resumable — extraction gets iterated many times and must never re-hit the
 * hundred-odd live sites to do it.
 *
 * Usage:
 *   npm run campaign-crawl                       # input/campaign-input.csv
 *   npm run campaign-crawl -- --in input/x.csv --pages 8 --concurrency 6
 *   npm run campaign-crawl -- --refetch          # ignore the cache
 */
import { assertPublicUrl } from '../utils/ssrf.js'
import { readFileSync, existsSync, mkdirSync, appendFileSync } from 'fs'
import { parse } from 'csv-parse/sync'
import * as cheerio from 'cheerio'
import path from 'node:path'

const OUT_DIR = 'output/campaign'
const CACHE = path.join(OUT_DIR, 'pages.jsonl')
const UA = process.env.CRAWL_USER_AGENT || 'ProspectSignals/0.1 (B2B research crawler; set CRAWL_USER_AGENT with a contact URL)'
const TIMEOUT_MS = 20_000

/** depth-1 paths worth following — "everything available" without eating a 200-page Wix site. */
const PATH_ALLOW = /(menu|menus|food|drink|about|our-story|story|team|staff|people|chef|contact|hours|location|visit|catering|order|reservations?|gift)/i
const SKIP_EXT = /\.(jpg|jpeg|png|gif|webp|svg|ico|css|js|mp4|mov|zip|doc|docx|xls|xlsx)(\?|$)/i

export interface CachedPage {
  domain: string
  url: string
  final_url: string
  status: number
  headers: Record<string, string>
  html: string
  bytes: number
  depth: number
  fetched_at: string
  error?: string
}

export interface CsvRow { [k: string]: string }

/** Reduce a website field to a bare lowercase domain, or null for non-sites. */
export function normDomain(website: string): string | null {
  const raw = (website || '').trim()
  if (!raw) return null
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`)
    return u.hostname.toLowerCase().replace(/^www\./, '')
  } catch { return null }
}

/** https root URL for a website field. */
export function rootUrl(website: string): string | null {
  const d = normDomain(website)
  return d ? `https://${d}/` : null
}

/** Same registrable-ish host? Keeps the crawl on the prospect's own site. */
function sameSite(a: string, b: string): boolean {
  const s = (h: string) => h.toLowerCase().replace(/^www\./, '')
  return s(a) === s(b)
}

async function get(url: string, timeout = TIMEOUT_MS): Promise<Partial<CachedPage> & { html: string; status: number }> {
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), timeout)
  try {
    // Follow redirects by hand so every hop is checked against the SSRF guard.
    let current = url
    let res: Response | null = null
    for (let hop = 0; hop < 5; hop++) {
      await assertPublicUrl(current)
      res = await fetch(current, {
        redirect: 'manual',
        signal: ctl.signal,
        headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml' },
      })
      const loc = res.headers.get('location')
      if (res.status >= 300 && res.status < 400 && loc) { current = new URL(loc, current).toString(); continue }
      break
    }
    if (!res) throw new Error('no response')
    const ct = res.headers.get('content-type') ?? ''
    const html = /text\/html|application\/xhtml|text\/plain/i.test(ct) ? await res.text() : ''
    const headers: Record<string, string> = {}
    res.headers.forEach((v, k) => { headers[k.toLowerCase()] = v })
    return { final_url: current, status: res.status, headers, html, bytes: html.length }
  } finally { clearTimeout(t) }
}

/** robots.txt, honoured for our UA and for `*`. Absent/unreachable robots = allowed. */
async function robotsDisallow(origin: string): Promise<string[]> {
  try {
    const { html, status } = await get(`${origin}/robots.txt`, 8000)
    if (status !== 200 || !html) return []
    const lines = html.split(/\r?\n/).map((l) => l.replace(/#.*$/, '').trim())
    const rules: string[] = []
    let active = false
    for (const line of lines) {
      const m = /^user-agent:\s*(.+)$/i.exec(line)
      if (m) { const a = m[1].trim().toLowerCase(); active = a === '*' || a.includes('prospectsignals'); continue }
      if (!active) continue
      const d = /^disallow:\s*(.*)$/i.exec(line)
      if (d && d[1].trim()) rules.push(d[1].trim())
    }
    return rules
  } catch { return [] }
}

function blocked(pathname: string, rules: string[]): boolean {
  return rules.some((r) => r === '/' || pathname.startsWith(r))
}

/** Same-site links on the path allow-list worth fetching, capped at max. */
export function linkCandidates(html: string, baseUrl: string, host: string, max: number): string[] {
  const $ = cheerio.load(html)
  const seen = new Set<string>()
  const scored: { url: string; score: number }[] = []
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? ''
    if (!href || href.startsWith('#') || /^(mailto|tel|javascript):/i.test(href)) return
    let u: URL
    try { u = new URL(href, baseUrl) } catch { return }
    if (!/^https?:$/.test(u.protocol)) return
    if (!sameSite(u.hostname, host)) return
    if (SKIP_EXT.test(u.pathname)) return
    u.hash = ''
    const key = u.toString()
    if (seen.has(key) || key.replace(/\/$/, '') === baseUrl.replace(/\/$/, '')) return
    const text = ($(el).text() || '').trim().slice(0, 80)
    const hay = `${u.pathname} ${text}`
    if (!PATH_ALLOW.test(hay)) return
    seen.add(key)
    // menu/about/team first — the pages the campaign actually needs
    const score = /menu|food/i.test(hay) ? 3 : /about|team|staff|story|chef/i.test(hay) ? 2 : 1
    scored.push({ url: key, score })
  })
  return scored.sort((a, b) => b.score - a.score).slice(0, max).map((s) => s.url)
}

async function crawlDomain(domain: string, maxPages: number, done: Set<string>): Promise<CachedPage[]> {
  const out: CachedPage[] = []
  const origin = `https://${domain}`
  const rules = await robotsDisallow(origin)
  const push = (p: CachedPage) => { out.push(p); appendFileSync(CACHE, `${JSON.stringify(p)}\n`) }

  const fetchOne = async (url: string, depth: number) => {
    if (done.has(url)) return null
    done.add(url)
    const now = new Date().toISOString()
    try {
      const u = new URL(url)
      if (blocked(u.pathname, rules)) {
        push({ domain, url, final_url: url, status: 0, headers: {}, html: '', bytes: 0, depth, fetched_at: now, error: 'robots-disallow' })
        return null
      }
      const r = await get(url)
      const page: CachedPage = {
        domain, url, final_url: r.final_url ?? url, status: r.status, headers: r.headers ?? {},
        html: r.html, bytes: r.bytes ?? 0, depth, fetched_at: now,
      }
      push(page)
      return page
    } catch (e) {
      push({ domain, url, final_url: url, status: 0, headers: {}, html: '', bytes: 0, depth, fetched_at: now, error: String((e as Error).message ?? e).slice(0, 200) })
      return null
    }
  }

  const home = (await fetchOne(`${origin}/`, 0)) ?? (await fetchOne(`http://${domain}/`, 0))
  if (!home?.html) return out

  const links = linkCandidates(home.html, home.final_url, new URL(home.final_url).hostname, maxPages - 1)
  for (const l of links) {
    await fetchOne(l, 1)
    await new Promise((r) => setTimeout(r, 400)) // polite, per-domain serial
  }
  return out
}

async function pool<T>(items: T[], n: number, fn: (t: T, i: number) => Promise<void>) {
  let i = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; await fn(items[k], k) }
  }))
}

/** Read the append-only page cache so crawls resume. */
export function loadCache(): CachedPage[] {
  if (!existsSync(CACHE)) return []
  return readFileSync(CACHE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as CachedPage)
}

async function main() {
  const argv = process.argv.slice(2)
  const arg = (k: string, d?: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d }
  const inFile = arg('in', 'input/campaign-input.csv')!
  const maxPages = Number(arg('pages', '8'))
  const concurrency = Number(arg('concurrency', '6'))
  const refetch = argv.includes('--refetch')

  mkdirSync(OUT_DIR, { recursive: true })
  const rows = parse(readFileSync(inFile, 'utf8'), { columns: true, skip_empty_lines: true }) as CsvRow[]

  const byDomain = new Map<string, CsvRow[]>()
  const noWeb: CsvRow[] = []
  for (const r of rows) {
    const d = normDomain(r.website)
    if (!d) { noWeb.push(r); continue }
    if (!byDomain.has(d)) byDomain.set(d, [])
    byDomain.get(d)!.push(r)
  }

  const done = new Set<string>()
  if (!refetch) for (const p of loadCache()) done.add(p.url)

  const domains = [...byDomain.keys()]
  const todo = refetch ? domains : domains.filter((d) => !done.has(`https://${d}/`))
  console.log(`${rows.length} rows → ${domains.length} domains (${noWeb.length} rows with no website)`)
  console.log(`${todo.length} to crawl, ${domains.length - todo.length} already cached · ${maxPages} pages/domain max`)

  let n = 0
  await pool(todo, concurrency, async (d) => {
    const pages = await crawlDomain(d, maxPages, done)
    const ok = pages.filter((p) => p.status >= 200 && p.status < 400 && p.html).length
    console.log(`[${++n}/${todo.length}] ${d} — ${ok}/${pages.length} pages`)
  })

  console.log(`\ncache: ${CACHE} (${loadCache().length} pages total)`)
  if (noWeb.length) console.log(`no web presence in the chamber data: ${noWeb.map((r) => r.name).join(', ')}`)
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) main().catch((e) => { console.error(e); process.exit(1) })
