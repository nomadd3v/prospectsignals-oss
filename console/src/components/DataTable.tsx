// DATA stage: filterable, sortable table (cards on mobile) of universe rows.

import { useMemo, useState } from 'react'
import type { UniverseRow } from '../lib/universe'
import { sigNum, sigStr } from '../lib/universe'
import { normTier, TIERS, TIER_VAR, type Tier } from '../lib/tiers'
import { REGIONS, cityToRegion, type Region } from '../lib/regions'
import { ORIGINS, WORK_STATUSES, WORK_STATUS_COLOR, hasNotes, originOf, type Origin } from '../lib/tracker'
import { CHAIN_SCALES, CHAIN_SCALE_COLOR, isBlacklisted, type ChainScale } from '../lib/chains'
import { useMediaQuery } from '../lib/useMediaQuery'
import { TierChip } from './TierChip'
import { AccelGlyph } from './AccelGlyph'

type SortKey = 'name' | 'city' | 'tier' | 'reviews' | 'rating' | 'velocity'
const TIER_RANK: Record<Tier, number> = { HIGH: 3, MID: 2, LOW: 1, UNKNOWN: 0 }
const SOURCES = ['per_review', 'lifetime_estimate', 'none']

interface VM {
  row: UniverseRow
  velocity: number | null
  accel: number | null
  source: string
  hasSos: boolean
  hasAbc: boolean
  origin: Origin
  workStatus: string
  notes: boolean
  inactive: boolean
  chainScale: string
  blacklisted: boolean
}

function toVM(row: UniverseRow): VM {
  return {
    row,
    velocity: sigNum(row, 'rv_reviews_per_month_recent') ?? sigNum(row, 'rv_reviews_per_month_lifetime'),
    accel: sigNum(row, 'rv_velocity_acceleration'),
    source: sigStr(row, 'rv_data_source') ?? 'none',
    hasSos: sigStr(row, 'sos_entity_name') !== null || sigStr(row, 'sos_formation_date') !== null,
    hasAbc: sigStr(row, 'abc_license_type') !== null,
    origin: originOf(row),
    workStatus: row.work_status ?? '—',
    notes: hasNotes(row),
    inactive: row.inactive === true,
    chainScale: row.chain_scale ?? '—',
    blacklisted: isBlacklisted(row),
  }
}

function Chip({ on, color, label, onClick }: { on: boolean; color: string; label: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="tabular"
      style={{
        border: `1px solid ${on ? color : 'var(--color-border)'}`,
        background: on ? color : 'transparent',
        color: on ? 'var(--color-on-fill)' : 'var(--color-muted)',
        borderRadius: 999, padding: '2px 10px', fontSize: 12, cursor: 'pointer', fontWeight: 600,
      }}
    >
      {label}
    </button>
  )
}


