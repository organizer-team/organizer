#!/usr/bin/env bash
# Weekly restore test: restores the newest daily dump into a throwaway postgres:16 container
# (organizer-restore-check, no network, no published port), prints row counts of key tables and
# compares them with the live database. The container is always removed. Non-zero on failure.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=deploy/lib.sh
. "$here/lib.sh"
load_env

name=organizer-restore-check
latest=$(find "${BACKUP_DIR:?}/daily" -maxdepth 1 -type f -name 'organizer-*.dump' 2>/dev/null | sort -r | head -n 1 || true)
[ -n "$latest" ] || die "no daily dump in $BACKUP_DIR/daily"

cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup

docker run -d --name "$name" --network none -e POSTGRES_PASSWORD=restore-check postgres:16 >/dev/null
for _ in $(seq 1 60); do
  docker exec "$name" pg_isready -U postgres -q && break
  sleep 1
done
docker exec "$name" pg_isready -U postgres -q || die "restore container did not start"

# The roles the dump refers to (ownership, grants) must exist; passwords are irrelevant here.
docker exec -i "$name" psql -U postgres -v ON_ERROR_STOP=1 -q <<'SQL'
create role organizer_owner login createrole;
create role organizer_app nologin;
create role organizer_auth nologin;
create role organizer_collab nologin;
create role organizer_api login;
create role organizer_collab_login login;
create database organizer owner organizer_owner;
SQL
docker exec -i "$name" pg_restore -U postgres -d organizer --exit-on-error <"$latest"
# The same database ACL statements as the restore procedure (backup-restore.md), then prove they
# hold: organizer_app (through PUBLIC) has no TEMP, the logins can connect.
docker exec "$name" psql -U postgres -d organizer -v ON_ERROR_STOP=1 -q -c "$DB_ACL_SQL"
acl=$(docker exec "$name" psql -U postgres -d organizer -At -c "select has_database_privilege('organizer_app', current_database(), 'temp')::text || ' ' || has_database_privilege('organizer_api', current_database(), 'connect')::text")
[ "$acl" = "false true" ] || die "database ACL after restore is wrong (organizer_app temp, organizer_api connect: $acl)"
log "database ACL ok (no temp for organizer_app, connect for organizer_api)"

tables="users spaces documents tasks events revisions"
query="select string_agg(t || '=' || n, ' ' order by t) from ("
sep=""
for t in $tables; do
  query="$query$sep select '$t' as t, count(*) as n from public.$t"
  sep=" union all"
done
query="$query) c"

restored=$(docker exec "$name" psql -U postgres -d organizer -At -c "$query")
live=$(docker exec "$DB_CONTAINER" psql -U postgres -d "$DB_NAME" -At -c "$query")
log "dump:     $(basename "$latest")"
log "restored: $restored"
log "live now: $live (may be ahead of the dump)"
[ -n "$restored" ] || die "no counts from the restored database"
log "restore check ok"
