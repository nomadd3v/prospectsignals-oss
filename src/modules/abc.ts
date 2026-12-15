/**
 * Module 3: ABC Liquor License Matching
 *
 * Goal: given a restaurant row and the pool of active SC alcohol-beverage
 * licenses for its county, find the restaurant's license and surface its
 * presence, type, and term dates.
 *
 * ⚠️ SIGNAL CAVEAT (confirmed against the live export): the SCDOR public export
 * exposes only the CURRENT license term's "Open Date" — and SC renews biennially
 * by county, so a whole county shares one open date (e.g. all of Georgetown =
 * 01-Mar-2026). There is no original-issue field. So `abc_years_licensed` is
 * "years on the current term" (≈ 0–2), NOT tenure — do not treat it as a
 * longevity signal. The genuinely useful outputs are LICENSE PRESENCE (does the
 * prospect hold an active ABL license?) and `abc_license_type` (beer & wine vs
 * liquor-by-the-drink — a real revenue/format indicator).
 *
 * Source: SCDOR's MyDORWAY "Active ABL Licenses" lookup is free and not
 * CAPTCHA-gated, but it's a stateful SPA (no clean API). The practical pull is
 * per-county (Grand Strand = Horry + Georgetown): export the county's active
 * licenses once into a CSV (see abcSource.ts) and match locally.
 *
 * Matching is harder than SOS here: candidates are the WHOLE county (hundreds of
 * licenses), not a name-filtered shortlist, and AbcSignals has no confidence
 * column. So we match CONSERVATIVELY — require a strong name score AND a city
 * confirmation (or a near-exact name when no city is available). Better to leave
 * abc_* null than to attach a wrong license. (Trade-off chosen for v1; see
 * CLAUDE.md.)
 */

import { nameTokens, nameMatchScore } from '../utils/nameMatch.js';
import { parseUsDate, yearsSince } from '../utils/dates.js';
import type { OutscraperRow, AbcSignals } from '../types/index.js';

// ─── Source shape ────────────────────────────────────────────────────────────

/** One active ABL license record (from the county export). */
export interface AbcLicense {
  license_number: string;
  business_name: string;
  license_type: string | null; // readable type if the export has it
  issue_date: string | null; // "open date", raw (MM/DD/YYYY)
  city: string | null;
  address: string | null;
}

export interface ScoreAbcOptions {
  now?: number; // ms epoch for years math; default Date.now()
}

// ─── Configuration ────────────────────────────────────────────────────────────

/** Min name score when a same-county city match confirms identity (a license
 *  often appends "RESTAURANT"/etc., dragging Dice below an exact-match score,
 *  so the bar is modest once the city agrees). */
const ACCEPT_WITH_CITY = 0.6;
/** Min name score required when there's NO city to confirm against the whole
 *  county pool — demand a near-exact name. */
const ACCEPT_NO_CITY = 0.95;

/** License-number suffix → readable type, when the export lacks a type column. */
const SUFFIX_LABELS: Record<string, string> = {
  PBW: 'On-Premises Beer & Wine',
  P7B: '7 Day On-Premises Beer & Wine',
  PLB: 'Business Liquor by the Drink',
  PLC: 'Nonprofit (Private Club) Liquor by the Drink',
  LOP: 'Local Option Permit',
  PRL: 'Retail Liquor Store',
};

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Find the restaurant's license in the county pool and derive tenure signals.
 * Returns all-null when no candidate clears the conservative bar.
 */
export function scoreAbc(
  row: OutscraperRow,
  licenses: AbcLicense[],
  opts: ScoreAbcOptions = {},
): AbcSignals {
  const now = opts.now ?? Date.now();
  const city = normalizeCity(String(row.city ?? ''));
  const hasCity = city.length > 0;
  const restaurantTokens = nameTokens(String(row.name ?? ''));

  const scored = licenses
    .map((lic) => {
      // Normalize both sides: SCDOR abbreviates ("Murrells Inlt", "Pawleys Isl")
      // in BOTH the City column and the Location Address, so a raw substring
      // test against the full prospect city ("Murrells Inlet") would miss.
      const licCityText = normalizeCity(`${lic.city ?? ''} ${lic.address ?? ''}`);
      return {
        lic,
        nameScore: nameMatchScore(restaurantTokens, nameTokens(lic.business_name)),
        hasLicCity: licCityText.trim().length > 0,
        cityMatch: hasCity && licCityText.includes(city),
      };
    })
    .filter((s) => {
      // When both sides have a city, demand it matches + a modest name score.
      // Otherwise demand a near-exact name (no city to disambiguate against the
      // whole county pool).
      if (hasCity && s.hasLicCity) return s.cityMatch && s.nameScore >= ACCEPT_WITH_CITY;
      return s.nameScore >= ACCEPT_NO_CITY;
    });

  if (scored.length === 0) return emptyAbc();

  // Best: prefer a city hit, then name score, then the EARLIEST open date
  // (longest-licensed — the most informative tenure when a business has
  // multiple license records).
  scored.sort(
    (a, b) =>
      Number(b.cityMatch) - Number(a.cityMatch) ||
      b.nameScore - a.nameScore ||
      issueEpoch(a.lic.issue_date) - issueEpoch(b.lic.issue_date),
  );

  const best = scored[0].lic;
  const issueIso = parseUsDate(best.issue_date);

  return {
    abc_license_number: best.license_number || null,
    abc_issue_date: issueIso,
    abc_license_type: licenseType(best),
    abc_years_licensed: issueIso ? yearsSince(issueIso, now) : null,
  };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function licenseType(lic: AbcLicense): string | null {
  if (lic.license_type) return lic.license_type;
  const suffix = lic.license_number.split('-')[1]?.toUpperCase();
  return suffix ? (SUFFIX_LABELS[suffix] ?? suffix) : null;
}

/**
 * Lowercase + expand SCDOR city abbreviations to canonical forms so prospect
 * cities (full, from Outscraper) match license cities (abbreviated, from the
 * DOR export). Word-boundary replace to avoid mangling substrings.
 */
export function normalizeCity(s: string): string {
  let t = ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
  const expand: Record<string, string> = { inlt: 'inlet', isl: 'island' };
  for (const [abbr, full] of Object.entries(expand)) {
    t = t.replace(new RegExp(`\\b${abbr}\\b`, 'g'), full);
  }
  return t.trim();
}

/** ISO/raw date → epoch ms for sorting; unparseable sorts last (Infinity). */
function issueEpoch(raw: string | null): number {
  const iso = parseUsDate(raw);
  const t = iso ? Date.parse(`${iso}T00:00:00Z`) : NaN;
  return Number.isFinite(t) ? t : Number.POSITIVE_INFINITY;
}

function emptyAbc(): AbcSignals {
  return {
    abc_license_number: null,
    abc_issue_date: null,
    abc_license_type: null,
    abc_years_licensed: null,
  };
}
