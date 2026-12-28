-- CSV-01 (decision 0023 §4): the ingest worker's admin user. Only this user
-- writes to the store. It can create and drop `up_*` databases, their tables
-- and the per-project readers, insert, read S3 and grant SELECT on `up_*` to
-- readers; nothing else. Its password lives only in the
-- UPLOAD_STORE_ADMIN_CREDENTIALS secret (docs/runbooks/upload-store.md).
--
-- {{INGEST_PASSWORD_SHA256}} is substituted by scripts/upload-store-add.mjs
-- (hex SHA-256 of the generated password); never commit a real value.
CREATE USER IF NOT EXISTS hq_ingest
  IDENTIFIED WITH sha256_hash BY '{{INGEST_PASSWORD_SHA256}}'
  HOST ANY
  SETTINGS PROFILE 'default';
-- A run that resumes a service (--service-id) finds the user already there,
-- with a password that was never written down. Set it again, so the credential
-- the script writes is always the one the user has.
ALTER USER hq_ingest
  IDENTIFIED WITH sha256_hash BY '{{INGEST_PASSWORD_SHA256}}';

-- Wildcard database grants (`up_*`) keep it off every other database.
GRANT CREATE DATABASE, DROP DATABASE ON up_*.* TO hq_ingest;
GRANT CREATE TABLE, DROP TABLE, INSERT, TRUNCATE ON up_*.* TO hq_ingest;
-- WITH GRANT OPTION: it hands exactly this privilege to each project's reader.
GRANT SELECT ON up_*.* TO hq_ingest WITH GRANT OPTION;
-- The per-project readers only, which are named like their database. A grant
-- on every user is refused on ClickHouse Cloud: its `default` user can't hand
-- out rights over Cloud's own `sql-console` account.
GRANT CREATE USER, ALTER USER, DROP USER ON up_* TO hq_ingest;
-- DESC s3(…) and INSERT … SELECT FROM s3(…, extra_credentials(role_arn = …)).
GRANT S3 ON *.* TO hq_ingest;
-- On Google Cloud: DESC url(…) and INSERT … SELECT FROM url(…) over a V4
-- signed Cloud Storage URL (apps/executor/src/ingest/storage.ts).
GRANT URL ON *.* TO hq_ingest;
-- Capacity check (apps/executor/src/ingest/capacity.ts).
GRANT SELECT ON system.databases TO hq_ingest;
GRANT SELECT ON system.tables TO hq_ingest;
GRANT SELECT ON system.parts TO hq_ingest;
