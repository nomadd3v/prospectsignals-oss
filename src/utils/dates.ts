/**
 * Date helpers shared by the tenure (formation date) and ABC (license open
 * date) matchers. SOS and DOR both render dates as MM/DD/YYYY.
 */

const MS_PER_YEAR = 365.25 * 24 * 60 * 60 * 1000;

const MONTHS: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

/**
 * Parse a date to ISO "YYYY-MM-DD". Handles the formats our sources emit:
 *   - "MM/DD/YYYY"   (SC SOS)
 *   - "DD-Mon-YYYY"  (SCDOR ABL export, e.g. "01-Mar-2026")
 *   - already-ISO    (passed through)
 * Returns null on anything else.
 */
export function parseUsDate(raw: string | null): string | null {
  if (!raw) return null;
  const s = raw.trim();

  // ISO
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;

  // MM/DD/YYYY
  const us = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (us) {
    const [, mm, dd, yyyy] = us;
    return validIso(yyyy, mm, dd);
  }

  // DD-Mon-YYYY
  const dmy = s.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
  if (dmy) {
    const mm = MONTHS[dmy[2].toLowerCase()];
    return mm ? validIso(dmy[3], mm, dmy[1]) : null;
  }

  return null;
}

function validIso(yyyy: string, mm: string, dd: string): string | null {
  const month = mm.padStart(2, '0');
  const day = dd.padStart(2, '0');
  if (Number(month) < 1 || Number(month) > 12 || Number(day) < 1 || Number(day) > 31) {
    return null;
  }
  return `${yyyy}-${month}-${day}`;
}

/** Whole-ish years from an ISO date to `now` (ms epoch), rounded to 1 decimal. */
export function yearsSince(iso: string, now: number): number {
  const t = Date.parse(`${iso}T00:00:00Z`);
  if (!Number.isFinite(t)) return 0;
  return Math.round(((now - t) / MS_PER_YEAR) * 10) / 10;
}
