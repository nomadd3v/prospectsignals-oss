// Typed fetch wrappers for the Slice 2 write endpoints (console/server/api.ts).

const TOKEN_KEY = 'ps_console_token'

/** Headers for a write call. If the server answers 401 the caller asks for the token once. */
function headers(): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' }
  const t = sessionStorage.getItem(TOKEN_KEY)
  if (t) h['x-console-token'] = t
  return h
}

/** POST JSON; on 401 prompt for the console token (kept for the tab session) and retry once. */
async function post<T>(url: string, body: unknown): Promise<T> {
  let r = await fetch(url, { method: 'POST', headers: headers(), body: JSON.stringify(body) })
  if (r.status === 401) {
    const t = window.prompt('This console requires its access token (CONSOLE_TOKEN):')
    if (t) {
      sessionStorage.setItem(TOKEN_KEY, t)
      r = await fetch(url, { method: 'POST', headers: headers(), body: JSON.stringify(body) })
    }
  }
  return (await r.json()) as T
}

export interface ExportReq {
  tiers: string[]
  requireContact: boolean
  absentOnly?: boolean
  out?: string
}
export interface ExportRes {
  ok: boolean
  output?: string
  count?: number | null
  error?: string
}

/** POST the curation choices to the dev-only export endpoint. */
export async function postExport(req: ExportReq): Promise<ExportRes> {
  return post<ExportRes>('/api/export', req)
}

export interface AdoptReq {
  mode: 'lifetime' | 'recent'
  high: number
  mid: number
}
export interface AdoptRes {
  ok: boolean
  file?: string
  constName?: string
  version?: string | null
  error?: string
}

/** POST the chosen thresholds to the dev-only adopt endpoint (rewrites reviews.ts). */
export async function postAdopt(req: AdoptReq): Promise<AdoptRes> {
  return post<AdoptRes>('/api/adopt', req)
}
