#!/bin/sh
# Snapshot equality: db/schema.sql must describe exactly the schema the migrations build.
# Loads the migrations (runner) into organizer_snap_mig and schema.sql (psql) into organizer_snap_sql,
# dumps both schema-only WITH owners and privileges (pg_dump), drops comments, SET lines, blank lines
# and pg_dump's \restrict lines, ignores schema_migrations, and compares. Exit 0 only when equal.
# Both databases are dropped at the end (also on failure).
# Connection: see lib.sh (DB_TEST_ADMIN_URL, else PG* variables; never DATABASE_URL).
set -e
cd "$(dirname "$0")"
. ./lib.sh
MIG=organizer_snap_mig
SQL=organizer_snap_sql
TMP=$(mktemp -d)
cleanup() {
  rm -rf "$TMP"
  admin_psql -c "drop database if exists $MIG" -c "drop database if exists $SQL" || true
}
trap cleanup EXIT
trap 'exit 1' INT TERM

admin_psql -c "drop database if exists $MIG" -c "drop database if exists $SQL" \
  -c "create database $MIG" -c "create database $SQL"
run_migrations $MIG
db_psql $SQL -f schema.sql

dump() {
  pg_dump --schema-only --exclude-table=public.schema_migrations -d "$(db_url "$1")" |
    grep -v -e '^--' -e '^SET ' -e '^SELECT pg_catalog.set_config' -e '^\\restrict' -e '^\\unrestrict' -e '^$'
}
dump $MIG >"$TMP/migrations.sql"
dump $SQL >"$TMP/schema.sql"
if diff -u "$TMP/schema.sql" "$TMP/migrations.sql" >"$TMP/diff"; then
  echo "snapshot ok: db/schema.sql equals db/migrations"
else
  cat "$TMP/diff"
  echo "snapshot differs: db/schema.sql (-) and db/migrations (+) are not the same schema" >&2
  exit 1
fi
