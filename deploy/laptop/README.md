# Laptop pull of the organizer backups

A workstation or laptop (here: "the laptop") keeps the off-site copy of the database dumps: a user systemd timer runs
`organizer-backup-pull.sh` once a day (and after wake-up if a run was missed, `Persistent=true`).
It pulls `daily/`, `weekly/`, `premigrate/` and `last-backup.status` from
`/srv/organizer/backups` on the server into `~/backups/organizer/` with `rsync -a` over SSH, never
`offsite/`. Nothing is mirror-deleted: dumps the server rotated away stay on the laptop until they
are 60 days old, and the newest 7 daily, 4 weekly and 3 premigrate dumps are kept whatever their
age. A failed pull is retried (3 attempts, 60 s apart: after wake-up the network may not be up yet).
A desktop notification (`notify-send`) appears when the pull fails or the newest
daily dump on the laptop is older than 36 hours (also visible in the journal; the unit then fails).

The server key can only read that directory: its `authorized_keys` line runs
`rrsync -ro /srv/organizer/backups` whatever command the client asks for.

Settings (environment): `ORGANIZER_PULL_REMOTE` (required, no default; `<deploy-user>@<server-ip>:`, the rrsync root; set
it as in install steps 3 and 4), and optionally `ORGANIZER_PULL_DEST` (`~/backups/organizer`), `ORGANIZER_PULL_KEY`
(`~/.ssh/organizer_backup_pull`, a path with spaces works, not one with a single quote),
`KEEP_DAYS` (60), `MAX_AGE_HOURS` (36), `ORGANIZER_PULL_RETRIES` (3), `ORGANIZER_PULL_RETRY_SEC` (60).
The server address and the deploy user are kept with the deployment's private records (the same values
as the GitHub environment `production` secrets `DEPLOY_HOST` and `DEPLOY_USER`).

**The laptop needs full-disk encryption** (LUKS, FileVault, BitLocker): the dumps are not encrypted
and hold every user's data.

**Never add the pull key to `ssh-agent`** (no `ssh-add`, no `AddKeysToAgent` for it): the script
uses it only with `-i … -o IdentitiesOnly=yes`. If the agent offered it to a normal
`ssh <deploy-user>@…` login, the server would match this key and run the forced `rrsync` command instead of
a shell.

## Install

On the laptop, from a checkout of the repository:

1. Key (no passphrase: the timer runs unattended; the key can only read the backups):
   ```sh
   ssh-keygen -t ed25519 -f ~/.ssh/organizer_backup_pull -N "" -C organizer-backup-pull
   cat ~/.ssh/organizer_backup_pull.pub
   ```
2. On the server, as the deploy user, check that `rrsync` exists (Ubuntu: package `rsync` ships
   `/usr/bin/rrsync`):
   ```sh
   command -v rrsync      # /usr/bin/rrsync
   dpkg -S rrsync         # rsync: /usr/bin/rrsync
   ```
   (if missing: `sudo apt install rsync`). Append one line to the deploy user's `~/.ssh/authorized_keys`, with the
   public key from step 1:
   ```
   command="/usr/bin/rrsync -ro /srv/organizer/backups",restrict ssh-ed25519 AAAA… organizer-backup-pull
   ```
   The backups directory stays mode 0700, owned by the deploy user.
3. First run by hand (accepts the server's host key once; answer `yes` after checking the
   fingerprint):
   ```sh
   export ORGANIZER_PULL_REMOTE=<deploy-user>@<server-ip>:
   ssh -i ~/.ssh/organizer_backup_pull <deploy-user>@<server-ip> true   # rrsync refuses: expected
   install -D -m 755 deploy/laptop/organizer-backup-pull.sh ~/.local/bin/organizer-backup-pull.sh
   ~/.local/bin/organizer-backup-pull.sh && ls -l ~/backups/organizer/daily
   ```
   It prints `organizer-backup-pull: ok`.
4. Timer:
   ```sh
   mkdir -p ~/.config/systemd/user
   cp deploy/laptop/organizer-backup-pull.service deploy/laptop/organizer-backup-pull.timer \
     ~/.config/systemd/user/
   systemctl --user edit organizer-backup-pull.service
   ```
   In the editor add the remote as a drop-in:
   ```ini
   [Service]
   Environment=ORGANIZER_PULL_REMOTE=<deploy-user>@<server-ip>:
   ```
   Then:
   ```sh
   systemctl --user daemon-reload
   systemctl --user enable --now organizer-backup-pull.timer
   systemctl --user list-timers organizer-backup-pull.timer
   ```
5. Logs: `journalctl --user -u organizer-backup-pull.service`. Run now:
   `systemctl --user start organizer-backup-pull.service`.

If notifications do not appear from the timer, the user manager lacks the desktop session's
`DBUS_SESSION_BUS_ADDRESS`; most desktops import it, otherwise run
`systemctl --user import-environment DBUS_SESSION_BUS_ADDRESS DISPLAY` from the session.

## Restore from the laptop copy

Copy the chosen dump back to the server and follow "Full restore" in
`docs/deploy/backup-restore.md` (the dumps are plain `pg_dump -Fc`, not encrypted):

```sh
scp ~/backups/organizer/daily/organizer-<time>.dump <deploy-user>@<server-ip>:/srv/organizer/
```

Use your normal (unrestricted) key for this `scp`, not the pull key: the pull key is read only and
its forced `rrsync` command refuses the upload.
