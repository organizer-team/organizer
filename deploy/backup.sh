#!/usr/bin/env bash
# Nightly backup of the organizer database (cron, see crontab.example).
#   backup.sh            daily dump; on Sundays also a weekly copy
#   backup.sh premigrate pre-migration dump only (deploy.sh), path printed on stdout
# Local dumps (plain pg_dump -Fc, directory 0700) in /srv/organizer/backups/{daily,weekly,premigrate};
# keeps 7 daily, 4 weekly, 3 pre-migration.
# Encryption (independent of the upload): when AGE_RECIPIENT (an age public key) is set, every new dump
# is encrypted into backups/offsite/{daily,weekly,premigrate}/<name>.dump.age and encrypted copies
# whose plain dump was rotated away are dropped. The laptop pulls only offsite/ (rrsync root), so it
# never holds a plain dump. Without AGE_RECIPIENT nothing is encrypted (check.sh warns daily).
# Upload: only when STORAGE_BOX_HOST is set, offsite/ is mirrored with rsync over SSH (port 23) to the
# Storage Box (then AGE_RECIPIENT, STORAGE_BOX_USER and STORAGE_BOX_PATH are required).
# Writes backups/last-backup.status ("<time> ok <file> (<n> bytes) (encrypted, uploaded|encrypted,
# local only|local only, not encrypted)" or "<time> failed <step> (exit n)") and, at the end of every
# daily run, a copy in backups/offsite/last-backup.status for the laptop.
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

# Encrypts the dumps of $1 (daily|weekly|premigrate) not yet in offsite/$1 (.partial then rename) and
# drops encrypted copies whose plain dump is gone. Returns non-zero on any failure.
encrypt_kind() {
  local kind=$1 f enc tmp
  mkdir -p "${BACKUP_DIR:?}/offsite/$kind" || return 1
  for f in "${BACKUP_DIR:?}/$kind"/organizer-*.dump; do
    [ -e "$f" ] || continue
    enc="${BACKUP_DIR:?}/offsite/$kind/$(basename "$f").age"
    if [ ! -e "$enc" ]; then
      # A temporary name per process: a daily run and a deploy's premigrate run may overlap.
      tmp=$(mktemp "$enc.XXXXXX.partial") || return 1
      age -r "$AGE_RECIPIENT" -o "$tmp" "$f" || { rm -f -- "$tmp"; return 1; }
      mv -- "$tmp" "$enc" || return 1
    fi
  done
  for enc in "${BACKUP_DIR:?}/offsite/$kind"/organizer-*.dump.age; do
    [ -e "$enc" ] || continue
    [ -e "${BACKUP_DIR:?}/$kind/$(basename "$enc" .age)" ] || rm -f -- "$enc" || return 1
  done
}

if [ "$mode" = premigrate ]; then
  out="${BACKUP_DIR:?}/premigrate/organizer-$stamp-${ORGANIZER_TAG:-none}.dump"
  dump_db "$out" || die "pre-migration dump failed"
  keep_newest "${BACKUP_DIR:?}/premigrate" 3
  if [ -n "${AGE_RECIPIENT:-}" ]; then
    encrypt_kind premigrate || die "pre-migration encryption failed"
  fi
  printf '%s\n' "$out"
  exit 0
fi
[ "$mode" = daily ] || die "usage: backup.sh [daily|premigrate]"

status_file="${BACKUP_DIR:?}/last-backup.status"
# Copies the status into offsite/ (the laptop's rrsync root), atomically.
copy_status() {
  mkdir -p "${BACKUP_DIR:?}/offsite" && chmod 700 "${BACKUP_DIR:?}/offsite" &&
    cp -- "$status_file" "${BACKUP_DIR:?}/offsite/last-backup.status.tmp" &&
    mv -- "${BACKUP_DIR:?}/offsite/last-backup.status.tmp" "${BACKUP_DIR:?}/offsite/last-backup.status"
}
step=start
on_exit() {
  local rc=$?
  if [ "$rc" -ne 0 ]; then
    printf '%s failed %s (exit %s)\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$step" "$rc" >"$status_file"
  fi
  copy_status || log "WARNING: could not copy the status into offsite/" >&2
}
trap on_exit EXIT

upload=false
if [ -n "${STORAGE_BOX_HOST:-}" ]; then
  upload=true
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

if [ -z "${AGE_RECIPIENT:-}" ]; then
  label="local only, not encrypted"
else
  step=encrypt
  for kind in daily weekly premigrate; do
    encrypt_kind "$kind"
  done
  label="encrypted, local only"
  if [ "$upload" = true ]; then
    step=upload
    rsync -a --delete --exclude='/last-backup.status*' -e "ssh -p $port -o BatchMode=yes" \
      "${BACKUP_DIR:?}/offsite/" "$STORAGE_BOX_USER@$STORAGE_BOX_HOST:$STORAGE_BOX_PATH/"
    label="encrypted, uploaded"
  fi
fi

step=finished
printf '%s ok %s (%s bytes) (%s)\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(basename "$daily")" \
  "$(stat -c %s "$daily")" "$label" >"$status_file"
log "backup ok ($label): $daily"
