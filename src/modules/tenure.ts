/**
 * Module 1: SOS Tenure Matching
 *
 * Goal: given a restaurant row and a set of candidate business entities from a
 * Secretary-of-State registry, pick the best match and derive tenure signals
 * (formation date → years in operation) with a confidence grade.
 *
 * This file is the *matching layer* — pure, source-agnostic logic. It does NOT
 * fetch anything. Candidates come from a pluggable `SosSource`: today the SC SOS
 * search is reCAPTCHA-gated (no API), so candidates are gathered out-of-band via
 * a browser and fed in (e.g. from an intermediate CSV). The matcher stays the
 * same whatever the source.
 *
 * The hard problem is name matching: a restaurant's trade name ("Anchorlines
 * Raw Bar") rarely equals its registered legal entity ("ANCHORLINE'S RAW BAR,
 * INC."), and a place may map to several entities (active + dissolved
 * predecessors). We score name similarity, weigh entity status (prefer active)
 * and SC jurisdiction, optionally confirm by city, and grade the match.
 *
 * Calibration: the confidence thresholds below are starting points. Validate
 * against a hand-checked batch and adjust.
 */

import { nameTokens, nameMatchScore } from '../utils/nameMatch.js';
import { parseUsDate, yearsSince } from '../utils/dates.js';
import type { OutscraperRow, TenureSignals } from '../types/index.js';

// ─── Source interface (pluggable) ───────────────────────────────────────────

/** A candidate entity returned by a SOS source for a given name query. */
export interface SosCandidate {
  entity_name: string;
  formation_date: string | null; // raw as the source gives it (e.g. MM/DD/YYYY)
  entity_type: string | null; // "Limited Liability Company", "Corporation", ...
  entity_status: string | null; // "Good Standing", "Dissolved", "Forfeited", ...
  incorporated_state: string | null; // "South Carolina", "Delaware", ...
  /** Best-known address for the entity (from a profile page), used to confirm. */
  address: string | null;
  profile_url?: string;
  /**
   * Decision-maker from the entity profile page: registered agent / first
   * officer / organizer — usually the owner of an independent. Optional: a
   * source without officer data (or a results-table-only gather) leaves it null,
   * and the matcher only surfaces it on a HIGH/MEDIUM match.
   */
  contact_name?: string | null;
  contact_role?: string | null;
}

/** Pluggable lookup. Implementations: CSV-backed, browser-backed, API-backed. */
export interface SosSource {
  search(name: string): Promise<SosCandidate[]>;
}

export interface ScoreTenureOptions {
  registry?: 'SC' | 'NC'; // which SOS the candidates came from. Default SC.
  now?: number; // ms epoch for tenure math; default Date.now() (injectable for tests)
}

// ─── Configuration ──────────────────────────────────────────────────────────

const ACTIVE_STATUSES = ['good standing', 'active', 'current', 'existence'];

const NAME_SCORE = { HIGH: 0.85, MEDIUM: 0.65, MIN: 0.5 };

// ─── Public API ───────────────────────────────────────────────────────────

/**
 * Match a restaurant row against SOS candidates and produce tenure signals.
 * Returns a `NONE`-confidence, all-null result when nothing is viable.
 */
