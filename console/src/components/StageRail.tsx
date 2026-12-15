// Left rail for switching between the console stages (some are disabled stubs).

export type Stage = 'DATA' | 'CALIBRATE' | 'CURATE'

const ITEMS: { key: string; label: string; enabled: boolean }[] = [
  { key: 'ENRICH', label: 'ENRICH', enabled: false },
  { key: 'DATA', label: 'DATA', enabled: true },
  { key: 'CALIBRATE', label: 'CALIBRATE', enabled: true },
  { key: 'CURATE', label: 'CURATE', enabled: true },
]

/** Stage tabs. Horizontal so it works on desktop and mobile alike. ENRICH is a
 *  disabled stub (needs a backend — deferred). */
export function StageRail({ stage, onStage }: { stage: Stage; onStage: (s: Stage) => void }) {
  return (
    <nav
      style={{
        display: 'flex',
        gap: 2,
        padding: '6px 12px',
        borderBottom: '1px solid var(--color-border)',
        background: 'var(--color-panel2)',
        overflowX: 'auto',
      }}
    >
      {ITEMS.map((it) => {
        const active = it.key === stage
        return (
          <button
            key={it.key}
            disabled={!it.enabled}
            onClick={() => it.enabled && onStage(it.key as Stage)}
            title={it.enabled ? '' : 'needs a backend — deferred'}
            style={{
              border: 'none',
              borderRadius: 6,
              padding: '6px 14px',
              fontSize: 12,
              fontWeight: 600,
              letterSpacing: 0.4,
              cursor: it.enabled ? 'pointer' : 'not-allowed',
              color: active ? 'var(--color-on-fill)' : it.enabled ? 'var(--color-ink)' : 'var(--color-faint)',
              background: active ? 'var(--color-accent)' : 'transparent',
              whiteSpace: 'nowrap',
            }}
          >
            {it.label}
          </button>
        )
      })}
    </nav>
  )
}
