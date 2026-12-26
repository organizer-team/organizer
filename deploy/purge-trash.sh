#!/usr/bin/env bash
# Nightly: deletes forever every trash entry older than 30 days (purge_trash, B7 / TR-05 c2).
# purge_trash is revoked from the app roles; organizer_owner owns it (it applied the baseline).
# psql runs inside organizer-db over the local socket.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=deploy/lib.sh
. "$here/lib.sh"

load_env

# Status for check.sh: "<time> ok" or "<time> failed (exit n)".
status_file="${BACKUP_DIR:?}/last-purge.status"
mkdir -p "${BACKUP_DIR:?}"
on_exit() {
  local rc=$?
  if [ "$rc" -ne 0 ]; then
    printf '%s failed (exit %s)\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$rc" >"$status_file"
  fi
}
trap on_exit EXIT

docker exec "$DB_CONTAINER" psql -U organizer_owner -d "$DB_NAME" -v ON_ERROR_STOP=1 -q \
  -c "select purge_trash(interval '30 days')"
printf '%s ok\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$status_file"
log "purge_trash ok"
