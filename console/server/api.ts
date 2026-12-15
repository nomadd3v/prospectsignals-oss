// Vite dev-server middleware for the operator console: two guarded POST endpoints
// (/api/export runs the exporter, /api/adopt rewrites scoring thresholds). Dev-only.

import type { Plugin } from 'vite'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve, relative, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tokenOk } from './auth'

// console/server/api.ts → repo root is two levels up.
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const REVIEWS = resolve(ROOT, 'src/modules/reviews.ts')
const TYPES = resolve(ROOT, 'src/types/index.ts')

type Json = Record<string, unknown>

const TIERS = new Set(['HIGH', 'MID', 'LOW', 'UNKNOWN'])
const OUTPUT_DIR = resolve(ROOT, 'output')

/** Only plain relative *.json paths that resolve inside <repo>/output/. */
function isSafeOutputPath(p: string): boolean {
  if (isAbsolute(p) || p.startsWith('-') || !/^[\w./-]+\.json$/.test(p)) return false
  const rel = relative(OUTPUT_DIR, resolve(ROOT, p))
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/** The write endpoints edit source files and spawn processes, so they only answer
 *  same-origin JSON requests from a loopback Host. Blocks cross-site POSTs (CSRF)
 *  and DNS-rebinding from other web pages. */
function isTrustedRequest(req: IncomingMessage): boolean {
  const host = (req.headers.host ?? '').replace(/:\d+$/, '')
  if (host !== 'localhost' && host !== '127.0.0.1') return false
  if (!(req.headers['content-type'] ?? '').startsWith('application/json')) return false
  const origin = req.headers.origin
  if (origin) {
    try {
      if (new URL(origin).host !== req.headers.host) return false
    } catch {
      return false
    }
  }
  return true
}

function readJson(req: IncomingMessage): Promise<Json> {
  return new Promise((res, rej) => {
    let b = ''
    req.on('data', (c) => {
      b += c
      if (b.length > 64 * 1024) {
        rej(new Error('request body too large'))
        req.destroy()
      }
    })
    req.on('end', () => {
      try {
        res(b ? (JSON.parse(b) as Json) : {})
      } catch (e) {
        rej(e)
      }
    })
    req.on('error', rej)
  })
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(body))
}

function run(cmd: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((done) => {
    const p = spawn(cmd, args, { cwd: ROOT })
    let stdout = ''
    let stderr = ''
    p.stdout.on('data', (d) => (stdout += String(d)))
    p.stderr.on('data', (d) => (stderr += String(d)))
    p.on('close', (code) => done({ code: code ?? 1, stdout, stderr }))
    p.on('error', (e) => done({ code: 1, stdout, stderr: String(e) }))
  })
}

// ─── EXPORT: spawn the parameterized exporter ────────────────────────────────
async function handleExport(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readJson(req)
  // Allow-list every value that reaches the child process: arbitrary strings
  // could otherwise smuggle extra CLI flags or write outside output/.
  const tiers =
    Array.isArray(body.tiers) && body.tiers.length
      ? (body.tiers as unknown[]).filter((t): t is string => typeof t === 'string' && TIERS.has(t))
      : ['HIGH', 'MID']
  if (!tiers.length) return sendJson(res, 400, { ok: false, error: 'tiers must be HIGH, MID, LOW or UNKNOWN' })
  const out = typeof body.out === 'string' && body.out ? body.out : 'output/curated.json'
  if (!isSafeOutputPath(out)) {
    return sendJson(res, 400, { ok: false, error: 'out must be a *.json path inside output/' })
  }
  const args = ['run', 'export-universe', '--', '--tiers', tiers.join(','), '--out', out]
  if (body.requireContact) args.push('--require-contact')
  if (body.absentOnly) args.push('--absent-only')

  const r = await run('npm', args)
  if (r.code !== 0) return sendJson(res, 500, { ok: false, error: (r.stderr || r.stdout).slice(-600) })
  const m = r.stdout.match(/COUNT=(\d+)/)
  sendJson(res, 200, { ok: true, output: out, count: m ? Number(m[1]) : null })
}

// ─── ADOPT: rewrite the chosen threshold const + bump ENRICHMENT_VERSION ──────
function setThreshold(src: string, constName: string, field: 'HIGH' | 'MID', value: number): string {
  const re = new RegExp(`(export const ${constName} = \\{[\\s\\S]*?\\b${field}:\\s*)[\\d.]+`)
  if (!re.test(src)) throw new Error(`could not locate ${constName}.${field} in reviews.ts`)
  return src.replace(re, `$1${value}`)
}

function bumpVersion(src: string): string {
  return src.replace(
    /(ENRICHMENT_VERSION = ')(\d+)\.(\d+)\.(\d+)(')/,
    (_m, p: string, a: string, b: string, c: string, q: string) => `${p}${a}.${b}.${Number(c) + 1}${q}`,
  )
}

async function handleAdopt(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readJson(req)
  const mode = body.mode === 'recent' ? 'recent' : 'lifetime'
  const high = Number(body.high)
  const mid = Number(body.mid)
  if (!Number.isFinite(high) || !Number.isFinite(mid) || high <= mid) {
    return sendJson(res, 400, { ok: false, error: 'need numeric high > mid' })
  }
  const constName = mode === 'recent' ? 'RECENT_VELOCITY_THRESHOLDS' : 'LIFETIME_VELOCITY_THRESHOLDS'
  try {
    let src = readFileSync(REVIEWS, 'utf-8')
    src = setThreshold(src, constName, 'HIGH', high)
    src = setThreshold(src, constName, 'MID', mid)
    writeFileSync(REVIEWS, src, 'utf-8')

    let types = readFileSync(TYPES, 'utf-8')
    types = bumpVersion(types)
    writeFileSync(TYPES, types, 'utf-8')
    const version = types.match(/ENRICHMENT_VERSION = '([\d.]+)'/)?.[1] ?? null

    sendJson(res, 200, { ok: true, file: 'src/modules/reviews.ts', constName, high, mid, version })
  } catch (e) {
    sendJson(res, 500, { ok: false, error: e instanceof Error ? e.message : String(e) })
  }
}

/** Vite middleware plugin exposing the console's two write endpoints. Dev-only by
 *  design — this tool is never `vite build`-served. */
export function apiPlugin(): Plugin {
  return {
    name: 'ps-console-api',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.method !== 'POST' || !req.url?.startsWith('/api/')) return next()
        if (!isTrustedRequest(req)) return sendJson(res, 403, { ok: false, error: 'forbidden' })
        if (!tokenOk(process.env.CONSOLE_TOKEN, req.headers)) return sendJson(res, 401, { ok: false, error: 'console token required' })
        if (req.url === '/api/export') {
          handleExport(req, res).catch((e) => sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : 'bad request' }))
          return
        }
        if (req.url === '/api/adopt') {
          handleAdopt(req, res).catch((e) => sendJson(res, 400, { ok: false, error: e instanceof Error ? e.message : 'bad request' }))
          return
        }
        next()
      })
    },
  }
}
