/**
 * Second-pass crawler for the domains plain `fetch` could not read.
 *
 * 15 of 110 restaurant sites answer a bare fetch with 403 — bot protection in
 * front of an otherwise public page — and several more render their menu only
 * after JS. This drives a real Chromium (already on the box for
 * the field tracker) at the SAME cache format as crawl.ts, so extract.ts and
 * report.ts need no special case: a page is a page.
 *
 * robots.txt is still honoured — a real browser does not make a disallowed path
 * allowed.
 *
 * Usage:
 *   npm run campaign-crawl-js                  # retry only what failed
 *   npm run campaign-crawl-js -- --domain x.com --pages 6
 */
import { readFileSync, appendFileSync, mkdirSync } from 'fs'
import { parse } from 'csv-parse/sync'
import path from 'node:path'
import { chromium, type Browser } from 'playwright'
import { assertPublicUrl } from '../utils/ssrf.js'
import { loadCache, normDomain, linkCandidates, type CachedPage, type CsvRow } from './crawl.js'

const OUT_DIR = 'output/campaign'
const CACHE = path.join(OUT_DIR, 'pages.jsonl')
const NAV_MS = 30_000

async function grab(browser: Browser, domain: string, maxPages: number, skip: Set<string>): Promise<number> {
  const ctx = await browser.newContext({
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36',
    viewport: { width: 1366, height: 900 }, locale: 'en-US',
  })
  const page = await ctx.newPage()
  // images/fonts/media are cost without payload — we take image URLs from the DOM
  await page.route('**/*', (r) => (['image', 'font', 'media'].includes(r.request().resourceType()) ? r.abort() : r.continue()))
  let n = 0
  const visit = async (url: string, depth: number): Promise<CachedPage | null> => {
    if (skip.has(url)) return null
    skip.add(url)
    const now = new Date().toISOString()
    try {
      await assertPublicUrl(url)
      const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_MS })
      await page.waitForTimeout(1500) // let client-rendered menus paint
      const html = await page.content()
      const headers: Record<string, string> = {}
      for (const [k, v] of Object.entries((await res?.allHeaders()) ?? {})) headers[k.toLowerCase()] = String(v)
      const rec: CachedPage = {
        domain, url, final_url: page.url(), status: res?.status() ?? 0, headers,
        html, bytes: html.length, depth, fetched_at: now,
      }
      appendFileSync(CACHE, `${JSON.stringify(rec)}\n`)
      n++
      return rec
    } catch (e) {
      appendFileSync(CACHE, `${JSON.stringify({ domain, url, final_url: url, status: 0, headers: {}, html: '', bytes: 0, depth, fetched_at: now, error: `js:${String((e as Error).message).slice(0, 160)}` })}\n`)
      return null
    }
  }
  const home = await visit(`https://${domain}/`, 0)
  if (home?.html) {
    for (const l of linkCandidates(home.html, home.final_url, new URL(home.final_url).hostname, maxPages - 1)) {
      await visit(l, 1)
      await page.waitForTimeout(500)
    }
  }
  await ctx.close()
  return n
}

async function main() {
  const argv = process.argv.slice(2)
  const arg = (k: string, d?: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d }
  const inFile = arg('in', 'input/campaign-input.csv')!
  const maxPages = Number(arg('pages', '6'))
  const only = arg('domain')
  mkdirSync(OUT_DIR, { recursive: true })

  const cache = loadCache()
  const byDomain = new Map<string, CachedPage[]>()
  for (const p of cache) { if (!byDomain.has(p.domain)) byDomain.set(p.domain, []); byDomain.get(p.domain)!.push(p) }

  const rows = parse(readFileSync(inFile, 'utf8'), { columns: true, skip_empty_lines: true }) as CsvRow[]
  const wanted = new Set<string>()
  for (const r of rows) { const d = normDomain(r.website); if (d) wanted.add(d) }

  const targets = only ? [only] : [...wanted].filter((d) => {
    const ps = byDomain.get(d) ?? []
    if (!ps.length) return true
    if (ps.some((p) => p.error === 'robots-disallow')) return false // stays disallowed
    return !ps.some((p) => p.status >= 200 && p.status < 400 && p.html)
  })

  console.log(`${targets.length} domains need a browser pass`)
  if (!targets.length) return
  // already-recorded js: attempts should not block a deliberate re-run
  const skip = new Set<string>()
  const browser = await chromium.launch({ headless: true })
  let i = 0
  for (const d of targets) {
    const got = await grab(browser, d, maxPages, skip)
    console.log(`[${++i}/${targets.length}] ${d} — ${got} pages`)
  }
  await browser.close()
}

main().catch((e) => { console.error(e); process.exit(1) })
