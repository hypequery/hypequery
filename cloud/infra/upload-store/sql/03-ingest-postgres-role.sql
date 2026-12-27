-- CSV-01 (decision 0023 §4): the ingest worker's Postgres role, run against
-- the control-plane database by an owner. It can lease and update upload jobs
-- and record store capacity, nothing else: no INSERT, no DELETE, no other
-- table. Its URL is the ingest task's database secret, never the web or
-- executor URL. Set the password out of band:
--   ALTER ROLE hypequery_ingest PASSWORD '…';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hypequery_ingest') THEN
    CREATE ROLE hypequery_ingest LOGIN;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO hypequery_ingest;
GRANT SELECT, UPDATE ON csv_upload, upload_store TO hypequery_ingest;
