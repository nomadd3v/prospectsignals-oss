-- prospectsignals.universe: the durable prospect universe table.
-- Depends on the field tracker's `bb_prospect` schema (function current_rep_id()),
-- which lives in the companion tracker repo's migrations.
-- The CLI writes with the service_role key; signed-in reps can read all rows and
-- update only the tracker-link columns (column-level grant below). anon has no access.
CREATE SCHEMA IF NOT EXISTS prospectsignals;

CREATE TABLE IF NOT EXISTS prospectsignals.universe (
  place_id           text PRIMARY KEY,
  name               text NOT NULL,
  full_address       text,
  city               text,
  state              text,
  phone              text,
  site               text,
  type               text,
  rating             numeric,
  reviews            integer,
  tier               text,
  signals            jsonb DEFAULT '{}'::jsonb,
  curation_status    text,
  tracker_status     text,            -- 'imported' | 'absent' vs bb_prospect
  tracker_id         text,            -- matched bb_prospect lead id, else null
  enrichment_version text,
  enriched_at        timestamptz,
  ingested_at        timestamptz DEFAULT now(),
  updated_at         timestamptz DEFAULT now(),
  tracker_data       jsonb,
  origin             text DEFAULT 'scrape',
  work_status        text,
  inactive           boolean,
  priority           text,
  chain_scale        text,
  chain_brand        text,
  category           text,
  latitude           double precision,
  longitude          double precision,
  postal_code        text,
  email              text,
  flat               jsonb
);
CREATE INDEX IF NOT EXISTS universe_tier_idx            ON prospectsignals.universe (tier);
CREATE INDEX IF NOT EXISTS universe_curation_status_idx ON prospectsignals.universe (curation_status);
CREATE INDEX IF NOT EXISTS universe_tracker_status_idx  ON prospectsignals.universe (tracker_status);
CREATE INDEX IF NOT EXISTS universe_origin_idx          ON prospectsignals.universe (origin);
CREATE INDEX IF NOT EXISTS universe_work_status_idx     ON prospectsignals.universe (work_status);
CREATE INDEX IF NOT EXISTS universe_inactive_idx        ON prospectsignals.universe (inactive);
CREATE INDEX IF NOT EXISTS universe_chain_scale_idx     ON prospectsignals.universe (chain_scale);
CREATE INDEX IF NOT EXISTS universe_category_idx        ON prospectsignals.universe (category);

ALTER TABLE prospectsignals.universe ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON SCHEMA prospectsignals FROM anon, public;
GRANT USAGE ON SCHEMA prospectsignals TO authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA prospectsignals TO service_role;
GRANT SELECT ON prospectsignals.universe TO authenticated;
GRANT UPDATE (tracker_status, tracker_id, updated_at) ON prospectsignals.universe TO authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA prospectsignals GRANT ALL ON TABLES TO service_role;

DROP POLICY IF EXISTS universe_select_owner ON prospectsignals.universe;
DROP POLICY IF EXISTS universe_update_owner ON prospectsignals.universe;
CREATE POLICY universe_select_owner ON prospectsignals.universe FOR SELECT TO authenticated
  USING ((SELECT bb_prospect.current_rep_id()) IS NOT NULL);
CREATE POLICY universe_update_owner ON prospectsignals.universe FOR UPDATE TO authenticated
  USING ((SELECT bb_prospect.current_rep_id()) IS NOT NULL)
  WITH CHECK ((SELECT bb_prospect.current_rep_id()) IS NOT NULL);
NOTIFY pgrst, 'reload schema';
