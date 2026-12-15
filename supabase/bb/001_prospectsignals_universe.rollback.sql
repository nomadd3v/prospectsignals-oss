-- Rollback for 001: drops the schema and all ingested data.
DROP SCHEMA IF EXISTS prospectsignals CASCADE;
-- also remove 'prospectsignals' from PostgREST exposed schemas.
