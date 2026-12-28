#!/usr/bin/env bash
# shellcheck disable=SC2016 # the bash -c snippets expand their own arguments
# Tests of the deploy scripts backup.sh, check.sh, deploy.sh (image owner) and laptop/organizer-backup-pull.sh with fake
# docker, age, rsync, ssh, df and notify-send on PATH (no server, no network, no Docker).
# Usage: bash deploy/tests/run.sh   (exit 0 only when every check passes)
set -euo pipefail
deploy=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf -- "${tmp:?}"' EXIT
unset BACKUP_DIR STORAGE_BOX_HOST STORAGE_BOX_USER STORAGE_BOX_PATH STORAGE_BOX_PORT AGE_RECIPIENT \
  ALERT_EMAIL ORGANIZER_DIR IMAGE_OWNER || true

passed=0
failed=0
ok() { passed=$((passed + 1)); printf 'ok   %s\n' "$1"; }
bad() { failed=$((failed + 1)); printf 'FAIL %s\n' "$1"; }
check() { # check <name> <command...>
  local name=$1
  shift
  if "$@"; then ok "$name"; else bad "$name"; fi
}

real_rsync=$(command -v rsync)
bin="$tmp/bin"
mkdir -p "$bin"
calls="$tmp/calls.log"
cat >"$bin/docker" <<'SH'
#!/usr/bin/env bash
echo "docker $*" >>"$FAKE_CALLS"
[ "${1:-}" != compose ] || echo "compose-env IMAGE_OWNER=${IMAGE_OWNER:-}" >>"$FAKE_CALLS"
case "$*" in
  *'.State.Health'*) echo healthy ;;
  *pg_dump*) [ -z "${FAKE_DUMP_FAIL:-}" ] || exit 2; printf 'PGDMP fake dump\n' ;;
  *pg_restore*) cat >/dev/null ;;
esac
SH
cat >"$bin/age" <<'SH'
#!/usr/bin/env bash
echo "age $*" >>"$FAKE_CALLS"
[ -z "${FAKE_AGE_FAIL:-}" ] || exit 3
out=""; in=""
while [ $# -gt 0 ]; do
  case "$1" in -r) shift ;; -o) out=$2; shift ;; *) in=$1 ;; esac
  shift
done
cp -- "$in" "$out"
SH
cat >"$bin/rsync" <<'SH'
#!/usr/bin/env bash
echo "rsync $*" >>"$FAKE_CALLS"
[ -z "${FAKE_RSYNC_FAIL:-}" ] || exit 12
if [ -n "${FAKE_RSYNC_FAIL_ONCE:-}" ] && [ ! -e "$FAKE_RSYNC_FAIL_ONCE" ]; then
  : >"$FAKE_RSYNC_FAIL_ONCE"
  exit 10
fi
# The laptop pull runs the real rsync (local source, or the fake ssh below).
[ -z "${REAL_RSYNC:-}" ] || exec "$REAL_RSYNC" "$@"
exit 0
SH
cat >"$bin/ssh" <<'SH'
#!/usr/bin/env bash
# Logs each argument on its own line, then runs the remote command in FAKE_SSH_ROOT (like rrsync's
# root): ssh [-i key] [-o opt]... [-l user] host command...
for a in "$@"; do echo "ssh-arg [$a]" >>"$FAKE_CALLS"; done
while [ $# -gt 0 ]; do
  case "$1" in
    -i) [ -r "$2" ] || { echo "no key $2" >&2; exit 255; }; shift 2 ;;
    -o | -l) shift 2 ;;
    *) shift; break ;;
  esac
