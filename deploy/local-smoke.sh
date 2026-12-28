#!/usr/bin/env bash
# Local smoke test of the production stack (never on the server). From the repository root:
#   bash deploy/local-smoke.sh up     build the images (tag local), start db, create roles (dev
#                                     passwords), migrate, start api/collab/web/caddy, check health
#   bash deploy/local-smoke.sh down   remove containers, the volume, the network and the local images
# Then open http://localhost:5173 (sign-in against auth.zettelkast.com).
set -euo pipefail
cd "$(dirname "$0")/.."
export ORGANIZER_TAG=local POSTGRES_PASSWORD=dev
net=organizer-edge-local
compose() { docker compose -p organizer-local -f deploy/docker-compose.yml -f deploy/docker-compose.local.yml "$@"; }

case "${1:-}" in
  up)
    docker network inspect "$net" >/dev/null 2>&1 || docker network create "$net" >/dev/null
    compose build --build-arg GIT_SHA=local api collab web
    compose up -d db
    until docker exec organizer-db pg_isready -U postgres -q; do sleep 1; done
    if ! docker exec organizer-db psql -U postgres -Atc "select 1 from pg_roles where rolname = 'organizer_owner'" | grep -q 1; then
      docker exec -i organizer-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 \
        -v logins=false -v owner_password=dev <deploy/init-roles.sql
    fi
    compose --profile tools run --rm migrate
    if ! docker exec organizer-db psql -U postgres -Atc "select 1 from pg_roles where rolname = 'organizer_api'" | grep -q 1; then
      docker exec -i organizer-db psql -U postgres -d organizer -v ON_ERROR_STOP=1 \
        -v logins=true -v api_password=dev -v collab_password=dev <deploy/init-roles.sql
    fi
    compose up -d api collab web caddy
    for c in organizer-api organizer-collab organizer-web; do
      for _ in $(seq 1 60); do
        [ "$(docker inspect -f '{{.State.Health.Status}}' "$c")" = healthy ] && break
        sleep 2
      done
      echo "$c: $(docker inspect -f '{{.State.Health.Status}}' "$c")"
    done
    for path in /api/health /api/health/ready /collab/health /collab/health/ready; do
      printf '%s -> ' "$path"
      curl -sS -w ' (%{http_code})\n' "http://localhost:5173$path"
    done
    printf '/ -> '
    curl -sS -o /dev/null -w '%{http_code} %{content_type}\n' http://localhost:5173/
    printf '/some/deep/link -> '
    curl -sS -o /dev/null -w '%{http_code}\n' http://localhost:5173/some/deep/link
    ;;
  down)
    compose --profile tools down -v --remove-orphans
    docker network rm "$net" >/dev/null 2>&1 || true
    for r in api collab web; do
      docker image rm "ghcr.io/${IMAGE_OWNER:-zettelkast}/organizer-$r:local" >/dev/null 2>&1 || true
    done
    ;;
  *)
    echo "usage: local-smoke.sh up|down" >&2
    exit 2
    ;;
esac
