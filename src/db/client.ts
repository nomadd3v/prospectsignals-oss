/**
 * Two pinned Supabase clients (ADR-001).
 *
 * The universe DB lives in the `prospectsignals` schema; the tracker's data is
 * in `bb_prospect` — in the same Supabase project. A
 * Supabase client can only target one schema, and per OPS.md the schema MUST be
 * baked into createClient via `db: { schema }` — `client.schema('x')` at a call
 * site drops auth headers. So: one client pinned to each schema.
 *
 *   psClient    → prospectsignals  (read + write — our system-of-record)
 *   trackerRead → bb_prospect     (read-only — reconcile against what imported)
 *
 * Gated like the Outscraper key: with SUPABASE_URL / SUPABASE_ANON_KEY unset the
 * DB layer is simply unavailable and the core enrichment CLI still runs offline.
 */

import 'dotenv/config';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_ANON_KEY;
// The tracker schema is authenticated-only since tracker migration 026, so the
// anon key reads zero rows there. A service_role key (server-side CLI only,
// never shipped) is used for BOTH clients when present.
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

// Custom-schema clients carry the schema name in a type param, so they aren't
// assignable to the bare `SupabaseClient` (which defaults to "public"). Relax to
// any-schema for the shared interface.
export type AnyClient = SupabaseClient<any, any, any, any, any>;

export interface DbClients {
  /** prospectsignals schema — the durable universe (read + write). */
  psClient: AnyClient;
  /** bb_prospect schema — the tracker's tables (read-only reconcile). */
  trackerRead: AnyClient;
}

/** True when SUPABASE_URL + SUPABASE_ANON_KEY are both set. */
export function dbConfigured(): boolean {
  return Boolean(url && key);
}

/** Build the two pinned clients, or null if credentials are unset. */
export function getClients(): DbClients | null {
  if (!url || !key) return null;
  const auth = { persistSession: false, autoRefreshToken: false } as const;
  const k = serviceKey || key;
  return {
    psClient: createClient(url, k, { db: { schema: 'prospectsignals' }, auth }),
    trackerRead: createClient(url, k, { db: { schema: process.env.TRACKER_SCHEMA || 'bb_prospect' }, auth }),
  };
}
