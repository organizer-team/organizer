-- 0005 (2026-12-28): capture first, classify later (ADR-034, capture-classify.md PR 2). Only new enum
-- values and one new enum type, nothing uses them yet: PostgreSQL cannot use an enum value in the
-- transaction that added it, so they come in their own migration before their first use.
-- item_home: the Tasks and Calendar homes; entity_type: the Inbox as a classify target; entity_kind:
-- the kind column of the future entities table.
alter type item_home add value 'tasks';
alter type item_home add value 'calendar';
alter type entity_type add value 'inbox';
create type entity_kind as enum ('inbox', 'document', 'task', 'event', 'project', 'area', 'folder');
