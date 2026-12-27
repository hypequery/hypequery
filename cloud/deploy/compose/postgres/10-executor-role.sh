#!/bin/sh
# Runs once, when Postgres initialises an empty data directory.
#
# The executor connects as its own role (decision 0008), never as the web
# service. This creates the role; the web service grants it SELECT on the
# tables it reads after each migration (HYPEQUERY_EXECUTOR_DATABASE_ROLE).
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v password="$HYPEQUERY_EXECUTOR_DATABASE_PASSWORD" <<'SQL'
CREATE ROLE hypequery_executor LOGIN PASSWORD :'password';
SQL
