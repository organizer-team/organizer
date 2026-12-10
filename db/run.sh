#!/bin/sh
# Recreates a scratch database and runs schema.sql + tests.sql against it.
#
# Connection: if DB_TEST_ADMIN_URL is set, it is the superuser admin connection
# (e.g. postgresql://postgres:postgres@localhost:5432/postgres); otherwise the
# libpq variables (PGHOST, PGPORT, PGUSER, PGPASSWORD) are used with the
# database postgres. DATABASE_URL is reserved for the apps and never used here.
set -e
# psql ignores DATABASE_URL anyway; unset it to make explicit that this script,
# which drops and creates databases and roles, never connects through it.
unset DATABASE_URL
cd "$(dirname "$0")"
DB=organizer_test
if [ -n "${DB_TEST_ADMIN_URL:-}" ]; then
  psql -v ON_ERROR_STOP=1 -q -d "$DB_TEST_ADMIN_URL" \
    -c "drop database if exists $DB" -c "create database $DB"
  psql -v ON_ERROR_STOP=1 -q -d "$DB_TEST_ADMIN_URL" \
    -c "\\connect $DB" -f schema.sql -f tests.sql
else
  psql -v ON_ERROR_STOP=1 -q -d postgres -c "drop database if exists $DB" -c "create database $DB"
  psql -v ON_ERROR_STOP=1 -q -d $DB -f schema.sql -f tests.sql
fi
