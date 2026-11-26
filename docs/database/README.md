# Database design (PostgreSQL)

A from-scratch design for the notes and tasks app: four entities (area, document, task, event),
a shared revision log, and spaces with roles. It replaces the MongoDB models in `server/src/models`
once the server is migrated; nothing in the running app uses it yet.

| File | What it is |
| --- | --- |
| `schema.sql` | Tables, indexes, version triggers, Row Level Security policies, and functions for checkpoints, restore, invites and cleanup (PostgreSQL 16). |
| `tests.sql` | 70 behavioural checks run as ordinary users, a guest and the superuser. |
| `run.sh` | Recreates a scratch database and runs `schema.sql` then `tests.sql`. Run as a PostgreSQL superuser: `sh run.sh`. |
| `editor-prototype/` | BlockNote + Yjs + Hocuspocus prototype that confirms toggle blocks and real-time co-editing. See its README. |

Key decisions: access is granted per space (a top-level area) and enforced by the database; every change
to every entity is a full snapshot in `revisions`; document text is co-edited through Yjs and versioned by
checkpoints; rollback adds a new version and never rewrites history.
