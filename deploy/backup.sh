#!/usr/bin/env bash
# Nightly backup of the organizer database (cron, see crontab.example).
#   backup.sh            daily dump; on Sundays also a weekly copy; encrypted off-site copy only
#                        when STORAGE_BOX_HOST is set (empty: local only, the laptop pulls the dumps)
#   backup.sh premigrate pre-migration dump only (deploy.sh), path printed on stdout
# Local dumps (plain pg_dump -Fc, directory 0700) in /srv/organizer/backups/{daily,weekly,premigrate};
# keeps 7 daily, 4 weekly, 3 pre-migration. Off-site: age-encrypted copies, mirrored with rsync over
# SSH (port 23) to the Storage Box, only when STORAGE_BOX_HOST is set (then AGE_RECIPIENT,
# STORAGE_BOX_USER and STORAGE_BOX_PATH are required). Writes backups/last-backup.status
# ("<time> ok|failed <detail>"; "... (local only)" without a Storage Box).
# Exits non-zero on any failure.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=deploy/lib.sh
. "$here/lib.sh"
load_env

mode=${1:-daily}
stamp=$(date -u +%Y%m%d-%H%M%S)
umask 077
mkdir -p "${BACKUP_DIR:?}/daily" "${BACKUP_DIR:?}/weekly" "${BACKUP_DIR:?}/premigrate"

if [ "$mode" = premigrate ]; then
  out="${BACKUP_DIR:?}/premigrate/organizer-$stamp-${ORGANIZER_TAG:-none}.dump"
  dump_db "$out" || die "pre-migration dump failed"
  keep_newest "${BACKUP_DIR:?}/premigrate" 3
  printf '%s\n' "$out"
  exit 0
fi
[ "$mode" = daily ] || die "usage: backup.sh [daily|premigrate]"

status_file="${BACKUP_DIR:?}/last-backup.status"
step=start
on_exit() {
  local rc=$?
  if [ "$rc" -ne 0 ]; then
    printf '%s failed %s (exit %s)\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$step" "$rc" >"$status_file"
  fi
}
trap on_exit EXIT

offsite=false
if [ -n "${STORAGE_BOX_HOST:-}" ]; then
  offsite=true
  : "${AGE_RECIPIENT:?set AGE_RECIPIENT in .env}"
  : "${STORAGE_BOX_USER:?}" "${STORAGE_BOX_PATH:?}"
  port=${STORAGE_BOX_PORT:-23}
fi

step=dump
daily="${BACKUP_DIR:?}/daily/organizer-$stamp.dump"
dump_db "$daily"
if [ "$(date -u +%u)" = 7 ]; then
  cp -- "$daily" "${BACKUP_DIR:?}/weekly/organizer-$stamp.dump"
fi
keep_newest "${BACKUP_DIR:?}/daily" 7
keep_newest "${BACKUP_DIR:?}/weekly" 4

if [ "$offsite" = false ]; then
  step=finished
  printf '%s ok %s (%s bytes) (local only)\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(basename "$daily")" \
    "$(stat -c %s "$daily")" >"$status_file"
  log "backup ok (local only): $daily"
  exit 0
fi

step=encrypt
# The off-site directory mirrors daily/ and weekly/ encrypted (only new files are encrypted).
for kind in daily weekly; do
  mkdir -p "${BACKUP_DIR:?}/offsite/$kind"
  for f in "${BACKUP_DIR:?}/$kind"/organizer-*.dump; do
    [ -e "$f" ] || continue
    enc="${BACKUP_DIR:?}/offsite/$kind/$(basename "$f").age"
    if [ ! -e "$enc" ]; then
      age -r "$AGE_RECIPIENT" -o "$enc.partial" "$f"
      mv "$enc.partial" "$enc"
    fi
  done
  # Drop encrypted copies whose plain dump was rotated away.
  for enc in "${BACKUP_DIR:?}/offsite/$kind"/organizer-*.dump.age; do
    [ -e "$enc" ] || continue
    [ -e "${BACKUP_DIR:?}/$kind/$(basename "$enc" .age)" ] || rm -f -- "$enc"
  done
done

step=upload
rsync -a --delete -e "ssh -p $port -o BatchMode=yes" \
  "${BACKUP_DIR:?}/offsite/" "$STORAGE_BOX_USER@$STORAGE_BOX_HOST:$STORAGE_BOX_PATH/"

step=finished
printf '%s ok %s (%s bytes)\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(basename "$daily")" \
  "$(stat -c %s "$daily")" >"$status_file"
log "backup ok: $daily"
