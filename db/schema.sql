-- Organizer: PostgreSQL 16 schema.
-- Four entities (areas, documents, tasks, events), a shared revision log,
-- spaces with roles, and Row Level Security.
-- Verified by tests.sql on PostgreSQL 16.

create extension if not exists citext;

-- ---------------------------------------------------------------- types

create type entity_type as enum ('area', 'document', 'task', 'event');
create type revision_op as enum ('create', 'update', 'delete', 'restore');
create type revision_source as enum ('user', 'checkpoint', 'manual', 'system');
-- order matters: viewer < editor < owner, comparison works with >=
create type space_role as enum ('viewer', 'editor', 'owner');
create type task_status as enum ('todo', 'in_progress', 'done', 'cancelled');

-- ---------------------------------------------------------------- roles

do $$
begin
  if not exists (select from pg_roles where rolname = 'organizer_app') then
    create role organizer_app nologin;
  end if;
  if not exists (select from pg_roles where rolname = 'organizer_auth') then
    create role organizer_auth nologin;
  end if;
  -- The co-editing server (apps/collab, ADR-018): no table privileges, only EXECUTE on the
  -- collab_* functions below (security definer).
  if not exists (select from pg_roles where rolname = 'organizer_collab') then
    create role organizer_collab nologin;
  end if;
end $$;

-- ---------------------------------------------------------------- users

-- Identity comes from Keycloak (realm "myapps"); the app stores no passwords.
-- email and display_name are refreshed from the token claims. email is owned by Keycloak and is not
-- unique here (two Keycloak accounts may share one); the identity key is keycloak_sub.
create table users (
  id           uuid primary key default gen_random_uuid(),
  keycloak_sub text not null unique,       -- the token's `sub` claim
  email        citext not null,
  email_verified boolean not null default false,  -- the token's email_verified claim; missing = false
  display_name text not null check (char_length(display_name) between 1 and 80),
  avatar_url   text,
  settings     jsonb not null default '{}',
  created_at   timestamptz not null default now()
);
create index users_email_idx on users (email);  -- looking users up by email; not unique

-- ---------------------------------------------------------------- current-user helpers

-- The server runs this at the start of every transaction: select set_config('app.user_id', '<uuid>', true);
create function app_user_id() returns uuid
language sql stable as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;

-- ---------------------------------------------------------------- order keys

-- position is a fractional-index order key (npm fractional-indexing, base-62 digits, compared with
-- collate "C"): a head letter giving the integer part's length (a-z: 2..27, A-Z: 27..2), the integer
-- digits, then an optional fraction that does not end in '0'; the smallest integer (A + 26 zeros) is
-- reserved. The API validates the same format (400 invalid_position).
create function is_valid_position(p text) returns boolean
language plpgsql immutable set search_path = pg_catalog as $$
declare
  c int;
  n int;
begin
  if p is null or p !~ '^[0-9A-Za-z]{2,128}$' then return false; end if;
  c := ascii(p);
  if c between 97 and 122 then n := c - 97 + 2;      -- a..z
  elsif c between 65 and 90 then n := 90 - c + 2;    -- A..Z
  else return false;
  end if;
  if length(p) < n then return false; end if;
  if length(p) > n and right(p, 1) = '0' then return false; end if;
  return p <> 'A' || repeat('0', 26);
end $$;

-- ---------------------------------------------------------------- areas

