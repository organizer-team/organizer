# Changelog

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
