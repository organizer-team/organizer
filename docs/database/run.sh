#!/bin/sh
# Recreates a scratch database and runs schema.sql + tests.sql against it.
set -e
cd "$(dirname "$0")"
DB=organizer_test
psql -v ON_ERROR_STOP=1 -q -d postgres -c "drop database if exists $DB" -c "create database $DB"
psql -v ON_ERROR_STOP=1 -q -d $DB -f schema.sql -f tests.sql
