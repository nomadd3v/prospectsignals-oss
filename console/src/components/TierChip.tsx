import { normTier, TIER_VAR } from '../lib/tiers'

/** Solid tier pill — the primary color scan channel (design doc §3/§5). */
export function TierChip({ tier, dim = false }: { tier: string | null; dim?: boolean }) {
  const t = normTier(tier)
  return (
    <span
      className="tabular"
      style={{
        display: 'inline-block',
        minWidth: 50,
        textAlign: 'center',
        padding: '1px 7px',
        borderRadius: 4,
        fontSize: 11,
        fontWeight: 700,
        letterSpacing: 0.3,
        color: t === 'UNKNOWN' ? 'var(--color-ink)' : 'var(--color-on-fill)',
        background: TIER_VAR[t],
        opacity: dim ? 0.5 : 1,
      }}
    >
      {t}
    </span>
  )
}
