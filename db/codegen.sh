#!/bin/sh
# Regenerates packages/db/src/types.ts (Kysely types) from db/schema.sql.
# Loads the schema into the scratch database organizer_codegen, runs
# kysely-codegen against it, adds the header, formats the file with Prettier
# and drops the database (also on failure).
# Connection: see lib.sh (DB_TEST_ADMIN_URL, else PG* variables; never DATABASE_URL).
set -e
cd "$(dirname "$0")"
. ./lib.sh
DB=organizer_codegen
ROOT=$(cd .. && pwd)
OUT=$ROOT/packages/db/src/types.ts

TMP=$(mktemp)
cleanup() {
  rm -f "$TMP"
  admin_psql -c "drop database if exists $DB" || true
}
trap cleanup EXIT
trap 'exit 1' INT TERM

admin_psql -c "drop database if exists $DB" -c "create database $DB"
db_psql $DB -f schema.sql

cd "$ROOT/packages/db"
./node_modules/.bin/kysely-codegen --url "$(db_url $DB)" --out-file "$TMP" --log-level warn
{
  printf '%s\n' '// generated — do not edit. Run `pnpm db:codegen` after every change to db/schema.sql.'
  cat "$TMP"
} >"$OUT"
cd "$ROOT"
./node_modules/.bin/prettier --write --log-level warn "$OUT"
