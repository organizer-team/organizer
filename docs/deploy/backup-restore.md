# Backups and restore: organizer

Scripts in `deploy/` (on the server in `/srv/organizer`); schedule in `deploy/crontab.example`;
first-deploy steps in [`runbook.md`](runbook.md).

## Layers

1. **Local dumps on the server** (`backup.sh`, nightly): the first place to restore from.
2. **Laptop pull** (off-site): an off-site workstation ("the laptop") pulls the **age-encrypted** dumps
   (`backups/offsite/`) daily over SSH with a read-only key (`rrsync -ro`), keeps 60 days and notifies when its newest copy is older than 36 h. Setup:
   [`deploy/laptop/README.md`](../../deploy/laptop/README.md).
3. **Hetzner whole-disk snapshots** (Hetzner console): the "server lost" layer for the whole machine.
4. **Storage Box** (optional off-site upload of the same encrypted files): see
   [Optional: Storage Box](#optional-storage-box-off-site-upload).

## What is backed up

- `backup.sh` (nightly): `pg_dump -Fc` of the database `organizer` through `docker exec organizer-db`
  into `backups/daily/organizer-<UTC time>.dump`; on Sundays also a copy in `backups/weekly/`. Keeps 7
  daily and 4 weekly. With `AGE_RECIPIENT` set, every new dump of `daily/`, `weekly/` and `premigrate/` is
  encrypted with `age -r $AGE_RECIPIENT` into `backups/offsite/<kind>/<file>.dump.age` (copies whose
  plain dump rotated away are dropped), whether or not a Storage Box is configured. Writes
  `backups/last-backup.status` (`<time> ok <file> (<bytes> bytes) (<state>)`, state `encrypted, local
  only`, `encrypted, uploaded` (Storage Box) or `local only, not encrypted` (no `AGE_RECIPIENT`;
  `check.sh` warns daily), or `<time> failed <step> (exit n)`) and copies it to
  `backups/offsite/last-backup.status` at the end of every daily run.
- `deploy.sh`: a pre-migration dump in `backups/premigrate/` before every migrate (3 kept), and its
  encrypted copy in `offsite/premigrate/` (a failed encryption fails the step).
- The laptop pulls only `offsite/` (the rrsync root): `daily/`, `weekly/`, `premigrate/`
  `*.dump.age` and `last-backup.status`; never a plain dump. Off-site copies are always age-encrypted on the server; the pull receives only encrypted files, so the copy is safe on any workstation.
- Not in the dump: the cluster roles and their passwords (recreate with `init-roles.sql`).
- `restore-check.sh` (weekly) restores the newest daily dump into a throwaway container and prints row
  counts of users, spaces, documents, tasks, events and revisions, after applying the same database
  ACL statements as the restore below and checking them (`organizer_app` has no TEMP, `organizer_api`
  may connect).
- Not in the dump either: the database-level ACL (`revoke all … from public`, `grant connect`);
  every restore below applies it right after creating the database.
- `check.sh` cannot see whether the laptop pulled (rrsync leaves no status on the server); the laptop
  notifies instead.

## age key

The private key never goes to the server or into the laptop's pull directory.

1. On the laptop: `age-keygen -o key.txt` (prints `Public key: age1…`).
2. Copy the whole content of `key.txt` (the `AGE-SECRET-KEY-1…` line) into the password manager, in
   two places (for example the password manager entry and its offline export or a second vault).
3. Delete the file: `shred -u key.txt`.
4. Put the public key `age1…` into `AGE_RECIPIENT` in `/srv/organizer/.env`.

To use the key (restore, decryption test) write it from the password manager into a temporary file
outside `~/backups/organizer` on the laptop (`umask 077; t=$(mktemp -d)`, then `"$t/key.txt"`) and
`shred -u` it afterwards.

## One-time setup

1. Leave `STORAGE_BOX_HOST` empty in `.env`; set `AGE_RECIPIENT` (see [age key](#age-key)).
2. On the server: `sudo apt install age rsync` (rsync ships `/usr/bin/rrsync`; check with
   `command -v rrsync` and `dpkg -S rrsync`). `backups/` is mode 0700, owned by the deploy user.
3. Laptop pull: follow [`deploy/laptop/README.md`](../../deploy/laptop/README.md); it adds this line to
   the deploy user's `~/.ssh/authorized_keys` (replacing an older line with `rrsync -ro
   /srv/organizer/backups`):
   ```
   command="/usr/bin/rrsync -ro /srv/organizer/backups/offsite",restrict ssh-ed25519 AAAA… organizer-backup-pull
   ```
4. Test: `./backup.sh && cat backups/last-backup.status && ls backups/offsite/daily && ./restore-check.sh`
   (status ends with `(encrypted, local only)`), then run the pull on the laptop once.

## Monthly decryption test (laptop)

Proves that the key in the password manager opens the laptop copies:

```sh
umask 077; t=$(mktemp -d)
# write the private key from the password manager into "$t/key.txt"
f=$(ls -1 ~/backups/organizer/daily/organizer-*.dump.age | tail -n 1)
age -d -i "$t/key.txt" -o "$t/test.dump" "$f"
pg_restore --list "$t/test.dump" | head      # needs the postgresql client; or:
# docker run --rm -i postgres:16 pg_restore --list < "$t/test.dump" | head
shred -u "$t/key.txt" "$t/test.dump"; rmdir "$t"
```

It must list the table of contents (`; Archive created at …`). Never leave the plain `.dump` on the
laptop.

## Full restore (the whole database)

Use the newest good dump: local `backups/daily/`; if the server is lost, the laptop copy (or a
Hetzner snapshot of the whole disk; or the Storage Box, if configured).

1. Laptop copy (encrypted; the private key never goes to the server): on the laptop, decrypt into a
   temporary directory outside `~/backups/organizer`, copy the plain dump to the server with a normal
   login (the pull key is read only), then delete the plain file and the key file:
   ```sh
   umask 077; t=$(mktemp -d)   # write the private key from the password manager into "$t/key.txt"
   age -d -i "$t/key.txt" -o "$t/<file>.dump" ~/backups/organizer/daily/<file>.dump.age
   scp "$t/<file>.dump" <deploy-user>@<server>:/srv/organizer/
   shred -u "$t/key.txt" "$t/<file>.dump"; rmdir "$t"
   ```
   Storage Box (if configured): `rsync -e 'ssh -p 23' <user>@<host>:organizer/daily/<file>.dump.age .`
   on the laptop and decrypt the same way.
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

## Optional: Storage Box off-site upload

Optional. When `STORAGE_BOX_HOST` is set in `.env`, `backup.sh` also mirrors `backups/offsite/`
(the encrypted dumps, without the status copy) with `rsync --delete` over SSH port 23 to the Storage
Box (`STORAGE_BOX_*`), so the box holds the same encrypted dumps; `AGE_RECIPIENT`,
`STORAGE_BOX_USER` and `STORAGE_BOX_PATH` are then required and the status line ends with
`(encrypted, uploaded)`.

1. **age key**: as in [age key](#age-key).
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
4. Set `STORAGE_BOX_HOST`, `STORAGE_BOX_USER`, `STORAGE_BOX_PATH`, `AGE_RECIPIENT` in `.env`.
5. Test: `./backup.sh && cat backups/last-backup.status` (ends with `(encrypted, uploaded)`).
