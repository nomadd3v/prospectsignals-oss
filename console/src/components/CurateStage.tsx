// CURATE stage: choose which tiers to keep and preview the kept/dropped counts.

import { useMemo, useState } from 'react'
import type { UniverseRow } from '../lib/universe'
import { isCuratedRow } from '../lib/curate'
import { TIERS, TIER_VAR, tierCounts, type Tier } from '../lib/tiers'
import { postExport } from '../lib/api'

/** CURATE preview — live isCurated kept/dropped + histogram. EXPORT writes
 *  curated.json via the dev-server middleware (/api/export). */
export function CurateStage({ rows }: { rows: UniverseRow[] }) {
  const [keep, setKeep] = useState<Set<Tier>>(new Set<Tier>(['HIGH', 'MID']))
  const [requireContact, setRequireContact] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<string | null>(null)

  async function doExport() {
    setBusy(true)
    setStatus(null)
    try {
      const res = await postExport({ tiers: [...keep], requireContact })
      setStatus(res.ok ? `✅ wrote ${res.count} records → ${res.output}` : `❌ ${res.error ?? 'export failed'}`)
    } catch (e) {
      setStatus(`❌ ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  const counts = useMemo(() => tierCounts(rows), [rows])
  const kept = useMemo(
    () => rows.filter((r) => isCuratedRow(r, { tiers: [...keep], requireContact })).length,
    [rows, keep, requireContact],
  )
  const max = Math.max(1, ...TIERS.map((t) => counts[t]))

  function toggle(t: Tier) {
    const next = new Set(keep)
    if (next.has(t)) next.delete(t)
    else next.add(t)
    setKeep(next)
  }

  return (
    <div style={{ padding: 16, maxWidth: 720 }}>
      <h3 style={{ marginTop: 0, fontSize: 13, textTransform: 'uppercase', letterSpacing: 0.6, color: 'var(--color-muted)' }}>Curate → Export</h3>

      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 16 }}>
        <span style={{ color: 'var(--color-muted)', fontSize: 13 }}>Keep tiers:</span>
        {TIERS.map((t) => {
          const on = keep.has(t)
          return (
            <button
              key={t}
              onClick={() => toggle(t)}
              className="tabular"
              style={{
                border: `1px solid ${on ? TIER_VAR[t] : 'var(--color-border)'}`,
                background: on ? TIER_VAR[t] : 'transparent',
                color: on ? 'var(--color-on-fill)' : 'var(--color-muted)',
                borderRadius: 6, padding: '4px 12px', fontSize: 12, fontWeight: 600, cursor: 'pointer',
              }}
            >
              {on ? '▣' : '☐'} {t}
            </button>
          )
        })}
        <label style={{ marginLeft: 12, fontSize: 13, color: 'var(--color-muted)', display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}>
          <input type="checkbox" checked={requireContact} onChange={(e) => setRequireContact(e.target.checked)} />
          require contact (phone)
        </label>
      </div>

      <div style={{ display: 'flex', gap: 24, alignItems: 'center', flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 280 }}>
          {TIERS.map((t) => {
            const isKept = keep.has(t)
            return (
              <div key={t} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                <span className="tabular" style={{ width: 56, fontSize: 12, color: TIER_VAR[t] }}>{t}</span>
                <div style={{ flex: 1, background: 'var(--color-panel2)', borderRadius: 3, overflow: 'hidden' }}>
                  <div style={{ width: `${(counts[t] / max) * 100}%`, height: 16, background: TIER_VAR[t], opacity: isKept ? 1 : 0.28 }} />
                </div>
                <span className="tabular" style={{ width: 44, textAlign: 'right', fontSize: 12 }}>{counts[t]}</span>
                <span style={{ width: 56, fontSize: 11, color: isKept ? 'var(--color-high)' : 'var(--color-faint)' }}>{isKept ? 'kept' : 'dropped'}</span>
              </div>
            )
          })}
        </div>

        <div style={{ textAlign: 'center', border: '1px solid var(--color-border)', borderRadius: 10, padding: '16px 24px', background: 'var(--color-panel)' }}>
          <div className="tabular" style={{ fontSize: 32, color: 'var(--color-high)' }}>{kept}</div>
          <div className="tabular" style={{ fontSize: 12, color: 'var(--color-muted)' }}>kept of {rows.length}</div>
          <div className="tabular" style={{ fontSize: 12, color: 'var(--color-low)' }}>{rows.length - kept} dropped</div>
        </div>
      </div>

      <div style={{ marginTop: 18, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <button
          onClick={doExport}
          disabled={busy || kept === 0}
          style={{
            border: '1px solid var(--color-accent)',
            background: busy ? 'var(--color-panel2)' : 'var(--color-accent)',
            color: busy ? 'var(--color-muted)' : 'var(--color-on-fill)',
            borderRadius: 8, padding: '8px 16px', fontSize: 13, fontWeight: 600,
            cursor: busy || kept === 0 ? 'not-allowed' : 'pointer',
          }}
        >
          {busy ? 'exporting…' : `📤 Export ${kept} → output/curated.json`}
        </button>
        {status && <span className="tabular" style={{ fontSize: 12, color: status.startsWith('✅') ? 'var(--color-high)' : 'var(--color-miss)' }}>{status}</span>}
      </div>
    </div>
  )
}
