// CALIBRATE stage: threshold sliders, confusion matrix and gut-labelling over the universe rows.

import { useMemo, useState } from 'react'
import type { ReactNode, CSSProperties } from 'react'
import type { UniverseRow } from '../lib/universe'
import { sigNum, sigStr } from '../lib/universe'
import { TIER_VAR } from '../lib/tiers'
import {
  agreement, bestThresholds, confusion, tierAt, round, pct,
  LIFETIME_VELOCITY_THRESHOLDS, RECENT_VELOCITY_THRESHOLDS,
  type CalSample, type CalTier,
} from '../lib/calibrate'
import { postAdopt } from '../lib/api'
import { loadLabels, saveLabels } from '../lib/labels'

type Mode = 'lifetime' | 'recent'
const CAL_TIERS: CalTier[] = ['HIGH', 'MID', 'LOW']

/** CALIBRATE stage: re-buckets rows live from threshold sliders and scores them against gut labels. */
export function CalibrateStage({ rows }: { rows: UniverseRow[] }) {
  const perReviewCount = useMemo(
    () => rows.filter((r) => sigStr(r, 'rv_data_source') === 'per_review').length,
    [rows],
  )
  const [mode, setMode] = useState<Mode>('lifetime')
  const init = mode === 'recent' ? RECENT_VELOCITY_THRESHOLDS : LIFETIME_VELOCITY_THRESHOLDS
  const [high, setHigh] = useState(init.HIGH)
  const [mid, setMid] = useState(init.MID)
  const [labels, setLabels] = useState<Map<string, CalTier>>(() => loadLabels())

  const metricKey = mode === 'recent' ? 'rv_reviews_per_month_recent' : 'rv_reviews_per_month_lifetime'

  function switchMode(m: Mode) {
    if (m === 'recent' && perReviewCount === 0) return
    setMode(m)
    const t = m === 'recent' ? RECENT_VELOCITY_THRESHOLDS : LIFETIME_VELOCITY_THRESHOLDS
    setHigh(t.HIGH); setMid(t.MID)
  }

  const samples: CalSample[] = useMemo(
    () => rows.map((r) => ({ name: r.name, metric: sigNum(r, metricKey), gut: labels.get(r.place_id) ?? null })),
    [rows, metricKey, labels],
  )
  const scorable = samples.filter((s) => s.metric !== null).length
  const maxMetric = Math.max(10, ...samples.map((s) => s.metric ?? 0))

  // Live tier distribution over the current sliders (UNKNOWN = no metric).
  const dist = useMemo(() => {
    const d = { HIGH: 0, MID: 0, LOW: 0, UNKNOWN: 0 }
    for (const s of samples) {
      if (s.metric === null) d.UNKNOWN++
      else d[tierAt(s.metric, high, mid)]++
    }
    return d
  }, [samples, high, mid])
  const distMax = Math.max(1, dist.HIGH, dist.MID, dist.LOW, dist.UNKNOWN)

  const labeledCount = samples.filter((s) => s.gut !== null).length
  const agree = agreement(samples, high, mid)
  const best = labeledCount > 0 ? bestThresholds(samples) : null
  const conf = labeledCount > 0 ? confusion(samples, high, mid) : null
  const constName = mode === 'recent' ? 'RECENT_VELOCITY_THRESHOLDS' : 'LIFETIME_VELOCITY_THRESHOLDS'

  const disagreements = useMemo(
    () => samples.filter((s) => s.gut !== null && s.metric !== null && tierAt(s.metric, high, mid) !== s.gut),
    [samples, high, mid],
  )

  return (
    <div style={{ padding: 16, maxWidth: 980 }}>
      {/* mode */}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 14, flexWrap: 'wrap' }}>
        <span style={{ color: 'var(--color-muted)', fontSize: 13 }}>Mode:</span>
        {(['lifetime', 'recent'] as Mode[]).map((m) => {
          const disabled = m === 'recent' && perReviewCount === 0
          const on = mode === m
          return (
            <button key={m} onClick={() => switchMode(m)} disabled={disabled} title={disabled ? 'no per_review rows in this dataset' : ''}
              style={{ border: `1px solid ${on ? 'var(--color-accent)' : 'var(--color-border)'}`, background: on ? 'var(--color-accent)' : 'transparent', color: on ? 'var(--color-on-fill)' : disabled ? 'var(--color-faint)' : 'var(--color-ink)', borderRadius: 6, padding: '4px 12px', fontSize: 12, cursor: disabled ? 'not-allowed' : 'pointer', fontWeight: 600 }}>
              {m === 'recent' ? `Recent${disabled ? ' (0 per_review)' : ''}` : 'Lifetime'}
            </button>
          )
        })}
        <span className="tabular" style={{ color: 'var(--color-muted)', fontSize: 12, marginLeft: 8 }}>
          metric: {metricKey} · {scorable} scorable / {rows.length - scorable} none
        </span>
      </div>

      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
        {/* thresholds */}
        <Panel title="Thresholds" style={{ flex: 1, minWidth: 300 }}>
          <Slider label="HIGH ≥" value={high} min={mid + 0.1} max={Math.ceil(maxMetric)} onChange={setHigh} current={init.HIGH} suggested={best ? round(best.high) : null} />
          <Slider label="MID ≥" value={mid} min={0} max={Math.max(0.1, high - 0.1)} onChange={setMid} current={init.MID} suggested={best ? round(best.mid) : null} />
          {best && (
            <button onClick={() => { setHigh(round(best.high)); setMid(round(best.mid)) }}
              style={{ marginTop: 8, border: '1px solid var(--color-accent)', background: 'transparent', color: 'var(--color-accent)', borderRadius: 6, padding: '4px 10px', fontSize: 12, cursor: 'pointer' }}>
              snap to suggested
            </button>
          )}
        </Panel>

        {/* agreement */}
        <Panel title="Agreement" style={{ minWidth: 180 }}>
          <div className="tabular" style={{ fontSize: 34, color: 'var(--color-accent)' }}>{pct(agree)}</div>
          <div className="tabular" style={{ fontSize: 12, color: 'var(--color-muted)' }}>{agree.agree} / {agree.total} labeled agree</div>
          {best && <div className="tabular" style={{ fontSize: 12, color: 'var(--color-muted)', marginTop: 4 }}>best-fit {pct(best)}</div>}
        </Panel>
      </div>

      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 16 }}>
        {/* live distribution */}
        <Panel title={`Live tier distribution (all ${rows.length})`} style={{ flex: 1, minWidth: 300 }}>
          {(['HIGH', 'MID', 'LOW', 'UNKNOWN'] as const).map((t) => (
            <div key={t} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5 }}>
              <span className="tabular" style={{ width: 64, fontSize: 12, color: TIER_VAR[t] }}>{t}</span>
              <div style={{ flex: 1, background: 'var(--color-panel2)', borderRadius: 3 }}>
                <div style={{ width: `${(dist[t] / distMax) * 100}%`, height: 14, background: TIER_VAR[t] }} />
              </div>
              <span className="tabular" style={{ width: 40, textAlign: 'right', fontSize: 12 }}>{dist[t]}</span>
            </div>
          ))}
          <div className="tabular" style={{ fontSize: 11, color: 'var(--color-muted)', marginTop: 4 }}>↻ updates as you drag</div>
        </Panel>

        {/* confusion */}
        <Panel title={`Confusion 3×3 (${labeledCount} labeled)`} style={{ minWidth: 260 }}>
          {conf ? <Confusion m={conf} /> : <Empty>label a few rows below to light this up</Empty>}
        </Panel>
      </div>

      {/* disagreements */}
      {labeledCount > 0 && (
        <Panel title="Disagreements @ current" style={{ marginTop: 16 }}>
          {disagreements.length === 0 ? <Empty>none — every labeled row agrees</Empty> : (
            <div className="tabular" style={{ fontSize: 12 }}>
              {disagreements.map((s) => (
                <div key={s.name} style={{ padding: '2px 0' }}>
                  {s.name} — gut <b style={{ color: TIER_VAR[s.gut as CalTier] }}>{s.gut}</b> vs computed <b style={{ color: TIER_VAR[tierAt(s.metric as number, high, mid)] }}>{tierAt(s.metric as number, high, mid)}</b> (metric {round(s.metric as number)})
                </div>
              ))}
            </div>
          )}
        </Panel>
      )}

      {/* overfit + adopt */}
      <div style={{ marginTop: 16, border: '1px solid var(--color-low)', background: 'var(--color-low-tint)', borderRadius: 8, padding: 10, fontSize: 12, color: 'var(--color-low)' }}>
        ⚠ Overfit guard: {labeledCount} labels grid-searched over the observed metric values. A jump to 100% on &lt;20 labels is likely overfit — trust the confusion <i>shape</i>, not the headline %.
      </div>
      <AdoptBox mode={mode} constName={constName} high={round(high)} mid={round(mid)} />

      <LabelPanel rows={rows} metricKey={metricKey} labels={labels} onLabel={(id, t) => {
        const next = new Map(labels)
        if (next.get(id) === t) next.delete(id)
        else next.set(id, t)
        setLabels(next)
        saveLabels(next)
      }} />
    </div>
  )
}

