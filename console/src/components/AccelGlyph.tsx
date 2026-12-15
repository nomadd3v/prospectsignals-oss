/**
 * 2-bar acceleration glyph (design doc §3) — there's no time series, only a
 * recent/prior ratio (rv_velocity_acceleration), so a sparkline would be noise.
 * ▁█ rising · █▁ falling · —— flat/unknown.
 */
export function AccelGlyph({ accel }: { accel: number | null }) {
  if (accel === null) return <span style={{ color: 'var(--color-faint)' }}>—</span>
  const up = accel > 1.05
  const down = accel < 0.95
  const color = up ? 'var(--color-high)' : down ? 'var(--color-miss)' : 'var(--color-muted)'
  const glyph = up ? '▁█' : down ? '█▁' : '——'
  return (
    <span className="tabular" style={{ color }} title={`accel ${accel.toFixed(2)}`}>
      {glyph}
    </span>
  )
}