done
cd "${FAKE_SSH_ROOT:?}" && eval "$*"
SH
cat >"$bin/notify-send" <<'SH'
#!/usr/bin/env bash
echo "notify-send $*" >>"$FAKE_CALLS"
SH
cat >"$bin/df" <<'SH'
#!/usr/bin/env bash
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\n'
printf '/dev/sda1 100 %s %s %s%% /\n' "${FAKE_DF:-40}" "$((100 - ${FAKE_DF:-40}))" "${FAKE_DF:-40}"
SH
chmod 755 "$bin"/*
export PATH="$bin:$PATH" FAKE_CALLS="$calls" ORGANIZER_PULL_RETRY_SEC=0

# A fresh organizer directory with the given .env lines.
setup() {
  org="$tmp/org"
  rm -rf -- "${org:?}"
  mkdir -p "$org"
  printf '%s\n' "$@" >"$org/.env"
  : >"$calls"
}
run_backup() { ORGANIZER_DIR="$org" bash "$deploy/backup.sh" "$@" >/dev/null 2>&1; }
run_check() { ORGANIZER_DIR="$org" bash "$deploy/check.sh" >/dev/null 2>&1; }
status() { cat "$org/backups/last-backup.status" 2>/dev/null || true; }
called() { grep -q "^$1 " "$calls"; }

box=(STORAGE_BOX_HOST=box.example STORAGE_BOX_USER=u1 STORAGE_BOX_PATH=organizer)

# --- backup.sh ---------------------------------------------------------------------------------
offsite_count() { find "$org/backups/offsite/$1" -maxdepth 1 -name 'organizer-*.dump.age' 2>/dev/null | wc -l; }

setup "STORAGE_BOX_HOST=" "AGE_RECIPIENT="
rc=0; run_backup || rc=$?
check "backup not encrypted: exit 0" test "$rc" -eq 0
check "backup not encrypted: dump in daily/" \
  bash -c 'ls "$1"/backups/daily/organizer-*.dump >/dev/null 2>&1' _ "$org"
check "backup not encrypted: status ok (local only, not encrypted)" \
  bash -c '[[ $1 == *" ok "*" bytes) (local only, not encrypted)" ]]' _ "$(status)"
check "backup not encrypted: age and rsync not called" bash -c '! grep -qE "^(age|rsync) " "$1"' _ "$calls"
check "backup not encrypted: no offsite dumps" \
  bash -c '! find "$1/backups/offsite" -name "*.dump*" 2>/dev/null | grep -q .' _ "$org"
check "backup not encrypted: status copied to offsite/" \
  cmp -s "$org/backups/last-backup.status" "$org/backups/offsite/last-backup.status"

setup "STORAGE_BOX_HOST=" "AGE_RECIPIENT=age1fake"
mkdir -p "$org/backups/premigrate"
: >"$org/backups/premigrate/organizer-20261201-000000-abc.dump"
rc=0; run_backup || rc=$?
check "backup encrypted, no box: exit 0" test "$rc" -eq 0
check "backup encrypted, no box: age called" called age
check "backup encrypted, no box: no upload rsync" bash -c '! grep -q "^rsync " "$1"' _ "$calls"
check "backup encrypted, no box: offsite/daily/*.dump.age" test "$(offsite_count daily)" -eq 1
check "backup encrypted, no box: existing premigrate dump encrypted" \
  test -e "$org/backups/offsite/premigrate/organizer-20261201-000000-abc.dump.age"
check "backup encrypted, no box: status (encrypted, local only)" \
  bash -c '[[ $1 == *" ok "*" bytes) (encrypted, local only)" ]]' _ "$(status)"
check "backup encrypted, no box: status copied to offsite/" \
  cmp -s "$org/backups/last-backup.status" "$org/backups/offsite/last-backup.status"
check "backup encrypted, no box: offsite/ mode 700" test "$(stat -c %a "$org/backups/offsite")" = 700
check "backup encrypted, no box: no .partial left" \
  bash -c '! find "$1/backups" -name "*.partial" -o -name "*.tmp" | grep -q .' _ "$org"

setup "${box[@]}" "AGE_RECIPIENT="
rc=0; run_backup || rc=$?
check "backup box without AGE_RECIPIENT: non-zero" test "$rc" -ne 0
check "backup box without AGE_RECIPIENT: status failed" \
  bash -c '[[ $1 == *" failed "* ]]' _ "$(status)"
check "backup box without AGE_RECIPIENT: failed status copied to offsite/" \
  bash -c '[[ $(cat "$1/backups/offsite/last-backup.status") == *" failed "* ]]' _ "$org"

setup "${box[@]}" "AGE_RECIPIENT=age1fake"
rc=0; run_backup || rc=$?
check "backup with box: exit 0" test "$rc" -eq 0
check "backup with box: age called" called age
check "backup with box: rsync called" called rsync
check "backup with box: offsite/daily/*.age" test "$(offsite_count daily)" -eq 1
check "backup with box: status (encrypted, uploaded)" \
  bash -c '[[ $1 == *" ok "*" bytes) (encrypted, uploaded)" ]]' _ "$(status)"

setup "STORAGE_BOX_HOST=" "AGE_RECIPIENT=age1fake"
rc=0; FAKE_AGE_FAIL=1 run_backup || rc=$?
check "backup failing age: non-zero" test "$rc" -ne 0
check "backup failing age: status failed encrypt" \
  bash -c '[[ $1 == *" failed encrypt "* ]]' _ "$(status)"
check "backup failing age: failed status copied to offsite/" \
  bash -c '[[ $(cat "$1/backups/offsite/last-backup.status") == *" failed encrypt "* ]]' _ "$org"

setup "STORAGE_BOX_HOST="
rc=0; FAKE_DUMP_FAIL=1 run_backup || rc=$?
check "backup failing pg_dump: non-zero" test "$rc" -ne 0
check "backup failing pg_dump: status failed dump" \
  bash -c '[[ $1 == *" failed dump "* ]]' _ "$(status)"

setup "STORAGE_BOX_HOST=" "AGE_RECIPIENT=age1fake"
mkdir -p "$org/backups/daily" "$org/backups/offsite/daily"
for i in 1 2 3 4 5 6 7 8 9; do
  : >"$org/backups/daily/organizer-20200101-00000$i.dump"
  : >"$org/backups/offsite/daily/organizer-20200101-00000$i.dump.age"
done
rc=0; run_backup || rc=$?
n=$(find "$org/backups/daily" -name 'organizer-*.dump' | wc -l)
check "backup rotation: keeps 7 daily (got $n)" test "$rc" -eq 0 -a "$n" -eq 7
check "backup rotation: oldest removed" test ! -e "$org/backups/daily/organizer-20200101-000003.dump"
check "backup rotation: offsite daily follows, 7 (got $(offsite_count daily))" test "$(offsite_count daily)" -eq 7
check "backup rotation: oldest encrypted copy removed" \
  test ! -e "$org/backups/offsite/daily/organizer-20200101-000003.dump.age"

setup "STORAGE_BOX_HOST=" "AGE_RECIPIENT=age1fake"
mkdir -p "$org/backups/premigrate" "$org/backups/offsite/premigrate"
for i in 1 2 3 4; do
  : >"$org/backups/premigrate/organizer-20200101-00000$i-old.dump"
  : >"$org/backups/offsite/premigrate/organizer-20200101-00000$i-old.dump.age"
done
rc=0; out=$(ORGANIZER_DIR="$org" ORGANIZER_TAG=t1 bash "$deploy/backup.sh" premigrate 2>/dev/null) || rc=$?
check "premigrate encrypted: exit 0" test "$rc" -eq 0
check "premigrate encrypted: stdout is the plain dump path" \
  bash -c '[[ $1 == "$2"/backups/premigrate/organizer-*-t1.dump && -e $1 ]]' _ "$out" "$org"
check "premigrate encrypted: .dump.age written" test -e "$org/backups/offsite/premigrate/$(basename "$out").age"
check "premigrate encrypted: offsite premigrate rotated to 3 (got $(offsite_count premigrate))" \
  test "$(offsite_count premigrate)" -eq 3
check "premigrate encrypted: oldest encrypted copy removed" \
  test ! -e "$org/backups/offsite/premigrate/organizer-20200101-000002-old.dump.age"

setup "STORAGE_BOX_HOST=" "AGE_RECIPIENT=age1fake"
rc=0; FAKE_AGE_FAIL=1 run_backup premigrate || rc=$?
check "premigrate failing age: non-zero" test "$rc" -ne 0

setup "STORAGE_BOX_HOST=" "AGE_RECIPIENT="
rc=0; run_backup premigrate || rc=$?
check "premigrate not encrypted: exit 0, age not called" \
  bash -c '[ "$1" -eq 0 ] && ! grep -q "^age " "$2"' _ "$rc" "$calls"

# --- check.sh ----------------------------------------------------------------------------------
setup_check() { # setup_check <backup status line> [.env lines...]
  local line=$1
  shift
  setup "$@"
  mkdir -p "$org/backups"
  printf '%s\n' "$line" >"$org/backups/last-backup.status"
  printf '2026-12-26T03:45:00Z ok purged\n' >"$org/backups/last-purge.status"
}
okline='2026-12-26T03:15:00Z ok organizer-20261226-031500.dump (100 bytes)'

setup_check "$okline" "${box[@]}" "AGE_RECIPIENT=age1fake"
rc=0; run_check || rc=$?
check "check ok status, fresh purge, disk 40%: exit 0" test "$rc" -eq 0

setup_check '2026-12-26T03:15:00Z failed upload (exit 12)'
rc=0; run_check || rc=$?
check "check failed backup: exit 1" test "$rc" -eq 1

setup_check "$okline"
touch -d '3 days ago' "$org/backups/last-backup.status"
rc=0; run_check || rc=$?
check "check old backup status: exit 1" test "$rc" -eq 1

setup_check "$okline"
rc=0; FAKE_DF=90 run_check || rc=$?
check "check disk 90%: exit 1" test "$rc" -eq 1

setup_check "$okline (local only, not encrypted)" "STORAGE_BOX_HOST=" "AGE_RECIPIENT="
rc=0; ORGANIZER_DIR="$org" bash "$deploy/check.sh" >"$tmp/out" 2>&1 || rc=$?
check "check without AGE_RECIPIENT: exit 0 (warning only)" test "$rc" -eq 0
check "check without AGE_RECIPIENT: warning subject and text" \
  bash -c 'grep -q "check warning on" "$1" && grep -q "not encrypted for off-site copies" "$1"' _ "$tmp/out"

setup_check "$okline (encrypted, local only)" "STORAGE_BOX_HOST=" "AGE_RECIPIENT=age1fake"
rc=0; ORGANIZER_DIR="$org" bash "$deploy/check.sh" >"$tmp/out" 2>&1 || rc=$?
check "check with AGE_RECIPIENT: exit 0, no warning" \
  bash -c '[ "$1" -eq 0 ] && ! grep -q "WARNING" "$2"' _ "$rc" "$tmp/out"

setup_check '2026-12-26T03:15:00Z failed dump (exit 2)' "AGE_RECIPIENT="
rc=0; ORGANIZER_DIR="$org" bash "$deploy/check.sh" >"$tmp/out" 2>&1 || rc=$?
check "check failure plus warning: exit 1, both in the body" \
  bash -c '[ "$1" -eq 1 ] && grep -q "check failed on" "$2" && grep -q "not encrypted" "$2"' _ "$rc" "$tmp/out"

setup_check "$okline"
printf '2026-12-26T03:45:00Z failed purge (exit 1)\n' >"$org/backups/last-purge.status"
rc=0; run_check || rc=$?
check "check failed purge status: exit 1" test "$rc" -eq 1

# --- laptop/organizer-backup-pull.sh ------------------------------------------------------------
# The remote is the server's backups/offsite (the rrsync root).
remote="$tmp/remote"
dest="$tmp/laptop"
fresh=organizer-20261226-031500.dump.age
setup_pull() {
  rm -rf -- "${remote:?}" "${dest:?}" "${tmp:?}/fail-once"
  mkdir -p "$remote/daily" "$remote/weekly" "$remote/premigrate" "$dest/daily" "$dest/weekly"
  printf '2026-12-26T03:15:00Z ok x (encrypted, local only)\n' >"$remote/last-backup.status"
  : >"$remote/daily/organizer-20261226-031500.dump.age.partial"
  : >"$calls"
}
run_pull() {
  REAL_RSYNC="$real_rsync" ORGANIZER_PULL_REMOTE="$remote/" ORGANIZER_PULL_DEST="$dest" \
    ORGANIZER_PULL_KEY="$tmp/key" bash "$deploy/laptop/organizer-backup-pull.sh" >"$tmp/pull.out" 2>&1
}
old_dumps() { # old_dumps <dir> <count> <days old>: encrypted dumps named by day, the oldest name the oldest
  local i f
  mkdir -p "$1"
  for i in $(seq 1 "$2"); do
    f="$1/organizer-2026$(printf '%02d' $((i % 12 + 1)))$(printf '%02d' "$i")-031500.dump.age"
    : >"$f"
    touch -d "$(($3 + $2 - i)) days ago" "$f"
  done
}
count() { find "$1" -maxdepth 1 -name 'organizer-*.dump.age' 2>/dev/null | wc -l; }

setup_pull
: >"$remote/daily/$fresh"
: >"$remote/daily/organizer-20261226-031500.dump"
: >"$remote/weekly/organizer-20261220-031500.dump"
: >"$remote/premigrate/organizer-20261222-031500-abc.dump.age"
: >"$remote/other.txt"
for i in 1 2 3 4 5 6 7; do : >"$dest/daily/organizer-2026120$i-031500.dump.age"; done
: >"$dest/daily/organizer-20261001-031500.dump.age"
touch -d '61 days ago' "$dest/daily/organizer-20261001-031500.dump.age"
: >"$dest/weekly/organizer-20261201-031500.dump.age"
touch -d '30 days ago' "$dest/weekly/organizer-20261201-031500.dump.age"
rc=0; run_pull || rc=$?
check "pull success: exit 0" test "$rc" -eq 0
check "pull success: fresh .dump.age copied" test -e "$dest/daily/$fresh"
check "pull success: premigrate .dump.age copied" test -e "$dest/premigrate/organizer-20261222-031500-abc.dump.age"
check "pull success: last-backup.status copied" test -e "$dest/last-backup.status"
check "pull success: no plain *.dump pulled" bash -c '! find "$1" -name "*.dump" | grep -q .' _ "$dest"
check "pull success: no *.partial" bash -c '! find "$1" -name "*.partial" | grep -q .' _ "$dest"
check "pull success: no other files" test ! -e "$dest/other.txt"
check "pull success: encrypted dump beyond newest 7 and older than 60 days deleted" \
  test ! -e "$dest/daily/organizer-20261001-031500.dump.age"
check "pull success: 30-day-old dump not on the server kept" \
  test -e "$dest/weekly/organizer-20261201-031500.dump.age"
check "pull success: rsync without --delete" bash -c '! grep -q -- "--delete" "$1"' _ "$calls"
check "pull success: no notification" bash -c '! grep -q "^notify-send " "$1"' _ "$calls"

setup_pull
: >"$remote/daily/$fresh"
mkdir -p "$dest/premigrate"
: >"$dest/daily/organizer-20261101-031500.dump"
: >"$dest/premigrate/organizer-20261101-031500-x.dump"
rc=0; run_pull || rc=$?
check "pull leftover plain dumps: exit 0" test "$rc" -eq 0
check "pull leftover plain dumps: not deleted" \
  test -e "$dest/daily/organizer-20261101-031500.dump" -a -e "$dest/premigrate/organizer-20261101-031500-x.dump"
check "pull leftover plain dumps: warning with the delete command" \
  grep -qF "find '$dest' -type f -name '*.dump' -delete" "$tmp/pull.out"
check "pull leftover plain dumps: notify-send called" called notify-send

setup_pull
: >"$remote/daily/$fresh"
old_dumps "$dest/daily" 10 61
old_dumps "$dest/weekly" 6 61
old_dumps "$dest/premigrate" 5 61
rc=0; run_pull || rc=$?
check "pull retention all old: exit 0" test "$rc" -eq 0
check "pull retention all old: newest 7 daily kept (got $(count "$dest/daily"))" \
  test "$(count "$dest/daily")" -eq 7
check "pull retention all old: the fresh one among them" test -e "$dest/daily/$fresh"
check "pull retention all old: newest 4 weekly kept (got $(count "$dest/weekly"))" \
  test "$(count "$dest/weekly")" -eq 4
check "pull retention all old: newest 3 premigrate kept (got $(count "$dest/premigrate"))" \
  test "$(count "$dest/premigrate")" -eq 3

setup_pull
old_dumps "$dest/daily" 10 10
: >"$remote/daily/$fresh"
rc=0; run_pull || rc=$?
check "pull retention young: nothing deleted (got $(count "$dest/daily"))" \
  test "$(count "$dest/daily")" -eq 11

setup_pull
: >"$remote/daily/$fresh"
mkdir -p "$tmp/key dir"
: >"$tmp/key dir/pull key"
rc=0
REAL_RSYNC="$real_rsync" FAKE_SSH_ROOT="$remote" ORGANIZER_PULL_REMOTE="deploy@host.example:" \
  ORGANIZER_PULL_DEST="$dest" ORGANIZER_PULL_KEY="$tmp/key dir/pull key" \
  bash "$deploy/laptop/organizer-backup-pull.sh" >"$tmp/out" 2>&1 || { rc=$?; cat "$tmp/out"; }
check "pull key path with spaces: exit 0" test "$rc" -eq 0
check "pull key path with spaces: ssh got it as one argument" \
  grep -qF "ssh-arg [$tmp/key dir/pull key]" "$calls"
check "pull key path with spaces: dump copied" test -e "$dest/daily/$fresh"

setup_pull
: >"$remote/daily/$fresh"
rc=0; FAKE_RSYNC_FAIL_ONCE="$tmp/fail-once" run_pull || rc=$?
check "pull retry (fails once): exit 0" test "$rc" -eq 0
check "pull retry (fails once): rsync ran twice" test "$(grep -c '^rsync ' "$calls")" -eq 2
check "pull retry (fails once): no notification" bash -c '! grep -q "^notify-send " "$1"' _ "$calls"

setup_pull
: >"$remote/daily/$fresh"
rc=0; FAKE_RSYNC_FAIL=1 run_pull || rc=$?
check "pull rsync failure: non-zero" test "$rc" -ne 0
check "pull rsync failure: 3 attempts" test "$(grep -c '^rsync ' "$calls")" -eq 3
check "pull rsync failure: notify-send called once" test "$(grep -c '^notify-send ' "$calls")" -eq 1

setup_pull
: >"$remote/daily/organizer-20261224-031500.dump.age"
touch -d '40 hours ago' "$remote/daily/organizer-20261224-031500.dump.age"
rc=0; run_pull || rc=$?
check "pull stale (40 h): non-zero" test "$rc" -ne 0
check "pull stale (40 h): notify-send called" called notify-send

setup_pull
: >"$remote/daily/organizer-20261226-031500.dump"
rc=0; run_pull || rc=$?
check "pull only a fresh plain dump on the server: non-zero (not pulled, not fresh)" test "$rc" -ne 0

setup_pull
rc=0; env -u ORGANIZER_PULL_REMOTE REAL_RSYNC="$real_rsync" ORGANIZER_PULL_DEST="$dest" \
  ORGANIZER_PULL_KEY="$tmp/key" bash "$deploy/laptop/organizer-backup-pull.sh" >"$tmp/out" 2>&1 || rc=$?
check "pull without ORGANIZER_PULL_REMOTE: non-zero" test "$rc" -ne 0
check "pull without ORGANIZER_PULL_REMOTE: message names it and the README" \
  bash -c 'grep -q "ORGANIZER_PULL_REMOTE is not set" "$1" && grep -q "deploy/laptop/README.md" "$1"' _ "$tmp/out"
check "pull without ORGANIZER_PULL_REMOTE: rsync not called" bash -c '! grep -q "^rsync " "$1"' _ "$calls"

# --- deploy.sh: image owner --------------------------------------------------------------------
run_deploy() { ORGANIZER_DIR="$org" HEALTH_TIMEOUT_SEC=5 bash "$deploy/deploy.sh" "$@" >"$tmp/out" 2>&1; }

setup ORGANIZER_TAG=old1
rc=0; run_deploy new1 || rc=$?
check "deploy default owner: exit 0" test "$rc" -eq 0
check "deploy default owner: compose gets IMAGE_OWNER=zettelkast" grep -q '^compose-env IMAGE_OWNER=zettelkast$' "$calls"
check "deploy default owner: cleans ghcr.io/zettelkast images" grep -q '^docker image ls ghcr.io/zettelkast/organizer-api ' "$calls"
check "deploy default owner: tag recorded" grep -q '^ORGANIZER_TAG=new1$' "$org/.env"

setup ORGANIZER_TAG=old1 IMAGE_OWNER=neworg
rc=0; run_deploy new1 || rc=$?
check "deploy IMAGE_OWNER=neworg: exit 0" test "$rc" -eq 0
check "deploy IMAGE_OWNER=neworg: compose gets it" grep -q '^compose-env IMAGE_OWNER=neworg$' "$calls"
check "deploy IMAGE_OWNER=neworg: cleans ghcr.io/neworg images only" \
  bash -c 'grep -q "^docker image ls ghcr.io/neworg/organizer-web " "$1" && ! grep -q zettelkast "$1"' _ "$calls"

setup ORGANIZER_TAG=old1 IMAGE_OWNER=NewOrg
rc=0; run_deploy new1 || rc=$?
check "deploy IMAGE_OWNER not lowercase: non-zero" test "$rc" -ne 0
check "deploy IMAGE_OWNER not lowercase: nothing pulled" bash -c '! grep -q "^docker compose" "$1"' _ "$calls"

check "docker-compose.yml: every organizer image uses \${IMAGE_OWNER:-zettelkast}" bash -c \
  'test "$(grep -c "image: ghcr.io/" "$1")" -eq "$(grep -c "image: ghcr.io/\${IMAGE_OWNER:-zettelkast}/organizer-" "$1")"' \
  _ "$deploy/docker-compose.yml"

printf '\n%s passed, %s failed\n' "$passed" "$failed"
[ "$failed" -eq 0 ]