create table areas (
  id          uuid primary key default gen_random_uuid(),
  space_id    uuid not null,
  parent_id   uuid,
  is_personal boolean not null default false,
  title       text not null check (char_length(title) between 1 and 200),
  description text,
  color       text check (color ~ '^#[0-9a-fA-F]{6}$'),
  icon        text,
  labels      text[] not null default '{}',
  links       jsonb not null default '[]',
  position    text not null default 'a0' collate "C" check (is_valid_position(position)),
  archived_at timestamptz,
  version     int not null default 1,
  created_by  uuid references users (id) on delete set null,
  updated_by  uuid references users (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz,
  deleted_by  uuid references users (id) on delete set null,  -- set by trigger t2_trash
  unique (space_id, id),
  -- a space is an area without a parent; its space_id = id
  check ((parent_id is null and space_id = id) or (parent_id is not null and space_id <> id)),
  check (not is_personal or parent_id is null),
  foreign key (space_id, parent_id) references areas (space_id, id) on delete cascade
    deferrable initially deferred
);
-- for a space, space_id points to the row itself
alter table areas add foreign key (space_id) references areas (id) on delete cascade
  deferrable initially deferred;

create index areas_tree_idx on areas (space_id, parent_id, position) where deleted_at is null;

-- ---------------------------------------------------------------- space members

create table space_members (
  space_id   uuid not null references areas (id) on delete cascade,
  user_id    uuid not null references users (id) on delete cascade,
  role       space_role not null,
  invited_by uuid references users (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (space_id, user_id)
);
create index space_members_user_idx on space_members (user_id);

create table space_invites (
  id          uuid primary key default gen_random_uuid(),
  space_id    uuid not null references areas (id) on delete cascade,
  email       citext not null,              -- only this (verified) email can accept
  role        space_role not null check (role <> 'owner'),
  token_hash  bytea not null unique check (octet_length(token_hash) = 32),  -- sha256 of the token, computed by the API
  expires_at  timestamptz not null,
  accepted_at timestamptz,
  created_by  uuid references users (id) on delete set null,
  created_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------- documents

create table documents (
  id                      uuid primary key default gen_random_uuid(),
  space_id                uuid not null references areas (id) on delete cascade,
  area_id                 uuid not null,
  parent_document_id      uuid,
  title                   text not null check (char_length(title) <= 200),
  labels                  text[] not null default '{}',
  links                   jsonb not null default '[]',
  position                text not null default 'a0' collate "C" check (is_valid_position(position)),
  is_pinned               boolean not null default false,
  content                 jsonb not null default '[]',   -- editor block tree (for reads and search)
  ydoc                    bytea,                         -- Yjs update, source of truth during co-editing
  plain_text              text not null default '',
  has_unversioned_changes boolean not null default false,  -- content stored since the last checkpoint
  content_updated_at      timestamptz,                   -- last content store (collab_store_document)
  search                  tsvector generated always as (
                            to_tsvector('russian', coalesce(title, '') || ' ' || plain_text)
                          ) stored,
  version                 int not null default 1,
  created_by              uuid references users (id) on delete set null,
  updated_by              uuid references users (id) on delete set null,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  deleted_at              timestamptz,
  deleted_by              uuid references users (id) on delete set null,  -- set by trigger t2_trash
  unique (space_id, id),
  foreign key (space_id, area_id) references areas (space_id, id) on delete cascade,
  foreign key (space_id, parent_document_id) references documents (space_id, id) on delete cascade
);
comment on column documents.ydoc is
  'Yjs update (Y.encodeStateAsUpdate) of the document; the BlockNote XML fragment is named "blocknote".';
create index documents_area_idx   on documents (space_id, area_id, position) where deleted_at is null;
create index documents_search_idx on documents using gin (search);
create index documents_links_idx  on documents using gin (links jsonb_path_ops);
create index documents_labels_idx on documents using gin (labels);

-- ---------------------------------------------------------------- tasks

create table tasks (
  id              uuid primary key default gen_random_uuid(),
  space_id        uuid not null references areas (id) on delete cascade,
  area_id         uuid not null,
  parent_task_id  uuid,
  title           text not null check (char_length(title) between 1 and 200),
  description     jsonb not null default '[]',           -- blocks, no real-time co-editing
  status          task_status not null default 'todo',
  priority        smallint not null default 0 check (priority between 0 and 3),
  assignee_id     uuid,
  due_at          timestamptz,
  completed_at    timestamptz,
  labels          text[] not null default '{}',
  links           jsonb not null default '[]',
  position        text not null default 'a0' collate "C" check (is_valid_position(position)),
  version         int not null default 1,
  created_by      uuid references users (id) on delete set null,
  updated_by      uuid references users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz,
  deleted_by      uuid references users (id) on delete set null,  -- set by trigger t2_trash
  unique (space_id, id),
  check ((status = 'done') = (completed_at is not null)),
  foreign key (space_id, area_id) references areas (space_id, id) on delete cascade,
  foreign key (space_id, parent_task_id) references tasks (space_id, id) on delete cascade,
  -- the assignee must be a member of the space; the field is nulled when the member leaves
  foreign key (space_id, assignee_id) references space_members (space_id, user_id)
    on delete set null (assignee_id)
);
create index tasks_area_idx     on tasks (space_id, area_id, status, position) where deleted_at is null;
create index tasks_assignee_idx on tasks (assignee_id, status, due_at) where deleted_at is null;
create index tasks_parent_idx   on tasks (parent_task_id, position) where parent_task_id is not null;
create index tasks_links_idx    on tasks using gin (links jsonb_path_ops);
create index tasks_labels_idx   on tasks using gin (labels);

-- ---------------------------------------------------------------- events

create table events (
  id           uuid primary key default gen_random_uuid(),
  space_id     uuid not null references areas (id) on delete cascade,
  area_id      uuid not null,
  title        text not null check (char_length(title) between 1 and 200),
  description  jsonb not null default '[]',
  start_at     timestamptz not null,
  end_at       timestamptz not null,
  all_day      boolean not null default false,
  timezone     text not null default 'UTC',
  location     text,
  recurrence   text,                                     -- RRULE
  reminders    int[] not null default '{}',              -- minutes before start
  attendee_ids uuid[] not null default '{}',
  labels       text[] not null default '{}',
  links        jsonb not null default '[]',
  position     text not null default 'a0' collate "C" check (is_valid_position(position)),
  version      int not null default 1,
  created_by   uuid references users (id) on delete set null,
  updated_by   uuid references users (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  deleted_at   timestamptz,
  deleted_by   uuid references users (id) on delete set null,  -- set by trigger t2_trash
  unique (space_id, id),
  check (end_at >= start_at),
  foreign key (space_id, area_id) references areas (space_id, id) on delete cascade
);
create index events_range_idx  on events (space_id, start_at) where deleted_at is null;
create index events_links_idx  on events using gin (links jsonb_path_ops);
create index events_labels_idx on events using gin (labels);

-- ---------------------------------------------------------------- revision log

create table revisions (
  id             bigint generated always as identity primary key,
  space_id       uuid not null references areas (id) on delete cascade,
  entity_type    entity_type not null,
  entity_id      uuid not null,
  version        int not null,
  op             revision_op not null,
  -- all entity fields after the change, without search, ydoc and has_unversioned_changes; for documents
  -- also without content, plain_text and content_updated_at (the text is in `content`)
  snapshot       jsonb not null,
  -- documents only: the block tree of a content checkpoint or content restore; NULL for every other
  -- revision ("content unchanged in this revision", see document_content_at). Never a Yjs copy.
  content        jsonb,
  changed_fields text[] not null default '{}',
  author_ids     uuid[] not null default '{}',
  -- who made the change: the API user for API changes; for documents the users whose edits went into
  -- a content checkpoint (collab), empty for an automatic checkpoint without edits
  contributor_ids uuid[] not null default '{}',
  -- the initiating user: the API user for API changes, the requester of a manual checkpoint or a
  -- content restore; NULL for an automatic checkpoint
  created_by     uuid references users (id) on delete set null,
  source         revision_source not null default 'user',
  restored_from  int,                      -- set when a rollback re-applied this version number
  created_at     timestamptz not null default now(),
  unique (entity_id, version)
);
create index revisions_feed_idx on revisions (space_id, created_at desc);

-- ================================================================ access helpers

create function space_role_of(p_space uuid) returns space_role
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select role from space_members where space_id = p_space and user_id = app_user_id()
$$;

create function has_role(p_space uuid, p_min space_role) returns boolean
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select coalesce(space_role_of(p_space) >= p_min, false)
$$;

create function shares_space_with(p_user uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select exists (
    select 1
    from space_members a join space_members b using (space_id)
    where a.user_id = app_user_id() and b.user_id = p_user
  )
$$;

-- ================================================================ versioning triggers

-- Keys counted as metadata: changing any of them creates a new version. deleted_by is excluded: it
-- changes only together with deleted_at (trigger t2_trash), which is counted, so a delete or restore
-- still creates its revision and changed_fields lists only deleted_at. created_by is excluded too: it is
-- immutable (guard_immutable) and only cleared by the FK action when the user is deleted, which must not
-- create a version.
create function meta_changed_fields(p_old jsonb, p_new jsonb) returns text[]
language sql immutable as $$
  with
    o as (select p_old - array['version','updated_at','updated_by','search','ydoc','content',
                               'plain_text','has_unversioned_changes','content_updated_at',
                               'deleted_by','created_by'] as j),
    n as (select p_new - array['version','updated_at','updated_by','search','ydoc','content',
                               'plain_text','has_unversioned_changes','content_updated_at',
                               'deleted_by','created_by'] as j)
  select coalesce(array_agg(key order by key), '{}')
  from n, jsonb_each(n.j)
  where value is distinct from (select j from o) -> key
$$;

create function content_changed(p_old jsonb, p_new jsonb) returns boolean
language sql immutable as $$
  select (p_old -> 'content') is distinct from (p_new -> 'content')
      or (p_old -> 'ydoc') is distinct from (p_new -> 'ydoc')
      or (p_old -> 'plain_text') is distinct from (p_new -> 'plain_text')
$$;

-- The checkpoint marker is honoured only for the owner of the tables, i.e. inside the security definer
-- collab_create_checkpoint: any role can set the setting app.checkpoint, but organizer_app (or any other
-- caller) setting it has no effect (ADR-018).
create function is_checkpoint() returns boolean
language sql stable set search_path = pg_catalog, public, pg_temp as $$
  select coalesce(current_setting('app.checkpoint', true), '') = 'on'
     and current_user = (select pg_catalog.pg_get_userbyid(relowner) from pg_catalog.pg_class
                          where oid = 'public.documents'::regclass)
$$;

-- Common rules for all four tables: immutable fields.
create function guard_immutable() returns trigger
language plpgsql as $$
begin
  if new.id <> old.id then raise exception 'id is immutable'; end if;
  if new.space_id <> old.space_id then
    raise exception 'space_id is immutable: move between spaces is not supported'
      using errcode = '23514', constraint = 'cross_space';
  end if;
  new.created_at := old.created_at;
  -- NULL passes: the FK action on delete set null (account deletion) must be able to clear it
  new.created_by := case when new.created_by is null then null else old.created_by end;
  return new;
end $$;

-- Document: content-only edits (ydoc, content, plain_text) do not create a version,
-- they only mark the document as having unversioned changes. The flag belongs to the content only
-- (ADR-018): a content edit sets it, a checkpoint (collab_create_checkpoint) clears it, and any other
-- update (metadata through the API, restore_revision) keeps it as it was, whatever it supplies.
create function document_content_guard() returns trigger
language plpgsql as $$
begin
  if is_checkpoint() then
    new.has_unversioned_changes := false;
  elsif content_changed(to_jsonb(old), to_jsonb(new)) then
    new.has_unversioned_changes := true;
  else
    new.has_unversioned_changes := old.has_unversioned_changes;
  end if;
  return new;
end $$;

-- Trash: deleted_by is the user who moved the row to the trash (app.user_id), set when deleted_at
-- becomes non-null and cleared when it becomes null again; a client cannot set it.
create function trash_set_deleted_by() returns trigger
language plpgsql as $$
begin
  if new.deleted_at is null then
    new.deleted_by := null;
  elsif tg_op = 'INSERT' or old.deleted_at is null then
    new.deleted_by := app_user_id();
  else
    -- NULL passes so the FK action on delete set null (account deletion) can clear it
    new.deleted_by := case when new.deleted_by is null then null else old.deleted_by end;
  end if;
  return new;
end $$;

create function bump_version() returns trigger
language plpgsql as $$
declare
  v_old jsonb;
  v_new jsonb;
  v_bump boolean;
begin
  if tg_op = 'INSERT' then
    new.version := 1;
    new.created_at := now();
    new.updated_at := now();
    -- L4: under the API (app.user_id set) the creator is always the current user, whatever the
    -- insert supplied; without it (sign-up trigger, superuser) the supplied created_by is kept.
    if app_user_id() is not null then
      new.created_by := app_user_id();
    end if;
    new.updated_by := new.created_by;
    return new;
  end if;

  v_old := to_jsonb(old);
  v_new := to_jsonb(new);
  v_bump := cardinality(meta_changed_fields(v_old, v_new)) > 0
         or (is_checkpoint()
             and (content_changed(v_old, v_new)
                  or coalesce((v_old ->> 'has_unversioned_changes')::boolean, false)));

  if v_bump then
    new.version := old.version + 1;
    new.updated_at := now();
    new.updated_by := coalesce(app_user_id(), old.updated_by);
  else
    -- a content-only edit is tracked by content_updated_at (set by collab_store_document)
    new.version := old.version;
    new.updated_at := old.updated_at;
    -- NULL passes so the FK action on delete set null (account deletion) can clear it
    new.updated_by := case when new.updated_by is null then null else old.updated_by end;
  end if;
  return new;
end $$;

create function write_revision() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_type entity_type := tg_argv[0]::entity_type;
  v_old jsonb;
  v_new jsonb := to_jsonb(new);
  v_op revision_op;
  v_changed text[] := '{}';
  v_authors uuid[];
  v_source revision_source;
  v_restored int;
  v_created_by uuid;
  v_contributors uuid[];
  -- A genuine checkpoint: this function is security definer, so is_checkpoint() alone would be true
  -- for any caller that sets app.checkpoint. Only document_content_guard (invoker's rights, where
  -- is_checkpoint() cannot be forged) clears the flag in a checkpoint, so that transition proves it.
  v_cp boolean := false;
begin
  if v_type = 'document' and tg_op = 'UPDATE' then
    v_cp := is_checkpoint() and coalesce((to_jsonb(old) ->> 'has_unversioned_changes')::boolean, false)
            and not coalesce((v_new ->> 'has_unversioned_changes')::boolean, true);
  end if;
  if tg_op = 'UPDATE' then
    if new.version = old.version then return null; end if;
    v_old := to_jsonb(old);
    v_changed := meta_changed_fields(v_old, v_new);
    if v_cp
       and (content_changed(v_old, v_new)
            or coalesce((v_old ->> 'has_unversioned_changes')::boolean, false)) then
      v_changed := array_append(v_changed, 'content');
    end if;
  end if;

  v_op := case
    when tg_op = 'INSERT' then 'create'
    when nullif(current_setting('app.revision_op', true), '') is not null
      then current_setting('app.revision_op')::revision_op
    when old.deleted_at is null and new.deleted_at is not null then 'delete'
    when old.deleted_at is not null and new.deleted_at is null then 'restore'
    else 'update'
  end;

  v_restored := nullif(current_setting('app.restored_from', true), '')::int;

  -- app.author_ids and app.revision_source are honoured only for a checkpoint (v_cp cannot be
  -- forged by a caller), so no other role can forge the authors or the source of a revision.
  if v_cp then
    v_authors := coalesce(
      (select array_agg(trim(a)::uuid)
       from unnest(string_to_array(nullif(current_setting('app.author_ids', true), ''), ',')) a),
      '{}');
    v_source := coalesce(nullif(current_setting('app.revision_source', true), '')::revision_source,
                         'checkpoint');
  else
    v_authors := array[new.updated_by];
    v_source := 'user';
  end if;
  v_authors := array_remove(v_authors, null);

  -- Attribution (ADR-018): a checkpoint takes the initiating user (NULL when automatic) and the
  -- contributors from collab_create_checkpoint; any other change is the current user's (the API's
  -- app.user_id; without it, as for the sign-up trigger, the row's updated_by).
  if v_cp then
    v_created_by := nullif(current_setting('app.revision_created_by', true), '')::uuid;
    v_contributors := v_authors;
  else
    v_created_by := coalesce(app_user_id(), new.updated_by);
    v_contributors := array_remove(array[v_created_by], null);
  end if;

  insert into revisions (space_id, entity_type, entity_id, version, op, snapshot, content,
                         changed_fields, author_ids, contributor_ids, created_by, source, restored_from)
  values (new.space_id, v_type, new.id, new.version, v_op,
          v_new - 'search' - 'ydoc' - 'has_unversioned_changes'
                - 'content' - 'plain_text' - 'content_updated_at',
          case when v_type = 'document' and v_cp then v_new -> 'content' end,
          v_changed, v_authors, v_contributors, v_created_by, v_source, v_restored);
  return null;
end $$;

-- Attach to the four tables. Triggers fire in alphabetical order of their names.
create trigger t1_guard before update on areas     for each row execute function guard_immutable();
create trigger t1_guard before update on documents for each row execute function guard_immutable();
create trigger t1_guard before update on tasks     for each row execute function guard_immutable();
create trigger t1_guard before update on events    for each row execute function guard_immutable();

create trigger t2_content before update on documents for each row execute function document_content_guard();

create trigger t2_trash before insert or update on areas     for each row execute function trash_set_deleted_by();
create trigger t2_trash before insert or update on documents for each row execute function trash_set_deleted_by();
create trigger t2_trash before insert or update on tasks     for each row execute function trash_set_deleted_by();
create trigger t2_trash before insert or update on events    for each row execute function trash_set_deleted_by();

create trigger t3_bump before insert or update on areas     for each row execute function bump_version();
create trigger t3_bump before insert or update on documents for each row execute function bump_version();
create trigger t3_bump before insert or update on tasks     for each row execute function bump_version();
create trigger t3_bump before insert or update on events    for each row execute function bump_version();

create trigger t9_revision after insert or update on areas
  for each row execute function write_revision('area');
create trigger t9_revision after insert or update on documents
  for each row execute function write_revision('document');
create trigger t9_revision after insert or update on tasks
  for each row execute function write_revision('task');
create trigger t9_revision after insert or update on events
  for each row execute function write_revision('event');

-- Live updates: one notification per changed row on channel organizer_changes.
-- The API LISTENs and forwards it over Server-Sent Events; the client refetches.
-- The payload carries no row data (NOTIFY payloads are limited to 8000 bytes), only exactly
-- {"type": "<kind>.<op>", "id", "spaceId", "version"}:
--   kind: area, document, task, event; 'space' for an area without a parent; member, invite (below).
--   op: created (INSERT), deleted (deleted_at null -> set, or a hard DELETE such as purge_trash),
--       restored (deleted_at set -> null), updated (any other metadata change).
-- An UPDATE notifies only when a metadata field changed (meta_changed_fields) or a new version was
-- created (a document checkpoint or content restore: document.updated with the new version), so
-- document content stores (ydoc, content) stay silent here; collab_store_document sends its own
-- {"type": "document.content", "id", "spaceId", "contentUpdatedAt"} on the same channel (ADR-018).
-- notify_change sends through organizer_send_notify, called schema-qualified, and both functions
-- run with a fixed search_path; tests.sql replaces organizer_send_notify to record each call.
create function organizer_send_notify(p_channel text, p_payload text) returns void
language sql set search_path = pg_catalog, public, pg_temp as $$
  select pg_catalog.pg_notify(p_channel, p_payload)
$$;

create function notify_change() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_row jsonb;
  v_kind text := tg_argv[0];
  v_op text;
begin
  if tg_op = 'DELETE' then
    v_row := to_jsonb(old);
    v_op := 'deleted';
  else
    v_row := to_jsonb(new);
    if tg_op = 'INSERT' then
      v_op := 'created';
    elsif cardinality(public.meta_changed_fields(to_jsonb(old), v_row)) = 0
          and (v_row -> 'version') is not distinct from (to_jsonb(old) -> 'version') then
      return null;
    elsif old.deleted_at is null and new.deleted_at is not null then
      v_op := 'deleted';
    elsif old.deleted_at is not null and new.deleted_at is null then
      v_op := 'restored';
    else
      v_op := 'updated';
    end if;
  end if;
  if v_kind = 'area' and v_row ->> 'parent_id' is null then
    v_kind := 'space';
  end if;
  perform public.organizer_send_notify('organizer_changes', json_build_object(
    'type',    v_kind || '.' || v_op,
    'id',      v_row -> 'id',
    'spaceId', v_row -> 'space_id',
    'version', v_row -> 'version')::text);
  return null;
end $$;

-- Members and invites: id is the member's user_id or the invite id; they have no version (null).
create function notify_member_change() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_row jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
begin
  perform public.organizer_send_notify('organizer_changes', json_build_object(
    'type',    tg_argv[0] || '.' || case tg_op when 'INSERT' then 'created'
                                           when 'UPDATE' then 'updated' else 'deleted' end,
    'id',      v_row -> tg_argv[1],
    'spaceId', v_row -> 'space_id',
    'version', null)::text);
  return null;
end $$;

create trigger t9_notify after insert or update or delete on space_members
  for each row execute function notify_member_change('member', 'user_id');
create trigger t9_notify after insert or update or delete on space_invites
  for each row execute function notify_member_change('invite', 'id');

create trigger t9_notify after insert or update or delete on areas
  for each row execute function notify_change('area');
create trigger t9_notify after insert or update or delete on documents
  for each row execute function notify_change('document');
create trigger t9_notify after insert or update or delete on tasks
  for each row execute function notify_change('task');
create trigger t9_notify after insert or update or delete on events
  for each row execute function notify_change('event');

-- ================================================================ area triggers

-- space_id: equals id for a space, taken from the parent for a nested area.
create function area_set_space() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if new.parent_id is null then
    new.space_id := new.id;
    if coalesce(new.created_by, app_user_id()) is null then
      raise exception 'space needs an owner (created_by)';
    end if;
  else
    select space_id into new.space_id from areas where id = new.parent_id;
    if new.space_id is null then
      raise exception 'parent area not found or not visible' using errcode = '23503';
    end if;
  end if;
  return new;
end $$;
create trigger t0_space before insert on areas for each row execute function area_set_space();

-- The creator of a space becomes its owner.
create function area_add_owner() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  insert into space_members (space_id, user_id, role)
  values (new.id, new.created_by, 'owner');
  return null;
end $$;
create trigger t8_owner after insert on areas
  for each row when (new.parent_id is null) execute function area_add_owner();

-- A personal space cannot be moved, archived, trashed or erased. Only the owner of the areas table
-- may delete it: that is delete_user_spaces (security definer) on account deletion, so
-- delete_user_spaces must be owned by the owner of areas (tests.sql checks it). Not security
-- definer on purpose, so current_user is the real caller and no setting can forge the permission.
-- pg_temp comes last in search_path and the catalog is qualified, so a temp table cannot shadow it.
create function area_protect_personal() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    if old.is_personal
       and current_user <> (select pg_catalog.pg_get_userbyid(relowner) from pg_catalog.pg_class
                           where oid = 'public.areas'::regclass) then
      raise exception 'personal space cannot be deleted' using errcode = '23514', constraint = 'personal_space';
    end if;
    return old;
  end if;
  if new.is_personal <> old.is_personal then
    raise exception 'is_personal is immutable' using errcode = '23514';
  end if;
  if old.is_personal and (new.deleted_at is not null or new.archived_at is not null) then
    raise exception 'personal space cannot be archived or deleted' using errcode = '23514', constraint = 'personal_space';
  end if;
  if new.parent_id is distinct from old.parent_id then
    -- move inside a space: the parent must be in the same space (checked by the FK)
    if old.parent_id is null or new.parent_id is null then
      raise exception 'a space cannot become a nested area and vice versa' using errcode = '23514';
    end if;
    -- checked here, not only by the deferred FK, so the error comes at once and carries a name
    if not exists (select 1 from public.areas where id = new.parent_id and space_id = old.space_id) then
      raise exception 'parent area is in another space' using errcode = '23514', constraint = 'cross_space';
    end if;
  end if;
  return new;
end $$;
create trigger t1_personal before update or delete on areas
  for each row execute function area_protect_personal();

-- Cycle protection for trees (parent_id, parent_task_id, parent_document_id).
create function forbid_cycles() returns trigger
language plpgsql as $$
declare
  v_col text := tg_argv[0];
  v_parent uuid := (to_jsonb(new) ->> v_col)::uuid;
  v_loop boolean;
begin
  if v_parent is null then return new; end if;
  execute format(
    'with recursive up as (
       select id, %1$I as parent from %2$I.%3$I where id = $1
       union all
       select t.id, t.%1$I from %2$I.%3$I t join up on t.id = up.parent
     )
     select exists (select 1 from up where id = $2)', v_col, tg_table_schema, tg_table_name)
  into v_loop using v_parent, new.id;
  if v_loop then
    raise exception 'cycle in % tree', tg_table_name using errcode = '23514', constraint = 'cycle';
  end if;
  return new;
end $$;
create trigger t4_cycles before update on areas
  for each row when (new.parent_id is distinct from old.parent_id)
  execute function forbid_cycles('parent_id');
create trigger t4_cycles before update on tasks
  for each row when (new.parent_task_id is distinct from old.parent_task_id)
  execute function forbid_cycles('parent_task_id');
create trigger t4_cycles before update on documents
  for each row when (new.parent_document_id is distinct from old.parent_document_id)
  execute function forbid_cycles('parent_document_id');

-- ================================================================ member triggers

-- A space must always keep at least one owner.
create function check_space_has_owner() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  -- Serialize owner checks per space: two transactions removing or demoting each other's owner rows
  -- would otherwise each still see the other owner and both commit. The lock is taken in this
  -- statement, so the count below (a new snapshot) sees what the other transaction committed.
  perform 1 from areas where id = old.space_id for no key update;
  if exists (select 1 from areas where id = old.space_id)
     and not exists (select 1 from space_members where space_id = old.space_id and role = 'owner') then
    raise exception 'last_owner' using errcode = '23514', constraint = 'last_owner',
      detail = 'space must keep at least one owner';
  end if;
  return null;
end $$;
create constraint trigger t_owner_left after delete or update on space_members
  deferrable initially deferred for each row execute function check_space_has_owner();

-- A personal space has exactly one member: its creator, as owner (the row added by t8_owner).
-- That row cannot be changed, and is removed only with the space itself (cascade, e.g. on account deletion).
create function member_protect_personal() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_space areas;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    select * into v_space from areas where id = old.space_id;
    if v_space.is_personal then
      if tg_op = 'DELETE' then
        if old.user_id = v_space.created_by then
          raise exception 'personal space owner cannot be removed' using errcode = '23514', constraint = 'personal_space';
        end if;
        return old;
      end if;
      if (new.space_id, new.user_id, new.role) is distinct from (old.space_id, old.user_id, old.role) then
        raise exception 'personal space membership cannot be changed' using errcode = '23514', constraint = 'personal_space';
      end if;
    end if;
    if tg_op = 'DELETE' then return old; end if;
  end if;
  select * into v_space from areas where id = new.space_id;
  if v_space.is_personal and (new.user_id is distinct from v_space.created_by or new.role <> 'owner') then
    raise exception 'personal space cannot have other members' using errcode = '23514', constraint = 'personal_space';
  end if;
  return new;
end $$;
create trigger t1_personal before insert or update or delete on space_members
  for each row execute function member_protect_personal();

-- A personal space cannot be shared, so it has no invites (covers create_invite and direct inserts).
create function invite_protect_personal() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if exists (select 1 from areas where id = new.space_id and is_personal) then
    raise exception 'personal space cannot have invites' using errcode = '23514', constraint = 'personal_space';
  end if;
  return new;
end $$;
create trigger t1_personal before insert or update of space_id on space_invites
  for each row execute function invite_protect_personal();

-- Account deletion: every space the user solely owns is deleted with all its content and revisions.
-- Spaces that have another owner stay; the membership is removed by the cascade.
create function delete_user_spaces() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  delete from areas
   where parent_id is null
     and id in (select m.space_id from space_members m
                 where m.user_id = old.id and m.role = 'owner'
                   and not exists (select 1 from space_members o
                                    where o.space_id = m.space_id and o.role = 'owner' and o.user_id <> old.id));
  return old;
end $$;
create trigger t1_spaces before delete on users
  for each row execute function delete_user_spaces();

-- Personal space on sign-up.
create function user_create_personal_space() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  insert into areas (title, is_personal, created_by) values ('Personal', true, new.id);
  return null;
end $$;
create trigger t9_personal after insert on users
  for each row execute function user_create_personal_space();

-- ================================================================ application functions

-- Invite by link. The API generates the token (32 random bytes, base64url) and passes only its sha256
-- (of the token's UTF-8 bytes); the token never reaches the database. Expiry is fixed at 7 days, single use.
-- Errors carry a constraint name the API maps without parsing text (see CLAUDE.md, Auth).
create function create_invite(p_space uuid, p_role space_role, p_email citext, p_token_hash bytea)
returns table (id uuid, expires_at timestamptz)
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if not has_role(p_space, 'owner') then
    raise exception 'only owner can invite' using errcode = '42501';
  end if;
  if p_token_hash is null or octet_length(p_token_hash) <> 32 then
    raise exception 'token hash must be 32 bytes (sha256)' using errcode = '22023';
  end if;
  return query
    with ins as (
      insert into space_invites as i (space_id, email, role, token_hash, expires_at, created_by)
      values (p_space, p_email, p_role, p_token_hash, now() + interval '7 days', app_user_id())
      returning i.id, i.expires_at)
    select ins.id, ins.expires_at from ins;
end $$;

-- Pending invites of a space (no token hash). Raises 42501 for anyone but an owner, so a member
-- without the right gets an error instead of an empty list.
create function list_invites(p_space uuid)
returns table (id uuid, email citext, role space_role, expires_at timestamptz, created_at timestamptz)
language plpgsql stable set search_path = pg_catalog, public, pg_temp as $$
begin
  if not has_role(p_space, 'owner') then
    raise exception 'only owner can list invites' using errcode = '42501';
  end if;
  return query
    select i.id, i.email, i.role, i.expires_at, i.created_at from space_invites i
     where i.space_id = p_space and i.accepted_at is null and i.expires_at > now()
     order by i.created_at, i.id;
end $$;

-- Revoke = delete the invite row. Raises 42501 for anyone but an owner; returns false if no such
-- invite in the space.
create function revoke_invite(p_space uuid, p_invite uuid) returns boolean
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare n int;
begin
  if not has_role(p_space, 'owner') then
    raise exception 'only owner can revoke invites' using errcode = '42501';
  end if;
  delete from space_invites where id = p_invite and space_id = p_space;
  get diagnostics n = row_count;
  return n > 0;
end $$;

-- Unknown, used, revoked or another email's invite: invite_invalid (the email check comes before the
-- expiry check, so a wrong user learns nothing). Already a member: already_member, the invite stays unused.
create function accept_invite(p_token_hash bytea) returns uuid
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_inv space_invites;
  v_me users;
begin
  select * into v_me from users where id = app_user_id();
  if v_me.id is null then
    raise exception 'no current user' using errcode = '42501';
  end if;
  if not v_me.email_verified then
    raise exception 'email_not_verified' using errcode = '42501', constraint = 'email_not_verified',
      hint = 'verify your email in Keycloak before accepting an invite';
  end if;
  select * into v_inv from space_invites where token_hash = p_token_hash for update;
  if v_inv.id is null or v_inv.accepted_at is not null or v_inv.email <> v_me.email then
    raise exception 'invite_invalid' using errcode = '22023', constraint = 'invite_invalid';
  end if;
  if v_inv.expires_at <= now() then
    raise exception 'invite_expired' using errcode = '22023', constraint = 'invite_expired';
  end if;
  if exists (select 1 from areas where id = v_inv.space_id and deleted_at is not null) then
    raise exception 'invite_invalid' using errcode = '22023', constraint = 'invite_invalid',
      detail = 'the space is in the trash';
  end if;
  if exists (select 1 from space_members where space_id = v_inv.space_id and user_id = v_me.id) then
    raise exception 'already_member' using errcode = '23505', constraint = 'already_member';
  end if;
  begin
    insert into space_members (space_id, user_id, role, invited_by)
    values (v_inv.space_id, v_me.id, v_inv.role, v_inv.created_by);
  exception when unique_violation then  -- a concurrent accept of another invite to the same space
    raise exception 'already_member' using errcode = '23505', constraint = 'already_member';
  end;
  update space_invites set accepted_at = now() where id = v_inv.id;
  return v_inv.space_id;
end $$;

-- Which fields changed after version p_base: the server uses this for conflict checks
-- (same field changed by two people -> 409, different fields -> the edit applies).
create function changed_fields_since(p_entity uuid, p_base int) returns text[]
language sql stable set search_path = pg_catalog, public, pg_temp as $$
  select coalesce(array_agg(distinct f), '{}')
  from revisions r, unnest(r.changed_fields) f
  where r.entity_id = p_entity and r.version > p_base
$$;

-- Restore (H2, M1): the restorable fields of version p_version's snapshot become a NEW version
-- (op = restore, restored_from = p_version); history is never rewritten. Editor or owner only (42501
-- otherwise; a space is never restored here: P0002, like an unknown version). The trash state
-- (deleted_at) is never touched (trash and untrash are separate, E1), and this is not a checkpoint.
-- Restored fields:
--   areas:     title, description, color, icon, labels, links, position, archived_at, parent_id;
--   documents: title, area_id, position only (never content, ydoc, plain_text or
--              has_unversioned_changes: the text is co-edited, versioned through
--              collab_create_checkpoint and restored through the co-editing server, ADR-018);
--   tasks:     title, description, status, priority, assignee_id (kept only while the assignee is still
--              a member, else null), due_at, completed_at, labels, links, position, area_id;
--   events:    title, description, start_at, end_at, all_day, timezone, location, recurrence,
--              reminders, attendee_ids, labels, links, position, area_id.
-- The usual rules apply through the triggers and constraints (cycle, cross_space, position CHECK); that
-- the target parent is live (parent_trashed) is checked by the API before calling, as for a move. If the
-- snapshot equals the current state no version is created and the current version is returned.
create function restore_revision(p_type entity_type, p_entity uuid, p_version int) returns int
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_rev revisions;
  v_new int;
  n int;
begin
  select * into v_rev from revisions
   where entity_type = p_type and entity_id = p_entity and version = p_version;
  if v_rev.id is null or (p_type = 'area' and v_rev.snapshot ->> 'parent_id' is null) then
    raise exception 'revision not found' using errcode = 'P0002';
  end if;
  if not has_role(v_rev.space_id, 'editor') then
    raise exception 'only owner or editor can restore a version' using errcode = '42501';
  end if;

  perform set_config('app.revision_op', 'restore', true);
  perform set_config('app.restored_from', p_version::text, true);

  if p_type = 'area' then
    update areas a set title = r.title, description = r.description, color = r.color, icon = r.icon,
           labels = r.labels, links = r.links, position = r.position,
           archived_at = r.archived_at, parent_id = r.parent_id
      from jsonb_populate_record(null::areas, v_rev.snapshot) r
     where a.id = p_entity and a.parent_id is not null;
  elsif p_type = 'document' then
    update documents d set title = r.title, area_id = r.area_id, position = r.position
      from jsonb_populate_record(null::documents, v_rev.snapshot) r
     where d.id = p_entity;
  elsif p_type = 'task' then
    update tasks t set title = r.title, description = r.description, status = r.status,
           priority = r.priority,
           assignee_id = case when exists (select 1 from space_members m
                                            where m.space_id = t.space_id and m.user_id = r.assignee_id)
                              then r.assignee_id end,
           due_at = r.due_at, completed_at = r.completed_at, labels = r.labels, links = r.links,
           position = r.position, area_id = r.area_id
      from jsonb_populate_record(null::tasks, v_rev.snapshot) r
     where t.id = p_entity;
  else
    update events e set title = r.title, description = r.description, start_at = r.start_at,
           end_at = r.end_at, all_day = r.all_day, timezone = r.timezone, location = r.location,
           recurrence = r.recurrence, reminders = r.reminders, attendee_ids = r.attendee_ids,
           labels = r.labels, links = r.links, position = r.position, area_id = r.area_id
      from jsonb_populate_record(null::events, v_rev.snapshot) r
     where e.id = p_entity;
  end if;
  get diagnostics n = row_count;

  perform set_config('app.revision_op', '', true);
  perform set_config('app.restored_from', '', true);

  if n = 0 then
    raise exception 'object not found' using errcode = 'P0002';
  end if;

  execute format('select version from %I where id = $1',
                 case p_type when 'area' then 'areas' when 'document' then 'documents'
                             when 'task' then 'tasks' else 'events' end)
    into v_new using p_entity;
  return v_new;
end $$;

-- ---------------------------------------------------------------- co-editing server (ADR-018)

-- The content of document p_doc at version p_version: the content of the latest revision at or below
-- that version that has content (metadata revisions store NULL: "content unchanged"); '[]' if there is
-- none. Not security definer: RLS applies to the caller.
create function document_content_at(p_doc uuid, p_version int) returns jsonb
language sql stable set search_path = pg_catalog, public, pg_temp as $$
  select coalesce(
    (select r.content from public.revisions r
      where r.entity_type = 'document' and r.entity_id = p_doc and r.version <= p_version
        and r.content is not null
      order by r.version desc limit 1),
    '[]'::jsonb)
$$;

-- The functions below are the only database access of organizer_collab (apps/collab). Security
-- definer with a pinned search_path; they validate their input and never act for a user through
-- app.user_id. EXECUTE is revoked from PUBLIC and granted to organizer_collab only (grants below).

-- users.id of the token's sub, or NULL for an unknown user (collab never creates users: the API does).
create function collab_resolve_user(p_sub text) returns uuid
language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if p_sub is null or p_sub = '' then
    raise exception 'sub is required' using errcode = '22023';
  end if;
  return (select id from users where keycloak_sub = p_sub);
end $$;

-- The user's role in the document's space, or NULL: no such document, not a member, the document is in
-- the trash, or its area chain (up to the space) is in the trash.
create function collab_check_access(p_user uuid, p_doc uuid) returns space_role
language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if p_user is null or p_doc is null then return null; end if;
  return (select m.role
            from documents d
            join space_members m on m.space_id = d.space_id and m.user_id = p_user
           where d.id = p_doc and d.deleted_at is null and area_is_live(d.area_id));
end $$;

-- The stored Yjs state (NULL: never stored, an empty document). P0002 for a missing or trashed document.
create function collab_load_document(p_doc uuid) returns bytea
language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_doc documents;
begin
  select * into v_doc from documents where id = p_doc and deleted_at is null;
  if v_doc.id is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  return v_doc.ydoc;
end $$;

-- Autosave: writes ydoc, content, plain_text (search text; the generated `search` column and its GIN
-- index follow), has_unversioned_changes = true and content_updated_at only (no
-- revision, no new version: the triggers treat it as a content-only edit), then notifies
-- {"type":"document.content","id","spaceId","contentUpdatedAt"} on organizer_changes. P0002 for a
-- missing or trashed document. Returns content_updated_at.
create function collab_store_document(p_doc uuid, p_ydoc bytea, p_content jsonb, p_plain_text text)
returns timestamptz
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_space uuid;
  v_at timestamptz;
begin
  -- a store is never a checkpoint, whatever the session set
  perform set_config('app.checkpoint', '', true);
  if p_ydoc is null or p_content is null or jsonb_typeof(p_content) <> 'array' or p_plain_text is null then
    raise exception 'ydoc, a content array and plain_text are required' using errcode = '22023';
  end if;
  update documents
     set ydoc = p_ydoc, content = p_content, plain_text = p_plain_text, has_unversioned_changes = true,
         content_updated_at = clock_timestamp()
   where id = p_doc and deleted_at is null
  returning space_id, content_updated_at into v_space, v_at;
  if v_space is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  perform public.organizer_send_notify('organizer_changes', json_build_object(
    'type',             'document.content',
    'id',               p_doc,
    'spaceId',          v_space,
    'contentUpdatedAt', to_char(v_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))::text);
  return v_at;
end $$;

-- Checkpoint: if the document has content stored since the last checkpoint (has_unversioned_changes),
-- creates a revision with the current content (source checkpoint when p_created_by is NULL, manual
-- otherwise; op restore and restored_from when p_restored_from_version is given), increments version
-- and clears the flag; returns the new version. Without unversioned changes nothing is written and the
-- current version is returned (no empty revisions), except for a restore (p_restored_from_version
-- given), which raises 55000. P0002 for a missing or trashed document or an unknown
-- p_restored_from_version; 22023 unless p_created_by (if given) and every contributor is a member of
-- the document's space.
create function collab_create_checkpoint(p_doc uuid, p_created_by uuid, p_contributor_ids uuid[],
                                         p_restored_from_version int default null)
returns int
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_doc documents;
  v_contributors uuid[];
begin
  select * into v_doc from documents where id = p_doc and deleted_at is null for update;
  if v_doc.id is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  if p_restored_from_version is not null and not exists (
       select 1 from revisions where entity_type = 'document' and entity_id = p_doc
                                 and version = p_restored_from_version) then
    raise exception 'revision not found' using errcode = 'P0002';
  end if;
  if p_created_by is not null and not exists (
       select 1 from space_members where space_id = v_doc.space_id and user_id = p_created_by) then
    raise exception 'created_by is not a member of the document''s space' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(p_contributor_ids) c
              where c is null or not exists (select 1 from space_members
                                             where space_id = v_doc.space_id and user_id = c)) then
    raise exception 'every contributor must be a member of the document''s space' using errcode = '22023';
  end if;
  if not v_doc.has_unversioned_changes then
    if p_restored_from_version is not null then
      -- a restore must write its revision: its content was stored just before
      raise exception 'nothing to checkpoint for a restore' using errcode = '55000';
    end if;
    return v_doc.version;
  end if;
  v_contributors := coalesce((select array_agg(distinct c order by c)
                                from unnest(p_contributor_ids) c where c is not null), '{}');

  perform set_config('app.checkpoint', 'on', true);
  perform set_config('app.author_ids', array_to_string(v_contributors, ','), true);
  perform set_config('app.revision_created_by', coalesce(p_created_by::text, ''), true);
  perform set_config('app.revision_source',
                     case when p_created_by is null then 'checkpoint' else 'manual' end, true);
  perform set_config('app.restored_from', coalesce(p_restored_from_version::text, ''), true);
  perform set_config('app.revision_op',
                     case when p_restored_from_version is null then '' else 'restore' end, true);
  update documents set updated_at = updated_at where id = p_doc;
  perform set_config('app.checkpoint', '', true);
  perform set_config('app.author_ids', '', true);
  perform set_config('app.revision_created_by', '', true);
  perform set_config('app.revision_source', '', true);
  perform set_config('app.restored_from', '', true);
  perform set_config('app.revision_op', '', true);
  return (select version from documents where id = p_doc);
end $$;

-- Content restore: the content of document p_doc as of version p_version (document_content_at: the
-- latest revision content at or before that version; a metadata-only version gives the content valid
-- then). P0002 if the document is missing or trashed, p_version is below 1 or above the current
-- version, or no revision at or before p_version has content (the content was never checkpointed).
create function collab_load_content_at(p_doc uuid, p_version int) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_current int;
begin
  select d.version into v_current from documents d where d.id = p_doc and d.deleted_at is null;
  if v_current is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  if p_version is null or p_version < 1 or p_version > v_current then
    raise exception 'version not found' using errcode = 'P0002';
  end if;
  if not exists (select 1 from revisions r
                  where r.entity_type = 'document' and r.entity_id = p_doc
                    and r.version <= p_version and r.content is not null) then
    raise exception 'no content at or before this version' using errcode = 'P0002';
  end if;
  return document_content_at(p_doc, p_version);
end $$;

-- ---------------------------------------------------------------- trash

-- An area is live when it and every ancestor up to its space have deleted_at null. Trashing an area or
-- a space marks only that row; its sub-areas and their documents, tasks and events are hidden with it
-- because their area is no longer live, and come back when it is restored. Returns false for an area
-- that does not exist or is not visible (not security definer: RLS applies).
create function area_is_live(p_area uuid) returns boolean
language sql stable set search_path = pg_catalog, public, pg_temp as $$
  with recursive up as (
    select a.id, a.parent_id, a.deleted_at, 1 as depth from public.areas a where a.id = p_area
    union all
    select a.id, a.parent_id, a.deleted_at, up.depth + 1
      from public.areas a join up on a.id = up.parent_id
     where up.depth < 1000
  )
  select exists (select 1 from up) and not exists (select 1 from up where deleted_at is not null)
$$;

-- The trash of a space: every area, document, task and event of it with deleted_at set (also those
-- under a trashed area). Owner and editor only: raises 42501 for a viewer or a non-member.
create function list_trash(p_space uuid)
returns table (entity_type entity_type, id uuid, title text, deleted_at timestamptz, deleted_by uuid)
language plpgsql stable set search_path = pg_catalog, public, pg_temp as $$
begin
  if not has_role(p_space, 'editor') then
    raise exception 'only owner or editor can list the trash' using errcode = '42501';
  end if;
  return query
    select 'area'::entity_type, a.id, a.title, a.deleted_at, a.deleted_by from areas a
     where a.space_id = p_space and a.parent_id is not null and a.deleted_at is not null
    union all
    select 'document'::entity_type, d.id, d.title, d.deleted_at, d.deleted_by from documents d
     where d.space_id = p_space and d.deleted_at is not null
    union all
    select 'task'::entity_type, t.id, t.title, t.deleted_at, t.deleted_by from tasks t
     where t.space_id = p_space and t.deleted_at is not null
    union all
    select 'event'::entity_type, e.id, e.title, e.deleted_at, e.deleted_by from events e
     where e.space_id = p_space and e.deleted_at is not null;
end $$;

-- Maintenance (daily cron, run as the database owner).

-- Empty the trash: rows trashed more than p_older_than ago are deleted permanently together with their
-- versions. Deleting a trashed area or space cascades to everything under it (also live rows: they
-- were hidden with it). Personal spaces are never deleted here (they cannot be trashed anyway).
create function purge_trash(p_older_than interval default interval '30 days') returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  delete from events    where deleted_at < now() - p_older_than;
  delete from tasks     where deleted_at < now() - p_older_than;
  delete from documents where deleted_at < now() - p_older_than;
  delete from areas     where deleted_at < now() - p_older_than and not is_personal;
  delete from revisions r where
       (r.entity_type = 'event'    and not exists (select 1 from events    e where e.id = r.entity_id))
    or (r.entity_type = 'task'     and not exists (select 1 from tasks     t where t.id = r.entity_id))
    or (r.entity_type = 'document' and not exists (select 1 from documents d where d.id = r.entity_id))
    or (r.entity_type = 'area'     and not exists (select 1 from areas     a where a.id = r.entity_id));
end $$;

-- ================================================================ Row Level Security

alter table users         enable row level security;
alter table areas         enable row level security;
alter table space_members enable row level security;
alter table space_invites enable row level security;
alter table documents     enable row level security;
alter table tasks         enable row level security;
alter table events        enable row level security;
alter table revisions     enable row level security;

-- users: yourself and people you share a space with. The sub lookup and the first-sign-in insert run as organizer_auth.
create policy users_select on users for select to organizer_app
  using (id = app_user_id() or shares_space_with(id));
create policy users_update on users for update to organizer_app
  using (id = app_user_id()) with check (id = app_user_id());
create policy users_auth on users for all to organizer_auth using (true) with check (true);

-- areas
-- The second branch lets INSERT ... RETURNING see a space created in the current transaction:
-- the owner membership is added by an AFTER trigger and is not yet visible to the statement.
create policy areas_select on areas for select to organizer_app
  using (has_role(space_id, 'viewer')
         or (parent_id is null and created_by = app_user_id() and created_at = now()));
create policy areas_insert on areas for insert to organizer_app
  with check (not is_personal  -- personal spaces are created only by the sign-up trigger
              and ((parent_id is null and created_by = app_user_id())
                   or (parent_id is not null and has_role(space_id, 'editor'))));
-- Renaming or otherwise changing a space (top-level area) needs owner; nested areas need editor.
create policy areas_update on areas for update to organizer_app
  using (has_role(space_id, case when parent_id is null then 'owner' else 'editor' end::space_role))
  with check (has_role(space_id, case when parent_id is null then 'owner' else 'editor' end::space_role));
create policy areas_delete on areas for delete to organizer_app
  using (has_role(space_id, 'owner'));

-- space_members: visible to all members; owner can change; anyone can leave on their own
create policy members_select on space_members for select to organizer_app
  using (has_role(space_id, 'viewer'));
create policy members_insert on space_members for insert to organizer_app
  with check (has_role(space_id, 'owner'));
create policy members_update on space_members for update to organizer_app
  using (has_role(space_id, 'owner')) with check (has_role(space_id, 'owner'));
create policy members_delete on space_members for delete to organizer_app
  using (has_role(space_id, 'owner') or user_id = app_user_id());

create policy invites_all on space_invites for all to organizer_app
  using (has_role(space_id, 'owner')) with check (has_role(space_id, 'owner'));

-- documents, tasks, events
create policy documents_select on documents for select to organizer_app using (has_role(space_id, 'viewer'));
create policy documents_insert on documents for insert to organizer_app with check (has_role(space_id, 'editor'));
create policy documents_update on documents for update to organizer_app
  using (has_role(space_id, 'editor')) with check (has_role(space_id, 'editor'));
create policy documents_delete on documents for delete to organizer_app using (has_role(space_id, 'owner'));

create policy tasks_select on tasks for select to organizer_app using (has_role(space_id, 'viewer'));
create policy tasks_insert on tasks for insert to organizer_app with check (has_role(space_id, 'editor'));
create policy tasks_update on tasks for update to organizer_app
  using (has_role(space_id, 'editor')) with check (has_role(space_id, 'editor'));
create policy tasks_delete on tasks for delete to organizer_app using (has_role(space_id, 'owner'));

create policy events_select on events for select to organizer_app using (has_role(space_id, 'viewer'));
create policy events_insert on events for insert to organizer_app with check (has_role(space_id, 'editor'));
create policy events_update on events for update to organizer_app
  using (has_role(space_id, 'editor')) with check (has_role(space_id, 'editor'));
create policy events_delete on events for delete to organizer_app using (has_role(space_id, 'owner'));

-- revisions: members can read; only triggers (security definer) can write
create policy revisions_select on revisions for select to organizer_app
  using (has_role(space_id, 'viewer'));

-- ================================================================ role grants

grant usage on schema public to organizer_app, organizer_auth;

-- L2 (UPDATE only): on update, created_by, updated_by and deleted_by are set only by triggers
-- (bump_version, trash_set_deleted_by) and cleared only by the FK actions on account deletion (run as the
-- table owner), so the app role may update every other column but never these three. INSERT keeps its
-- table-wide grant, but a created_by it supplies is overwritten with app.user_id (bump_version, L4).
grant select, insert, delete on areas, documents, tasks, events to organizer_app;
grant update (id, space_id, parent_id, is_personal, title, description, color, icon, labels, links,
              position, archived_at, version, created_at, updated_at, deleted_at)
  on areas to organizer_app;
-- content, ydoc, plain_text and has_unversioned_changes are written only by the co-editing server
-- (collab_store_document, collab_create_checkpoint; ADR-018).
grant update (id, space_id, area_id, parent_document_id, title, labels, links, position, is_pinned,
              version, created_at, updated_at, deleted_at)
  on documents to organizer_app;
grant update (id, space_id, area_id, parent_task_id, title, description, status, priority, assignee_id,
              due_at, completed_at, labels, links, position, version, created_at, updated_at, deleted_at)
  on tasks to organizer_app;
grant update (id, space_id, area_id, title, description, start_at, end_at, all_day, timezone, location,
              recurrence, reminders, attendee_ids, labels, links, position, version, created_at,
              updated_at, deleted_at)
  on events to organizer_app;
grant select, insert, update, delete on space_members, space_invites to organizer_app;
grant select on revisions to organizer_app;

-- keycloak_sub is resolved to users.id by organizer_auth; the app role does not read it
grant select (id, email, email_verified, display_name, avatar_url, settings, created_at)
  on users to organizer_app;
grant update (display_name, avatar_url, settings) on users to organizer_app;

grant select, insert, update, delete on users to organizer_auth;
grant select on areas, space_members to organizer_auth;

-- No function is executable by PUBLIC (also those created later in this schema): organizer_collab must
-- not reach the security definer functions that trust app.user_id (create_invite, accept_invite, ...),
-- which it could otherwise call after setting app.user_id itself. The API roles get every function back
-- explicitly (RLS policies, CHECKs and triggers call them with the invoker's rights), except maintenance
-- and the co-editing functions.
revoke execute on all functions in schema public from public;
alter default privileges in schema public revoke execute on functions from public;
grant execute on all functions in schema public to organizer_app, organizer_auth;
revoke execute on function purge_trash(interval), collab_resolve_user(text), collab_check_access(uuid, uuid),
  collab_load_document(uuid), collab_store_document(uuid, bytea, jsonb, text),
  collab_create_checkpoint(uuid, uuid, uuid[], int), collab_load_content_at(uuid, int)
  from organizer_app, organizer_auth;

-- organizer_collab: schema usage and the collab_* functions only (no table privileges).
grant usage on schema public to organizer_collab;
grant execute on function collab_resolve_user(text), collab_check_access(uuid, uuid),
  collab_load_document(uuid), collab_store_document(uuid, bytea, jsonb, text),
  collab_create_checkpoint(uuid, uuid, uuid[], int), collab_load_content_at(uuid, int)
  to organizer_collab;
