import type { CalTier } from './calibrate'

// Persist CALIBRATE gut labels across reloads (localStorage). Keyed by place_id.
// Per-device for now; cross-device sync (a universe.gut_label column) is a noted
// follow-up. Stored as a flat {place_id: tier} object.
const KEY = 'ps-cal-labels'

/** Read saved gut labels from localStorage (empty map if unavailable). */
export function loadLabels(): Map<string, CalTier> {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return new Map()
    const obj = JSON.parse(raw) as Record<string, CalTier>
    return new Map(Object.entries(obj))
  } catch {
    return new Map()
  }
}

/** Persist gut labels to localStorage. */
export function saveLabels(labels: Map<string, CalTier>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(labels)))
  } catch {
    // localStorage unavailable (private mode / quota) — labels stay in-memory only.
  }
}
