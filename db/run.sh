#!/bin/sh
# Recreates a scratch database and runs schema.sql + tests.sql against it.
# Connection: see lib.sh (DB_TEST_ADMIN_URL, else PG* variables; never DATABASE_URL).
set -e
cd "$(dirname "$0")"
. ./lib.sh
DB=organizer_test
admin_psql -c "drop database if exists $DB" -c "create database $DB"
# The shared RRULE vectors go in as a psql variable (no file path inside the server).
db_psql $DB -v rrule_vectors="$(cat ../packages/rules/src/rrule-vectors.json)" -f schema.sql -f tests.sql
