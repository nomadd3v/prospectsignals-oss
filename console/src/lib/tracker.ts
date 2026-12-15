import type { UniverseRow } from './universe'

// Rep-work surfacing (ADR-002) — origin / work_status / priority + tracker_data reads.

export const ORIGINS = ['scrape', 'tracker'] as const
export type Origin = (typeof ORIGINS)[number]

export const WORK_STATUSES = ['unworked', 'in_canvass', 'canvassed', 'lead', 'converted'] as const
export type WorkStatus = (typeof WORK_STATUSES)[number]

// Pipeline state color ramp (cool→warm = colder→hotter outcome).
export const WORK_STATUS_COLOR: Record<string, string> = {
  unworked: 'var(--color-status-unworked)',
  in_canvass: 'var(--color-status-in-canvass)',
  canvassed: 'var(--color-status-canvassed)',
  lead: 'var(--color-status-lead)',
  converted: 'var(--color-status-converted)',
}

export const PRIORITY_COLOR: Record<string, string> = {
  fire: 'var(--color-priority-fire)',
  hot: 'var(--color-priority-hot)',
  warm: 'var(--color-priority-warm)',
  cold: 'var(--color-priority-cold)',
  dead: 'var(--color-priority-dead)',
}

/** Read a tracker_data field as a trimmed string, or null. */
export function td(row: UniverseRow, key: string): string | null {
  const v = row.tracker_data?.[key]
  return v === null || v === undefined || v === '' ? null : String(v)
}

/** True when the tracker captured notes for this row. */
export function hasNotes(row: UniverseRow): boolean {
  return td(row, 'notes') !== null
}

/** Where the row came from: scrape or tracker-native. */
export function originOf(row: UniverseRow): Origin {
  return row.origin === 'tracker' ? 'tracker' : 'scrape'
}
