# Backups and restore: organizer

Scripts in `deploy/` (on the server in `/srv/organizer`); schedule in `deploy/crontab.example`;
first-deploy steps in [`runbook.md`](runbook.md).

## What is backed up

- `backup.sh` (nightly): `pg_dump -Fc` of the database `organizer` through `docker exec organizer-db`
  into `backups/daily/organizer-<UTC time>.dump`; on Sundays also a copy in `backups/weekly/`. Keeps 7
  daily and 4 weekly. Writes `backups/last-backup.status` (`<time> ok <file> (<bytes>)` or
  `<time> failed <step> (exit n)`).
- Off-site: every local dump encrypted with `age -r $AGE_RECIPIENT` into `backups/offsite/` and mirrored
  with `rsync --delete` over SSH port 23 to the Storage Box (`STORAGE_BOX_*` in `.env`), so the box
  holds the same 7 + 4 encrypted dumps.
- `deploy.sh`: a pre-migration dump in `backups/premigrate/` before every migrate (3 kept).
- Not in the dump: the cluster roles and their passwords (recreate with `init-roles.sql`).
- `restore-check.sh` (weekly) restores the newest daily dump into a throwaway container and prints row
  counts of users, spaces, documents, tasks, events and revisions, after applying the same database
  ACL statements as the restore below and checking them (`organizer_app` has no TEMP, `organizer_api`
  may connect).
- Not in the dump either: the database-level ACL (`revoke all … from public`, `grant connect`);
  every restore below applies it right after creating the database.

## One-time setup

1. **age key** (on your own machine, not the server): `age-keygen -o organizer-backup.key`; keep the
   file offline (password manager); put the printed public key `age1…` into `AGE_RECIPIENT`.
2. On the server: `sudo apt install age rsync`.
3. **Storage Box**: create a sub-account (or use the main one) with SSH enabled; as the deploy user
   `ssh-keygen -t ed25519 -f ~/.ssh/storagebox -N ''`, install the key
   (`cat ~/.ssh/storagebox.pub | ssh -p 23 <user>@<host> install-ssh-key`), and add to `~/.ssh/config`:
   ```
   Host <user>.your-storagebox.de
     Port 23
     IdentityFile ~/.ssh/storagebox
   ```
   `ssh -p 23 <user>@<host> mkdir organizer` once.
4. Test: `./backup.sh && cat backups/last-backup.status && ./restore-check.sh`.

## Full restore (the whole database)

Use the newest good dump: local `backups/daily/` or, if the server is lost, from the Storage Box.

1. Off-site only: `rsync -e 'ssh -p 23' <user>@<host>:organizer/daily/<file>.dump.age .` and
   decrypt on a machine with the key: `age -d -i organizer-backup.key -o <file>.dump <file>.dump.age`;
   copy the `.dump` to `/srv/organizer/`.
2. New server only: do the first deploy steps 1–5 and start `db`, run `init-roles.sql` phase 1
   (owner) and phase 2 (logins: the group roles must exist first, so for a fresh cluster create them
   before: `docker exec organizer-db psql -U postgres -c 'create role organizer_app nologin; create role organizer_auth nologin; create role organizer_collab nologin'`).
3. Restore:
   ```sh
   cd /srv/organizer
   docker compose stop api collab
   docker exec organizer-db psql -U postgres -v ON_ERROR_STOP=1 \
     -c 'drop database if exists organizer with (force)' \
     -c 'create database organizer owner organizer_owner'
   # The database-level ACL is not in the dump (pg_restore without -C does not set it):
   docker exec organizer-db psql -U postgres -d organizer -v ON_ERROR_STOP=1 \
     -c 'revoke all on database organizer from public' \
     -c 'grant connect on database organizer to organizer_api, organizer_collab_login'
   docker exec -i organizer-db pg_restore -U postgres -d organizer --exit-on-error < <file>.dump
   docker compose up -d api collab
   ```
   The dump contains `schema_migrations`, so the next `migrate` applies only newer files. Use the image
   tag that matches the dump's schema (see `deploy-history` for the time of the dump) or newer.
4. Smoke test (runbook, first deploy step 13).

## Recover one item (restore into a scratch database)

When something was deleted forever (or an old state is needed) but the rest of the data must stay.

1. Start a throwaway server next to production (no network, no port):
   ```sh
   docker run -d --name organizer-recover --network none -e POSTGRES_PASSWORD=x postgres:16
   until docker exec organizer-recover pg_isready -U postgres -q; do sleep 1; done
   docker exec organizer-recover psql -U postgres -c 'create role organizer_owner login createrole' \
     -c 'create role organizer_app nologin' -c 'create role organizer_auth nologin' \
     -c 'create role organizer_collab nologin' -c 'create role organizer_api login' \
     -c 'create role organizer_collab_login login' -c 'create database organizer owner organizer_owner'
   docker exec -i organizer-recover pg_restore -U postgres -d organizer --exit-on-error \
     < backups/daily/<file>.dump
   ```
2. Find the item there, for example a document by title:
   `docker exec organizer-recover psql -U postgres -d organizer -c "select id, space_id, title from documents where title ilike '%…%'"`.
   Its history is in `revisions` (`entity_id`), its links in `item_links`.
3. Bring it back by hand: the simplest way is through the app (create the item again and paste the
   text from `documents.plain_text` / `content`, or the task fields). Copying rows directly into
   production as postgres bypasses the triggers' checks: only for a single row whose space still exists,
   with `\copy` of exactly that row, and only if you understand the trigger effects (revisions,
   positions). Prefer the app.
4. Remove the scratch server: `docker rm -f organizer-recover`.