/** DATA stage: filters, sorts and renders universe rows, with a detail drawer on selection. */
export function DataTable({ rows, onSelect }: { rows: UniverseRow[]; onSelect: (r: UniverseRow) => void }) {
  const isMobile = useMediaQuery('(max-width: 760px)')
  const [tierF, setTierF] = useState<Set<Tier>>(new Set())
  const [srcF, setSrcF] = useState<Set<string>>(new Set())
  const [regionF, setRegionF] = useState<Set<Region>>(new Set())
  const [originF, setOriginF] = useState<Set<Origin>>(new Set())
  const [workF, setWorkF] = useState<Set<string>>(new Set())
  const [hideInactive, setHideInactive] = useState(false)
  const [chainF, setChainF] = useState<Set<ChainScale>>(new Set())
  const [hideBlacklisted, setHideBlacklisted] = useState(false)
  const [q, setQ] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>('tier')
  const [sortDir, setSortDir] = useState<1 | -1>(-1)

  const view = useMemo(() => {
    const needle = q.trim().toLowerCase()
    let vms = rows.map(toVM)
    if (tierF.size) vms = vms.filter((v) => tierF.has(normTier(v.row.tier)))
    if (srcF.size) vms = vms.filter((v) => srcF.has(v.source))
    if (regionF.size) vms = vms.filter((v) => regionF.has(cityToRegion(v.row.city)))
    if (originF.size) vms = vms.filter((v) => originF.has(v.origin))
    if (workF.size) vms = vms.filter((v) => workF.has(v.workStatus))
    if (hideInactive) vms = vms.filter((v) => !v.inactive)
    if (chainF.size) vms = vms.filter((v) => chainF.has(v.chainScale as ChainScale))
    if (hideBlacklisted) vms = vms.filter((v) => !v.blacklisted)
    if (needle) vms = vms.filter((v) => `${v.row.name} ${v.row.city ?? ''}`.toLowerCase().includes(needle))
    vms.sort((a, b) => {
      let d = 0
      switch (sortKey) {
        case 'name': d = a.row.name.localeCompare(b.row.name); break
        case 'city': d = (a.row.city ?? '').localeCompare(b.row.city ?? ''); break
        case 'tier': d = TIER_RANK[normTier(a.row.tier)] - TIER_RANK[normTier(b.row.tier)]; break
        case 'reviews': d = (a.row.reviews ?? -1) - (b.row.reviews ?? -1); break
        case 'rating': d = (a.row.rating ?? -1) - (b.row.rating ?? -1); break
        case 'velocity': d = (a.velocity ?? -1) - (b.velocity ?? -1); break
      }
      return d * sortDir
    })
    return vms
  }, [rows, tierF, srcF, regionF, originF, workF, hideInactive, chainF, hideBlacklisted, q, sortKey, sortDir])

  function toggle<T>(set: Set<T>, setter: (s: Set<T>) => void, val: T) {
    const next = new Set(set)
    if (next.has(val)) next.delete(val)
    else next.add(val)
    setter(next)
  }
  function sortBy(k: SortKey) {
    if (k === sortKey) setSortDir((d) => (d === 1 ? -1 : 1))
    else { setSortKey(k); setSortDir(k === 'name' || k === 'city' ? 1 : -1) }
  }

  return (
    <div style={{ padding: 12 }}>
      {/* filter bar */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
        {TIERS.map((t) => (
          <Chip key={t} on={tierF.has(t)} color={TIER_VAR[t]} label={t} onClick={() => toggle(tierF, setTierF, t)} />
        ))}
        <span style={{ width: 1, height: 18, background: 'var(--color-border)' }} />
        {SOURCES.map((s) => (
          <Chip key={s} on={srcF.has(s)} color="var(--color-accent)" label={s} onClick={() => toggle(srcF, setSrcF, s)} />
        ))}
        <span style={{ width: 1, height: 18, background: 'var(--color-border)' }} />
        {REGIONS.map((r) => (
          <Chip key={r} on={regionF.has(r)} color="var(--color-region)" label={r} onClick={() => toggle(regionF, setRegionF, r)} />
        ))}
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="search name / city…"
          style={{
            marginLeft: 'auto', background: 'var(--color-panel2)', border: '1px solid var(--color-border)',
            borderRadius: 6, color: 'var(--color-ink)', padding: '5px 10px', fontSize: 13, minWidth: 180,
          }}
        />
      </div>
      {/* rep-work filter bar (ADR-002) */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
        <span style={{ color: 'var(--color-faint)', fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5 }}>rep work</span>
        {ORIGINS.map((o) => (
          <Chip key={o} on={originF.has(o)} color="var(--color-origin)" label={o} onClick={() => toggle(originF, setOriginF, o)} />
        ))}
        <span style={{ width: 1, height: 18, background: 'var(--color-border)' }} />
        {WORK_STATUSES.map((w) => (
          <Chip key={w} on={workF.has(w)} color={WORK_STATUS_COLOR[w]} label={w} onClick={() => toggle(workF, setWorkF, w)} />
        ))}
        <label style={{ marginLeft: 8, fontSize: 12, color: 'var(--color-muted)', display: 'flex', gap: 5, alignItems: 'center', cursor: 'pointer' }}>
          <input type="checkbox" checked={hideInactive} onChange={(e) => setHideInactive(e.target.checked)} />
          hide inactive
        </label>
        <span style={{ width: 1, height: 18, background: 'var(--color-border)' }} />
        {CHAIN_SCALES.map((c) => (
          <Chip key={c} on={chainF.has(c)} color={CHAIN_SCALE_COLOR[c]} label={c} onClick={() => toggle(chainF, setChainF, c)} />
        ))}
        <label style={{ marginLeft: 8, fontSize: 12, color: 'var(--color-muted)', display: 'flex', gap: 5, alignItems: 'center', cursor: 'pointer' }}>
          <input type="checkbox" checked={hideBlacklisted} onChange={(e) => setHideBlacklisted(e.target.checked)} />
          hide blacklisted (chains / bad matches)
        </label>
      </div>
      <div className="tabular" style={{ color: 'var(--color-muted)', fontSize: 12, marginBottom: 8 }}>
        {view.length} of {rows.length} shown
      </div>

      {isMobile ? <Cards view={view} onSelect={onSelect} /> : <Table view={view} sortKey={sortKey} sortDir={sortDir} onSort={sortBy} onSelect={onSelect} />}
    </div>
  )
}

function SourceCell({ source }: { source: string }) {
  if (source === 'per_review') return <span className="tabular" style={{ fontSize: 12 }}>per_review</span>
  if (source === 'lifetime_estimate') return <span className="tabular" style={{ fontSize: 12, color: 'var(--color-muted)' }}>~lifetime</span>
  return <span className="tabular" style={{ fontSize: 12, color: 'var(--color-faint)' }}>⊘none</span>
}

function PresenceDot({ on }: { on: boolean }) {
  return <span style={{ color: on ? 'var(--color-accent)' : 'var(--color-faint)' }}>{on ? '●' : '·'}</span>
}

function TrackerBadge({ status }: { status: string | null }) {
  const imported = status === 'imported'
  return (
    <span className="tabular" style={{ fontSize: 11, color: imported ? 'var(--color-high)' : 'var(--color-low)' }}>
      {imported ? 'imported' : 'absent'}
    </span>
  )
}

function WorkCell({ status, notes }: { status: string; notes: boolean }) {
  const color = WORK_STATUS_COLOR[status] ?? 'var(--color-faint)'
  return (
    <span className="tabular" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
      <span style={{ color }}>{status === '—' ? '·' : status}</span>
      {notes && <span title="has rep notes" style={{ marginLeft: 4 }}>📝</span>}
    </span>
  )
}

function num(v: number | null, digits = 1) {
  return v === null ? '—' : v.toFixed(digits)
}

function Table({ view, sortKey, sortDir, onSort, onSelect }: {
  view: VM[]; sortKey: SortKey; sortDir: 1 | -1; onSort: (k: SortKey) => void; onSelect: (r: UniverseRow) => void
}) {
  // Plain render helper (not a component) so React does not remount headers each render.
  const h = (k: SortKey, label: string, right?: boolean) => (
    <th
      key={k}
      onClick={() => onSort(k)}
      style={{ textAlign: right ? 'right' : 'left', padding: '6px 8px', cursor: 'pointer', color: 'var(--color-muted)', fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5, whiteSpace: 'nowrap', borderBottom: '1px solid var(--color-border)' }}
    >
      {label}{sortKey === k ? (sortDir === 1 ? ' ↑' : ' ↓') : ''}
    </th>
  )
  return (
    <div style={{ overflowX: 'auto' }}>
      <table className="tabular" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
        <thead>
          <tr>
            {h('name', 'name')}{h('city', 'city')}{h('tier', 'tier')}
            {h('reviews', 'rev', true)}{h('rating', '★', true)}{h('velocity', '/mo', true)}
            <th style={{ padding: '6px 8px', color: 'var(--color-muted)', fontSize: 11, textTransform: 'uppercase', borderBottom: '1px solid var(--color-border)' }}>accel</th>
            <th style={{ padding: '6px 8px', color: 'var(--color-muted)', fontSize: 11, textTransform: 'uppercase', borderBottom: '1px solid var(--color-border)' }}>src</th>
            <th style={{ padding: '6px 8px', color: 'var(--color-muted)', fontSize: 11, textTransform: 'uppercase', borderBottom: '1px solid var(--color-border)' }}>sos abc</th>
            <th style={{ padding: '6px 8px', color: 'var(--color-muted)', fontSize: 11, textTransform: 'uppercase', borderBottom: '1px solid var(--color-border)' }}>tracker</th>
            <th style={{ padding: '6px 8px', color: 'var(--color-muted)', fontSize: 11, textTransform: 'uppercase', borderBottom: '1px solid var(--color-border)' }}>work</th>
          </tr>
        </thead>
        <tbody>
          {view.map((v) => {
            const muted = v.source === 'lifetime_estimate'
            return (
              <tr key={v.row.place_id} onClick={() => onSelect(v.row)} style={{ cursor: 'pointer', borderBottom: '1px solid var(--color-panel2)', opacity: v.inactive || v.blacklisted ? 0.5 : 1 }}>
                <td style={{ padding: '5px 8px', color: muted ? 'var(--color-muted)' : 'var(--color-ink)', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textDecoration: v.inactive ? 'line-through' : 'none' }}>
                  {v.blacklisted ? '🚫 ' : ''}{v.origin === 'tracker' ? '✎ ' : ''}{muted ? '~' : ''}{v.row.name}
                </td>
                <td style={{ padding: '5px 8px', color: 'var(--color-muted)' }}>{v.row.city ?? '·'}</td>
                <td style={{ padding: '5px 8px' }}><TierChip tier={v.row.tier} dim={muted} /></td>
                <td style={{ padding: '5px 8px', textAlign: 'right' }}>{v.row.reviews ?? '·'}</td>
                <td style={{ padding: '5px 8px', textAlign: 'right' }}>{v.row.rating ?? '·'}</td>
                <td style={{ padding: '5px 8px', textAlign: 'right' }}>{num(v.velocity)}</td>
                <td style={{ padding: '5px 8px', textAlign: 'center' }}><AccelGlyph accel={v.accel} /></td>
                <td style={{ padding: '5px 8px' }}><SourceCell source={v.source} /></td>
                <td style={{ padding: '5px 8px', textAlign: 'center' }}><PresenceDot on={v.hasSos} /> <PresenceDot on={v.hasAbc} /></td>
                <td style={{ padding: '5px 8px' }}><TrackerBadge status={v.row.tracker_status} /></td>
                <td style={{ padding: '5px 8px' }}><WorkCell status={v.workStatus} notes={v.notes} /></td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function Cards({ view, onSelect }: { view: VM[]; onSelect: (r: UniverseRow) => void }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {view.map((v) => (
        <button
          key={v.row.place_id}
          onClick={() => onSelect(v.row)}
          style={{ textAlign: 'left', background: 'var(--color-panel)', border: '1px solid var(--color-border)', borderRadius: 8, padding: 12, cursor: 'pointer', color: 'var(--color-ink)' }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <strong style={{ fontSize: 14, textDecoration: v.inactive ? 'line-through' : 'none', opacity: v.blacklisted ? 0.6 : 1 }}>{v.blacklisted ? '🚫 ' : ''}{v.origin === 'tracker' ? '✎ ' : ''}{v.source === 'lifetime_estimate' ? '~' : ''}{v.row.name}</strong>
            <TierChip tier={v.row.tier} />
          </div>
          <div className="tabular" style={{ color: 'var(--color-muted)', fontSize: 12, marginTop: 4, display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
            <span>{v.row.city ?? '·'}</span>
            <span>{v.row.reviews ?? '·'} rev</span>
            <span>★ {v.row.rating ?? '·'}</span>
            <span>{num(v.velocity)}/mo <AccelGlyph accel={v.accel} /></span>
            <TrackerBadge status={v.row.tracker_status} />
            <WorkCell status={v.workStatus} notes={v.notes} />
          </div>
        </button>
      ))}
    </div>
  )
}
