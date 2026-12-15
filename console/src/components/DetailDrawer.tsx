// Slide-over drawer showing every field of one selected universe row.

import * as Dialog from '@radix-ui/react-dialog'
import type { UniverseRow } from '../lib/universe'
import { TierChip } from './TierChip'

function Field({ label, value, mono }: { label: string; value: unknown; mono?: boolean }) {
  const v = value === null || value === undefined || value === '' ? '·' : String(value)
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '4px 0', borderBottom: '1px solid var(--color-panel2)' }}>
      <span style={{ color: 'var(--color-muted)', fontSize: 12 }}>{label}</span>
      <span className={mono ? 'tabular' : undefined} style={{ fontSize: 13, textAlign: 'right', wordBreak: 'break-word' }}>{v}</span>
    </div>
  )
}

/** Right-side detail drawer (Radix Dialog) — every field incl. the full signals JSONB. */
export function DetailDrawer({ row, onClose }: { row: UniverseRow | null; onClose: () => void }) {
  return (
    <Dialog.Root open={!!row} onOpenChange={(o) => { if (!o) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay style={{ position: 'fixed', inset: 0, background: 'var(--color-veil)' }} />
        <Dialog.Content
          aria-describedby={undefined}
          style={{
            position: 'fixed', top: 0, right: 0, height: '100%', width: 'min(460px, 94vw)',
            background: 'var(--color-panel)', borderLeft: '1px solid var(--color-border)',
            padding: 18, overflowY: 'auto',
          }}
        >
          {row && (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', gap: 8 }}>
                <Dialog.Title style={{ margin: 0, fontSize: 18 }}>{row.name}</Dialog.Title>
                <Dialog.Close style={{ border: 'none', background: 'transparent', color: 'var(--color-muted)', cursor: 'pointer', fontSize: 18 }}>✕</Dialog.Close>
              </div>
              <div style={{ color: 'var(--color-muted)', fontSize: 13, marginTop: 4 }}>{row.full_address ?? '—'}</div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '10px 0 14px' }}>
                <TierChip tier={row.tier} />
                <span className="tabular" style={{ fontSize: 12, color: row.tracker_status === 'imported' ? 'var(--color-high)' : 'var(--color-low)' }}>
                  {row.tracker_status ?? '—'}
                </span>
              </div>

              <Field label="place_id" value={row.place_id} mono />
              <Field label="city" value={row.city} />
              <Field label="state" value={row.state} />
              <Field label="phone" value={row.phone} />
              <Field label="site" value={row.site} />
              <Field label="type" value={row.type} />
              <Field label="rating" value={row.rating} mono />
              <Field label="reviews" value={row.reviews} mono />
              <Field label="curation_status" value={row.curation_status} />
              <Field label="tracker_id" value={row.tracker_id} mono />
              <Field label="enrichment_version" value={row.enrichment_version} mono />
              <Field label="enriched_at" value={row.enriched_at} mono />

              <h4 style={{ margin: '16px 0 6px', fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.6, color: 'var(--color-muted)' }}>classification (ADR-003)</h4>
              <Field label="chain_scale" value={row.chain_scale} />
              <Field label="chain_brand" value={row.chain_brand} />
              <Field label="category" value={row.category} />

              <h4 style={{ margin: '16px 0 6px', fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.6, color: 'var(--color-muted)' }}>rep work (ADR-002)</h4>
              <Field label="origin" value={row.origin ?? 'scrape'} />
              <Field label="work_status" value={row.work_status} />
              <Field label="priority" value={row.priority} />
              <Field label="inactive" value={row.inactive ? 'true' : (row.tracker_data ? 'false' : null)} />
              <Field label="notes" value={(row.tracker_data?.notes as string | undefined) ?? null} />
              <Field label="current_pos" value={(row.tracker_data?.current_pos as string | undefined) ?? null} />
              {row.tracker_data && (
                <>
                  <h4 style={{ margin: '16px 0 6px', fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.6, color: 'var(--color-muted)' }}>tracker_data</h4>
                  <pre
                    className="tabular"
                    style={{ margin: 0, fontSize: 12, background: 'var(--color-panel2)', border: '1px solid var(--color-border)', borderRadius: 6, padding: 10, overflowX: 'auto', whiteSpace: 'pre-wrap' }}
                  >
                    {JSON.stringify(row.tracker_data, null, 2)}
                  </pre>
                </>
              )}

              <h4 style={{ margin: '16px 0 6px', fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.6, color: 'var(--color-muted)' }}>signals</h4>
              <pre
                className="tabular"
                style={{ margin: 0, fontSize: 12, background: 'var(--color-panel2)', border: '1px solid var(--color-border)', borderRadius: 6, padding: 10, overflowX: 'auto', whiteSpace: 'pre-wrap' }}
              >
                {JSON.stringify(row.signals ?? {}, null, 2)}
              </pre>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
