// Summary header above the table: row counts by tier, region and data source.

import type { UniverseRow } from '../lib/universe'
import { dominantSource } from '../lib/universe'
import { TIERS, TIER_VAR, tierCounts } from '../lib/tiers'
import { REGIONS, regionCounts } from '../lib/regions'
import { isBlacklisted } from '../lib/chains'

/** Always-visible dataset header — row count, live tier counts, region breakdown,
 *  version + source. */
export function DatasetHeader({ rows }: { rows: UniverseRow[] }) {
  const counts = tierCounts(rows)
  const regions = regionCounts(rows)
  const version = rows.find((r) => r.enrichment_version)?.enrichment_version ?? '—'
  const source = dominantSource(rows)
  const trackerOrigin = rows.filter((r) => r.origin === 'tracker').length
  const scrapeOrigin = rows.length - trackerOrigin
  const worked = rows.filter((r) => r.work_status && r.work_status !== 'unworked').length
  const blacklisted = rows.filter((r) => isBlacklisted(r)).length
  return (
    <header
      style={{
        borderBottom: '1px solid var(--color-border)',
        padding: '10px 16px',
        background: 'var(--color-panel)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
        <strong style={{ letterSpacing: 0.2 }}>ProspectSignals</strong>
        <span style={{ color: 'var(--color-muted)', fontSize: 13 }}>prospectsignals.universe</span>
        <span className="tabular" style={{ fontSize: 13 }}>{rows.length} rows</span>
      </div>
      <div style={{ display: 'flex', gap: 16, marginTop: 6, flexWrap: 'wrap', fontSize: 13, alignItems: 'center' }}>
        {TIERS.map((t) => (
          <span key={t} className="tabular" style={{ color: TIER_VAR[t] }}>
            ● {t} {counts[t]}
          </span>
        ))}
        <span className="tabular" style={{ color: 'var(--color-muted)', marginLeft: 'auto' }}>
          v{version} · {source}
        </span>
      </div>
      <div style={{ display: 'flex', gap: 14, marginTop: 4, flexWrap: 'wrap', fontSize: 12, alignItems: 'center' }}>
        {REGIONS.filter((r) => regions[r] > 0).map((r) => (
          <span key={r} className="tabular" style={{ color: 'var(--color-region)' }}>
            ◆ {r} {regions[r]}
          </span>
        ))}
        <span className="tabular" style={{ color: 'var(--color-origin)', marginLeft: 'auto' }}>
          ✎ scrape {scrapeOrigin} · tracker {trackerOrigin} · worked {worked}
        </span>
        {blacklisted > 0 && (
          <span className="tabular" style={{ color: 'var(--color-miss)' }}>🚫 blacklisted {blacklisted}</span>
        )}
      </div>
    </header>
  )
}
