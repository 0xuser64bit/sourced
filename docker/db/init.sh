#!/bin/bash
# Runs once, as the Postgres superuser, when the database volume is first created.
# The app connects as a separate role that is NOT a superuser and does not have
# BYPASSRLS, so row-level security actually applies to it.
set -euo pipefail

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" <<-SQL
  CREATE ROLE ${APP_DB_USER} LOGIN PASSWORD '${APP_DB_PASSWORD}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  CREATE DATABASE ${APP_DB_NAME} OWNER ${APP_DB_USER};
  CREATE DATABASE ${APP_DB_NAME}_test OWNER ${APP_DB_USER};
SQL

# pgvector has to be created by a superuser; the app's migrations then just use it.
for db in "${APP_DB_NAME}" "${APP_DB_NAME}_test"; do
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$db" -c "CREATE EXTENSION IF NOT EXISTS vector;"
done
