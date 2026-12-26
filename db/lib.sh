# Shared admin-connection helpers, sourced by run.sh and codegen.sh.
#
# Connection: if DB_TEST_ADMIN_URL is set, it is the superuser admin connection
# (e.g. postgresql://postgres:postgres@localhost:5432/postgres); otherwise the
# libpq variables (PGHOST, PGPORT, PGUSER, PGPASSWORD) are used with the
# database postgres. DATABASE_URL is reserved for the apps and never used here.

# psql ignores DATABASE_URL anyway; unset it to make explicit that these scripts,
# which drop and create databases and roles, never connect through it.
unset DATABASE_URL

# admin_psql ARGS...: psql against the admin database.
admin_psql() {
  if [ -n "${DB_TEST_ADMIN_URL:-}" ]; then
    psql -v ON_ERROR_STOP=1 -q -d "$DB_TEST_ADMIN_URL" "$@"
  else
    psql -v ON_ERROR_STOP=1 -q -d postgres "$@"
  fi
}

# db_psql DB ARGS...: psql against the database DB, with the admin parameters.
db_psql() {
  _db=$1
  shift
  if [ -n "${DB_TEST_ADMIN_URL:-}" ]; then
    psql -v ON_ERROR_STOP=1 -q -d "$DB_TEST_ADMIN_URL" -c "\\connect $_db" "$@"
  else
    psql -v ON_ERROR_STOP=1 -q -d "$_db" "$@"
  fi
}

# db_url DB: a connection URL for the database DB, for non-psql clients.
# From DB_TEST_ADMIN_URL with its database name replaced (query string kept),
# otherwise built from PGHOST, PGPORT, PGUSER, PGPASSWORD (defaults: localhost,
# 5432, $USER, none). Values are used as given (not URL-encoded).
db_url() {
  if [ -n "${DB_TEST_ADMIN_URL:-}" ]; then
    printf '%s\n' "$DB_TEST_ADMIN_URL" | sed -E "s#^([a-z]+://[^/?]*)(/[^?]*)?#\\1/$1#"
  else
    _auth=${PGUSER:-${USER:-postgres}}
    [ -n "${PGPASSWORD:-}" ] && _auth="$_auth:$PGPASSWORD"
    printf 'postgresql://%s@%s:%s/%s\n' "$_auth" "${PGHOST:-localhost}" "${PGPORT:-5432}" "$1"
  fi
}

# run_migrations DB: applies db/migrations to the database DB with the runner (as the admin role).
# Call it from the db directory (run.sh and check-snapshot.sh cd there first).
run_migrations() {
  _here=$(pwd)
  (
    cd "$_here/../packages/db"
    MIGRATION_DATABASE_URL=$(db_url "$1") MIGRATIONS_DIR="$_here/migrations" \
      ./node_modules/.bin/tsx src/migrate-cli.ts >/dev/null
  )
}
