#!/bin/sh
# Recreates a scratch database, builds the schema from the migrations (db/migrations, through the
# runner `packages/db/src/migrate-cli.ts`) and runs tests.sql against it. db/schema.sql is the same
# schema as a snapshot; check-snapshot.sh proves the two are equal.
# Connection: see lib.sh (DB_TEST_ADMIN_URL, else PG* variables; never DATABASE_URL).
set -e
cd "$(dirname "$0")"
. ./lib.sh
DB=organizer_test
admin_psql -c "drop database if exists $DB" -c "create database $DB"
run_migrations $DB
# The shared RRULE vectors go in as a psql variable (no file path inside the server).
db_psql $DB -v rrule_vectors="$(cat ../packages/rules/src/rrule-vectors.json)" -f tests.sql
