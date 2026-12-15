/**
 * Shared types for the ProspectSignals enrichment pipeline.
 *
 * The input is an Outscraper restaurant CSV. The output is the same rows
 * with appended signal columns. Each module appends its own fields; the
 * pipeline composes them.
 */

/**
 * Minimum viable input row from Outscraper.
 *
 * Outscraper exports vary by query, so we treat this as a loose superset.
 * Required fields are name, address, and at minimum one identifier we can
 * use for review lookups (place_id, google_id, or query_place_id).
 */
export interface OutscraperRow {
  // Core identity
  name: string;
  full_address?: string;
  street?: string;
  city?: string;
  state?: string;
  postal_code?: string;
  phone?: string;
  site?: string;
  type?: string; // cuisine / category
  subtypes?: string;

  // Google identifiers — we need at least one for review enrichment
  place_id?: string;
  google_id?: string;
  query_place_id?: string;
  cid?: string;

  // Pre-fetched review data (Outscraper can include this)
  reviews?: string | number;
  rating?: string | number;
  reviews_per_score_1?: string | number;
  reviews_per_score_2?: string | number;
  reviews_per_score_3?: string | number;
  reviews_per_score_4?: string | number;
  reviews_per_score_5?: string | number;

  // Geo
  latitude?: string | number;
  longitude?: string | number;

  // Anything else passes through
  [key: string]: string | number | null | undefined;
}

/**
 * A single Google review with timestamp.
 *
 * Outscraper's reviews endpoint returns this shape (we normalize field names).
 * If we don't have per-review data, we fall back to lifetime averages.
 */
export interface Review {
  review_id?: string;
  rating: number;
  text?: string;
  timestamp: number; // unix seconds
  author_name?: string;
}

/**
 * Review velocity signals appended by the reviews module.
 *
 * These are the columns Prospect Tracker will see after enrichment.
 */
export interface ReviewSignals {
  rv_total_reviews: number | null;
  rv_avg_rating: number | null;
  rv_reviews_last_90d: number | null;
  rv_reviews_prior_90d: number | null; // 90-180 days ago
  rv_reviews_per_month_lifetime: number | null;
  rv_reviews_per_month_recent: number | null; // trailing 90d annualized to monthly
  rv_velocity_acceleration: number | null; // recent/prior, >1 means trending up
  rv_revenue_tier: 'LOW' | 'MID' | 'HIGH' | 'UNKNOWN';
  rv_est_monthly_revenue: string | null; // rough labeled $ band derived from the tier (see REVENUE_BANDS)
  rv_data_source: 'per_review' | 'lifetime_estimate' | 'none';
  rv_first_review_date: string | null; // ISO date
  rv_last_review_date: string | null;
}

/**
 * SOS tenure signals (Module 1, future).
 */
export interface TenureSignals {
  sos_state: 'SC' | 'NC' | null;
  sos_entity_name: string | null;
  sos_formation_date: string | null; // ISO date
  sos_tenure_years: number | null;
  sos_match_confidence: 'HIGH' | 'MEDIUM' | 'LOW' | 'NONE';
  sos_entity_status: string | null;
  // Decision-maker surfaced from the SC SOS filing (registered agent / officer /
  // organizer — usually the owner for an independent). Only populated on a
  // HIGH/MEDIUM match: naming the wrong owner is worse than naming none. These
  // are the rep's "who to ask for" — the gap LinkedIn-based tools miss on SMBs.
  sos_contact_name: string | null;
  sos_contact_role: string | null; // 'Registered Agent' | 'Officer' | 'Organizer' | 'Member' | ...
}

/**
 * ABC liquor-license signals (Module 3).
 *
 * Useful signals: license PRESENCE (a populated row = active ABL license) and
 * `abc_license_type` (Beer & Wine vs Liquor-by-the-Drink vs Retail — a
 * revenue/format indicator).
 *
 * CAVEAT on the two date fields: the SCDOR public export only exposes the
 * CURRENT license term, and SC renews biennially by county (a whole county
 * shares one open date). So `abc_issue_date` is the current-term start, and
 * `abc_years_licensed` is years-on-current-term (≈ 0–2 for everyone) — NOT a
 * tenure/longevity signal. Kept for completeness; do not read as "how long
 * they've been licensed." See `modules/abc.ts`.
 */
export interface AbcSignals {
  abc_license_number: string | null;
  abc_issue_date: string | null; // current license-term start (renewal cycle), not original issue
  abc_license_type: string | null;
  abc_years_licensed: number | null; // years on CURRENT term — not tenure (see caveat above)
}

/**
 * Email / decision-maker contact signals (Module 4, Hunter.io).
 *
 * Best owner/manager email found for the restaurant's OWN website domain. The
 * scorer prefers a named decision-maker over a generic catch-all; see
 * `modules/email.ts`. Higher precision than Outscraper's scraped email.
 */
export interface EmailSignals {
  hn_email: string | null;
  hn_email_type: 'personal' | 'generic' | null;
  hn_email_confidence: number | null; // 0-100
  hn_contact_name: string | null;
  hn_contact_position: string | null;
  hn_emails_found: number | null;
  hn_data_source: 'hunter' | 'none';
}

/**
 * The fully enriched output row.
 *
 * All original Outscraper fields pass through, then each module's signals
 * are appended. Null means "we tried and didn't find it"; undefined means
 * "module didn't run."
 */
/**
 * Civic signals (Module 5): chamber-of-commerce membership + City of Myrtle
 * Beach business-license filings, matched from the pulls under
 * `input/civic/{chamber,city-licenses}`. Chamber membership = an engaged,
 * locally-decided operator; a fresh city license = a merchant that is about to
 * open (usually 2–8 weeks ahead of Google/Outscraper seeing it).
 */
export interface CivicSignals {
  civic_match: 'HIGH' | 'MEDIUM' | 'NONE';
  civic_chambers: string | null;          // "; "-joined chamber slugs
  civic_chamber_since: string | null;     // earliest member-since year
  civic_chamber_email: string | null;     // email published in a chamber listing
  civic_chamber_categories: string | null;
  civic_license_month: string | null;     // YYYY-MM of the newest MB city license
  civic_license_desc: string | null;      // the city's license description
  civic_vertical: string | null;          // restaurant / bar / retail / … (verticals.py taxonomy)
  civic_score: number | null;             // prospect score from the civic ranker
}

export type EnrichedRow = OutscraperRow &
  Partial<ReviewSignals> &
  Partial<TenureSignals> &
  Partial<AbcSignals> &
  Partial<EmailSignals> &
  Partial<CivicSignals> & {
    enriched_at: string; // ISO timestamp
    enrichment_version: string;
  };

export const ENRICHMENT_VERSION = '0.7.0'; // 0.6.0 → 0.7.0: Module 5 civic_* (chamber membership + city licenses)
