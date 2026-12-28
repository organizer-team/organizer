#!/usr/bin/env bash
# Deploys organizer at the given image tag (git SHA or v* tag). Run on the server as the deploy
# user from /srv/organizer (the deploy workflow calls it over SSH):
#   /srv/organizer/deploy.sh [--no-migrate] <tag>
# --no-migrate (rollback to an older tag): skips the dump and the migrate step.
# 1. pull the images, 2. pre-migration dump (abort on failure), 3. migrate (one-off container),
# 4. up -d, 5. wait until api, collab and web are healthy, 6. record the tag in .env and
# deploy-history, 7. remove organizer's own older images (keep the current and previous deploy).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=deploy/lib.sh
. "$here/lib.sh"
load_env

migrate=yes
if [ "${1:-}" = --no-migrate ]; then
  migrate=no
  shift
fi
tag=${1:-}
case "$tag" in
  '' | *[!A-Za-z0-9._-]*) die "usage: deploy.sh <tag> (letters, digits, . _ - only)" ;;
esac
health_timeout=${HEALTH_TIMEOUT_SEC:-180}
# GHCR owner (lowercase), the same variable docker-compose.yml reads.
owner=${IMAGE_OWNER:-zettelkast}
case "$owner" in
  '' | *[!a-z0-9._-]*) die "IMAGE_OWNER must be lowercase letters, digits, . _ - (got: $owner)" ;;
esac
export IMAGE_OWNER="$owner"
repos="ghcr.io/$owner/organizer-api ghcr.io/$owner/organizer-collab ghcr.io/$owner/organizer-web"
history="${ORGANIZER_DIR:?}/deploy-history"
previous=${ORGANIZER_TAG:-}
dump=""

cd "${ORGANIZER_DIR:?}"
# One deploy at a time.
exec 9>"${ORGANIZER_DIR:?}/.deploy.lock"
flock -n 9 || die "another deploy is running (${ORGANIZER_DIR}/.deploy.lock)"
export ORGANIZER_TAG="$tag"
compose() { docker compose -f "${ORGANIZER_DIR:?}/docker-compose.yml" "$@"; }

log "deploy $tag (previous: ${previous:-none})"
compose --profile tools pull api collab web migrate

if [ "$migrate" = no ]; then
  log "--no-migrate: no dump, no migrate"
else
  if docker inspect "$DB_CONTAINER" >/dev/null 2>&1; then
    log "pre-migration dump"
    dump=$(ORGANIZER_TAG="${previous:-none}" "$here/backup.sh" premigrate) ||
      die "pre-migration dump failed; nothing changed"
    log "dump: $dump"
  else
    log "no database container yet (first deploy): starting db, no dump"
    compose up -d db
  fi

  log "migrate"
  compose --profile tools run --rm migrate ||
    die "migration failed (each file rolls back on its own); the old containers still run. Dump: ${dump:-none}. See runbook: Rollback"
fi

log "up -d"
compose up -d api collab web

deadline=$(($(date +%s) + health_timeout))
for c in organizer-api organizer-collab organizer-web; do
  while :; do
    state=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$c" 2>/dev/null || echo missing)
    if [ "$state" = healthy ]; then
      log "$c healthy"
      break
    fi
    [ "$(date +%s)" -lt "$deadline" ] ||
      die "$c is $state after ${health_timeout}s (docker logs $c; runbook: Rollback; dump: ${dump:-none})"
    sleep 3
  done
done

# Record the deployed tag.
if grep -q '^ORGANIZER_TAG=' .env; then
  sed -i "s/^ORGANIZER_TAG=.*/ORGANIZER_TAG=$tag/" .env
else
  printf 'ORGANIZER_TAG=%s\n' "$tag" >>.env
fi
printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$tag" >>"$history"

# Keep the images of the current and the previous deploy (last 2); remove the other tags of
# organizer's own repositories by name. Never prune.
keep_ids=""
for r in $repos; do
  for t in "$tag" "$previous"; do
    [ -n "$t" ] || continue
    id=$(docker image inspect -f '{{.Id}}' "$r:$t" 2>/dev/null || true)
    [ -n "$id" ] && keep_ids="$keep_ids $id"
  done
done
for r in $repos; do
  docker image ls "$r" --format '{{.Repository}}:{{.Tag}}' | while read -r ref; do
    case "$ref" in *:'<none>') continue ;; esac
    full=$(docker image inspect -f '{{.Id}}' "$ref" 2>/dev/null || true)
    case " $keep_ids " in *" $full "*) continue ;; esac
    log "remove old image $ref"
    docker image rm "$ref" >/dev/null || log "could not remove $ref (in use?)"
  done
done

log "deploy $tag done"
