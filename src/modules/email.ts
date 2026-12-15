/**
 * Module 4: Email / decision-maker contact (Hunter.io).
 *
 * For a restaurant's OWN website domain, surface the best owner/manager email
 * Hunter knows — the contact column Outscraper does poorly (its scraped email
 * tends to attach a loosely-associated person, not the operator). Two pure
 * pieces, both unit-tested with no network:
 *
 *  - `ownDomain(row)` — extract the restaurant's registrable domain from its
 *    website, and REJECT social/aggregator/ordering hosts. This is the cost +
 *    precision lever: we only ever spend a Hunter search on a domain whose mail
 *    could plausibly reach the owner, never on facebook.com / toasttab.com / etc.
 *  - `scoreEmail(result)` — rank Hunter's emails and pick the best, preferring a
 *    named person in an owner/decision-maker role, then a personal address, then
 *    confidence. Generic catch-alls (info@, hello@) are last resort.
 *
 * The actual HTTP fetch lives in utils/hunter.ts; the pipeline fetches (gated on
 * HUNTER_API_KEY) and hands the result here. Convention: `null` = ran/found
 * nothing, fields absent = module didn't run.
 */

import type { OutscraperRow, EmailSignals } from '../types/index.js';
import type { HunterResult, HunterEmail } from '../utils/hunter.js';

/**
 * Hosts that are NOT a restaurant's own mail domain — searching them wastes a
 * Hunter credit and returns the platform's corporate emails, not the operator.
 * Matched as the apex OR any subdomain (joes.wixsite.com → denied via wixsite.com).
 */
const DENY_DOMAINS = new Set([
  // social / profiles
  'facebook.com', 'fb.com', 'instagram.com', 'twitter.com', 'x.com',
  'youtube.com', 'linkedin.com', 'tiktok.com',
  // reviews / aggregators / directories
  'yelp.com', 'tripadvisor.com', 'google.com', 'goo.gl', 'business.site',
  'sites.google.com', 'linktr.ee', 'allmenus.com', 'menupix.com',
  // ordering / reservation platforms
  'toasttab.com', 'squareup.com', 'square.site', 'clover.com', 'order.online',
  'spoton.com', 'chownow.com', 'popmenu.com', 'bentobox.com', 'grubhub.com',
  'doordash.com', 'ubereats.com', 'opentable.com', 'resy.com', 'olo.com',
  // site builders (the restaurant has a subdomain, no own mail domain)
  'wixsite.com', 'wix.com', 'godaddysites.com', 'weebly.com', 'squarespace.com',
]);

/** Roles that indicate a decision-maker, in rough priority order. */
const DECISION_MAKER_RE =
  /\b(owner|proprietor|founder|co-?founder|principal|president|ceo|partner|operator|general manager|gm|managing|director)\b/i;

/**
 * Extract the restaurant's own registrable domain from its website field, or
 * null if there's none / it's a denied host. Reads `website` (real Outscraper
 * exports) and `site` (repo's typed field) defensively.
 */
export function ownDomain(row: OutscraperRow): string | null {
  const raw = String(row.website ?? row.site ?? '').trim();
  if (!raw) return null;
  let host: string;
  try {
    host = new URL(raw.includes('://') ? raw : `https://${raw}`).hostname.toLowerCase();
  } catch {
    return null;
  }
  host = host.replace(/^www\./, '');
  if (!host.includes('.')) return null;
  for (const d of DENY_DOMAINS) {
    if (host === d || host.endsWith(`.${d}`)) return null;
  }
  return host;
}

/** Rank one email: decision-maker named person > named person > personal > confidence. */
function rank(e: HunterEmail): number {
  let score = e.confidence ?? 0; // 0-100 base
  const named = Boolean(e.first_name || e.last_name);
  if (e.type === 'personal') score += 100;
  if (named) score += 100;
  if (e.position && DECISION_MAKER_RE.test(e.position)) score += 400;
  return score;
}

/** Score a Hunter domain result into email signals. */
export function scoreEmail(result: HunterResult | null | undefined): EmailSignals {
  const emails = result?.emails ?? [];
  if (emails.length === 0) return emptyEmail();

  const best = [...emails].sort((a, b) => rank(b) - rank(a))[0];
  const name = [best.first_name, best.last_name].filter(Boolean).join(' ').trim();

  return {
    hn_email: best.value || null,
    hn_email_type: best.type,
    hn_email_confidence: best.confidence,
    hn_contact_name: name || null,
    hn_contact_position: best.position,
    hn_emails_found: emails.length,
    hn_data_source: 'hunter',
  };
}

/** All-blank email signal set. */
export function emptyEmail(): EmailSignals {
  return {
    hn_email: null,
    hn_email_type: null,
    hn_email_confidence: null,
    hn_contact_name: null,
    hn_contact_position: null,
    hn_emails_found: emails0(),
    hn_data_source: 'none',
  };
}

// A ran-but-found-nothing result still reports 0 found (distinct from absent).
function emails0(): number | null {
  return 0;
}
