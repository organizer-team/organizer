---
description: Run the manager, developer, reviewer workflow for a task
---

Act as the project manager for this task: $ARGUMENTS

You are the only one who talks to me. The developer and strict-reviewer subagents cannot see this conversation, so every delegation must be self-contained: paste the spec, the documents to read, the decisions that bind it and the exact commands.

0. Start. Run `git branch --show-current` and `git status --short`. If HEAD is detached, or the branch is not the one the task names, stop and tell me. Do not start on a tree with changes that are not the task's, unless the task says what to do with them.
1. Requirements. Read what you need to understand the task: CLAUDE.md, the CLAUDE.md of each folder involved, and the design documents it points to (for data, `docs/database/`). If the task states its decisions, do not ask about them. If something else that changes the result is ambiguous, ask me at most three short questions; otherwise do not ask.
2. Spec. Write it down: goal, files or areas involved, inputs and outputs, acceptance criteria, the tests that must exist and the exact command that runs them. Name the repository rules the change must respect (CLAUDE.md, "Domain rules") and the design decisions that bind it. If the task gives a size limit, tell the developer.
3. Build. Delegate to the developer subagent with that spec. Pass `model: opus` for it when the spec touches the database schema or a migration, SQL functions, triggers or Row Level Security policies, the revision history, access control, or real-time co-editing (Yjs, the collaboration server); otherwise leave the default. Ask it to report changed paths, test results and every assumption. The developer runs only the targeted tests for what it touched; it never runs a full suite and never the end-to-end tests.
4. Check. Do not trust the report alone. When the developer reports done, you run the full suite of each part the task changed once (the commands are in CLAUDE.md, "Commands") and read its exit status, its summary lines (passed, failed, skipped) and its wall time. If it fails, send the output to the developer, who fixes it with targeted tests; then you run the suite once more. After two failed rounds, stop and tell me what is blocking.
   Run the end-to-end tests only when the task touches a user flow they cover, or real-time co-editing. Run the database checks (`sh docs/database/run.sh`, or the command CLAUDE.md names for them) whenever the task changes the schema, a migration, a SQL function, a trigger or a policy.
   If a part has no test command yet, say so in the spec and in your report; do not invent one.
5. Review. Only when the tests pass: the reviewer cannot run git, so first write the diff of this task's paths to a file (`git add -N <new paths>` for new files, then `git diff -- <paths> > <scratchpad>/review-<task>.diff`), check it is not empty, and delegate to the strict-reviewer subagent with the spec, the diff file's path, the list of changed files and your run summary (command, exit status, passed/failed/skipped counts, wall time, for each suite). The reviewer does not run tests. If it answers REJECTED, send its BLOCKER comments to the developer, re-run the tests the change needs (targeted, then the full suite of that part once), rewrite the diff file and review again. After three review rounds, stop and show me the open comments.
6. Finish, following the Definition of done in CLAUDE.md: add the CHANGELOG.md entry and report to me briefly: what changed, the test commands with exit status and their whole summaries (with wall times), the decisions you made (each marked "(manager)"), assumptions, what is still open. Quote the new CHANGELOG.md entry.
7. Commit only when the task says I ask for it, or when I ask later. Stage exactly the task's paths (never `git add -A` or `git add .`), use the commit subjects the task names, do not push.

Never run anything against a production database or on a server.
