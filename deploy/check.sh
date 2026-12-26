#!/usr/bin/env bash
# Nightly health check (cron): alerts ALERT_EMAIL when the last backup or purge_trash run failed,
# is missing or older than 26 h, or the root file system is more than 85% full. Mail through `mail` or `sendmail` (the
# server needs a working MTA such as msmtp-mta, see the runbook); without one the alert goes to
# stderr and the exit status is 1 for a problem (0 for warnings only), so cron's own mail or log shows it.
# Warning (mail with subject "check warning", exit 0 when nothing else is wrong): AGE_RECIPIENT is
# empty, so the backups are not encrypted for off-site copies (the laptop pulls only encrypted
# files). Check runs once nightly, so the warning comes once a day. Storage Box settings are optional
# and not checked. Whether the laptop pulled the dumps cannot be seen here (rrsync leaves no trace
# on the server); the laptop's pull script notifies instead.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=deploy/lib.sh
. "$here/lib.sh"
load_env

max_age_h=${MAX_BACKUP_AGE_HOURS:-26}
disk_limit=${DISK_LIMIT_PERCENT:-85}
problems=""
warnings=""

status_file="${BACKUP_DIR:?}/last-backup.status"
if [ ! -f "$status_file" ]; then
  problems="${problems}- no backup status file ($status_file)\n"
else
  age_s=$(($(date +%s) - $(stat -c %Y "$status_file")))
  if [ "$age_s" -gt $((max_age_h * 3600)) ]; then
    problems="${problems}- last backup is $((age_s / 3600)) h old: $(cat "$status_file")\n"
  fi
  if ! grep -q ' ok ' "$status_file"; then
    problems="${problems}- last backup failed: $(cat "$status_file")\n"
  fi
fi

purge_file="${BACKUP_DIR:?}/last-purge.status"
if [ ! -f "$purge_file" ]; then
  problems="${problems}- no purge_trash status file ($purge_file)\n"
else
  age_s=$(($(date +%s) - $(stat -c %Y "$purge_file")))
  if [ "$age_s" -gt $((max_age_h * 3600)) ]; then
    problems="${problems}- last purge_trash is $((age_s / 3600)) h old: $(cat "$purge_file")\n"
  fi
  if ! grep -q ' ok' "$purge_file"; then
    problems="${problems}- last purge_trash failed: $(cat "$purge_file")\n"
  fi
fi

used=$(df -P / | awk 'NR == 2 { sub("%", "", $5); print $5 }')
if [ "$used" -gt "$disk_limit" ]; then
  problems="${problems}- disk / is ${used}% full (limit ${disk_limit}%)\n"
fi

if [ -z "${AGE_RECIPIENT:-}" ]; then
  warnings="${warnings}- WARNING: backups are not encrypted for off-site copies; set AGE_RECIPIENT in .env\n"
fi

[ -z "$problems$warnings" ] && { log "check ok (disk ${used}%)"; exit 0; }

if [ -n "$problems" ]; then
  subject="[organizer] check failed on $(hostname)"
  rc=1
else
  subject="[organizer] check warning on $(hostname)"
  rc=0
fi
body=$(printf '%b' "$problems$warnings")
if [ -n "${ALERT_EMAIL:-}" ] && command -v mail >/dev/null 2>&1; then
  printf '%s\n' "$body" | mail -s "$subject" "$ALERT_EMAIL"
elif [ -n "${ALERT_EMAIL:-}" ] && command -v sendmail >/dev/null 2>&1; then
  printf 'To: %s\nSubject: %s\n\n%s\n' "$ALERT_EMAIL" "$subject" "$body" | sendmail -t
else
  printf '%s\n%s\n(no mail command or ALERT_EMAIL; alert printed only)\n' "$subject" "$body" >&2
fi
exit "$rc"
