// Market/region segmentation — derived client-side from city/state (no DB column).
// Lets the operator separate the Grand Strand book from out-of-territory markets,
// and is the prerequisite that makes loading more scraper markets non-premature.

export type Region = 'Grand Strand' | 'Pee Dee' | 'Cape Fear' | 'Midlands' | 'Other'
export const REGIONS: Region[] = ['Grand Strand', 'Pee Dee', 'Cape Fear', 'Midlands', 'Other']

// City → region. Cities normalized lowercase. Covers the scraped markets seen so far;
// unknown cities fall through to Other (by state) — extend as new markets load.
const CITY_REGION: Record<string, Region> = {
  // Grand Strand (the core SC coastal book)
  'myrtle beach': 'Grand Strand',
  'north myrtle beach': 'Grand Strand',
  'pawleys island': 'Grand Strand',
  'murrells inlet': 'Grand Strand',
  'surfside beach': 'Grand Strand',
  'garden city': 'Grand Strand',
  'conway': 'Grand Strand',
  'loris': 'Grand Strand',
  'aynor': 'Grand Strand',
  'little river': 'Grand Strand',
  'longs': 'Grand Strand',
  'georgetown': 'Grand Strand',
  'socastee': 'Grand Strand',
  // Pee Dee (inland SC — Florence/Marion)
  'florence': 'Pee Dee',
  'mullins': 'Pee Dee',
  'marion': 'Pee Dee',
  'dillon': 'Pee Dee',
  'lake city': 'Pee Dee',
  // Cape Fear (NC coast near the border)
  'wilmington': 'Cape Fear',
  'whiteville': 'Cape Fear',
  'leland': 'Cape Fear',
  'shallotte': 'Cape Fear',
  // Midlands (far SC — state capital)
  'columbia': 'Midlands',
  'lexington': 'Midlands',
}

/** Map a city name to its sales region (Other when unknown). */
export function cityToRegion(city: string | null | undefined): Region {
  const c = (city ?? '').trim().toLowerCase()
  return CITY_REGION[c] ?? 'Other'
}

/** Count rows per region. */
export function regionCounts(rows: { city: string | null }[]): Record<Region, number> {
  const c: Record<Region, number> = { 'Grand Strand': 0, 'Pee Dee': 0, 'Cape Fear': 0, Midlands: 0, Other: 0 }
  for (const r of rows) c[cityToRegion(r.city)]++
  return c
}
