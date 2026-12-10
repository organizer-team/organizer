# Database

The PostgreSQL 16 schema of Organizer and its behavioural checks. The data model and its decisions are
described in [`docs/database/README.md`](../docs/database/README.md).

| File         | What it is                                                                               |
| ------------ | ---------------------------------------------------------------------------------------- |
| `schema.sql` | Source of truth for tables, triggers, Row Level Security policies and functions.         |
| `tests.sql`  | Behavioural checks, one `ok:` line each.                                                 |
| `run.sh`     | Recreates the scratch database `organizer_test` and loads `schema.sql` then `tests.sql`. |

There is no migrations framework yet: until there is production data, `schema.sql` is refined in place;
after that, changes are additive migrations.

## Prerequisites

- PostgreSQL 16 and `psql` on the `PATH`.
- A superuser connection (`run.sh` drops and creates `organizer_test` and creates roles).

## Connection

- `DB_TEST_ADMIN_URL`: if set, the superuser admin connection, for example
  `postgresql://postgres:postgres@localhost:5432/postgres`. The scratch database is created through it, then
  `run.sh` switches to `organizer_test` with the same parameters.
  Warning: `run.sh` drops and creates databases and roles through it. Point it only at a local scratch server, never at a shared or production one, and not at `organizer_test` itself (the drop would fail).
- Otherwise the libpq variables (`PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`) are used, connecting to the
  database `postgres`.
- `DATABASE_URL` is reserved for the apps and is ignored: `run.sh` unsets it and never connects through it.

## Running the checks

From the repository root (or `pnpm -w db:test` from a package folder):

```sh
pnpm db:test        # or: sh db/run.sh
```

Exit status 0 means every check passed; the run stops at the first failure.

Without `psql` on the host, run it inside a `postgres:16` container:

```sh
docker run -d --rm --name organizer-pg16 -e POSTGRES_PASSWORD=postgres -v "$PWD/db:/db:ro" postgres:16
until docker exec organizer-pg16 pg_isready -h 127.0.0.1 -U postgres; do sleep 1; done
docker exec -u postgres organizer-pg16 sh /db/run.sh
docker stop organizer-pg16
```
