# shellcheck shell=bash
# Shared helpers of the organizer deploy scripts (sourced, not run). Bash.
# Reads /srv/organizer/.env (ORGANIZER_DIR overrides the directory, for tests).
ORGANIZER_DIR=${ORGANIZER_DIR:-/srv/organizer}
BACKUP_DIR=${BACKUP_DIR:-$ORGANIZER_DIR/backups}
DB_CONTAINER=${DB_CONTAINER:-organizer-db}
DB_NAME=${DB_NAME:-organizer}

load_env() {
  if [ -f "${ORGANIZER_DIR:?}/.env" ]; then
    set -a
    # shellcheck source=/dev/null
    . "${ORGANIZER_DIR:?}/.env"
    set +a
  fi
}

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
die() { log "ERROR: $*" >&2; exit 1; }

# pg_dump -Fc of the organizer database to the given file (atomic: .partial then rename).
# Every status is checked explicitly: callers use `dump_db … || die`, where set -e is off.
dump_db() {
  local out=$1
  docker exec "$DB_CONTAINER" pg_dump -U postgres -d "$DB_NAME" -Fc --no-password >"$out.partial" ||
    { rm -f "$out.partial"; return 1; }
  # Its table of contents must be readable (this does not prove the data part complete; the
  # pg_dump exit status above is the guard for that).
  docker exec -i "$DB_CONTAINER" pg_restore --list <"$out.partial" >/dev/null ||
    { rm -f "$out.partial"; return 1; }
  mv "$out.partial" "$out" || return 1
}

# The database-level ACL (not in a pg_dump archive; pg_restore without -C does not set it).
# Run after `create database organizer owner organizer_owner` of every restore.
# shellcheck disable=SC2034 # used by restore-check.sh
DB_ACL_SQL="revoke all on database organizer from public; grant connect on database organizer to organizer_api, organizer_collab_login;"

# Removes all but the newest $2 files organizer-*.dump in directory $1 (names sort by timestamp).
keep_newest() {
  local dir=$1 keep=$2 f
  find "$dir" -maxdepth 1 -type f -name 'organizer-*.dump' | sort -r | tail -n +"$((keep + 1))" |
    while IFS= read -r f; do
      rm -f -- "$f"
    done
}
