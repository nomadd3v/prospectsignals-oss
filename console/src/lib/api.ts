// Typed fetch wrappers for the Slice 2 write endpoints (console/server/api.ts).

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
  const r = await fetch('/api/export', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  })
  return (await r.json()) as ExportRes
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
  const r = await fetch('/api/adopt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  })
  return (await r.json()) as AdoptRes
}
