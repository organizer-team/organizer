# Runbook: organizer.zettelkast.com

Server facts: [`organizer-zettelkast.md`](organizer-zettelkast.md). Backups and restore:
[`backup-restore.md`](backup-restore.md). Keycloak client: [`keycloak-organizer-client.md`](keycloak-organizer-client.md).

Layout on the server (all in `/srv/organizer`, owned by the deploy user, who is in the `docker` group):

| Path                                                      | What                                                           |
| --------------------------------------------------------- | -------------------------------------------------------------- |
| `docker-compose.yml`                                      | `deploy/docker-compose.yml` (db, api, collab, web, migrate)    |
| `.env`                                                    | compose variables and script settings (`deploy/.env.example`)  |
| `api.env`, `collab.env`, `migrate.env`                    | container environments (`deploy/*.env.example`), mode 600      |
| `lib.sh`, `deploy.sh`, `backup.sh`, `restore-check.sh`, `check.sh`, `purge-trash.sh` | from `deploy/`                  |
| `init-roles.sql`                                          | database roles (first deploy only)                             |
| `backups/{daily,weekly,premigrate}`                       | plain dumps (mode 700), `backups/last-backup.status`; `backups/offsite/` the age-encrypted copies and a status copy (the laptop's rrsync root) |
| `deploy-history`                                          | one line per successful deploy: time and tag                   |
| `logs/cron.log`                                           | cron output                                                    |

Containers: `organizer-db` (postgres:16, volume `organizer_pgdata`, network `organizer_internal`
only, no published port), `organizer-api` (:3000), `organizer-collab` (:1234), `organizer-web`
(:8080, Caddy serving the static build); api, collab and web are also on `edge`, where the shared
Caddy reaches them by name. Images: `ghcr.io/zettelkast/organizer-{api,collab,web}:<tag>`, built by
the `Images` workflow (tags: full git SHA, `latest` for main, `v*`).

Disk is tight: never `docker system prune` / `docker image prune -a`. `deploy.sh` removes only
organizer's own older image tags by name (keeps the current and the previous deploy).

## First deploy

1. **DNS.** `dig +short organizer.zettelkast.com` answers the server's address (`<server-ip>`); the A record
   must not be proxied by a CDN (Caddy issues the certificate). CAA records allow letsencrypt.org and sectigo.com.
2. **Keycloak.** Go through every check in [`keycloak-organizer-client.md`](keycloak-organizer-client.md).
3. **GHCR access.** The packages are private by default: on the server, as the deploy user,
   `docker login ghcr.io -u <github user>` with a classic personal access token that has only
   `read:packages` (or make the three packages public in GitHub → zettelkast → Packages).
4. **Directories and files.** As the deploy user:
   ```sh
   sudo install -d -o <deploy user> -g <deploy user> -m 750 /srv/organizer
   cd /srv/organizer && install -d -m 700 backups && install -d logs
   # copy from the repository (scp or git archive): deploy/docker-compose.yml, deploy/*.sh,
   # deploy/init-roles.sql and the four examples
   cp .env.example .env; cp api.env.example api.env; cp collab.env.example collab.env
   cp migrate.env.example migrate.env; chmod 600 .env *.env
   ```
   Generate three database passwords and the postgres password (`openssl rand -base64 32 | tr -d '/+='`);
   put them in `.env` (`POSTGRES_PASSWORD`), `api.env` (organizer_api), `collab.env`
   (organizer_collab_login), `migrate.env` (organizer_owner). Set `ORGANIZER_TAG` in `.env` to the tag
   to deploy (the full SHA of the current main, see the Images workflow run). Fill `ALERT_EMAIL`; set
   `AGE_RECIPIENT` to the age public key (`age1…`, created on the laptop, see "age key" in
   [`backup-restore.md`](backup-restore.md)); leave the Storage Box settings empty (optional upload).
5. **Network.** `docker network inspect edge` must exist (the shared Caddy network).
6. **Database and roles** (order matters: the baseline creates the group roles):
   ```sh
   cd /srv/organizer
   docker compose pull
   docker compose up -d db
   until docker exec organizer-db pg_isready -U postgres -q; do sleep 1; done
   # 1. owner role and database
   docker exec -i organizer-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 \
     -v logins=false -v owner_password='<organizer_owner password>' < init-roles.sql
   # 2. first migrate: applies 0001_baseline (and later files) as organizer_owner
   docker compose --profile tools run --rm migrate
   # 3. login roles of the API and collab
   docker exec -i organizer-db psql -U postgres -d organizer -v ON_ERROR_STOP=1 \
     -v logins=true -v api_password='<organizer_api password>' \
     -v collab_password='<organizer_collab_login password>' < init-roles.sql
   ```
   (Leading space before the command keeps the passwords out of the shell history if `HISTCONTROL`
   has `ignorespace`.)
7. **Start.** `docker compose up -d api collab web`, then `docker compose ps`: all `healthy`.
   `docker exec organizer-api wget -qO- http://127.0.0.1:3000/api/health` shows the version (SHA).
8. **Caddy.** Install the site file: `caddy-site install` with `deploy/Caddyfile.organizer` (copy it to
   the server first). Caddy gets the certificate on the first request.
9. **Record the deploy.** `echo "$(date -u +%FT%TZ) <tag>" >> deploy-history` (later deploys do this).
10. **Cron** (deploy user's crontab, `crontab -e`): the lines of `deploy/crontab.example`. Rotate
    `logs/cron.log` with logrotate (weekly, rotate 4, compress).
11. **Mail for `check.sh`.** `check.sh` needs a working
    `mail` or `sendmail`: install `msmtp-mta` and `bsd-mailx`, configure `/etc/msmtprc` with an SMTP
    account, test with
    `echo test | mail -s test <ALERT_EMAIL>`. Without it alerts only reach `logs/cron.log`.
12. **Uptime check.** UptimeRobot (free): two HTTP(s) monitors, interval 5 minutes, alert contact
    your email: `https://organizer.zettelkast.com/api/health/ready` and
    `https://organizer.zettelkast.com/collab/health/ready` (both answer 200; a GET also returns `{"status":"ok",…}`).
    The monitors use the default method, HEAD (the free plan cannot change it); both services answer
    HEAD with the same status as GET (503 when not ready) and no body. Check:
    `curl -sI https://organizer.zettelkast.com/api/health/ready` and `…/collab/health/ready` → 200.
    Free alternative that uses GET: a Keyword monitor on the same URLs, keyword `"status":"ok"`,
    alert when the keyword does not exist.
13. **Smoke test** (two browsers, for example Firefox and a Chrome private window):
    1. `https://organizer.zettelkast.com` → Continue with Google → signed in; Settings shows the version.
    2. Create a task in the Inbox; it appears in the other browser without reloading (SSE live).
    3. Create a document, open it in both browsers, type in one: the text appears in the other.
    4. Devtools → Network: `/api/stream` stays open (EventSource-like fetch), `wss://…/collab` is 101.
    5. Devtools → Console: no CSP violations. Response headers of `/` have the CSP, HSTS,
       `X-Content-Type-Options`, `Referrer-Policy`; `/assets/*.js` has `max-age=31536000, immutable`,
       `/` has `no-cache`.
    6. Reload a deep link (for example `/settings`): the app loads (SPA fallback).
14. **Backups.** `sudo apt install age rsync` (age encrypts the dumps for the laptop). Run
    `./backup.sh` once by hand, then `./restore-check.sh`; both exit 0.
    `backups/last-backup.status` ends with `(encrypted, local only)` without a Storage Box, and
    `backups/offsite/daily/` holds the `.dump.age` copy. `(local only, not encrypted)` means
    `AGE_RECIPIENT` is empty: `check.sh` then warns every day.
15. **Laptop pull** (off-site copy, encrypted only): on the server `command -v rrsync`
    (`/usr/bin/rrsync`, package `rsync`); set up the key, the restricted `authorized_keys` line
    ```
    command="/usr/bin/rrsync -ro /srv/organizer/backups/offsite",restrict ssh-ed25519 AAAA… organizer-backup-pull
    ```
    and the user timer on the laptop as in [`deploy/laptop/README.md`](../../deploy/laptop/README.md);
    the first manual pull prints `organizer-backup-pull: ok`. Off-site copies are always age-encrypted
    on the server; the pull receives only encrypted files, so the copy is safe on any workstation.
    After the first successful encrypted pull delete any plain dumps pulled by the previous version with `find ~/backups/organizer -type f -name '*.dump' -delete`
    (the pull script warns while any remain). Hetzner snapshots of the whole disk stay the "server
    lost" layer.

### Before inviting other people

- `/privacy` and `/terms` are drafts (placeholder text, marked "Draft"). Real texts are required
  before the site is opened to other users.
- Backup and restore check have run at least once (step 14) and the laptop has pulled the dumps
  (step 15).

## Regular deploy

- Every push to `main` builds and pushes images tagged with the full SHA (and `latest`).
- Deploy: GitHub → Actions → **Deploy** → Run workflow → tag = the full SHA (or push a `v*` tag, which
  builds and deploys it). The workflow runs `/srv/organizer/deploy.sh <tag>`:
  pull → pre-migration dump (`backups/premigrate/`, aborts on failure) → `migrate` → `up -d` → waits
  until api, collab and web are healthy (180 s) → writes the tag to `.env` and `deploy-history` →
  removes organizer's older image tags (keeps the current and previous).
- By hand on the server: `/srv/organizer/deploy.sh <tag>`.
- Changed `deploy/` files (compose, scripts, Caddy snippet) are not copied by the workflow: copy them to
  `/srv/organizer` by hand in the same change (and `caddy-site install` again for the snippet).

## Rollback

1. Find the previous tag: `tail -n 3 /srv/organizer/deploy-history`.
2. **No migration ran** in the failed deploy (the migrate step printed nothing applied, or the new
   release has no new `db/migrations` file): `/srv/organizer/deploy.sh <previous tag>`. Done.
3. **A migration ran**: migrations are additive, so the previous release usually still works on the new
   schema; try `/srv/organizer/deploy.sh --no-migrate <previous tag>` first (no dump, no migrate;
   the newer schema stays). If the old code does not work with the new schema, restore the
   pre-migration dump (data written since the deploy is lost):
   ```sh
   cd /srv/organizer
   docker compose stop api collab
   ls -1t backups/premigrate/          # newest: organizer-<time>-<previous tag>.dump
   docker exec organizer-db psql -U postgres -v ON_ERROR_STOP=1 \
     -c 'drop database organizer with (force)' -c 'create database organizer owner organizer_owner'
   # The database-level ACL is not in the dump (pg_restore without -C does not set it):
   docker exec organizer-db psql -U postgres -d organizer -v ON_ERROR_STOP=1 \
     -c 'revoke all on database organizer from public' \
     -c 'grant connect on database organizer to organizer_api, organizer_collab_login'
   docker exec -i organizer-db pg_restore -U postgres -d organizer --exit-on-error \
     < backups/premigrate/<file>.dump
   ./deploy.sh --no-migrate <previous tag>
   ```
   `deploy.sh --no-migrate` starts the old images, waits for health and records the tag in `.env` and
   `deploy-history`. The roles are cluster-wide and unchanged.

   **Not additive:** migration `0007_item_links_item_id` drops `item_links.document_id`, `task_id` and
   `event_id` (replaced by `item_id`). A release from before it cannot run on the migrated schema, so
   rolling back across this migration is only by restoring the pre-migration dump above, never by
   `deploy.sh --no-migrate <previous tag>` alone.

   **Not additive:** migration `0008_homes` moves every task to the home `tasks` and every event to
   `calendar` (out of Resources and its folders), deletes folder links to tasks and events and adds
   home CHECKs that an older release's writes break. After it only the pre-migration dump restores the
   previous release; `deploy.sh --no-migrate <previous tag>` alone is not a rollback.
4. The previous images are still on the server (the last 2 are kept); an older tag is pulled again.
   A rollback reuses the old built image; the database image `postgres:16` is pulled by tag on the server.
5. `deploy.sh` holds a lock (`/srv/organizer/.deploy.lock`, `flock`): a second deploy while one runs
   stops at once.

## Organization rename

The images are `ghcr.io/<owner>/organizer-<app>`. The workflows derive `<owner>` from the lowercased
`github.repository_owner`; the server reads it from `IMAGE_OWNER` in `/srv/organizer/.env` (default
`zettelkast`). GHCR does not redirect a renamed owner, so after a GitHub organization rename:

1. Run the `Images` workflow (a push to main) so the images exist under the new owner.
2. Copy the new `deploy/deploy.sh` and `deploy/docker-compose.yml` to `/srv/organizer`.
3. Set `IMAGE_OWNER=<new owner>` (lowercase) in `/srv/organizer/.env`.
4. Check GHCR access as the deploy user: `docker login ghcr.io -u <github user>` with a token that
   has `read:packages` for the new owner, then
   `docker manifest inspect ghcr.io/<new owner>/organizer-api:<tag>` (must not fail).
5. Deploy (the `Deploy` workflow, or `/srv/organizer/deploy.sh <tag>`). Old images under the previous
   owner are not removed by `deploy.sh`: remove them by name (`docker image rm`), never `prune`.

## Rotating secrets

- **Database passwords** (one at a time; the old one works until changed):
  `docker exec -it organizer-db psql -U postgres -c "\password organizer_api"` (or
  `organizer_collab_login`, `organizer_owner`), update `api.env` / `collab.env` / `migrate.env`,
  then `docker compose up -d --force-recreate api` (or `collab`; migrate reads it on the next run).
- **postgres password**: `\password postgres` and `POSTGRES_PASSWORD` in `.env` (the image only reads it
  on the first start; scripts use the local socket).
- **Deploy SSH key**: new key pair, public key into the deploy user's `~/.ssh/authorized_keys`, private
  key into the GitHub secret `DEPLOY_SSH_KEY`, run a deploy, remove the old public key.
- **GHCR token**: new `read:packages` token, `docker login ghcr.io` again on the server, revoke the old.
- **age key**: new key pair on the laptop (`age-keygen`, see `backup-restore.md`), `AGE_RECIPIENT` in
  `.env`; old encrypted dumps (server, laptop, Storage Box) stay readable only with the old private key
  (keep it until they rotated out: 60 days on the laptop).

## Disk housekeeping

- `df -h /` (alert from `check.sh` above 85%); `docker system df` to see usage (read only).
- Organizer's images: `docker image ls 'ghcr.io/zettelkast/*'`; remove a tag by name with
  `docker image rm ghcr.io/zettelkast/organizer-api:<tag>`. Never `prune`.
- Container logs are capped (json-file, 10 MB × 5 per container).
- Backups: 7 daily, 4 weekly, 3 pre-migration dumps locally; `du -sh backups/*`.
- Postgres: `docker exec organizer-db psql -U postgres -d organizer -c "select pg_size_pretty(pg_database_size('organizer'))"`.

## Scheduled jobs (crontab.example)

| Time (server) | Script             | What                                                          |
| ------------- | ------------------ | ------------------------------------------------------------- |
| 03:15 daily   | `backup.sh`        | dump, weekly copy on Sundays, age-encrypted copies in `offsite/`, status (upload only with a Storage Box) |
| 03:45 daily   | `purge-trash.sh`   | `purge_trash('30 days')` (after the backup), status file      |
| 04:30 Sunday  | `restore-check.sh` | restore the newest dump into a throwaway container, counts    |
| 07:00 daily   | `check.sh`         | alert if backup or purge failed / is old, or disk > 85%; warning if `AGE_RECIPIENT` is empty |

## GitHub settings

- Environment `production` (Settings → Environments), optionally with a required reviewer.
- Secrets of that environment: `DEPLOY_HOST` (`<server-ip>`), `DEPLOY_USER` (the deploy user),
  `DEPLOY_SSH_KEY` (private key, ed25519, no passphrase, only for this), `DEPLOY_KNOWN_HOSTS`
  (`ssh-keyscan -t ed25519 <server-ip>`, checked against the server's own key fingerprint).
- Images use the built-in `GITHUB_TOKEN` (no secret to create).

