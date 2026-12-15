/**
 * Module 5: Civic signals — chamber-of-commerce membership + City of Myrtle
 * Beach new-business-license filings.
 *
 * Source: the offline pulls under input/civic (see civicSource.ts). No network.
 *
 * Matching (conservative, same philosophy as Module 3):
 *   1. phone — 10-digit exact match → HIGH (one phone, one merchant)
 *   2. name  — Dice token score ≥ ACCEPT_WITH_CITY when the city agrees → HIGH;
 *              ≥ ACCEPT_NO_CITY when no city on either side → MEDIUM
 *   else NONE, all fields null.
 *
 * When several civic rows match (a business in three chambers is already one
 * master row, but a chamber row AND a license row can both hit), the signals
 * are merged: chambers unioned, earliest member-since, newest license month,
 * highest score.
 */

import { nameTokens, nameMatchScore } from '../utils/nameMatch.js';
import { phoneDigits, type CivicBusiness } from './civicSource.js';
import type { OutscraperRow, CivicSignals } from '../types/index.js';

const ACCEPT_WITH_CITY = 0.6;
const ACCEPT_NO_CITY = 0.9;

/** Words every other restaurant shares. A name match must overlap on at least one
 *  token OUTSIDE this set — "Joe's Bar & Grill" vs "El Faro Bar & Grill" overlap only
 *  on and/bar/grill and must not match (2026-10-15: three North Myrtle Beach bar & grills
 *  inherited El Faro's July 2026 license and were mailed as new businesses). */
const GENERIC_TOKENS = new Set([
  'and', 'of', 'at', 'on', 'by', 'a', 'el', 'la', 'le', 'los', 'las', 'de', 'del', 'di',
  'bar', 'grill', 'grille', 'restaurant', 'restaurante', 'cafe', 'kitchen', 'pub', 'tavern',
  'bistro', 'eatery', 'diner', 'house', 'food', 'alch', 'sports', 'lounge', 'cuisine',
  'mexican', 'italian', 'seafood', 'pizza', 'pizzeria', 'bbq', 'sushi', 'thai', 'chinese',
  'raw', 'beach', 'myrtle', 'north', 'south',
]);

function distinctiveOverlap(a: string[], b: string[]): boolean {
  const sing = (t: string) => (t.length > 3 && t.endsWith('s') ? t.slice(0, -1) : t);
  const bs = new Set(b.map(sing));
  return a.some((t) => !GENERIC_TOKENS.has(t) && !GENERIC_TOKENS.has(sing(t)) && bs.has(sing(t)));
}

export interface CivicIndex {
  all: CivicBusiness[];
  byPhone: Map<string, CivicBusiness[]>;
  tokens: string[][];
}

/** Index civic businesses by phone and normalised name. */
export function buildCivicIndex(businesses: CivicBusiness[]): CivicIndex {
  const byPhone = new Map<string, CivicBusiness[]>();
  for (const b of businesses) {
    if (!b.phone_digits) continue;
    const arr = byPhone.get(b.phone_digits) ?? [];
    arr.push(b); byPhone.set(b.phone_digits, arr);
  }
  return { all: businesses, byPhone, tokens: businesses.map((b) => nameTokens(b.name)) };
}

function normCity(s: string | null | undefined): string {
  return String(s ?? '').toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
}

/** Civic signals (chamber membership, new licence) for one restaurant row. */
export function scoreCivic(row: OutscraperRow, index: CivicIndex): CivicSignals {
  const hits: CivicBusiness[] = [];
  let level: CivicSignals['civic_match'] = 'NONE';

  const pd = phoneDigits(row.phone);
  if (pd && index.byPhone.has(pd)) { hits.push(...index.byPhone.get(pd)!); level = 'HIGH'; }

  const rowTokens = nameTokens(String(row.name ?? ''));
  const rowCity = normCity(row.city);
  if (rowTokens.length) {
    for (let i = 0; i < index.all.length; i++) {
      const b = index.all[i];
      if (hits.includes(b)) continue;
      const s = nameMatchScore(rowTokens, index.tokens[i]);
      if (s < ACCEPT_WITH_CITY) continue;
      if (!distinctiveOverlap(rowTokens, index.tokens[i])) continue;
      const bCity = normCity(b.city);
      if (rowCity && bCity) {
        // License rows are City of Myrtle Beach filings: exact city only ("north myrtle beach" contains
        // "myrtle beach" but is a different city). Chamber rows keep the looser mailing-city match.
        const cityOk = b.source === 'license' ? bCity === rowCity
          : bCity === rowCity || bCity.includes(rowCity) || rowCity.includes(bCity);
        if (cityOk) { hits.push(b); level = 'HIGH'; }
      } else if (s >= ACCEPT_NO_CITY) { hits.push(b); if (level === 'NONE') level = 'MEDIUM'; }
    }
  }
  if (!hits.length) return emptyCivic();

  const chambers = [...new Set(hits.flatMap((h) => h.chambers))];
  const since = hits.map((h) => h.member_since).filter(Boolean).sort()[0] ?? null;
  const email = hits.map((h) => h.email).filter(Boolean)[0] ?? null;
  const cats = [...new Set(hits.flatMap((h) => (h.categories ?? '').split(';').map((c) => c.trim()).filter(Boolean)))];
  const lic = hits.filter((h) => h.license_month).sort((a, b) => (b.license_month! > a.license_month! ? 1 : -1))[0];
  const scores = hits.map((h) => h.score).filter((n): n is number => n !== null);
  return {
    civic_match: level,
    civic_chambers: chambers.length ? chambers.join('; ') : null,
    civic_chamber_since: since,
    civic_chamber_email: email,
    civic_chamber_categories: cats.length ? cats.join('; ') : null,
    civic_license_month: lic?.license_month ?? null,
    civic_license_desc: lic?.license_desc ?? null,
    civic_vertical: hits.map((h) => h.vertical).filter(Boolean)[0] ?? null,
    civic_score: scores.length ? Math.max(...scores) : null,
  };
}

/** All-blank civic signal set. */
export function emptyCivic(): CivicSignals {
  return {
    civic_match: 'NONE', civic_chambers: null, civic_chamber_since: null, civic_chamber_email: null,
    civic_chamber_categories: null, civic_license_month: null, civic_license_desc: null, civic_vertical: null, civic_score: null,
  };
}
