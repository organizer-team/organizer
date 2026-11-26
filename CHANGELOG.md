# Changelog

## 2026-11-26 · CLAUDE.md: test commands

Not committed yet.

**Changes**

- "Commands" now gives the database checks command (`sh docs/database/run.sh`, PostgreSQL 16, superuser, exit 0 means all pass) and `TBD` placeholders for the client and server install, test, build and end-to-end commands.
- "Where to look" lists `docs/database/decisions.md`. Definition of done and domain rules are unchanged.

**Verified**

- `sh docs/database/run.sh` in a local `postgres:16` container (psql is not installed on the host): exit 0, 70 checks reported `ok`, 0 errors, `ALL TESTS PASSED`, about 2 s.
- Strict review: content matches the design document and the repo; its wording comments are applied.

**Open**

- Client and server commands are still `TBD` until those parts exist.

## 2026-11-26 · Database decisions log

Not committed yet.

**Changes**

- Added `docs/database/decisions.md`: ADR-001 PostgreSQL instead of MongoDB; ADR-002 access per space only (owner, editor, viewer) enforced by Row Level Security; ADR-003 one shared `revisions` journal for all four entities, rollback adds a version; ADR-004 real-time co-editing for documents only (BlockNote + Yjs); ADR-005 tasks and events use `baseVersion` with a same-field conflict check. Ends with the design's open guesses.

**Verified**

- `sh docs/database/run.sh` in a local `postgres:16` container (psql is not installed on the host): exit 0, 70 checks reported `ok`, 0 errors, `ALL TESTS PASSED`, about 2 s.
- Strict review: content matches the design document and the repo; its wording comments are applied.

**Open**

- The task brief named "BlockNote or TipTap"; the design chose and tested BlockNote only. TipTap is listed as an open question.
- The guesses in the design (checkpoint interval, trash retention, moving records between spaces, guests, event recurrence and attendees, account deletion, `LISTEN/NOTIFY`) still need confirmation. The UUID v7 note is left out of the log because it is not a decision.

## 2026-11-26 · Database README

Not committed yet.

**Changes**

- Rewrote `docs/database/README.md`: how to run the checks, what `run.sh`, `schema.sql`, `tests.sql` and `editor-prototype/` cover, and what is not covered.
- Removed the claim that the design replaces MongoDB models in `server/src/models`; that folder no longer exists.

**Verified**

- `sh docs/database/run.sh` in a local `postgres:16` container (psql is not installed on the host): exit 0, 70 checks reported `ok`, 0 errors, `ALL TESTS PASSED`, about 2 s.
- Strict review: content matches the design document and the repo; its wording comments are applied.

**Open**

- `psql` is missing on the development host, so `run.sh` was run inside a container.

## 2026-11-26 · Team workflow for Claude Code

Not committed yet.

**Changes**

- Added the `/team` command (`.claude/commands/team.md`): the main session acts as manager, writes a spec, delegates to the `developer` subagent, runs the tests itself, then sends the diff to the `strict-reviewer` subagent.
- Added the `developer` and `strict-reviewer` agents (`.claude/agents/`), adapted to this project's domain rules.
- Added `.claude/settings.json`: a Stop hook that requires a `CHANGELOG.md` entry, and a deny list for `git stash` and `docker … prune`.
- Added `CLAUDE.md` (Definition of done, domain rules, commands) and this changelog.

**Verified**

- `bash -n .claude/hooks/require-changelog.sh` exits 0; the hook exits 2 on a tree with changes and no changelog change, and 0 otherwise.
- `.claude/settings.json` parses as JSON.

**Open**

- No application code yet, so the "Commands" section of `CLAUDE.md` lists only the database checks. Add test commands as each part is created.