function Panel({ title, children, style }: { title: string; children: ReactNode; style?: CSSProperties }) {
  return (
    <div style={{ border: '1px solid var(--color-border)', borderRadius: 8, padding: 12, background: 'var(--color-panel)', ...style }}>
      <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--color-muted)', marginBottom: 10 }}>{title}</div>
      {children}
    </div>
  )
}

function Empty({ children }: { children: ReactNode }) {
  return <div style={{ color: 'var(--color-faint)', fontSize: 12 }}>{children}</div>
}

function Slider({ label, value, min, max, onChange, current, suggested }: {
  label: string; value: number; min: number; max: number; onChange: (n: number) => void; current: number; suggested: number | null
}) {
  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 2 }}>
        <span>{label}</span>
        <span className="tabular" style={{ color: 'var(--color-accent)' }}>{value.toFixed(1)}</span>
      </div>
      <input type="range" min={min} max={max} step={0.1} value={value} onChange={(e) => onChange(Number(e.target.value))} style={{ width: '100%', accentColor: 'var(--color-accent)' }} />
      <div className="tabular" style={{ fontSize: 11, color: 'var(--color-muted)' }}>
        current {current}{suggested !== null ? ` · suggested ${suggested}` : ''}
      </div>
    </div>
  )
}

function Confusion({ m }: { m: Record<CalTier, Record<CalTier, number>> }) {
  return (
    <table className="tabular" style={{ borderCollapse: 'collapse', fontSize: 12 }}>
      <thead>
        <tr><th style={{ padding: 4, color: 'var(--color-muted)' }}>gut↓ / comp→</th>{CAL_TIERS.map((c) => <th key={c} style={{ padding: 4, color: TIER_VAR[c] }}>{c}</th>)}</tr>
      </thead>
      <tbody>
        {CAL_TIERS.map((g) => (
          <tr key={g}>
            <td style={{ padding: 4, color: TIER_VAR[g] }}>{g}</td>
            {CAL_TIERS.map((c) => {
              const v = m[g][c]
              const diag = g === c
              return <td key={c} style={{ padding: '6px 10px', textAlign: 'center', background: v === 0 ? 'transparent' : diag ? 'var(--color-high-tint)' : 'var(--color-miss-tint)', border: '1px solid var(--color-panel2)' }}>{v}</td>
            })}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function AdoptBox({ mode, constName, high, mid }: { mode: Mode; constName: string; high: number; mid: number }) {
  const snippet = `${constName} = { HIGH: ${high}, MID: ${mid} }`
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<string | null>(null)

  async function writeToSource() {
    if (!window.confirm(`Write ${constName} = { HIGH: ${high}, MID: ${mid} } into src/modules/reviews.ts and bump ENRICHMENT_VERSION?\n\nThis edits source; re-enrich + re-ingest to see it in the universe.`)) return
    setBusy(true)
    setStatus(null)
    try {
      const res = await postAdopt({ mode, high, mid })
      setStatus(res.ok ? `✅ wrote ${res.constName} → reviews.ts (version ${res.version})` : `❌ ${res.error ?? 'adopt failed'}`)
    } catch (e) {
      setStatus(`❌ ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ marginTop: 12, border: '1px solid var(--color-border)', borderRadius: 8, padding: 10, background: 'var(--color-panel)' }}>
      <div style={{ fontSize: 12, color: 'var(--color-muted)', marginBottom: 6 }}>💡 To adopt — set in <code>src/modules/reviews.ts</code>:</div>
      <code className="tabular" style={{ display: 'block', background: 'var(--color-panel2)', padding: 8, borderRadius: 6, fontSize: 12 }}>{snippet}</code>
      <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button onClick={() => navigator.clipboard?.writeText(snippet)} style={{ border: '1px solid var(--color-accent)', background: 'transparent', color: 'var(--color-accent)', borderRadius: 6, padding: '4px 10px', fontSize: 12, cursor: 'pointer' }}>copy</button>
        <button onClick={writeToSource} disabled={busy} style={{ border: '1px solid var(--color-accent)', background: busy ? 'var(--color-panel2)' : 'var(--color-accent)', color: busy ? 'var(--color-muted)' : 'var(--color-on-fill)', borderRadius: 6, padding: '4px 10px', fontSize: 12, fontWeight: 600, cursor: busy ? 'not-allowed' : 'pointer' }}>{busy ? 'writing…' : 'write to source'}</button>
        {status && <span className="tabular" style={{ fontSize: 12, color: status.startsWith('✅') ? 'var(--color-high)' : 'var(--color-miss)' }}>{status}</span>}
      </div>
    </div>
  )
}

function LabelPanel({ rows, metricKey, labels, onLabel }: {
  rows: UniverseRow[]; metricKey: string; labels: Map<string, CalTier>; onLabel: (id: string, t: CalTier) => void
}) {
  const [q, setQ] = useState('')
  const matches = useMemo(() => {
    const needle = q.trim().toLowerCase()
    if (!needle) return rows.slice(0, 12)
    return rows.filter((r) => `${r.name} ${r.city ?? ''}`.toLowerCase().includes(needle)).slice(0, 20)
  }, [rows, q])

  return (
    <Panel title={`Label restaurants you know (${labels.size} of ${rows.length} labeled)`} style={{ marginTop: 16 }}>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="search a place you know…"
        style={{ width: '100%', background: 'var(--color-panel2)', border: '1px solid var(--color-border)', borderRadius: 6, color: 'var(--color-ink)', padding: '5px 10px', fontSize: 13, marginBottom: 8 }} />
      {matches.map((r) => {
        const cur = labels.get(r.place_id) ?? null
        return (
          <div key={r.place_id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0', fontSize: 13 }}>
            <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.name} <span style={{ color: 'var(--color-muted)' }}>{r.city ?? ''}</span></span>
            <span className="tabular" style={{ width: 50, textAlign: 'right', color: 'var(--color-muted)', fontSize: 12 }}>{(sigNum(r, metricKey) ?? 0).toFixed(1)}</span>
            {CAL_TIERS.map((t) => (
              <button key={t} onClick={() => onLabel(r.place_id, t)}
                style={{ border: `1px solid ${cur === t ? TIER_VAR[t] : 'var(--color-border)'}`, background: cur === t ? TIER_VAR[t] : 'transparent', color: cur === t ? 'var(--color-on-fill)' : 'var(--color-muted)', borderRadius: 4, padding: '2px 8px', fontSize: 11, cursor: 'pointer', fontWeight: 600 }}>
                {t}
              </button>
            ))}
          </div>
        )
      })}
    </Panel>
  )
}
