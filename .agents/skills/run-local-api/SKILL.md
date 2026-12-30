---
name: run-local-api
description: Instructions for running the API locally, including the development-only local database and sign-in setup.
---

## Run the API locally

- Env: `OIDC_ISSUER`, `WEB_BASE_URL` and `DATABASE_URL` (`postgres://` or `postgresql://`; the API connects as a login
  granted `organizer_app` and `organizer_auth`, ADR-009) are required; the others have defaults (see Auth).
  `dev` and `start` read the root `.env` if it exists (Node `--env-file-if-exists`; variables already set win), else only the process environment.
- Commands (plain `pnpm` elsewhere; on this host `npx -y pnpm@12.28.0`): `dev:api` (tsx watch), `build:api`
  (esbuild bundle `apps/api/dist/server.js`: `@organizer/*` bundled, third-party deps external and required in
  apps/api `dependencies`, else the build fails), `start:api` (runs the bundle).
- Expected: `GET /health` 200 (liveness, no database); `GET /health/ready` runs `select 1`: 200 `{"status":"ok"}`,
  503 `{"status":"unavailable"}` if the database is down or slow (the process keeps running); `GET /api/me` without a token 401 with `WWW-Authenticate: Bearer error="invalid_token"`;
  invalid issuer or config: exit 1; the last stderr line is `Startup failed: ...` (Node may first print that `../../.env` was not found). Needs Node >= 22.9 (`--env-file-if-exists`).
- Shutdown: SIGINT/SIGTERM close the server (`app.close()`) and exit 0; exit 1 if close fails; a second signal while closing is ignored. Closing the app also closes the database pool (`onClose`).

### Local database and sign-in (development only)

**Development only: weak passwords, never on a server.** From the repository root; `psql` runs inside the
container, so the host needs only Docker. The container keeps its data until it is removed.

```sh
docker run -d --name organizer-dev-db -e POSTGRES_PASSWORD=dev -p 127.0.0.1:5433:5432 postgres:16
until docker exec organizer-dev-db pg_isready -h 127.0.0.1 -U postgres; do sleep 1; done
docker exec organizer-dev-db psql -U postgres -v ON_ERROR_STOP=1 -c 'create database organizer'
docker exec -i organizer-dev-db psql -U postgres -d organizer -v ON_ERROR_STOP=1 < db/schema.sql
docker exec -i organizer-dev-db psql -U postgres -d organizer -v ON_ERROR_STOP=1 <<'SQL'
create role organizer_api login password 'dev';
grant organizer_app, organizer_auth to organizer_api with inherit false;
create role organizer_collab_login login password 'dev';
grant organizer_collab to organizer_collab_login;
SQL
```

Root `.env` (never committed):

```sh
OIDC_ISSUER=https://auth.zettelkast.com/realms/myapps
OIDC_AUDIENCE=organizer
OIDC_CLIENT_ID=organizer
DATABASE_URL=postgres://organizer_api:dev@localhost:5433/organizer
WEB_BASE_URL=http://localhost:5173
```

Then `pnpm dev:api` and, in a second terminal, `pnpm --filter @organizer/web dev` (http://localhost:5173).
Collab reads the root `.env.collab` instead, with the login `organizer_collab_login` (see Collab).

