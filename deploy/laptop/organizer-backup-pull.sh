#!/usr/bin/env bash
# Pulls the organizer database dumps from the server to this laptop (user systemd timer, see
# README.md). The server key is restricted to `rrsync -ro /srv/organizer/backups`, so the remote
# root "deploy@host:" is the backups directory. rsync -a without --delete: files the server rotated
# away stay here; dumps older than KEEP_DAYS are deleted locally, except the newest 7 daily, 4
# weekly and 3 premigrate. Notifies (notify-send, else stderr) and exits non-zero when the pull fails or the newest local daily dump is older than
# MAX_AGE_HOURS or missing.
set -euo pipefail

remote=${ORGANIZER_PULL_REMOTE:-deploy@2.28.108.199:}
dest=${ORGANIZER_PULL_DEST:-$HOME/backups/organizer}
key=${ORGANIZER_PULL_KEY:-$HOME/.ssh/organizer_backup_pull}
keep_days=${KEEP_DAYS:-60}
max_age_h=${MAX_AGE_HOURS:-36}
retries=${ORGANIZER_PULL_RETRIES:-3}
retry_sec=${ORGANIZER_PULL_RETRY_SEC:-60}

notify() {
  if command -v notify-send >/dev/null 2>&1; then
    notify-send -u critical "Organizer backup pull" "$1" || true
  fi
  printf 'organizer-backup-pull: %s\n' "$1" >&2
}

mkdir -p -- "${dest:?}"
chmod 700 -- "${dest:?}"

# The key path is single-quoted inside the ssh command (rsync splits -e like a shell), so a path
# with spaces works; a path containing a single quote is not supported.
case $key in *"'"*) notify "key path must not contain a single quote: $key"; exit 1 ;; esac
# A user unit cannot wait for network-online.target, so retry: after wake-up the network may not
# be up yet (default 3 attempts, 60 s apart). Notify only after the last attempt failed.
attempt=1
until rsync -a -e "ssh -i '$key' -o BatchMode=yes -o IdentitiesOnly=yes" \
  --exclude='*.partial' --exclude='/offsite/' \
  --include='/daily/***' --include='/weekly/***' --include='/premigrate/***' \
  --include='/last-backup.status' --exclude='*' \
  "$remote" "${dest:?}/"; do
  if [ "$attempt" -ge "$retries" ]; then
    notify "pull from $remote failed after $attempt attempt(s)"
    exit 1
  fi
  attempt=$((attempt + 1))
  sleep "$retry_sec"
done

# Local retention only (never a mirror delete; rsync -a keeps the server's modification times):
# the newest 7 daily, 4 weekly and 3 premigrate dumps (by name, which is the dump time) are always
# kept; older ones are deleted when they are also older than KEEP_DAYS.
prune() { # prune <dir> <keep newest>
  local dir=$1 keep=$2 f
  [ -d "$dir" ] || return 0
  find "$dir" -maxdepth 1 -type f -name 'organizer-*.dump' -printf '%f\n' | sort -r |
    tail -n +"$((keep + 1))" | while IFS= read -r f; do
    find "${dir:?}/$f" -maxdepth 0 -type f -mtime +"$keep_days" -delete
  done
}
prune "$dest/daily" 7
prune "$dest/weekly" 4
prune "$dest/premigrate" 3

if ! find "${dest:?}/daily" -maxdepth 1 -type f -name 'organizer-*.dump' \
  -mmin -"$((max_age_h * 60))" 2>/dev/null | grep -q .; then
  notify "no daily dump newer than ${max_age_h} h in ${dest}/daily"
  exit 1
fi
printf 'organizer-backup-pull: ok\n'