export function scoreTenure(
  row: OutscraperRow,
  candidates: SosCandidate[],
  opts: ScoreTenureOptions = {},
): TenureSignals {
  const registry = opts.registry ?? 'SC';
  const now = opts.now ?? Date.now();

  const restaurantTokens = nameTokens(String(row.name ?? ''));
  const city = String(row.city ?? '').trim().toLowerCase();

  // Score every candidate on name similarity.
  // NOTE: cityMatch only fires when the source supplies `address`. The SC SOS
  // *results table* has no address — only the entity profile page does. So a
  // results-only lookup feeds address=null, cityMatch never fires, and ambiguous
  // multi-candidate names cap at MEDIUM. To earn HIGH via city disambiguation,
  // the lookup step must also open each candidate's profile page for its address.
  const scored = candidates
    .map((c) => ({
      candidate: c,
      nameScore: nameMatchScore(restaurantTokens, nameTokens(c.entity_name)),
      active: isActive(c.entity_status),
      scState: isSouthCarolina(c.incorporated_state),
      cityMatch: city.length > 0 && (c.address ?? '').toLowerCase().includes(city),
    }))
    .filter((s) => s.nameScore >= NAME_SCORE.MIN);

  if (scored.length === 0) return emptyTenure();

  // Rank: name first, then prefer active, SC-incorporated, and a city hit.
  scored.sort(
    (a, b) =>
      b.nameScore - a.nameScore ||
      Number(b.cityMatch) - Number(a.cityMatch) ||
      Number(b.active) - Number(a.active) ||
      Number(b.scState) - Number(a.scState),
  );

  const best = scored[0];
  // Ambiguous if more than one candidate ties at (nearly) the top name score
  // and no city hit singles one out.
  const topTies = scored.filter((s) => Math.abs(s.nameScore - best.nameScore) < 0.001);
  const ambiguous = topTies.length > 1 && !best.cityMatch;

  const confidence = gradeConfidence(best, ambiguous);

  const formationIso = parseUsDate(best.candidate.formation_date);

  // Only surface the contact when we're reasonably sure of the entity — a LOW
  // or ambiguous match could name a stranger's company officer, which is worse
  // for a rep than a blank.
  const trustContact = confidence === 'HIGH' || confidence === 'MEDIUM';

  return {
    sos_state: registry,
    sos_entity_name: best.candidate.entity_name,
    sos_formation_date: formationIso,
    sos_tenure_years: formationIso ? yearsSince(formationIso, now) : null,
    sos_match_confidence: confidence,
    sos_entity_status: best.candidate.entity_status,
    sos_contact_name: trustContact ? (best.candidate.contact_name ?? null) : null,
    sos_contact_role: trustContact ? (best.candidate.contact_role ?? null) : null,
  };
}

// ─── Confidence grading ─────────────────────────────────────────────────────

type ScoredCandidate = {
  candidate: SosCandidate;
  nameScore: number;
  active: boolean;
  scState: boolean;
  cityMatch: boolean;
};

const LADDER: TenureSignals['sos_match_confidence'][] = ['NONE', 'LOW', 'MEDIUM', 'HIGH'];

/**
 * Grade a match. Base tier from name score, then:
 *  - a city/address hit bumps up one (max HIGH) and resolves ambiguity;
 *  - ambiguity (multiple equal top names, no city hit) drops one;
 *  - an inactive entity (dissolved/forfeited) caps at MEDIUM — its formation
 *    date may be real, but we're less sure it's the *operating* entity.
 */
function gradeConfidence(best: ScoredCandidate, ambiguous: boolean): TenureSignals['sos_match_confidence'] {
  let rung =
    best.nameScore >= NAME_SCORE.HIGH ? 3 : best.nameScore >= NAME_SCORE.MEDIUM ? 2 : 1;

  if (best.cityMatch) rung += 1;
  if (ambiguous) rung -= 1;
  if (!best.active) rung = Math.min(rung, 2); // cap inactive at MEDIUM

  rung = Math.max(0, Math.min(3, rung));
  return LADDER[rung];
}

// ─── Helpers ──────────────────────────────────────────────────────────────

function isActive(status: string | null): boolean {
  if (!status) return false;
  const s = status.toLowerCase();
  return ACTIVE_STATUSES.some((a) => s.includes(a));
}

function isSouthCarolina(state: string | null): boolean {
  return (state ?? '').toLowerCase().includes('south carolina');
}

function emptyTenure(): TenureSignals {
  return {
    sos_state: null,
    sos_entity_name: null,
    sos_formation_date: null,
    sos_tenure_years: null,
    sos_match_confidence: 'NONE',
    sos_entity_status: null,
    sos_contact_name: null,
    sos_contact_role: null,
  };
}
