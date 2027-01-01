-- Organizer: PostgreSQL 16 schema.
-- Spaces with roles; the PARA entities (projects, areas, folders) and the items (documents, tasks,
-- events) with one home each; links; a shared revision log; Row Level Security (ADR-019).
-- Verified by tests.sql on PostgreSQL 16.

create extension if not exists citext;
-- trigram indexes for global search (para-model i.6): `ILIKE '%q%'`, substring, any language
create extension if not exists pg_trgm;

-- ---------------------------------------------------------------- types

create type entity_type as enum ('space', 'project', 'area', 'folder', 'document', 'task', 'event', 'inbox');
create type item_home as enum ('inbox', 'resources', 'tasks', 'calendar');
create type entity_kind as enum ('inbox', 'document', 'task', 'event', 'project', 'area', 'folder');
create type project_status as enum ('active', 'completed');
create type revision_op as enum ('create', 'update', 'delete', 'restore');
create type revision_source as enum ('user', 'checkpoint', 'manual', 'system');
-- order matters: viewer < editor < owner, comparison works with >=
create type space_role as enum ('viewer', 'editor', 'owner');
create type task_status as enum ('todo', 'in_progress', 'done');  -- D4: no 'cancelled'
-- routines (para-model e.3): how the next due date is found when a repeating task is completed
create type repeat_mode as enum ('by_schedule', 'from_completion', 'ask');
create type task_log_kind as enum ('time', 'status', 'completion', 'period_closed');
create type task_time_source as enum ('manual', 'timer', 'event');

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
-- email, email_verified and idp_name are refreshed from the token claims at sign-in; display_name is
-- the name set in Organizer (PATCH /api/me, para-model i.8); the shown name is shown_name =
-- coalesce(display_name, idp_name), 'Deleted user' for a tombstone. email is owned by Keycloak and is
-- not unique here (two Keycloak accounts may share one); the identity key is keycloak_sub.
-- Account deletion (delete_account, ADR-025) keeps the row as an anonymised tombstone forever
-- (deleted_at set; no sub, email, names, avatar or settings) so every created_by, updated_by,
-- assignee_id and revision author stays valid. There is no hard delete of a user.
create table users (
  id           uuid primary key default gen_random_uuid(),
  keycloak_sub text unique,                -- the token's `sub` claim; null only for a tombstone
  email        citext,                     -- null only for a tombstone
  email_verified boolean not null default false,  -- the token's email_verified claim; missing = false
  idp_name     text check (char_length(idp_name) between 1 and 80),  -- the token's name
  display_name text check (display_name = btrim(display_name)
                           and char_length(display_name) between 1 and 100),  -- set in Organizer
  shown_name   text not null generated always as (coalesce(display_name, idp_name, 'Deleted user')) stored,
  -- the token's picture: printable ASCII only (locale-independent, the same rule as @organizer/auth)
  avatar_url   text check (char_length(avatar_url) <= 2048 and avatar_url ~ '^https://[!-~]+$'),
  settings     jsonb not null default '{}' check (jsonb_typeof(settings) = 'object'),
  created_at   timestamptz not null default now(),
  deleted_at   timestamptz,                -- set by delete_account: the row is a tombstone
  constraint users_live_identity check (deleted_at is not null
                                         or (keycloak_sub is not null and email is not null and idp_name is not null)),
  constraint users_tombstone_anonymous check (deleted_at is null
                                               or (keycloak_sub is null and email is null and idp_name is null
                                                   and display_name is null and avatar_url is null
                                                   and settings = '{}'::jsonb and not email_verified))
);
create index users_email_idx on users (email);  -- looking users up by email; not unique

-- The subs of deleted accounts (ADR-025, para-model i.8): sub and date only (no email or name; only the
-- date, so a row cannot be matched to users.deleted_at). Kept forever: Keycloak never reuses a sub, so
-- a still-valid token of a deleted account stays refused and no user is ever created again for it.
-- RLS on, no policies, no grants: written only by delete_account, read only through account_deleted
-- (organizer_auth) and the trigger t0_deleted on users (all security definer).
create table deleted_accounts (
  keycloak_sub text primary key,
  deleted_on   date not null default current_date
);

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

-- ---------------------------------------------------------------- repeat rules

-- The repeat-rule grammar (para-model f.1; tasks e.1, events f.1), the same rules as
-- parseRule in @organizer/rules (packages/rules/src/grammar.ts); grammar only (a COUNT or UNTIL that
-- makes no sense for the start date is the API's 400). One line, no RRULE: prefix, KEY=VALUE parts
-- joined by ';', keys unique, any order:
--   FREQ (required) DAILY | WEEKLY | MONTHLY | YEARLY; INTERVAL 1-999 (no sign, no leading zero);
--   BYDAY: WEEKLY a list of MO..SU without duplicates, MONTHLY exactly one of 1MO..4MO or -1MO,
--   never for DAILY or YEARLY; BYMONTHDAY 1-31, MONTHLY only, one value, not with BYDAY;
--   at most one of UNTIL and COUNT (1-1000); UNTIL is a real date YYYYMMDD (tasks, all-day events) or
--   a local date-time YYYYMMDDTHHMMSS without Z (timed events; which form an object needs is the API's
--   check). Anything else is rejected.
create function is_valid_rrule(p text) returns boolean
language plpgsql immutable set search_path = pg_catalog as $$
declare
  v_part text;
  v_key text;
  v_val text;
  v_keys text[] := '{}';
  v_freq text;
  v_interval text;
  v_byday text;
  v_bymonthday text;
  v_until text;
  v_count text;
  v_days text[];
begin
  if p is null or length(p) = 0 or length(p) > 200 then return false; end if;
  foreach v_part in array string_to_array(p, ';') loop
    if v_part !~ '^[A-Z]+=[0-9A-Z,-]+$' then return false; end if;
    v_key := split_part(v_part, '=', 1);
    v_val := substr(v_part, length(v_key) + 2);
    if v_key = any (v_keys) then return false; end if;
    v_keys := v_keys || v_key;
    case v_key
      when 'FREQ' then v_freq := v_val;
      when 'INTERVAL' then v_interval := v_val;
      when 'BYDAY' then v_byday := v_val;
      when 'BYMONTHDAY' then v_bymonthday := v_val;
      when 'UNTIL' then v_until := v_val;
      when 'COUNT' then v_count := v_val;
      else return false;
    end case;
  end loop;
  if v_freq is null or v_freq not in ('DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY') then return false; end if;
  if v_interval is not null and v_interval !~ '^[1-9][0-9]{0,2}$' then return false; end if;
  if v_byday is not null then
    if v_freq = 'WEEKLY' then
      v_days := string_to_array(v_byday, ',');
      if exists (select 1 from unnest(v_days) d where d not in ('MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'))
         or (select count(distinct d) from unnest(v_days) d) <> cardinality(v_days) then
        return false;
      end if;
    elsif v_freq = 'MONTHLY' then
      if v_byday !~ '^(-1|[1-4])(MO|TU|WE|TH|FR|SA|SU)$' then return false; end if;
    else
      return false;
    end if;
  end if;
  if v_bymonthday is not null then
    if v_freq <> 'MONTHLY' or v_byday is not null or v_bymonthday !~ '^[1-9][0-9]?$' then
      return false;
    end if;
    if v_bymonthday::int > 31 then return false; end if;
  end if;
  if v_until is not null and v_count is not null then return false; end if;
  if v_count is not null then
    if v_count !~ '^[1-9][0-9]{0,3}$' then return false; end if;
    if v_count::int > 1000 then return false; end if;
  end if;
  if v_until is not null then
    if v_until !~ '^[0-9]{8}(T([01][0-9]|2[0-3])[0-5][0-9][0-5][0-9])?$' then return false; end if;
    begin
      perform make_date(substr(v_until, 1, 4)::int, substr(v_until, 5, 2)::int, substr(v_until, 7, 2)::int);
    exception when others then
      return false;
    end;
  end if;
  return true;
end $$;

-- The number of keys of a JSON object (0 for anything else); for CHECKs (events.exceptions).
create function jsonb_key_count(p jsonb) returns int
language sql immutable set search_path = pg_catalog as $$
  select case when jsonb_typeof(p) = 'object' then (select count(*)::int from jsonb_object_keys(p)) else 0 end
$$;

-- True if p is a valid key or time field of events.exceptions (para-model f.3) for an event of kind
-- p_all_day: 'YYYY-MM-DD' (all-day) or 'YYYY-MM-DDTHH:MI' (timed), a real date and time.
create function is_valid_exception_time(p text, p_all_day boolean) returns boolean
language plpgsql immutable set search_path = pg_catalog as $$
declare
  y int;
  m int;
  d int;
begin
  -- the form first (month 01-12, hours 00-23, minutes 00-59), so the casts below cannot fail; then the
  -- day within the month's length (the first of the next month minus one day). No exception block.
  if p is null then return false; end if;
  if p_all_day then
    if p !~ '^\d{4}-(0[1-9]|1[0-2])-\d{2}$' then return false; end if;
  elsif p !~ '^\d{4}-(0[1-9]|1[0-2])-\d{2}T([01]\d|2[0-3]):[0-5]\d$' then
    return false;
  end if;
  y := substr(p, 1, 4)::int;
  m := substr(p, 6, 2)::int;
  d := substr(p, 9, 2)::int;
  if y < 1 or d < 1 then return false; end if;
  return d <= extract(day from make_date(y, m, 1) + interval '1 month' - interval '1 day')::int;
end $$;

-- True if p is a valid events.exceptions value (para-model f.3) for an event of kind p_all_day: an
-- object (at most 500 keys: events_exceptions_check) whose keys are the original local starts of
-- occurrences (is_valid_exception_time) and whose values are exactly {"cancelled": true} or
-- {"fields": {...}} with at least one field: title (trimmed, 1-200 characters), description (at most
-- 10 000), startLocal / endLocal (timed) or startDate / endDate (all-day), the time fields in the key's
-- format. That a key is an occurrence of the rule, and the order of an override's start and end, are
-- checked by the API (@organizer/rules).
create function is_valid_exceptions(p jsonb, p_all_day boolean) returns boolean
language plpgsql immutable set search_path = pg_catalog, public as $$
declare
  k text;
  v jsonb;
  f jsonb;
  fk text;
  fv jsonb;
begin
  if jsonb_typeof(p) is distinct from 'object' then return false; end if;
  for k, v in select * from jsonb_each(p) loop
    if not is_valid_exception_time(k, p_all_day) or jsonb_typeof(v) <> 'object' then
      return false;
    end if;
    if v = '{"cancelled": true}'::jsonb then continue; end if;
    if jsonb_key_count(v) <> 1 or not v ? 'fields' then return false; end if;
    f := v -> 'fields';
    if jsonb_typeof(f) <> 'object' or jsonb_key_count(f) = 0 then return false; end if;
    for fk, fv in select * from jsonb_each(f) loop
      if jsonb_typeof(fv) <> 'string' then return false; end if;
      if fk = 'title' then
        if fv #>> '{}' <> btrim(fv #>> '{}') or char_length(fv #>> '{}') not between 1 and 200 then
          return false;
        end if;
      elsif fk = 'description' then
        if char_length(fv #>> '{}') > 10000 then return false; end if;
      elsif (not p_all_day and fk in ('startLocal', 'endLocal'))
         or (p_all_day and fk in ('startDate', 'endDate')) then
        if not is_valid_exception_time(fv #>> '{}', p_all_day) then return false; end if;
      else
        return false;
      end if;
    end loop;
  end loop;
  return true;
end $$;

-- ---------------------------------------------------------------- spaces

-- A space is the top level: membership, roles, invites, the personal flag and the space trash
-- (ADR-019). Personal spaces are created only by the sign-up trigger (user_create_personal_space).
create table spaces (
  id          uuid primary key default gen_random_uuid(),
  -- = id; lets guard_immutable, write_revision and notify_change read new.space_id like on the
  -- content tables, so revisions.space_id and the notification's spaceId are set. NULL in BEFORE
  -- triggers (PostgreSQL computes it afterwards), so meta_changed_fields ignores space_id.
  space_id    uuid generated always as (id) stored,
  title       text not null check (title = btrim(title) and char_length(title) between 1 and 200),
  is_personal boolean not null default false,
  version     int not null default 1,
  created_by  uuid references users (id) on delete set null,
  updated_by  uuid references users (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz,
  deleted_by  uuid references users (id) on delete set null  -- set by trigger t2_trash
);

-- ---------------------------------------------------------------- space members

create table space_members (
  space_id   uuid not null references spaces (id) on delete cascade,
  user_id    uuid not null references users (id) on delete cascade,
  role       space_role not null,
  invited_by uuid references users (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (space_id, user_id)
);
create index space_members_user_idx on space_members (user_id);

-- Former members (D5, para-model i.9): a row is added when a member leaves or is removed and dropped
-- when the user joins again (triggers t9_former on space_members, security definer). Not written when
-- the membership goes with its space or its user (delete_space_forever, purge_trash, account
-- deletion). Lets members keep reading a former member's name and email (shares_space_with), e.g. for
-- a task still assigned to them. RLS: select by any member; no client writes.
create table space_former_members (
  space_id uuid not null references spaces (id) on delete cascade,
  user_id  uuid not null references users (id) on delete cascade,
  left_at  timestamptz not null default now(),
  primary key (space_id, user_id)
);
create index space_former_members_user_idx on space_former_members (user_id);

create table space_invites (
  id          uuid primary key default gen_random_uuid(),
  space_id    uuid not null references spaces (id) on delete cascade,
  email       citext,                       -- only this (verified) email can accept; null only when
                                            -- the accepting account was deleted (delete_account)
  role        space_role not null check (role <> 'owner'),
  token_hash  bytea not null unique check (octet_length(token_hash) = 32),  -- sha256 of the token, computed by the API
  expires_at  timestamptz not null,
  accepted_at timestamptz,
  accepted_by uuid references users (id) on delete set null,  -- who accepted (accept_invite)
  revoked_at  timestamptz,                  -- set by revoke_invite; the row is kept (para-model i.10)
  created_by  uuid references users (id) on delete set null,
  created_at  timestamptz not null default now(),
  -- used and revoked exclude each other (revoke_invite refuses a used invite, accept a revoked one)
  constraint space_invites_used_or_revoked check (accepted_at is null or revoked_at is null),
  -- the email is cleared only on an accepted invite (its acceptor deleted the account, 2026-12-17)
  constraint space_invites_email_present check (email is not null or accepted_at is not null)
);
-- delete_account finds the invites a user accepted
create index space_invites_accepted_by_idx on space_invites (accepted_by) where accepted_by is not null;
-- Invite status (para-model i.10), derived: revoked > used > expired > pending.
create function invite_status(p_revoked_at timestamptz, p_accepted_at timestamptz, p_expires_at timestamptz)
returns text language sql stable set search_path = pg_catalog, public, pg_temp as $$
  select case when p_revoked_at is not null then 'revoked'
              when p_accepted_at is not null then 'used'
              when p_expires_at <= pg_catalog.now() then 'expired'
              else 'pending' end
$$;

-- ---------------------------------------------------------------- entity registry (0006, ADR-029)

-- Every project, area, folder, document, task and event id (capture-classify.md 2.1). The per-kind
-- tables reference their row ((space_id, id), on delete cascade): delete forever deletes the registry
-- row and the cascade removes every kind row of the id (live and dormant). version is the one version
-- counter of the id across its kinds (ADR-035); the per-kind version columns are a copy written by
-- bump_version, which locks this row. organizer_app reads it (RLS: members) and never writes it: rows
-- come only from the security definer triggers t0_entity (insert) and t9_entity_gone (cleanup).
create table entities (
  id              uuid primary key default gen_random_uuid(),
  space_id        uuid not null references spaces (id) on delete cascade,
  kind            entity_kind not null,
  -- shared version counter of the id across its kinds (ADR-035)
  version         int not null default 1,
  kind_changed_at timestamptz,           -- last type change (collab store cut-off; PR 8)
  created_at      timestamptz not null default now(),
  -- shared title and description for switchable items (0012)
  title           text not null default ''
                    constraint entities_title_check check (title = btrim(title) and char_length(title) <= 200),
  description     text not null default ''
                    constraint entities_description_check check (char_length(description) <= 10000),
  unique (space_id, id),
  constraint entities_title_required_check check (kind not in ('task', 'event') or char_length(title) >= 1)
);
-- Trigram indexes on entities for the four switchable item kinds (search_candidates, ADR-026, 0012)
create index entities_title_trgm_idx on entities using gin (title gin_trgm_ops)
  where kind in ('inbox', 'document', 'task', 'event');
create index entities_description_trgm_idx on entities using gin (description gin_trgm_ops)
  where kind in ('inbox', 'document', 'task', 'event');

-- ---------------------------------------------------------------- projects, areas, folders (PARA)

-- A project: holds only links (project_areas, item_links), never items (D21).
create table projects (
  id           uuid primary key default gen_random_uuid(),
  space_id     uuid not null references spaces (id) on delete cascade,
  title        text not null check (title = btrim(title) and char_length(title) between 1 and 200),
  description  text not null default '' check (char_length(description) <= 10000),  -- plain text
  deadline     date,                                   -- date only, independent of linked items
  status       project_status not null default 'active',
  completed_at timestamptz,
  position     text not null default 'a0' collate "C" check (is_valid_position(position)),  -- Projects list
  version      int not null default 1,
  created_by   uuid references users (id) on delete set null,
  updated_by   uuid references users (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  deleted_at   timestamptz,
  deleted_by   uuid references users (id) on delete set null,  -- set by trigger t2_trash
  archived_at  timestamptz,                     -- archive (ADR-021), no expiry
  archived_by  uuid references users (id) on delete set null,  -- set by trigger t2_archive
  -- last activity (sorting): the row's own changes and link adds/removes (trigger t2_activity,
  -- link_write_log); no version, no revision, not in changed_fields (meta_changed_fields)
  activity_at  timestamptz not null default now(),
  -- card column of the Active list (0011): 0 left, 1 right; manual order ("column", position); written
  -- by a move, create and reopen; no version, no revision, not in changed_fields (meta_changed_fields)
  "column"     smallint not null default 0,
  unique (space_id, id),
  check ((status = 'completed') = (completed_at is not null)),
  constraint projects_column_check check ("column" in (0, 1)),
  constraint projects_entity_fkey foreign key (space_id, id) references entities (space_id, id) on delete cascade
);
create index projects_list_idx on projects (space_id, status, position)
  where deleted_at is null and archived_at is null;
-- the manual order of the Active list by card column (0011)
create index projects_column_idx on projects (space_id, status, "column", position)
  where deleted_at is null and archived_at is null;
create index projects_deadline_idx on projects (space_id, deadline)
  where deadline is not null and deleted_at is null and archived_at is null;
-- global search (para-model i.6): trigram index for `title ILIKE '%q%'`
create index projects_title_trgm_idx on projects using gin (title gin_trgm_ops);
-- search_candidates: newest first per space, stops early (ADR-026)
create index projects_search_idx on projects (space_id, updated_at desc, id);

-- A PARA area: flat (no parent), holds only links.
create table areas (
  id          uuid primary key default gen_random_uuid(),
  space_id    uuid not null references spaces (id) on delete cascade,
  title       text not null check (title = btrim(title) and char_length(title) between 1 and 200),
  description text not null default '' check (char_length(description) <= 10000),  -- plain text
  position    text not null default 'a0' collate "C" check (is_valid_position(position)),   -- Areas list
  version     int not null default 1,
  created_by  uuid references users (id) on delete set null,
  updated_by  uuid references users (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz,
  deleted_by  uuid references users (id) on delete set null,  -- set by trigger t2_trash
  archived_at timestamptz,                     -- archive (ADR-021), no expiry
  archived_by uuid references users (id) on delete set null,  -- set by trigger t2_archive
  activity_at timestamptz not null default now(),  -- as projects.activity_at
  "column"    smallint not null default 0,          -- as projects."column" (0011)
  unique (space_id, id),
  constraint areas_column_check check ("column" in (0, 1)),
  constraint areas_entity_fkey foreign key (space_id, id) references entities (space_id, id) on delete cascade
);
create index areas_list_idx on areas (space_id, position) where deleted_at is null and archived_at is null;
create index areas_column_idx on areas (space_id, "column", position)
  where deleted_at is null and archived_at is null;
-- global search (para-model i.6): trigram index for `title ILIKE '%q%'`
create index areas_title_trgm_idx on areas using gin (title gin_trgm_ops);
-- search_candidates: newest first per space, stops early (ADR-026)
create index areas_search_idx on areas (space_id, updated_at desc, id);

-- A folder of Resources; nested by parent_id (null: the Resources root), at most 20 levels, no
-- cycles (triggers t4_cycles, t4_depth).
create table folders (
  id          uuid primary key default gen_random_uuid(),
  space_id    uuid not null references spaces (id) on delete cascade,
  parent_id   uuid,
  title       text not null check (title = btrim(title) and char_length(title) between 1 and 200),
  position    text not null default 'a0' collate "C" check (is_valid_position(position)),
  version     int not null default 1,
  created_by  uuid references users (id) on delete set null,
  updated_by  uuid references users (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz,
  deleted_by  uuid references users (id) on delete set null,  -- set by trigger t2_trash
  archived_at timestamptz,                     -- archive (ADR-021), no expiry
  archived_by uuid references users (id) on delete set null,  -- set by trigger t2_archive
  unique (space_id, id),
  foreign key (space_id, parent_id) references folders (space_id, id) on delete cascade,
  constraint folders_entity_fkey foreign key (space_id, id) references entities (space_id, id) on delete cascade
);
create index folders_tree_idx on folders (space_id, parent_id, position) where deleted_at is null;
-- global search (para-model i.6): trigram index for `title ILIKE '%q%'`
create index folders_title_trgm_idx on folders using gin (title gin_trgm_ops);
-- search_candidates: newest first per space, stops early (ADR-026)
create index folders_search_idx on folders (space_id, updated_at desc, id);

-- ---------------------------------------------------------------- items: documents, tasks, events
-- Every item has exactly one home: Inbox (home = 'inbox', folder_id null) or Resources
-- (home = 'resources'; folder_id null = the Resources root). home_changed_at is set by trigger
-- t2_home on insert and whenever home changes (Inbox order: newest arrival first). The folder FK
-- has no action: deleting a folder must delete its items first (trash_remove_entry).

create table documents (
  id                      uuid primary key default gen_random_uuid(),
  space_id                uuid not null references spaces (id) on delete cascade,
  home                    item_home not null default 'inbox',
  folder_id               uuid,
  home_changed_at         timestamptz not null default now(),
  labels                  text[] not null default '{}',  -- reserved, not used by the API; clients must not display or write it
  position                text not null default 'a0' collate "C" check (is_valid_position(position)),
  is_pinned               boolean not null default false,  -- reserved, not used by the API; clients must not display or write it
  content                 jsonb not null default '[]',   -- editor block tree (for reads and search)
  ydoc                    bytea,                         -- Yjs update, source of truth during co-editing
  plain_text              text not null default '',
  has_unversioned_changes boolean not null default false,  -- content stored since the last checkpoint
  -- contributors of stored content not yet in a revision because the document was archived when its
  -- checkpoint ran (collab_create_checkpoint); merged into the next checkpoint's authors, then cleared
  unversioned_contributor_ids uuid[] not null default '{}',
  content_updated_at      timestamptz,                   -- last content store (collab_store_document)
  version                 int not null default 1,
  created_by              uuid references users (id) on delete set null,
  updated_by              uuid references users (id) on delete set null,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  deleted_at              timestamptz,
  deleted_by              uuid references users (id) on delete set null,  -- set by trigger t2_trash
  archived_at             timestamptz,                     -- archive (ADR-021), no expiry
  archived_by             uuid references users (id) on delete set null,  -- set by trigger t2_archive
  -- a sleeping row of another kind of the id (0006, capture-classify.md 2.2); trigger-maintained
  dormant                 boolean not null default false,
  unique (space_id, id),
  -- homes per kind (0008, capture-classify.md 3)
  constraint documents_home_check check (home in ('inbox', 'resources') and (home = 'resources' or folder_id is null)),
  foreign key (space_id, folder_id) references folders (space_id, id),
  constraint documents_entity_fkey foreign key (space_id, id) references entities (space_id, id) on delete cascade,
  constraint documents_dormant_check check (not dormant or (home = 'inbox' and folder_id is null
                                         and archived_at is null and deleted_at is null))
);
comment on column documents.ydoc is
  'Yjs update (Y.encodeStateAsUpdate) of the document; the BlockNote XML fragment is named "blocknote".';
comment on column documents.labels is
  'Reserved, not used by the API; clients must not display or write it.';
comment on column documents.is_pinned is
  'Reserved, not used by the API; clients must not display or write it.';
create index documents_home_idx   on documents (space_id, home, folder_id, position)
  where deleted_at is null and archived_at is null and not dormant;
create index documents_inbox_idx  on documents (space_id, home_changed_at desc, id)
  where home = 'inbox' and deleted_at is null and archived_at is null and not dormant;
create index documents_labels_idx on documents using gin (labels);
-- search_candidates: newest first per space, stops early (ADR-026)
create index documents_search_idx on documents (space_id, updated_at desc, id) where not dormant;
create index documents_plain_text_trgm_idx on documents using gin (plain_text gin_trgm_ops) where not dormant;

create table tasks (
  id              uuid primary key default gen_random_uuid(),
  space_id        uuid not null references spaces (id) on delete cascade,
  home            item_home not null default 'inbox',
  folder_id       uuid,
  home_changed_at timestamptz not null default now(),
  status          task_status not null default 'todo',
  priority        smallint not null default 0 check (priority between 0 and 3),
  -- D5, para-model i.9: references users, so leaving the space keeps it (shown as a former member);
  -- a newly set assignee must be a current member (trigger t1_assignee, 422 not_a_member)
  assignee_id     uuid references users (id) on delete set null,
  due_date        date,                            -- D20: a date only, no time
  completed_at    timestamptz,
  -- who set the task done (app.user_id; trigger t2_completed), null when not done or unknown
  completed_by    uuid references users (id) on delete set null,
  -- routines (para-model e.1, D21): a routine is this one task; completing it logs a task_completions
  -- row and moves due_date by the rule (complete_task). repeat_start is the rule's DTSTART.
  repeat_rule     text check (repeat_rule is null or is_valid_rrule(repeat_rule)),
  -- a task's UNTIL is a date, never the local date-time form of timed events (para-model f.1)
  constraint tasks_rrule_until_check check (repeat_rule is null or repeat_rule !~ 'UNTIL=[0-9]{8}T'),
  repeat_start    date,
  repeat_mode     repeat_mode not null default 'by_schedule',
  labels          text[] not null default '{}',  -- reserved, not used by the API; clients must not display or write it
  position        text not null default 'a0' collate "C" check (is_valid_position(position)),
  version         int not null default 1,
  created_by      uuid references users (id) on delete set null,
  updated_by      uuid references users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz,
  deleted_by      uuid references users (id) on delete set null,  -- set by trigger t2_trash
  archived_at     timestamptz,                     -- archive (ADR-021), no expiry
  archived_by     uuid references users (id) on delete set null,  -- set by trigger t2_archive
  -- a sleeping row of another kind of the id (0006, capture-classify.md 2.2); trigger-maintained
  dormant         boolean not null default false,
  unique (space_id, id),
  check ((status = 'done') = (completed_at is not null)),
  constraint routine_needs_start check (repeat_rule is null or repeat_start is not null),  -- due_date may be null ("No date", e.3)
  -- homes per kind (0008, capture-classify.md 3); folder_id goes in a later migration
  constraint tasks_home_check check (home in ('inbox', 'tasks') and folder_id is null),
  foreign key (space_id, folder_id) references folders (space_id, id),
  constraint tasks_entity_fkey foreign key (space_id, id) references entities (space_id, id) on delete cascade,
  constraint tasks_dormant_check check (not dormant or (home = 'inbox' and folder_id is null
                                         and archived_at is null and deleted_at is null))
);
create index tasks_home_idx     on tasks (space_id, home, folder_id, position)
  where deleted_at is null and archived_at is null and not dormant;
create index tasks_inbox_idx    on tasks (space_id, home_changed_at desc, id)
  where home = 'inbox' and deleted_at is null and archived_at is null and not dormant;
-- the Tasks view (GET /api/spaces/:id/tasks): sorts by due date, created, title; assignee filter
-- order=desc on due (due_date desc nulls last, id desc) cannot scan this index backwards (nulls would
-- come first), so it sorts the filtered rows (EXPLAIN on 5 000 tasks: a sort, fine at that size).
create index tasks_due_idx      on tasks (space_id, due_date, id)
  where deleted_at is null and archived_at is null and not dormant;
create index tasks_created_idx  on tasks (space_id, created_at, id)
  where deleted_at is null and archived_at is null and not dormant;
create index tasks_assignee_idx on tasks (space_id, assignee_id)
  where deleted_at is null and archived_at is null and not dormant;
comment on column tasks.labels is
  'Reserved, not used by the API; clients must not display or write it.';
create index tasks_labels_idx   on tasks using gin (labels);
-- search_candidates: newest first per space, stops early (ADR-026)
create index tasks_search_idx on tasks (space_id, updated_at desc, id) where not dormant;

-- Events (para-model f.2, ADR-023): a timed event keeps its wall clock (start_local, end_local) in its
-- IANA timezone; an all-day event has plain dates (start_date, end_date, end inclusive; the same dates
-- for every viewer, D7). start_at / end_at (the first occurrence's instants; all-day: the dates at
-- 00:00 UTC, end_at the day after end_date) and recurrence_end_at (the end of the last occurrence;
-- null = the series never ends; a single event: end_at) are derived: computed by the API with the
-- expansion's zone code (@organizer/rules), never by `at time zone` here, excluded from
-- meta_changed_fields (no version of their own). Trigger t0_event_check only checks that the zone is
-- known and the fields are present. exceptions (f.3, "only this event") lives in the row: keyed by the
-- occurrence's original local start, shape checked by is_valid_exceptions (events_exceptions_check);
-- it shares the event's version, revisions and restore.
create table events (
  id              uuid primary key default gen_random_uuid(),
  space_id        uuid not null references spaces (id) on delete cascade,
  home            item_home not null default 'inbox',
  folder_id       uuid,
  home_changed_at timestamptz not null default now(),
  all_day         boolean not null default false,
  start_local     timestamp,                       -- timed: wall-clock start in timezone
  end_local       timestamp,
  start_date      date,                            -- all-day: plain dates, end inclusive (D7)
  end_date        date,
  timezone        text not null default 'UTC',     -- IANA name; the API requires it on create
  rrule           text constraint events_rrule_check check (rrule is null or is_valid_rrule(rrule)),
  exceptions      jsonb not null default '{}',     -- f.3: keyed by the original local start
  start_at        timestamptz not null,            -- derived (API)
  end_at          timestamptz not null,            -- derived (API)
  recurrence_end_at timestamptz,                   -- derived (API); null = never ends
  location        text constraint events_location_check
                    check (location is null or char_length(location) <= 200),  -- plain text
  reminders       int[] not null default '{}',  -- minutes before start; reserved, not used by the API; clients must not display or write it
  attendee_ids    uuid[] not null default '{}',  -- reserved, not used by the API; clients must not display or write it
  labels          text[] not null default '{}',  -- reserved, not used by the API; clients must not display or write it
  position        text not null default 'a0' collate "C" check (is_valid_position(position)),
  version         int not null default 1,
  created_by      uuid references users (id) on delete set null,
  updated_by      uuid references users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz,
  deleted_by      uuid references users (id) on delete set null,  -- set by trigger t2_trash
  archived_at     timestamptz,                     -- archive (ADR-021), no expiry
  archived_by     uuid references users (id) on delete set null,  -- set by trigger t2_archive
  -- a sleeping row of another kind of the id (0006, capture-classify.md 2.2); trigger-maintained
  dormant         boolean not null default false,
  unique (space_id, id),
  check (end_at >= start_at),
  constraint events_shape_check check (
       (all_day and start_date is not null and end_date is not null and end_date >= start_date
                and start_local is null and end_local is null)
    or (not all_day and start_local is not null and end_local is not null and end_local >= start_local
                and start_date is null and end_date is null)),
  -- f.1: UNTIL is a local date-time for timed events, a date for all-day events
  -- (relies on is_valid_rrule allowing each key once, so 'UNTIL=' occurs at most once)
  constraint events_rrule_until_check check (rrule is null or case
    when all_day then rrule !~ 'UNTIL=[0-9]{8}T'
    else rrule !~ 'UNTIL=' or rrule ~ 'UNTIL=[0-9]{8}T' end),
  -- f.3: at most 500 overrides per series (decided 2026-12-12); keys per all_day, value shape
  constraint events_exceptions_check check (jsonb_typeof(exceptions) = 'object'
                                            and jsonb_key_count(exceptions) <= 500
                                            and is_valid_exceptions(exceptions, all_day)),
  -- homes per kind (0008, capture-classify.md 3); folder_id goes in a later migration
  constraint events_home_check check (home in ('inbox', 'calendar') and folder_id is null),
  foreign key (space_id, folder_id) references folders (space_id, id),
  constraint events_entity_fkey foreign key (space_id, id) references entities (space_id, id) on delete cascade,
  constraint events_dormant_check check (not dormant or (home = 'inbox' and folder_id is null
                                         and archived_at is null and deleted_at is null))
);
create index events_home_idx   on events (space_id, home, folder_id, position)
  where deleted_at is null and archived_at is null and not dormant;
create index events_inbox_idx  on events (space_id, home_changed_at desc, id)
  where home = 'inbox' and deleted_at is null and archived_at is null and not dormant;
-- the calendar's candidate series (f.5): start_at < to and (recurrence_end_at is null or > from)
create index events_range_idx  on events (space_id, start_at, recurrence_end_at)
  where deleted_at is null and archived_at is null and not dormant;
-- the calendar's second candidate query (f.3): series with exceptions (moved occurrences)
create index events_exceptions_idx on events (space_id)
  where rrule is not null and exceptions <> '{}'::jsonb and deleted_at is null and archived_at is null
    and not dormant;
comment on column events.reminders is
  'Reserved, not used by the API; clients must not display or write it.';
comment on column events.attendee_ids is
  'Reserved, not used by the API; clients must not display or write it.';
comment on column events.labels is
  'Reserved, not used by the API; clients must not display or write it.';
create index events_labels_idx on events using gin (labels);
-- search_candidates: newest first per space, stops early (ADR-026)
create index events_search_idx on events (space_id, updated_at desc, id) where not dormant;

-- Task journal (ADR-041, docs/architecture/task-log.md): one table for time, status, completions,
-- and routine period closes.
create table task_log (
  id               uuid primary key default gen_random_uuid(),
  space_id         uuid not null references spaces (id) on delete cascade,
  task_id          uuid not null,
  kind             task_log_kind not null,
  user_id          uuid references users (id) on delete set null,
  occurred_at      timestamptz not null default now(),

  -- time
  source           task_time_source,
  started_at       timestamptz,
  ended_at         timestamptz,
  duration_seconds int generated always as
                     (extract(epoch from ended_at - started_at)::int) stored,
  event_id         uuid,
  completion_id    uuid,

  -- status (also filled on a completion that changed the status)
  from_status      task_status,
  to_status        task_status,

  -- completion / period_closed
  due_date         date,
  next_due_date    date,
  before_state     jsonb,
  task_version     int,
  voided_at        timestamptz,
  voided_by        uuid references users (id) on delete set null,

  note             text not null default '' check (char_length(note) <= 2000),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),

  unique (space_id, task_id, id),
  foreign key (space_id, task_id) references tasks (space_id, id) on delete cascade,
  foreign key (space_id, event_id) references events (space_id, id) on delete set null (event_id),
  foreign key (space_id, task_id, completion_id)
    references task_log (space_id, task_id, id) on delete set null (completion_id),

  constraint task_log_time_shape check (kind <> 'time' or (
    source is not null and started_at is not null and occurred_at = started_at
    and (ended_at is null or ended_at > started_at)
    and from_status is null and voided_at is null)),
  constraint task_log_point_shape check (kind = 'time' or (
    source is null and started_at is null and ended_at is null
    and event_id is null and completion_id is null)),
  constraint task_log_status_shape check (kind <> 'status' or
    (from_status is not null and to_status is not null and from_status <> to_status)),
  constraint task_log_period_shape check (kind <> 'period_closed' or
    (due_date is not null and before_state is not null)),
  constraint task_log_event_source check (event_id is null or source = 'event' or source = 'manual')
);

create unique index task_log_event_idx on task_log (event_id) where event_id is not null;
create unique index task_log_running_idx on task_log (task_id, user_id)
  where kind = 'time' and ended_at is null;
create index task_log_task_idx on task_log (space_id, task_id, occurred_at desc, id desc);
create index task_log_feed_idx on task_log (space_id, occurred_at desc, id desc)
  where kind = 'completion' and voided_at is null;
create index task_log_completion_idx on task_log (completion_id) where completion_id is not null;
create index task_log_unlinked_idx on task_log (task_id)
  where kind = 'time' and completion_id is null;
create index task_log_user_time_idx on task_log (user_id, started_at desc) where kind = 'time';

create function task_log_before_write() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_user text := current_setting('app.user_id', true);
begin
  if tg_op = 'INSERT' then
    if v_user is not null and v_user <> '' and new.kind = 'time' then
      new.user_id := v_user::uuid;
    end if;
    if new.kind = 'time' and new.started_at is not null then
      new.occurred_at := new.started_at;
    end if;
  elsif tg_op = 'UPDATE' then
    if v_user is not null and v_user <> '' and old.kind <> 'time' and (
      new.started_at is distinct from old.started_at
      or new.ended_at is distinct from old.ended_at
      or new.occurred_at is distinct from old.occurred_at
      or new.completion_id is distinct from old.completion_id
    ) then
      raise exception 'only note can be updated on system journal entries'
        using errcode = '42501', constraint = 'system_entry_immutable';
    end if;
    if new.kind = 'time' and new.started_at is distinct from old.started_at then
      new.occurred_at := new.started_at;
    end if;
    new.updated_at := now();
  end if;
  return new;
end $$;

create trigger t0_task_log_before_write
  before insert or update on task_log
  for each row execute function task_log_before_write();

create function task_log_check_link() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
begin
  if new.completion_id is not null then
    if not exists (
      select 1 from task_log c
       where c.space_id = new.space_id
         and c.task_id = new.task_id
         and c.id = new.completion_id
         and c.kind = 'completion'
         and c.voided_at is null
    ) then
      raise exception 'completion_id must reference a non-voided completion of the same task'
        using errcode = '22023', constraint = 'invalid_completion';
    end if;
  end if;
  return new;
end $$;

create trigger t5_task_log_link
  before insert or update of completion_id on task_log
  for each row execute function task_log_check_link();

create view task_log_stats with (security_invoker = true) as
select
  task_id,
  count(*) filter (where kind = 'completion' and voided_at is null)::int as completions,
  max(occurred_at) filter (where kind = 'completion' and voided_at is null) as last_completed_at,
  coalesce(sum(duration_seconds) filter (where kind = 'time'), 0)::bigint as total_seconds,
  coalesce(sum(duration_seconds) filter (where kind = 'time' and completion_id is null), 0)::bigint as unlinked_seconds
from task_log
group by task_id;

create view task_completion_stats with (security_invoker = true) as
select
  completion_id,
  coalesce(sum(duration_seconds), 0)::bigint as seconds,
  count(*)::int as entries
from task_log
where kind = 'time' and completion_id is not null
group by completion_id;

-- Inbox entries (0009, capture-classify.md 4; the kind `inbox`): a captured note before it is
-- classified. Home always the Inbox, never a folder; the title may be empty (shown as the first line
-- of the text, else "Untitled"); text is plain text (ADR-038: at most 10 000 code points), edited with
-- a baseVersion like a task. Same common columns, registry, dormant flag and triggers as the other items.
create table inbox_entries (
  id              uuid primary key default gen_random_uuid(),
  space_id        uuid not null references spaces (id) on delete cascade,
  home            item_home not null default 'inbox',
  folder_id       uuid,
  home_changed_at timestamptz not null default now(),
  position        text not null default 'a0' collate "C" check (is_valid_position(position)),
  version         int not null default 1,
  created_by      uuid references users (id) on delete set null,
  updated_by      uuid references users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz,
  deleted_by      uuid references users (id) on delete set null,  -- set by trigger t2_trash
  archived_at     timestamptz,                     -- archive (ADR-021), no expiry
  archived_by     uuid references users (id) on delete set null,  -- set by trigger t2_archive
  -- a sleeping row of another kind of the id (capture-classify.md 2.2); trigger-maintained
  dormant         boolean not null default false,
  constraint inbox_entries_home_check check (home = 'inbox' and folder_id is null),
  constraint inbox_entries_entity_fkey foreign key (space_id, id) references entities (space_id, id) on delete cascade,
  constraint inbox_entries_dormant_check check (not dormant or (home = 'inbox' and folder_id is null
                                         and archived_at is null and deleted_at is null))
);
create index inbox_entries_inbox_idx on inbox_entries (space_id, home_changed_at desc, id)
  where not dormant and deleted_at is null and archived_at is null;
-- search_candidates: newest first per space, stops early (ADR-026)
create index inbox_entries_search_idx on inbox_entries (space_id, updated_at desc, id)
  where not dormant and deleted_at is null;

-- ---------------------------------------------------------------- links (ADR-019, para-model b.4)
-- Links are not entities: no version, no revision; adds and removes are logged in link_log (ADR-020).
-- Every FK is composite with space_id, so both ends are in the link's space. created_by is the current
-- user (trigger t0_link_creator; organizer_app cannot supply it: column-level INSERT grant). The link
-- rules (both ends active, folder targets in Resources, no duplicate) are trigger t5_link_check.

-- Project <-> area: one row, a position on each side (D26).
create table project_areas (
  id               uuid primary key default gen_random_uuid(),
  space_id         uuid not null,
  project_id       uuid not null,
  area_id          uuid not null,
  project_position text not null default 'a0' collate "C" check (is_valid_position(project_position)),
  area_position    text not null default 'a0' collate "C" check (is_valid_position(area_position)),
  created_by       uuid default app_user_id() references users (id) on delete set null,
  created_at       timestamptz not null default now(),
  unique (project_id, area_id),
  foreign key (space_id, project_id) references projects (space_id, id) on delete cascade,
  foreign key (space_id, area_id)    references areas    (space_id, id) on delete cascade
);
create index project_areas_area_idx on project_areas (area_id, area_position);
create index project_areas_project_idx on project_areas (project_id, project_position);

-- Container (project, area or folder) -> item (document, task or event): exactly one owner; the item
-- is the id (item_id, 0007), whatever its kind (entities), so a link survives a type change.
create table item_links (
  id          uuid primary key default gen_random_uuid(),
  space_id    uuid not null,
  project_id  uuid,
  area_id     uuid,
  folder_id   uuid,
  position    text not null default 'a0' collate "C" check (is_valid_position(position)),  -- order in the owner
  created_by  uuid default app_user_id() references users (id) on delete set null,
  created_at  timestamptz not null default now(),
  item_id     uuid not null,
  constraint item_links_one_owner check (num_nonnulls(project_id, area_id, folder_id) = 1),
  foreign key (space_id, project_id)  references projects  (space_id, id) on delete cascade,
  foreign key (space_id, area_id)     references areas     (space_id, id) on delete cascade,
  foreign key (space_id, folder_id)   references folders   (space_id, id) on delete cascade,
  constraint item_links_item_fkey foreign key (space_id, item_id) references entities (space_id, id) on delete cascade
);
-- uuids are unique across tables, so coalesce() of the owner columns is a safe owner key
create index item_links_owner_idx on item_links (coalesce(project_id, area_id, folder_id), position);
-- 0007: the pair key and the lookup by item; item_id is a plain column, usable under RLS
create unique index item_links_pair_idx on item_links (coalesce(project_id, area_id, folder_id), item_id);
create index item_links_item_idx on item_links (item_id);

-- Link changes (para-model g, ADR-020): one row per add ('linked') or remove ('unlinked') of a link,
-- written only by the security definer trigger t9_log on project_areas and item_links (position
-- changes are not logged). owner = project, area or folder; target = area (project_areas), document,
-- task or event. No FK to the ends: the log outlives the link; it goes with its space (cascade).
-- Never updated or deleted by organizer_app (no grants); an undo is a new row.
create table link_log (
  id          bigint generated always as identity primary key,
  space_id    uuid not null references spaces (id) on delete cascade,
  op          text not null check (op in ('linked', 'unlinked')),
  owner_type  entity_type not null,   -- project | area | folder
  owner_id    uuid not null,
  target_type entity_type not null,   -- area (for project_areas) | document | task | event
  target_id   uuid not null,
  link_id     uuid not null,
  created_by  uuid references users (id) on delete set null,
  created_at  timestamptz not null default now()
);
create index link_log_owner_idx  on link_log (owner_id, created_at desc, id);
create index link_log_target_idx on link_log (target_id, created_at desc, id);
-- the Activity feed by space, newest first (0004, ADR-028)
create index link_log_feed_idx on link_log (space_id, created_at desc, id desc);

-- ---------------------------------------------------------------- revision log

create table revisions (
  id             bigint generated always as identity primary key,
  space_id       uuid not null references spaces (id) on delete cascade,
  entity_type    entity_type not null,
  entity_id      uuid not null,
  version        int not null,
  op             revision_op not null,
  -- all entity fields after the change, without ydoc and has_unversioned_changes; for documents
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
-- the Activity feed's completions filter: done task revisions
create index revisions_done_task_idx on revisions (space_id, created_at desc, id desc)
  where entity_type = 'task' and (snapshot ->> 'status') = 'done';

-- Restore marks (review item 16, 2026-12-26): write_revision records op restore and restored_from only
-- for a row a trusted path marked in this table in the same transaction. Before, it read the GUCs
-- app.revision_op and app.restored_from, which any role sets with set_config, so organizer_app could
-- forge a restore of any version on a plain edit. No role but the owner has any privilege on it; rows
-- are written by mark_restore (only as called by restore_revision) and collab_create_checkpoint
-- (security definer, organizer_collab only) and removed again before they return.
create table restore_marks (
  txid        bigint not null,
  entity_type entity_type not null,
  entity_id   uuid not null,
  version     int not null,
  primary key (txid, entity_type, entity_id)
);

-- Marks p_entity as being restored from p_version in this transaction. restore_revision runs with the
-- invoker's rights (RLS applies), so this security definer function cannot rely on the role; it checks
-- the whole call stack (pg_context) instead, 42501 otherwise. It must be exactly three frames: itself,
-- the statement `SELECT mark_restore(p_type, p_entity, p_version)` and restore_revision `at PERFORM`, with
-- nothing after it, i.e. restore_revision called as a top-level statement (as the API does). Any caller
-- that wraps the call (a DO block, EXECUTE, another function) adds a frame at the end and is refused, so
-- text in a statement or a quoted identifier cannot fake the frames. organizer_app cannot create a
-- function named restore_revision (no CREATE on any schema, no TEMP on the database). Exception: in a
-- superuser session (session_user is a superuser: maintenance, tests.sql) frames after restore_revision
-- are allowed; such a session can write revisions directly anyway.
create function mark_restore(p_type entity_type, p_entity uuid, p_version int) returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_ctx text;
  v_tail text := '$';
begin
  get diagnostics v_ctx = pg_context;
  if (select rolsuper from pg_roles where rolname = session_user) then
    v_tail := '(\n|$)';
  end if;
  if v_ctx !~ ('^PL/pgSQL function mark_restore\(entity_type,uuid,integer\) line [0-9]+ at GET DIAGNOSTICS\n'
               'SQL statement "SELECT mark_restore\(p_type, p_entity, p_version\)"\n'
               'PL/pgSQL function restore_revision\(entity_type,uuid,integer\) line [0-9]+ at PERFORM' || v_tail) then
    raise exception 'mark_restore is called only by restore_revision as a top-level statement'
      using errcode = '42501';
  end if;
  delete from restore_marks where txid = txid_current();
  insert into restore_marks (txid, entity_type, entity_id, version)
  values (txid_current(), p_type, p_entity, p_version);
end $$;

-- Removes the restore marks of this transaction (restore_revision, after its update).
create function clear_restore_mark() returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  delete from restore_marks where txid = txid_current();
end $$;

-- System marks (0008, capture-classify.md 14 PR 5): a change made by the system (a data migration), not
-- by a user. For a row marked here in the same transaction, bump_version bumps the version but keeps
-- updated_by, write_revision writes source system with no authors, contributors or creator, and
-- trash_set_deleted_by / archive_set_archived_by keep a supplied deleted_by / archived_by. No role but
-- the owner has any privilege on it; the marks are removed before the transaction ends.
create table system_marks (
  txid        bigint not null,
  entity_type entity_type not null,
  entity_id   uuid not null,
  primary key (txid, entity_type, entity_id)
);

-- Marks p_entity as changed by the system in this transaction. Not security definer and executable by
-- no role (no grant): only the table owner (or a superuser) runs it.
create function mark_system_change(p_type entity_type, p_entity uuid) returns void
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
begin
  insert into system_marks (txid, entity_type, entity_id)
  values (txid_current(), p_type, p_entity)
  on conflict do nothing;
end $$;

-- True if p_entity is marked as a system change in this transaction (the invoker triggers
-- bump_version, trash_set_deleted_by, archive_set_archived_by and write_revision read the owner-only
-- table through it). By id alone: an id is unique across every kind (the entities registry,
-- t0_entity refuses a registered id; spaces are not registered but are uuids too), so the stored
-- entity_type only documents the mark and every reader agrees.
create function system_marked(p_entity uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select exists (select 1 from system_marks where txid = txid_current() and entity_id = p_entity)
$$;

-- Kind marks (0010, capture-classify.md 2.2): an id whose kind change_item_kind is changing in this
-- transaction, with the kind and home it leaves and the values of the new kind's row (DB column names).
-- No role but the owner has any privilege on it; change_item_kind removes its row before it returns.
create table kind_marks (
  txid      bigint not null,
  entity_id uuid not null,
  from_kind entity_kind not null,
  from_home item_home not null,
  vals      jsonb not null default '{}',
  primary key (txid, entity_id)
);

-- True if p_entity's kind is being changed in this transaction (the invoker triggers bump_version and
-- notify_change read the owner-only table through it).
create function kind_marked(p_entity uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select exists (select 1 from kind_marks where txid = txid_current() and entity_id = p_entity)
$$;

-- Owner-only (no grants, 0012): records an UPDATE of entities.title / entities.description in the
-- current transaction so a combined PATCH (entities + kind table) produces one version and one
-- revision, while a title/description-only UPDATE flushes at commit via t9_entity_revision.
create table entity_meta_changes (
  txid            bigint not null,
  entity_id       uuid not null,
  old_title       text not null,
  old_description text not null,
  primary key (txid, entity_id)
);

create function entity_meta_pending(p_id uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select exists (select 1 from public.entity_meta_changes m
                  where m.txid = txid_current() and m.entity_id = p_id)
$$;

-- ================================================================ access helpers

create function space_role_of(p_space uuid) returns space_role
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select role from space_members where space_id = p_space and user_id = app_user_id()
$$;

create function has_role(p_space uuid, p_min space_role) returns boolean
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select coalesce(space_role_of(p_space) >= p_min, false)
$$;

-- True if p_user is a member, or a former member (space_former_members), of a space I am a member of.
create function shares_space_with(p_user uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select exists (
    select 1
    from space_members a join space_members b using (space_id)
    where a.user_id = app_user_id() and b.user_id = p_user
  ) or exists (
    select 1
    from space_members a join space_former_members f using (space_id)
    where a.user_id = app_user_id() and f.user_id = p_user
  )
$$;

-- ================================================================ versioning triggers

-- Keys counted as metadata: changing any of them creates a new version. deleted_by is excluded: it
-- changes only together with deleted_at (trigger t2_trash), which is counted, so a delete or restore
-- still creates its revision and changed_fields lists only deleted_at. created_by is excluded too: it is
-- immutable (guard_immutable); only the FK action (on delete set null, a superuser deleting a user row:
-- the API never deletes users, account deletion keeps a tombstone) clears it, which must not create a
-- version. space_id is excluded: it is immutable (guard_immutable), and on spaces it is a
-- generated column that reads NULL in BEFORE triggers. home_changed_at is excluded: it follows home
-- (trigger t2_home), which is counted. The derived instants of events (start_at, end_at,
-- recurrence_end_at, computed by the API from the local fields) are excluded: they never make a
-- version by themselves (the API writes them just before restore_revision without a new version).
-- tasks.completed_by is excluded like deleted_by: it changes only with status (counted), and the FK
-- action (on delete set null) must not create a version. activity_at (projects, areas) is excluded:
-- moving it (a link added or removed) makes no version, revision, notification or conflict.
-- "column" (projects, areas; 0011) is excluded likewise (a card column move makes no version), but
-- notify_change still sends <kind>.updated for it.
create function meta_changed_fields(p_old jsonb, p_new jsonb) returns text[]
language sql immutable as $$
  with
    o as (select p_old - array['version','updated_at','updated_by','ydoc','content',
                               'plain_text','has_unversioned_changes','content_updated_at',
                               'deleted_by','archived_by','created_by','space_id','home_changed_at',
                               'unversioned_contributor_ids','start_at','end_at',
                               'recurrence_end_at','completed_by','activity_at','dormant',
                               'column'] as j),
    n as (select p_new - array['version','updated_at','updated_by','ydoc','content',
                               'plain_text','has_unversioned_changes','content_updated_at',
                               'deleted_by','archived_by','created_by','space_id','home_changed_at',
                               'unversioned_contributor_ids','start_at','end_at',
                               'recurrence_end_at','completed_by','activity_at','dormant',
                               'column'] as j)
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

-- (0010) The seed marker (the is_checkpoint pattern): honoured only for the table owner, i.e. inside
-- the security definer collab_seed_document; document_content_guard then keeps the unversioned flag.
create function is_seeding() returns boolean
language sql stable set search_path = pg_catalog, public, pg_temp as $$
  select coalesce(current_setting('app.seeding', true), '') = 'on'
     and current_user = (select pg_catalog.pg_get_userbyid(relowner) from pg_catalog.pg_class
                          where oid = 'public.documents'::regclass)
$$;

-- Common rules for the seven entity tables: immutable fields.
create function guard_immutable() returns trigger
language plpgsql as $$
begin
  if new.id <> old.id then raise exception 'id is immutable'; end if;
  if new.space_id <> old.space_id then
    raise exception 'space_id is immutable: move between spaces is not supported'
      using errcode = '23514', constraint = 'cross_space';
  end if;
  new.created_at := old.created_at;
  -- NULL passes: the FK action on delete set null (a superuser deleting a user row) must be able to clear it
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
  elsif is_seeding() then
    new.has_unversioned_changes := old.has_unversioned_changes;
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
    -- a system change (0008, system_marks) keeps the supplied deleter (the migration copies a folder's)
    if tg_op = 'INSERT' or not system_marked(new.id) then
      new.deleted_by := app_user_id();
    end if;
  else
    -- NULL passes so the FK action on delete set null (a superuser deleting a user row) can clear it
    new.deleted_by := case when new.deleted_by is null then null else old.deleted_by end;
  end if;
  return new;
end $$;

-- Tasks: completed_by is the user who set the task done (app.user_id), set when status becomes done
-- (insert as done, or an update from another status: PATCH, complete_task, undo, restore_revision)
-- or when completed_at changes while the task stays done (a restore_revision of another done version,
-- a PATCH setting done again), so completed_at and completed_by always describe the same completion;
-- cleared when status is not done; a client cannot set it. A restore records the restoring user.
create function task_set_completed_by() returns trigger
language plpgsql as $$
begin
  if new.status <> 'done' then
    new.completed_by := null;
  elsif tg_op = 'INSERT' or old.status <> 'done'
        or new.completed_at is distinct from old.completed_at then
    new.completed_by := app_user_id();
  else
    -- NULL passes so the FK action on delete set null (a superuser deleting a user row) can clear it
    new.completed_by := case when new.completed_by is null then null else old.completed_by end;
  end if;
  return new;
end $$;

-- Projects, areas: activity_at moves to now() when the row itself changes (any metadata field, also
-- archive and trash). An update that changes nothing counted (link_write_log's own update, an FK set
-- null action, a superuser) never moves it backwards: greatest of the supplied and the old value.
-- organizer_app has no grant on the column.
create function para_set_activity_at() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    new.activity_at := now();
  elsif cardinality(meta_changed_fields(to_jsonb(old), to_jsonb(new))) > 0 then
    new.activity_at := now();
  else
    new.activity_at := greatest(new.activity_at, old.activity_at);
  end if;
  return new;
end $$;

-- Archive (ADR-021, para-model c.1): archived_by is the user who archived the row (app.user_id), set
-- when archived_at becomes non-null and cleared when it becomes null again; a client cannot set it.
create function archive_set_archived_by() returns trigger
language plpgsql as $$
begin
  if new.archived_at is null then
    new.archived_by := null;
  elsif tg_op = 'INSERT' or old.archived_at is null then
    -- a system change (0008, system_marks) keeps the supplied archiver (the migration copies a folder's)
    if tg_op = 'INSERT' or not system_marked(new.id) then
      new.archived_by := app_user_id();
    end if;
  else
    -- NULL passes so the FK action on delete set null (a superuser deleting a user row) can clear it
    new.archived_by := case when new.archived_by is null then null else old.archived_by end;
  end if;
  return new;
end $$;

-- The system-move marker (para-model c.2) is honoured only for the owner of the tables, i.e. inside
-- the security definer functions that delete forever (delete_forever, empty_trash, purge_trash, through
-- trash_remove_entry): any role can set app.system_move, but
-- organizer_app (or any other caller) setting it has no effect (the is_checkpoint pattern).
create function is_system_move() returns boolean
language sql stable set search_path = pg_catalog, public, pg_temp as $$
  select coalesce(current_setting('app.system_move', true), '') = 'on'
     and current_user = (select pg_catalog.pg_get_userbyid(relowner) from pg_catalog.pg_class
                          where oid = 'public.documents'::regclass)
$$;

-- True if the folder or a folder above it is archived (trashed or not). Not security definer: RLS
-- applies (the caller's own space).
create function folder_chain_archived(p_folder uuid) returns boolean
language sql stable set search_path = pg_catalog, public, pg_temp as $$
  with recursive up as (
    select f.id, f.parent_id, f.archived_at, 1 as depth from public.folders f where f.id = p_folder
    union all
    select f.id, f.parent_id, f.archived_at, up.depth + 1
      from public.folders f join up on f.id = up.parent_id
     where up.depth < 1000
  )
  select exists (select 1 from up where archived_at is not null)
$$;

-- t1_archived (para-model c.2): an effectively archived row (own archived_at, or for items and
-- folders an archived folder above it) is read only: an update that changes any metadata field other
-- than archived_at and deleted_at raises 55000 constraint archived (API 409 archived). Exemptions:
-- - home, folder_id, position and parent_id may change in the update that clears archived_at
--   (unarchive to the Inbox, c.4) or clears deleted_at (restore { toInbox: true }, d.2), and while
--   app.system_move is honoured (is_system_move: only the table owner, i.e. trash_remove_entry).
-- Not security definer on purpose: current_user is the real caller, so no client can forge the
-- system move.
create function archive_guard() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_old jsonb := to_jsonb(old);
  v_new jsonb := to_jsonb(new);
  v_folder uuid;
  v_changed text[];
begin
  if old.archived_at is null then
    v_folder := coalesce(v_old ->> 'folder_id', v_old ->> 'parent_id')::uuid;
    if v_folder is null or not public.folder_chain_archived(v_folder) then
      return new;
    end if;
  end if;
  select coalesce(array_agg(f), '{}') into v_changed
    from unnest(public.meta_changed_fields(v_old, v_new)) f
   where f not in ('archived_at', 'deleted_at');
  -- the card column (0011) makes no version, but an archived project or area is read only for it too
  if (v_old -> 'column') is distinct from (v_new -> 'column') then
    v_changed := array_append(v_changed, 'column');
  end if;
  -- archived_at may be cleared (unarchive), never moved to another time while archived
  if old.archived_at is not null and new.archived_at is not null
     and new.archived_at is distinct from old.archived_at then
    v_changed := array_append(v_changed, 'archived_at');
  end if;
  if (old.archived_at is not null and new.archived_at is null)
     or (old.deleted_at is not null and new.deleted_at is null)
     or public.is_system_move() then
    select coalesce(array_agg(f), '{}') into v_changed
      from unnest(v_changed) f
     where f not in ('home', 'folder_id', 'position', 'parent_id', 'column');
  end if;
  if cardinality(v_changed) > 0 then
    raise exception 'archived objects are read only (changed: %)', array_to_string(v_changed, ', ')
      using errcode = '55000', constraint = 'archived';
  end if;
  return new;
end $$;

-- t1_archived_place (para-model c.2): nothing new goes into an archived folder. On insert, and when
-- folder_id (items) or parent_id (folders) changes, a target folder whose chain is archived (not trashed:
-- folder_state 'archived') raises 55000 constraint archived (API 409). Only app.system_move (the table
-- owner: delete_forever, empty_trash, purge_trash) is exempt; unarchive and restore { toInbox } move to
-- the Inbox (no folder). The target folder is locked FOR KEY SHARE before its state is read.
-- Invoker: RLS applies to folder_state.
create function archive_place_check() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_col text := case when tg_table_name = 'folders' then 'parent_id' else 'folder_id' end;
  v_target uuid := (to_jsonb(new) ->> v_col)::uuid;
begin
  if v_target is null
     or (tg_op = 'UPDATE' and v_target is not distinct from (to_jsonb(old) ->> v_col)::uuid)
     or public.is_system_move() then
    return new;
  end if;
  -- FOR KEY SHARE first: archiving the folder locks it FOR UPDATE, so an insert or move into a folder
  -- whose archive is not yet committed waits for it and then sees it (READ COMMITTED)
  perform 1 from public.folders where id = v_target for key share;
  if public.folder_state(v_target) = 'archived' then
    raise exception 'an archived folder is read only' using errcode = '55000', constraint = 'archived';
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------- entity registry triggers (0006)

-- t0_entity (before insert on the six content tables): a new id gets its registry row (kind from
-- tg_argv[0]); an id that is already in the registry is refused (42501), so a plain INSERT can never
-- attach a second kind to an existing id. The one exception (0010): the new kind's row of a type
-- change while change_item_kind marks the id (kind_marks) and the registry row already has that kind.
create function entity_archive_guard() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
begin
  if new.title is not distinct from old.title
     and new.description is not distinct from old.description then
    return new;
  end if;
  if old.kind not in ('inbox', 'document', 'task', 'event') then
    return new;
  end if;
  if public.item_state(old.kind::text::public.entity_type, old.id) = 'archived' then
    raise exception 'archived objects are read only'
      using errcode = '55000', constraint = 'archived';
  end if;
  return new;
end $$;

create function entity_meta_bump() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_inserted boolean;
begin
  if new.title is not distinct from old.title
     and new.description is not distinct from old.description then
    return new;
  end if;
  if old.kind not in ('inbox', 'document', 'task', 'event') then
    return new;
  end if;
  if public.kind_marked(new.id) then
    return new;
  end if;
  insert into public.entity_meta_changes (txid, entity_id, old_title, old_description)
  values (txid_current(), new.id, old.title, old.description)
  on conflict (txid, entity_id) do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted then
    new.version := old.version + 1;
  end if;
  return new;
end $$;

create function entity_meta_flush() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_type public.entity_type;
begin
  if old.kind not in ('inbox', 'document', 'task', 'event') then
    return null;
  end if;
  if not exists (select 1 from public.entity_meta_changes m
                  where m.txid = txid_current() and m.entity_id = new.id) then
    return null;
  end if;
  v_type := new.kind::text::public.entity_type;
  -- Touch the live kind row so bump_version, write_revision and notify_change run once
  -- and consume the entity_meta_changes row.
  execute format('update public.%I set position = position where id = $1 and not dormant',
                 public.entity_table(v_type))
    using new.id;
  return null;
end $$;

create function entity_register() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_e public.entities;
begin
  select * into v_e from public.entities e where e.id = new.id;
  if v_e.id is not null then
    -- the new kind's row of a type change (0010): the registry row already has this kind
    if public.kind_marked(new.id) and v_e.kind = tg_argv[0]::public.entity_kind then
      return new;
    end if;
    -- a new item whose entities row (with title/description) was inserted first (0012)
    if v_e.kind = tg_argv[0]::public.entity_kind
       and v_e.space_id = new.space_id
       and v_e.version = 1
       and v_e.kind in ('inbox', 'document', 'task', 'event')
       and not exists (select 1 from public.documents x where x.id = new.id)
       and not exists (select 1 from public.tasks x where x.id = new.id)
       and not exists (select 1 from public.events x where x.id = new.id)
       and not exists (select 1 from public.inbox_entries x where x.id = new.id) then
      return new;
    end if;
    -- a dormant documents row created for another live item kind (0013)
    if tg_argv[0] = 'document'
       and new.dormant
       and v_e.space_id = new.space_id
       and v_e.kind in ('inbox', 'task', 'event') then
      return new;
    end if;
    raise exception 'this id is already an entity' using errcode = '42501', constraint = 'entity_exists';
  end if;
  insert into public.entities (id, space_id, kind) values (new.id, new.space_id, tg_argv[0]::public.entity_kind);
  return new;
end $$;

-- t9_entity_gone (after delete on the six content tables): the registry row goes with the id's last
-- kind row (a hard delete of a kind row, e.g. by the table owner), so no registry row is left without
-- one. Delete forever deletes the registry row itself (trash_remove_entry); then this finds nothing.
create function entity_unregister() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  delete from public.entities e
   where e.id = old.id
     and not exists (select 1 from public.documents x where x.id = old.id)
     and not exists (select 1 from public.tasks x where x.id = old.id)
     and not exists (select 1 from public.events x where x.id = old.id)
     and not exists (select 1 from public.inbox_entries x where x.id = old.id);
  return null;
end $$;

-- t1_entity_kind (before update of kind on entities): projects, areas and folders never change kind;
-- a switchable kind (inbox, document, task, event) only becomes another switchable kind. 55000.
create function entity_kind_guard() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
begin
  if new.kind is distinct from old.kind
     and (old.kind in ('project', 'area', 'folder') or new.kind in ('project', 'area', 'folder')) then
    raise exception 'the kind of a project, area or folder is immutable' using errcode = '55000',
      constraint = 'entity_kind_immutable';
  end if;
  return new;
end $$;

-- t2_entity_kind (after update of kind on entities; 0010, capture-classify.md 2.2): only while
-- change_item_kind marks the id (kind_marks; else 55000 entity_kind_change). Puts the old kind's row to
-- sleep (dormant, in the Inbox, no folder), then wakes the new kind's dormant row (its values,
-- overridden by the marked ones) or inserts it with the marked values, and sends the one notification
-- of the type change, {"type":"entity.kind_changed","id","spaceId","kind","version"}.
create function entity_kind_change() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_mark public.kind_marks;
  v_old_tbl text;
  v_new_tbl text;
  v_type public.entity_type := new.kind::text::public.entity_type;
  v_cols text[];
  v_set text;
  v_version int;
  v_exists boolean;
begin
  if new.kind is not distinct from old.kind then
    return null;
  end if;
  select * into v_mark from public.kind_marks m where m.txid = txid_current() and m.entity_id = new.id;
  if v_mark.entity_id is null then
    raise exception 'a kind changes only through change_item_kind' using errcode = '55000',
      constraint = 'entity_kind_change';
  end if;
  v_old_tbl := public.entity_table(old.kind::text::public.entity_type);
  v_new_tbl := public.entity_table(v_type);
  -- the old kind's row goes to sleep in the Inbox (no version, revision or notification: WHEN (not new.dormant))
  execute format('update public.%I set dormant = true, home = ''inbox'', folder_id = null
                   where id = $1 and not dormant', v_old_tbl) using new.id;
  -- the given values of the new kind's columns
  select coalesce(array_agg(c order by c), '{}') into v_cols
    from unnest(public.kind_change_columns(v_type)) c
   where v_mark.vals ? c;
  execute format('select exists (select 1 from public.%I where id = $1)', v_new_tbl) into v_exists using new.id;
  if v_exists then
    -- woken: its dormant values, overridden by the given ones (a document's text is never rewritten
    -- on a wake: collab owns it; only an insert sets content and plain_text)
    select coalesce(string_agg(format(', %I = r.%I', c, c), ''), '') into v_set from unnest(v_cols) c
     where not (v_type = 'document' and c in ('content', 'plain_text'));
    execute format('update public.%I t set dormant = false, home = ''inbox'', folder_id = null %s
                      from jsonb_populate_record(null::public.%I, $2) r
                     where t.id = $1 and t.dormant', v_new_tbl, v_set, v_new_tbl)
      using new.id, v_mark.vals;
  else
    -- first time: inserted with the given values (created_by: the item's creator, from the old row)
    execute format('insert into public.%I (id, space_id, created_by%s)
                    select $1, $2, (select o.created_by from public.%I o where o.id = $1)%s
                      from jsonb_populate_record(null::public.%I, $3) r',
                   v_new_tbl,
                   (select coalesce(string_agg(format(', %I', c), ''), '') from unnest(v_cols) c),
                   v_old_tbl,
                   (select coalesce(string_agg(format(', r.%I', c), ''), '') from unnest(v_cols) c),
                   v_new_tbl)
      using new.id, new.space_id, v_mark.vals;
  end if;
  select e.version into v_version from public.entities e where e.id = new.id;
  perform public.organizer_send_notify('organizer_changes', json_build_object(
    'type',    'entity.kind_changed',
    'id',      new.id,
    'spaceId', new.space_id,
    'kind',    new.kind,
    'version', v_version)::text);
  return null;
end $$;

-- t9_one_live (deferred constraint trigger on documents, tasks, events and entities): at commit, an
-- id of a switchable kind has exactly one live row, in the table of entities.kind; every other item
-- table's row of the id is dormant (capture-classify.md 2.2). A missing registry row (deleted in this
-- transaction) or a project, area or folder passes. 23514 entity_one_live.
create function entity_check_one_live() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_id uuid := case when tg_op = 'DELETE' then old.id else new.id end;
  v_kind public.entity_kind;
begin
  select e.kind into v_kind from public.entities e where e.id = v_id;
  if v_kind is null or v_kind in ('project', 'area', 'folder') then
    return null;
  end if;
  if exists (select 1 from public.documents x where x.id = v_id and not x.dormant) <> (v_kind = 'document')
     or exists (select 1 from public.tasks x where x.id = v_id and not x.dormant) <> (v_kind = 'task')
     or exists (select 1 from public.events x where x.id = v_id and not x.dormant) <> (v_kind = 'event')
     or exists (select 1 from public.inbox_entries x where x.id = v_id and not x.dormant) <> (v_kind = 'inbox') then
    raise exception 'an entity needs exactly one live row, of its kind' using errcode = '23514',
      constraint = 'entity_one_live';
  end if;
  return null;
end $$;

-- The columns change_item_kind writes on the new kind's row (the kind fields; never the place, the
-- state, the version or the authors). Documents: title and the text (content, plain_text; ydoc stays
-- null, collab seeds it from content on the first load).
create function kind_change_columns(p_type entity_type) returns text[]
language sql immutable set search_path = pg_catalog, public, pg_temp as $$
  select case p_type
    when 'inbox' then '{}'::text[]
    when 'document' then array['content', 'plain_text']
    when 'task' then array['status', 'completed_at', 'priority', 'assignee_id',
                           'due_date', 'repeat_rule', 'repeat_start', 'repeat_mode']
    when 'event' then array['all_day', 'start_local', 'end_local', 'start_date',
                            'end_date', 'timezone', 'rrule', 'exceptions', 'start_at', 'end_at',
                            'recurrence_end_at', 'location']
    else '{}'::text[]
  end
$$;

-- The registry kind of p_id, locked FOR SHARE (link_check: a concurrent change_item_kind, which locks the
-- row FOR UPDATE, is waited for and then seen). NULL when the id is not registered or not in a space the
-- caller (app.user_id) is a member of. Security definer: organizer_app has only SELECT on entities.
create function entity_kind_share(p_id uuid) returns entity_kind
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_kind entity_kind;
  v_space uuid;
begin
  -- membership first (no lock on a row of another space), then the share lock and the kind. A role
  -- session (organizer_app) needs app.user_id; only the owner or a superuser session (no SET ROLE:
  -- maintenance, purge, tests) reads the kind without it.
  select e.space_id into v_space from entities e where e.id = p_id;
  if v_space is null then
    return null;
  end if;
  if app_user_id() is null then
    if current_setting('role') <> 'none' then
      return null;
    end if;
  elsif not has_role(v_space, 'viewer') then
    return null;
  end if;
  select e.kind into v_kind from entities e where e.id = p_id for share;
  return v_kind;
end $$;

-- The type change of an item (capture-classify.md 2.2, 5.2, 5.4, 7; ADR-030, ADR-033, ADR-035). The API
-- locks the live row, checks baseVersion, computes the values of the new kind's row (carry-over the
-- first time, the request's fields; DB column names, only kind_change_columns are used) and calls this
-- in the same transaction. Checks, in this order: p_kind an item kind (22023 invalid_kind); the id
-- registered and the caller a member (P0002 not_found); an item kind (22023 not_an_item); not trashed
-- (P0002 not_found); editor or owner (42501); not archived, itself or by its folder chain (55000
-- archived); p_base_version not above (22023 base_version_ahead) nor below (22023 base_version_stale)
-- entities.version. The same kind: nothing changes. Then: kind_marks (and, for p_restore_version, a
-- restore_marks row; the values are then the snapshot's of that version of p_kind, P0002
-- revision_not_found otherwise), entities.kind = p_kind and kind_changed_at = now() (t2_entity_kind:
-- the old row sleeps, the new one is woken or inserted in the Inbox; one revision, version + 1, one
-- entity.kind_changed), and the marks are removed. Links are untouched. Returns the new version.
create function change_item_kind(p_id uuid, p_kind entity_type, p_base_version int, p_values jsonb,
                                 p_restore_version int default null)
returns int
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_e entities;
  v_from entity_type;
  v_state text;
  v_home item_home;
  v_vals jsonb := coalesce(p_values, '{}'::jsonb);
  v_new_title text;
  v_new_desc text;
begin
  -- markers a caller may have forged are never honoured here
  perform set_config('app.system_move', '', true);
  perform set_config('app.completing', '', true);
  perform set_config('app.checkpoint', '', true);
  if p_kind is null or p_kind not in ('inbox', 'document', 'task', 'event') then
    raise exception 'not an item kind' using errcode = '22023', constraint = 'invalid_kind';
  end if;
  if jsonb_typeof(v_vals) <> 'object' then
    raise exception 'values must be an object' using errcode = '22023', constraint = 'invalid_kind';
  end if;
  select * into v_e from entities where id = p_id for update;
  if v_e.id is null or not has_role(v_e.space_id, 'viewer') then
    raise exception 'not found' using errcode = 'P0002', constraint = 'not_found';
  end if;
  if v_e.kind not in ('inbox', 'document', 'task', 'event') then
    raise exception 'not an item' using errcode = '22023', constraint = 'not_an_item';
  end if;
  v_from := v_e.kind::text::entity_type;
  v_state := item_state(v_from, p_id);
  if v_state is null or v_state not in ('live', 'archived') then
    raise exception 'not found' using errcode = 'P0002', constraint = 'not_found';
  end if;
  if not has_role(v_e.space_id, 'editor') then
    raise exception 'only an editor or owner changes the type' using errcode = '42501';
  end if;
  if v_state = 'archived' then
    raise exception 'archived objects are read only' using errcode = '55000', constraint = 'archived';
  end if;
  if p_base_version is null or p_base_version > v_e.version then
    raise exception 'baseVersion is ahead' using errcode = '22023', constraint = 'base_version_ahead';
  end if;
  if p_base_version < v_e.version then
    raise exception 'changed since baseVersion' using errcode = '22023', constraint = 'base_version_stale';
  end if;
  if v_from = p_kind then
    return v_e.version;
  end if;
  execute format('select home from %I where id = $1 and not dormant', entity_table(v_from))
    into v_home using p_id;
  if p_restore_version is not null then
    select r.snapshot into v_vals from revisions r
     where r.entity_id = p_id and r.entity_type = p_kind and r.version = p_restore_version;
    if v_vals is null then
      raise exception 'revision not found' using errcode = 'P0002', constraint = 'revision_not_found';
    end if;
    insert into restore_marks (txid, entity_type, entity_id, version)
    values (txid_current(), p_kind, p_id, p_restore_version)
    on conflict (txid, entity_type, entity_id) do update set version = excluded.version;
    -- Old-shape snapshots (before 0012): inbox used 'text', document had no 'description'
    v_new_title := coalesce(v_vals ->> 'title', v_e.title);
    v_new_desc := coalesce(
      v_vals ->> 'description',
      case when p_kind = 'inbox' then v_vals ->> 'text' end,
      case when p_kind = 'document' then '' end,
      v_e.description
    );
  else
    v_new_title := case when v_vals ? 'title' then coalesce(v_vals ->> 'title', '') else v_e.title end;
    v_new_desc := case when v_vals ? 'description' then coalesce(v_vals ->> 'description', '') else v_e.description end;
  end if;
  insert into kind_marks (txid, entity_id, from_kind, from_home, vals)
  values (txid_current(), p_id, v_e.kind, v_home, v_vals);
  update entities
     set kind = p_kind::text::entity_kind,
         kind_changed_at = now(),
         title = v_new_title,
         description = v_new_desc
   where id = p_id;
  delete from kind_marks where txid = txid_current() and entity_id = p_id;
  delete from restore_marks where txid = txid_current() and entity_id = p_id;
  return (select e.version from entities e where e.id = p_id);
end $$;

-- The values of the dormant row of p_kind of item p_id (DB column names, kind_change_columns only), or
-- NULL when there is none: the API merges a type change's fields over them (an event's derived instants
-- are computed from the merged values). Same checks as change_item_kind up to the role (P0002, 42501).
create function item_dormant_values(p_id uuid, p_kind entity_type) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_e entities;
  v_row jsonb;
begin
  select * into v_e from entities where id = p_id;
  if v_e.id is null or not has_role(v_e.space_id, 'viewer') then
    raise exception 'not found' using errcode = 'P0002', constraint = 'not_found';
  end if;
  if not has_role(v_e.space_id, 'editor') then
    raise exception 'only an editor or owner changes the type' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('inbox', 'document', 'task', 'event') then
    return null;
  end if;
  execute format('select to_jsonb(x) from %I x where x.id = $1 and x.dormant', entity_table(p_kind))
    into v_row using p_id;
  if v_row is null then
    return null;
  end if;
  return (select jsonb_object_agg(k, v_row -> k) from unnest(kind_change_columns(p_kind)) k);
end $$;

-- The version of a registry id (ADR-035), called only by bump_version (a trigger: refused at trigger
-- depth 0, so no client can bump a version by calling it): locks the registry row (the UPDATE takes it
-- FOR NO KEY UPDATE, so concurrent writes of one id across its kinds are serialised and foreign-key
-- checks are not blocked), adds 1 and returns the new version, which bump_version copies to the row.
-- Under the API (app.user_id set) the caller must be an editor or owner of the id's space (42501);
-- without app.user_id (collab checkpoints, maintenance as the table owner) the trigger depth suffices.
create function entity_bump_version(p_id uuid) returns int
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_version int;
  v_space uuid;
begin
  if pg_catalog.pg_trigger_depth() = 0 then
    raise exception 'entity_bump_version is called only by bump_version' using errcode = '42501';
  end if;
  update public.entities set version = version + 1 where id = p_id
  returning version, space_id into v_version, v_space;
  if v_version is null then
    raise exception 'entity % is not in the registry', p_id using errcode = 'P0002';
  end if;
  if public.app_user_id() is not null and not public.has_role(v_space, 'editor') then
    raise exception 'only an editor or owner writes this entity' using errcode = '42501';
  end if;
  return v_version;
end $$;

create function bump_version() returns trigger
language plpgsql as $$
declare
  v_old jsonb;
  v_new jsonb;
  v_bump boolean;
  v_meta_pending boolean := false;
begin
  if tg_op = 'INSERT' then
    if tg_table_name in ('documents', 'tasks', 'events', 'inbox_entries') and kind_marked(new.id) then
      new.version := entity_bump_version(new.id);
      new.created_at := now();
      new.updated_at := now();
      new.updated_by := coalesce(app_user_id(), new.created_by);
      return new;
    end if;
    new.version := 1;
    new.created_at := now();
    new.updated_at := now();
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
  if not v_bump and tg_table_name in ('documents', 'tasks', 'events', 'inbox_entries') then
    v_bump := kind_marked(new.id);
  end if;
  if tg_table_name in ('documents', 'tasks', 'events', 'inbox_entries') then
    v_meta_pending := entity_meta_pending(new.id);
    if v_meta_pending then
      v_bump := true;
    end if;
  end if;

  if v_bump then
    if tg_table_name = 'spaces' then
      new.version := old.version + 1;
    elsif v_meta_pending then
      select e.version into new.version from entities e where e.id = new.id;
    else
      new.version := entity_bump_version(new.id);
    end if;
    new.updated_at := now();
    if tg_table_name <> 'spaces' and system_marked(new.id) then
      new.updated_by := old.updated_by;
    else
      new.updated_by := coalesce(app_user_id(), old.updated_by);
    end if;
  else
    new.version := old.version;
    new.updated_at := old.updated_at;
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
  v_mark kind_marks;
  v_meta entity_meta_changes;
  v_e entities;
  v_cp boolean := false;
begin
  if coalesce((v_new ->> 'dormant')::boolean, false) then return null; end if;
  if v_type in ('document', 'task', 'event', 'inbox') then
    select * into v_mark from kind_marks m where m.txid = txid_current() and m.entity_id = new.id;
    select * into v_e from entities e where e.id = new.id;
    v_new := v_new || jsonb_build_object('title', v_e.title, 'description', v_e.description);
  end if;
  if v_type = 'document' and tg_op = 'UPDATE' then
    v_cp := is_checkpoint() and coalesce((to_jsonb(old) ->> 'has_unversioned_changes')::boolean, false)
            and not coalesce((v_new ->> 'has_unversioned_changes')::boolean, true);
  end if;
  if tg_op = 'UPDATE' then
    if new.version = old.version then return null; end if;
    v_old := to_jsonb(old);
    v_changed := meta_changed_fields(v_old, to_jsonb(new));
    if v_type in ('document', 'task', 'event', 'inbox') then
      delete from entity_meta_changes m
       where m.txid = txid_current() and m.entity_id = new.id
      returning * into v_meta;
      if v_meta.entity_id is not null then
        if v_e.title is distinct from v_meta.old_title then
          v_changed := array_append(v_changed, 'title');
        end if;
        if v_e.description is distinct from v_meta.old_description then
          v_changed := array_append(v_changed, 'description');
        end if;
      end if;
    end if;
    if v_cp
       and (content_changed(v_old, v_new)
            or coalesce((v_old ->> 'has_unversioned_changes')::boolean, false)) then
      v_changed := array_append(v_changed, 'content');
    end if;
  end if;
  if v_mark.entity_id is not null then
    if tg_op = 'INSERT' then
      v_changed := coalesce((select array_agg(c order by c) from unnest(kind_change_columns(v_type)) c
                              where v_mark.vals ? c and v_new ->> c is not null
                                and c not in ('completed_at', 'start_at', 'end_at',
                                              'recurrence_end_at')), '{}');
    end if;
    v_changed := array_append(v_changed, 'kind');
    if v_mark.from_home <> 'inbox' and not ('home' = any (v_changed)) then
      v_changed := array_append(v_changed, 'home');
    end if;
  end if;

  if tg_op = 'UPDATE' or v_mark.entity_id is not null then
    select m.version into v_restored from restore_marks m
     where m.txid = txid_current() and m.entity_type = v_type and m.entity_id = new.id;
  end if;

  v_op := case
    when v_restored is not null then 'restore'
    when v_mark.entity_id is not null then 'update'
    when tg_op = 'INSERT' then 'create'
    when old.deleted_at is null and new.deleted_at is not null then 'delete'
    when old.deleted_at is not null and new.deleted_at is null then 'restore'
    else 'update'
  end;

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

  if v_cp then
    v_created_by := nullif(current_setting('app.revision_created_by', true), '')::uuid;
    v_contributors := v_authors;
  else
    v_created_by := coalesce(app_user_id(), new.updated_by);
    v_contributors := array_remove(array[v_created_by], null);
  end if;

  if tg_op = 'UPDATE' and system_marked(new.id) then
    v_source := 'system';
    v_authors := '{}';
    v_contributors := '{}';
    v_created_by := null;
  end if;

  insert into revisions (space_id, entity_type, entity_id, version, op, snapshot, content,
                         changed_fields, author_ids, contributor_ids, created_by, source, restored_from)
  values (new.space_id, v_type, new.id, new.version, v_op,
          v_new - 'ydoc' - 'has_unversioned_changes' - 'unversioned_contributor_ids'
                - 'content' - 'plain_text' - 'content_updated_at',
          case when v_type = 'document' and v_cp then v_new -> 'content' end,
          v_changed, v_authors, v_contributors, v_created_by, v_source, v_restored);
  return null;
end $$;

-- Items: home_changed_at is the time the item arrived in its home (Inbox order, newest first). Set on
-- insert and whenever home changes; a client cannot set it otherwise.
create function item_set_home_changed_at() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' or new.home is distinct from old.home
     or (to_jsonb(new) ->> 'dormant') is distinct from (to_jsonb(old) ->> 'dormant') then
    new.home_changed_at := now();
  else
    new.home_changed_at := old.home_changed_at;
  end if;
  return new;
end $$;

-- Events (para-model f.2): the zone must be one PostgreSQL knows (22023 unknown_timezone, API 400) and
-- the derived instants present (22023 event_fields, API 400). The instants themselves are the API's
-- (@organizer/rules, the expansion's zone code); the field shape is CHECK events_shape_check.
create function event_check() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  begin
    perform now() at time zone new.timezone;
  exception when invalid_parameter_value then
    raise exception 'unknown time zone %', new.timezone
      using errcode = '22023', constraint = 'unknown_timezone';
  end;
  if new.start_at is null or new.end_at is null then
    raise exception 'start_at and end_at are computed by the API'
      using errcode = '22023', constraint = 'event_fields';
  end if;
  return new;
end $$;
create trigger t0_event_check before insert or update on events
  for each row execute function event_check();

-- Attach to the seven entity tables. Triggers fire in alphabetical order of their names.
do $$
declare
  t text;
  k text;
begin
  foreach t in array array['spaces', 'projects', 'areas', 'folders', 'documents', 'tasks', 'events'] loop
    k := case t when 'spaces' then 'space' when 'projects' then 'project' when 'areas' then 'area'
                when 'folders' then 'folder' when 'documents' then 'document' when 'tasks' then 'task'
                else 'event' end;
    execute format('create trigger t1_guard before update on %I for each row execute function guard_immutable()', t);
    execute format('create trigger t2_trash before insert or update on %I for each row execute function trash_set_deleted_by()', t);
    if t in ('documents', 'tasks', 'events') then
      -- a dormant row makes no version and no revision (0006, capture-classify.md 2.2): the UPDATE
      -- firings carry WHEN (not new.dormant), INSERT fires as before
      execute format('create trigger t3_bump before insert on %I for each row execute function bump_version()', t);
      execute format('create trigger t3_bump_update before update on %I for each row when (not new.dormant) execute function bump_version()', t);
      execute format('create trigger t9_revision after insert on %I for each row execute function write_revision(%L)', t, k);
      execute format('create trigger t9_revision_update after update on %I for each row when (not new.dormant) execute function write_revision(%L)', t, k);
    else
      execute format('create trigger t3_bump before insert or update on %I for each row execute function bump_version()', t);
      execute format('create trigger t9_revision after insert or update on %I for each row execute function write_revision(%L)', t, k);
    end if;
  end loop;
  foreach t in array array['documents', 'tasks', 'events'] loop
    execute format('create trigger t2_home before insert or update on %I for each row execute function item_set_home_changed_at()', t);
  end loop;
  -- the entity registry (0006, ADR-029): register on insert, unregister with the id's last kind row
  foreach t in array array['projects', 'areas', 'folders', 'documents', 'tasks', 'events'] loop
    execute format('create trigger t0_entity before insert on %I for each row execute function entity_register(%L)',
                   t, rtrim(t, 's'));
    execute format('create trigger t9_entity_gone after delete on %I for each row execute function entity_unregister()', t);
  end loop;
  -- exactly one live row per switchable id, checked at commit (capture-classify.md 2.2)
  foreach t in array array['documents', 'tasks', 'events'] loop
    execute format('create constraint trigger t9_one_live after insert or update of dormant or delete on %I deferrable initially deferred for each row execute function entity_check_one_live()', t);
  end loop;
  -- archive (ADR-021): the six content tables, not spaces
  foreach t in array array['projects', 'areas', 'folders', 'documents', 'tasks', 'events'] loop
    execute format('create trigger t1_archived before update on %I for each row execute function archive_guard()', t);
    execute format('create trigger t2_archive before insert or update on %I for each row execute function archive_set_archived_by()', t);
  end loop;
  foreach t in array array['folders', 'documents', 'tasks', 'events'] loop
    execute format('create trigger t1_archived_place before insert or update of %I on %I for each row execute function archive_place_check()',
                   case t when 'folders' then 'parent_id' else 'folder_id' end, t);
  end loop;
end $$;

create trigger t1_archived before update of title, description on entities
  for each row execute function entity_archive_guard();
create trigger t3_entity_meta before update of title, description on entities
  for each row execute function entity_meta_bump();
create constraint trigger t9_entity_revision after update of title, description on entities
  deferrable initially deferred for each row execute function entity_meta_flush();
create trigger t1_entity_kind before update of kind on entities
  for each row execute function entity_kind_guard();
create trigger t2_entity_kind after update of kind on entities
  for each row execute function entity_kind_change();
create constraint trigger t9_one_live after insert or update of kind on entities
  deferrable initially deferred for each row execute function entity_check_one_live();

create trigger t2_content before update on documents for each row execute function document_content_guard();
create trigger t2_completed before insert or update on tasks for each row execute function task_set_completed_by();
create trigger t2_activity before insert or update on projects for each row execute function para_set_activity_at();
create trigger t2_activity before insert or update on areas for each row execute function para_set_activity_at();

-- t1_assignee (D5, para-model i.9): an assignee that is set (insert) or changed (update) to a non-null
-- user must be a current member of the task's space: else 23514 constraint not_a_member (API 422). The
-- membership row is locked FOR KEY SHARE, so a concurrent removal waits (and the removal of a member
-- who was just assigned keeps the task assigned to a former member, D5). An unchanged assignee who left
-- stays valid, so other fields can still be edited. Security definer: reads space_members of the row's
-- space whatever the caller (the caller's own access is RLS's job).
create function task_check_assignee() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if new.assignee_id is null
     or (tg_op = 'UPDATE' and new.assignee_id is not distinct from old.assignee_id) then
    return new;
  end if;
  perform 1 from space_members
   where space_id = new.space_id and user_id = new.assignee_id for key share;
  if not found then
    raise exception 'the assignee is not a member of the space' using errcode = '23514',
      constraint = 'not_a_member';
  end if;
  return new;
end $$;
create trigger t1_assignee before insert or update of assignee_id on tasks
  for each row execute function task_check_assignee();

-- The completion marker (routines, para-model e.3, e.4) is honoured only for the owner of the tables,
-- i.e. inside the security definer functions complete_task and undo_task_completion: any role can set
-- app.completing, but organizer_app (or any other caller) setting it has no effect (the
-- is_system_move pattern). A marker the caller forged before calling another security definer function
-- would be honoured there, so every other one that writes tasks (delete_forever, empty_trash,
-- delete_space_forever, purge_trash, trash_remove_entry) clears it on entry, as it clears
-- app.system_move.
create function is_completing() returns boolean
language sql stable set search_path = pg_catalog, public, pg_temp as $$
  select coalesce(current_setting('app.completing', true), '') = 'on'
     and current_user = (select pg_catalog.pg_get_userbyid(relowner) from pg_catalog.pg_class
                          where oid = 'public.tasks'::regclass)
$$;

-- t1_routine (para-model e.1, e.3; TK-09, TK-10): outside complete_task and undo_task_completion
-- (is_completing), which write exact values,
-- - repeat_count resets to 0 when repeat_rule or repeat_start changes (also when the rule is removed);
-- - a routine (repeat_rule not null after the change) cannot become done: insert with status done,
--   or status changed to done, raises 23514 constraint use_complete (API 422 use_complete; complete it
--   with POST /api/tasks/:id/complete). Setting a rule on a task that is already done is allowed.
-- Not security definer: current_user is the real caller, so no client can forge the marker.
create function task_routine_guard() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
begin
  if public.is_completing() then
    return new;
  end if;
  if new.repeat_rule is not null and new.status = 'done'
     and (tg_op = 'INSERT' or old.status <> 'done') then
    raise exception 'a repeating task is completed with complete_task' using errcode = '23514',
      constraint = 'use_complete';
  end if;
  return new;
end $$;
create trigger t1_routine before insert or update on tasks
  for each row execute function task_routine_guard();

-- The caller may edit the task (para-model e.3, e.4): P0002 not_found unless visible (not trashed,
-- itself or by its folder chain or space, and a member), 42501 for a viewer, 55000 archived when it
-- is archived (itself or under an archived folder). Security definer helpers' own check (they bypass
-- RLS as the table owner).
create function task_require_editable(p_task uuid) returns uuid
language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_space uuid;
  v_state text;
begin
  select space_id into v_space from tasks where id = p_task and not dormant;
  if v_space is null or not has_role(v_space, 'viewer') then
    raise exception 'not found' using errcode = 'P0002', constraint = 'not_found';
  end if;
  v_state := item_state('task', p_task);
  if v_state is null or v_state not in ('live', 'archived')
     or not exists (select 1 from spaces s where s.id = v_space and s.deleted_at is null) then
    raise exception 'not found' using errcode = 'P0002', constraint = 'not_found';
  end if;
  if not has_role(v_space, 'editor') then
    raise exception 'only an editor or owner can complete a task' using errcode = '42501';
  end if;
  if v_state = 'archived' then
    raise exception 'archived objects are read only' using errcode = '55000', constraint = 'archived';
  end if;
  return v_space;
end $$;

-- Task journal functions (ADR-041, docs/architecture/task-log.md)
create function complete_task(p_task uuid, p_base_version int) returns uuid
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_space uuid := task_require_editable(p_task);
  v_task tasks;
  v_version int;
  v_id uuid;
begin
  select * into v_task from tasks where id = p_task and not dormant for no key update;
  if p_base_version > v_task.version then
    raise exception 'baseVersion is ahead' using errcode = '22023', constraint = 'base_version_ahead';
  end if;
  if p_base_version < v_task.version then
    raise exception 'changed since baseVersion' using errcode = '22023', constraint = 'base_version_stale';
  end if;
  update task_log
     set ended_at = greatest(now(), started_at + interval '1 millisecond')
   where space_id = v_space and task_id = p_task and kind = 'time' and ended_at is null;
  if v_task.repeat_rule is null then
    perform set_config('app.completing', 'on', true);
    update tasks set status = 'done', completed_at = now(), completed_by = app_user_id()
     where id = p_task and not dormant returning version into v_version;
    perform set_config('app.completing', '', true);
    insert into task_log (space_id, task_id, kind, user_id, from_status, to_status, task_version)
    values (v_space, p_task, 'completion', app_user_id(), v_task.status, 'done', v_version)
    returning id into v_id;
  else
    insert into task_log (space_id, task_id, kind, user_id, due_date, task_version)
    values (v_space, p_task, 'completion', app_user_id(), v_task.due_date, v_task.version)
    returning id into v_id;
  end if;
  update task_log
     set completion_id = v_id
   where space_id = v_space and task_id = p_task and kind = 'time' and completion_id is null;
  return v_id;
end $$;

create function close_task_period(p_task uuid, p_base_version int, p_next_due date, p_ended boolean)
returns uuid
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_space uuid := task_require_editable(p_task);
  v_task tasks;
  v_version int;
  v_id uuid;
begin
  select * into v_task from tasks where id = p_task and not dormant for no key update;
  if v_task.repeat_rule is null then
    raise exception 'not a routine' using errcode = '22023', constraint = 'not_a_routine';
  end if;
  if p_base_version > v_task.version then
    raise exception 'baseVersion is ahead' using errcode = '22023', constraint = 'base_version_ahead';
  end if;
  if p_base_version < v_task.version then
    raise exception 'changed since baseVersion' using errcode = '22023', constraint = 'base_version_stale';
  end if;
  if not coalesce(p_ended, false) and p_next_due is null then
    raise exception 'next due date required' using errcode = '22023', constraint = 'next_due_required';
  end if;
  perform set_config('app.completing', 'on', true);
  if coalesce(p_ended, false) then
    update tasks set status = 'done', completed_at = now(), completed_by = app_user_id(),
                     repeat_rule = null
     where id = p_task and not dormant returning version into v_version;
  else
    update tasks set due_date = p_next_due, status = 'todo', completed_at = null,
                     completed_by = null
     where id = p_task and not dormant returning version into v_version;
  end if;
  perform set_config('app.completing', '', true);
  insert into task_log (space_id, task_id, kind, user_id, due_date, next_due_date,
                        before_state, task_version)
  values (v_space, p_task, 'period_closed', app_user_id(), v_task.due_date,
          case when coalesce(p_ended, false) then null else p_next_due end,
          jsonb_build_object('status', v_task.status, 'due_date', v_task.due_date,
                             'completed_at', v_task.completed_at, 'completed_by', v_task.completed_by,
                             'repeat_rule', v_task.repeat_rule, 'repeat_start', v_task.repeat_start),
          v_version)
  returning id into v_id;
  return v_id;
end $$;

create function undo_task_period_close(p_entry uuid, p_base_version int) returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_entry task_log;
  v_task tasks;
  v_b jsonb;
begin
  select * into v_entry from task_log
   where id = p_entry and kind = 'period_closed' and voided_at is null
   for update;
  if v_entry.id is null then
    raise exception 'period close entry not found' using errcode = 'P0002', constraint = 'not_found';
  end if;
  perform task_require_editable(v_entry.task_id);
  select * into v_task from tasks where id = v_entry.task_id and not dormant for no key update;
  if p_base_version > v_task.version then
    raise exception 'baseVersion is ahead' using errcode = '22023', constraint = 'base_version_ahead';
  end if;
  if p_base_version < v_task.version or v_task.version <> v_entry.task_version then
    raise exception 'task changed since period close' using errcode = '22023',
      constraint = 'base_version_stale';
  end if;
  v_b := v_entry.before_state;
  perform set_config('app.completing', 'on', true);
  update tasks set status = (v_b ->> 'status')::task_status,
                   due_date = (v_b ->> 'due_date')::date,
                   completed_at = (v_b ->> 'completed_at')::timestamptz,
                   completed_by = (v_b ->> 'completed_by')::uuid,
                   repeat_rule = v_b ->> 'repeat_rule',
                   repeat_start = (v_b ->> 'repeat_start')::date
   where id = v_entry.task_id and not dormant;
  perform set_config('app.completing', '', true);
  update task_log set voided_at = now(), voided_by = app_user_id()
   where id = p_entry;
end $$;

create function undo_task_completion(p_entry uuid) returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_entry task_log;
  v_rule text;
begin
  select * into v_entry from task_log
   where id = p_entry and kind = 'completion' and voided_at is null
   for update;
  if v_entry.id is null then
    raise exception 'completion not found' using errcode = 'P0002', constraint = 'not_found';
  end if;
  perform task_require_editable(v_entry.task_id);
  select repeat_rule into v_rule from tasks where id = v_entry.task_id and not dormant;
  if v_rule is null then
    raise exception 'not a routine' using errcode = '22023', constraint = 'not_a_routine';
  end if;
  update task_log set voided_at = now(), voided_by = app_user_id()
   where id = p_entry;
  update task_log set completion_id = null
   where space_id = v_entry.space_id and task_id = v_entry.task_id and completion_id = p_entry;
end $$;

create function start_task_timer(p_task uuid) returns uuid
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_space uuid := task_require_editable(p_task);
  v_now timestamptz := now();
  v_id uuid;
begin
  insert into task_log (space_id, task_id, kind, user_id, occurred_at, source, started_at, ended_at)
  values (v_space, p_task, 'time', app_user_id(), v_now, 'timer', v_now, null)
  returning id into v_id;
  return v_id;
end $$;

create function stop_task_timer(p_entry uuid, p_at timestamptz default null) returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_entry task_log;
begin
  select * into v_entry from task_log
   where id = p_entry and kind = 'time' and source = 'timer'
     and ended_at is null and user_id = app_user_id()
   for update;
  if v_entry.id is null then
    raise exception 'running timer not found' using errcode = 'P0002', constraint = 'not_found';
  end if;
  perform task_require_editable(v_entry.task_id);
  update task_log
     set ended_at = coalesce(p_at, greatest(now(), v_entry.started_at + interval '1 millisecond'))
   where id = p_entry;
end $$;

create function log_event_time(p_event uuid, p_task uuid) returns uuid
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_space uuid := task_require_editable(p_task);
  v_event events;
  v_id uuid;
begin
  select * into v_event from events
   where id = p_event and space_id = v_space and not dormant and deleted_at is null;
  if v_event.id is null then
    raise exception 'event not found' using errcode = 'P0002', constraint = 'not_found';
  end if;
  insert into task_log (space_id, task_id, kind, user_id, occurred_at, source,
                        started_at, ended_at, event_id)
  values (v_space, p_task, 'time', app_user_id(), v_event.start_at, 'event',
          v_event.start_at, v_event.end_at, p_event)
  returning id into v_id;
  return v_id;
end $$;

create function task_log_status_change() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_id uuid;
  v_prev uuid;
begin
  if coalesce(current_setting('app.completing', true), '') = 'on' then
    return null;
  end if;
  if new.repeat_rule is null and new.status = 'done' then
    update task_log
       set ended_at = greatest(now(), started_at + interval '1 millisecond')
     where space_id = new.space_id and task_id = new.id and kind = 'time' and ended_at is null;
    insert into task_log (space_id, task_id, kind, user_id, from_status, to_status, task_version)
    values (new.space_id, new.id, 'completion', app_user_id(), old.status, 'done', new.version)
    returning id into v_id;
    update task_log
       set completion_id = v_id
     where space_id = new.space_id and task_id = new.id and kind = 'time' and completion_id is null;
  elsif new.repeat_rule is null and old.status = 'done' and new.status <> 'done' then
    insert into task_log (space_id, task_id, kind, user_id, from_status, to_status, task_version)
    values (new.space_id, new.id, 'status', app_user_id(), 'done', new.status, new.version);
    select id into v_prev from task_log
     where space_id = new.space_id and task_id = new.id
       and kind = 'completion' and voided_at is null
     order by occurred_at desc, id desc
     limit 1;
    if v_prev is not null then
      update task_log set voided_at = now(), voided_by = app_user_id()
       where id = v_prev;
      update task_log set completion_id = null
       where space_id = new.space_id and task_id = new.id and completion_id = v_prev;
    end if;
  else
    insert into task_log (space_id, task_id, kind, user_id, from_status, to_status, task_version)
    values (new.space_id, new.id, 'status', app_user_id(), old.status, new.status, new.version);
  end if;
  return null;
end $$;

create trigger t9_task_log_status
  after update of status on tasks
  for each row
  when (old.status is distinct from new.status and not new.dormant)
  execute function task_log_status_change();

-- Live updates: one notification per changed row on channel organizer_changes.
-- The API LISTENs and forwards it over Server-Sent Events; the client refetches.
-- The payload carries no row data (NOTIFY payloads are limited to 8000 bytes), only exactly
-- {"type": "<kind>.<op>", "id", "spaceId", "version"}:
--   kind: space, project, area, folder, document, task, event; member, invite (below).
--   op: created (INSERT), deleted (deleted_at null -> set, or a hard DELETE such as purge_trash),
--       restored (deleted_at set -> null), archived (archived_at null -> set), unarchived
--       (archived_at set -> null; the six content kinds, ADR-021), updated (any other metadata change).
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
  end if;
  -- a dormant row never notifies (0010: also its insert and its delete, e.g. by delete forever); the new
  -- kind's row of a type change neither (only entity.kind_changed, from t2_entity_kind)
  if coalesce((v_row ->> 'dormant')::boolean, false) then
    return null;
  end if;
  if tg_op <> 'DELETE' and v_kind in ('document', 'task', 'event', 'inbox')
     and public.kind_marked(new.id) then
    return null;
  end if;
  if tg_op <> 'DELETE' then
    if tg_op = 'INSERT' then
      v_op := 'created';
    elsif cardinality(public.meta_changed_fields(to_jsonb(old), v_row)) = 0
          and (v_row -> 'version') is not distinct from (to_jsonb(old) -> 'version')
          -- a card column change alone (0011: no version) still notifies <kind>.updated
          and (v_row -> 'column') is not distinct from (to_jsonb(old) -> 'column') then
      return null;
    elsif old.deleted_at is null and new.deleted_at is not null then
      v_op := 'deleted';
    elsif old.deleted_at is not null and new.deleted_at is null then
      v_op := 'restored';
    elsif (to_jsonb(old) ->> 'archived_at') is null and (v_row ->> 'archived_at') is not null then
      v_op := 'archived';
    elsif (to_jsonb(old) ->> 'archived_at') is not null and (v_row ->> 'archived_at') is null then
      v_op := 'unarchived';
    else
      v_op := 'updated';
    end if;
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

create function notify_task_log_change() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_row jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_op text := case tg_op when 'INSERT' then 'created'
                          when 'UPDATE' then 'updated' else 'deleted' end;
begin
  perform public.organizer_send_notify('organizer_changes', json_build_object(
    'type',    'task_log.' || v_op,
    'spaceId', v_row -> 'space_id',
    'taskId',  v_row -> 'task_id',
    'entryId', v_row -> 'id')::text);
  return null;
end $$;

create trigger t9_notify after insert or update or delete on task_log
  for each row execute function notify_task_log_change();

do $$
declare
  t text;
begin
  foreach t in array array['spaces', 'projects', 'areas', 'folders'] loop
    execute format('create trigger t9_notify after insert or update or delete on %I for each row execute function notify_change(%L)',
                   t, case t when 'spaces' then 'space' when 'projects' then 'project' when 'areas' then 'area'
                             else 'folder' end);
  end loop;
  -- a dormant row sends no notification (0006): the UPDATE firing carries WHEN (not new.dormant)
  foreach t in array array['documents', 'tasks', 'events'] loop
    execute format('create trigger t9_notify after insert or delete on %I for each row execute function notify_change(%L)',
                   t, rtrim(t, 's'));
    execute format('create trigger t9_notify_update after update on %I for each row when (not new.dormant) execute function notify_change(%L)',
                   t, rtrim(t, 's'));
  end loop;
end $$;

-- Inbox entries (0009): the item triggers of documents, tasks and events (their names and order),
-- kind `inbox`, table inbox_entries. No t1_archived_place: an inbox entry never has a folder.
create trigger t0_entity before insert on inbox_entries for each row execute function entity_register('inbox');
create trigger t1_guard before update on inbox_entries for each row execute function guard_immutable();
create trigger t1_archived before update on inbox_entries for each row execute function archive_guard();
create trigger t2_archive before insert or update on inbox_entries for each row execute function archive_set_archived_by();
create trigger t2_home before insert or update on inbox_entries for each row execute function item_set_home_changed_at();
create trigger t2_trash before insert or update on inbox_entries for each row execute function trash_set_deleted_by();
create trigger t3_bump before insert on inbox_entries for each row execute function bump_version();
create trigger t3_bump_update before update on inbox_entries for each row when (not new.dormant) execute function bump_version();
create trigger t9_entity_gone after delete on inbox_entries for each row execute function entity_unregister();
create trigger t9_revision after insert on inbox_entries for each row execute function write_revision('inbox');
create trigger t9_revision_update after update on inbox_entries for each row when (not new.dormant) execute function write_revision('inbox');
create trigger t9_notify after insert or delete on inbox_entries for each row execute function notify_change('inbox');
create trigger t9_notify_update after update on inbox_entries for each row when (not new.dormant) execute function notify_change('inbox');
create constraint trigger t9_one_live after insert or update of dormant or delete on inbox_entries
  deferrable initially deferred for each row execute function entity_check_one_live();

-- ================================================================ space triggers

-- A space needs an owner: its creator (app.user_id under the API, bump_version L4; the supplied
-- created_by for the sign-up trigger and the superuser).
create function space_check_owner() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
begin
  if coalesce(new.created_by, public.app_user_id()) is null then
    raise exception 'space needs an owner (created_by)';
  end if;
  return new;
end $$;
create trigger t0_space before insert on spaces for each row execute function space_check_owner();

-- The creator of a space becomes its owner. The creator's users row is re-read in a fresh statement
-- with a lock (for key share): a delete_account of that user holds the row for update, so a space
-- insert that races it waits and then sees the tombstone (42501 account_deleted, 403), or commits
-- first and is then handled by the deletion (2026-12-17). At sign-up the row is the new one: live.
create function space_add_owner() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare v_deleted_at timestamptz;
begin
  select u.deleted_at into v_deleted_at from public.users u where u.id = new.created_by for key share;
  if v_deleted_at is not null then
    raise exception 'account_deleted' using errcode = '42501', constraint = 'account_deleted';
  end if;
  insert into public.space_members (space_id, user_id, role)
  values (new.id, new.created_by, 'owner');
  return null;
end $$;
create trigger t8_owner after insert on spaces
  for each row execute function space_add_owner();

-- A personal space cannot be trashed or erased, with two exceptions, both for the owner of the spaces
-- table only (the security definer functions below, owned by it): delete_account trashes the personal
-- space (deleted_at, with the setting app.account_deletion = 'on', which it sets and clears itself),
-- and purge_trash erases it 30 days later (DELETE). Any role can set app.account_deletion, but the
-- setting counts only when current_user is that owner (the is_checkpoint pattern): organizer_app
-- setting it has no effect, so a client cannot trash a personal space. Not security definer on
-- purpose, so current_user is the real caller. pg_temp comes last in search_path and the catalog is
-- qualified, so a temp table cannot shadow it.
create function space_protect_personal() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    if old.is_personal
       and current_user <> (select pg_catalog.pg_get_userbyid(relowner) from pg_catalog.pg_class
                           where oid = 'public.spaces'::regclass) then
      raise exception 'personal space cannot be deleted' using errcode = '23514', constraint = 'personal_space';
    end if;
    return old;
  end if;
  if new.is_personal <> old.is_personal then
    raise exception 'is_personal is immutable' using errcode = '23514';
  end if;
  if old.is_personal and new.deleted_at is distinct from old.deleted_at
     and not (old.deleted_at is null
              and coalesce(current_setting('app.account_deletion', true), '') = 'on'
              and current_user = (select pg_catalog.pg_get_userbyid(relowner) from pg_catalog.pg_class
                                   where oid = 'public.spaces'::regclass)) then
    raise exception 'personal space cannot be trashed or deleted' using errcode = '23514', constraint = 'personal_space';
  end if;
  return new;
end $$;
create trigger t1_personal before update or delete on spaces
  for each row execute function space_protect_personal();

-- ================================================================ folder triggers

-- Serializes folder tree changes per space: every folder insert with a parent and every parent_id
-- change takes a transaction-level advisory lock keyed on the space BEFORE the cycle and depth checks
-- (t4_0lock sorts before t4_cycles and t4_depth). Without it two concurrent moves (A under B, B under
-- A), each checked against a snapshot without the other, could both commit a cycle or more than 20
-- levels. The checks below run their queries after the lock is granted, so under READ COMMITTED they
-- see what the other transaction committed. Item moves do not take it (items form no tree).
create function folder_lock_tree() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
begin
  if (tg_op = 'INSERT' and new.parent_id is not null)
     or (tg_op = 'UPDATE' and new.parent_id is distinct from old.parent_id) then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('folders:' || new.space_id::text, 0));
  end if;
  return new;
end $$;
create trigger t4_0lock before insert or update of parent_id on folders
  for each row execute function folder_lock_tree();

-- Cycle protection for trees (folders.parent_id).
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
create trigger t4_cycles before update on folders
  for each row when (new.parent_id is distinct from old.parent_id)
  execute function forbid_cycles('parent_id');

-- At most 20 folder levels below the Resources root: the new parent's chain plus the folder plus its
-- deepest subfolder (a moved folder brings its subtree along). Error folder_too_deep (API 422).
-- Security definer so that the whole chain counts, whatever the caller sees (RLS is per space, so
-- in practice it sees all of it); it reads only folders of the row's own tree.
create function folder_check_depth() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_above int;
  v_below int;
begin
  -- a parent of another space (or none): leave it to the composite FK (23503)
  if new.parent_id is not null
     and not exists (select 1 from folders f where f.id = new.parent_id and f.space_id = new.space_id) then
    return new;
  end if;
  if new.parent_id is null then
    v_above := 0;
  else
    with recursive up as (
      select f.id, f.parent_id, 1 as n from folders f where f.id = new.parent_id
      union all
      select f.id, f.parent_id, up.n + 1 from folders f join up on f.id = up.parent_id where up.n <= 21
    )
    select coalesce(max(n), 0) into v_above from up;
  end if;
  if tg_op = 'INSERT' then
    v_below := 0;
  else
    with recursive down as (
      select f.id, 1 as n from folders f where f.parent_id = new.id
      union all
      select f.id, down.n + 1 from folders f join down on f.parent_id = down.id where down.n <= 21
    )
    select coalesce(max(n), 0) into v_below from down;
  end if;
  if v_above + 1 + v_below > 20 then
    raise exception 'folders nest at most 20 levels' using errcode = '23514', constraint = 'folder_too_deep';
  end if;
  return new;
end $$;
create trigger t4_depth before insert or update of parent_id on folders
  for each row execute function folder_check_depth();

-- ================================================================ member triggers

-- A space must always keep at least one owner.
create function check_space_has_owner() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  -- Serialize owner checks per space: two transactions removing or demoting each other's owner rows
  -- would otherwise each still see the other owner and both commit. The lock is taken in this
  -- statement, so the count below (a new snapshot) sees what the other transaction committed.
  perform 1 from spaces where id = old.space_id for no key update;
  if exists (select 1 from spaces where id = old.space_id)
     and not exists (select 1 from space_members where space_id = old.space_id and role = 'owner') then
    raise exception 'last_owner' using errcode = '23514', constraint = 'last_owner',
      detail = 'space must keep at least one owner';
  end if;
  return null;
end $$;
create constraint trigger t_owner_left after delete or update on space_members
  deferrable initially deferred for each row execute function check_space_has_owner();

-- A personal space has exactly one member: its creator, as owner (the row added by t8_owner).
-- That row cannot be changed, and is removed only with the space itself (cascade: purge_trash removes
-- the personal space a deleted account left in the trash).
create function member_protect_personal() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_space spaces;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    select * into v_space from spaces where id = old.space_id;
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
  select * into v_space from spaces where id = new.space_id;
  if v_space.is_personal and (new.user_id is distinct from v_space.created_by or new.role <> 'owner') then
    raise exception 'personal space cannot have other members' using errcode = '23514', constraint = 'personal_space';
  end if;
  return new;
end $$;
create trigger t1_personal before insert or update or delete on space_members
  for each row execute function member_protect_personal();

-- Lock order for a membership change (remove, leave, role change), the order of delete_account: the
-- member's users row (for key share), then the space (for no key update), and only then the membership
-- row. The API calls this in the same transaction before its UPDATE or DELETE of space_members (a row
-- trigger cannot do it: the executor locks the membership row before BEFORE ROW triggers run). Without
-- it a remove of B racing B's delete_account deadlocks (the remove holds the membership row and
-- t9_former's foreign-key check waits on B's row; the deletion holds B's row and waits on the
-- membership), and so does a role change (its deferred owner check waits on the space the deletion
-- holds). Returns nothing and takes the locks only if p_user is a member of p_space and the caller
-- (app.user_id) is p_user or an owner of p_space (2026-12-17; the callers allowed to make the change),
-- else it is a no-op without an error (so a viewer or editor cannot hold another user's row or the
-- space until their request ends with 403, and a non-member learns nothing). The checks are plain
-- selects (no row locks). EXECUTE: organizer_app only.
create function lock_membership(p_space uuid, p_user uuid) returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if public.app_user_id() is null
     or not exists (select 1 from public.space_members m
                  where m.space_id = p_space and m.user_id = p_user)
     or not (p_user = public.app_user_id()
             or exists (select 1 from public.space_members m
                         where m.space_id = p_space and m.user_id = public.app_user_id()
                           and m.role = 'owner')) then
    return;
  end if;
  perform 1 from public.users u where u.id = p_user for key share;
  perform 1 from public.spaces s where s.id = p_space for no key update;
end $$;

-- Former members (para-model i.9): leaving or being removed records (or refreshes) a row; joining again
-- drops it. A membership deleted together with its space (cascade: delete_space_forever, purge_trash,
-- delete_account for a solely owned trashed space) records nothing: the parent row is already gone when this runs.
create function member_track_former() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if tg_op = 'INSERT' then
    delete from space_former_members where space_id = new.space_id and user_id = new.user_id;
    return null;
  end if;
  if exists (select 1 from spaces where id = old.space_id)
     and exists (select 1 from users where id = old.user_id) then
    insert into space_former_members (space_id, user_id) values (old.space_id, old.user_id)
      on conflict (space_id, user_id) do update set left_at = excluded.left_at;
  end if;
  return null;
end $$;
create trigger t9_former after insert or delete on space_members
  for each row execute function member_track_former();

-- A personal space cannot be shared, so it has no invites (covers create_invite and direct inserts).
create function invite_protect_personal() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if exists (select 1 from spaces where id = new.space_id and is_personal) then
    raise exception 'personal space cannot have invites' using errcode = '23514', constraint = 'personal_space';
  end if;
  return new;
end $$;
create trigger t1_personal before insert or update of space_id on space_invites
  for each row execute function invite_protect_personal();

-- No user is ever created for the sub of a deleted account (ADR-025): after insert, a sub in
-- deleted_accounts raises 42501 account_deleted (API 403). resolveUser asks account_deleted() first;
-- this closes the race with a concurrent delete_account: the insert waits on the unique index while
-- delete_account holds the old row with that sub, and delete_account nulls the sub in the same
-- transaction that inserts the deleted_accounts row, so this statement (a fresh snapshot, after the
-- wait) always sees it. Security definer (organizer_auth has no access to deleted_accounts); it reads
-- only new.keycloak_sub.
create function users_refuse_deleted() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if new.keycloak_sub is not null
     and exists (select 1 from public.deleted_accounts d where d.keycloak_sub = new.keycloak_sub) then
    raise exception 'account_deleted' using errcode = '42501', constraint = 'account_deleted';
  end if;
  return null;
end $$;
create trigger t0_deleted after insert on users
  for each row execute function users_refuse_deleted();

-- Personal space on sign-up.
create function user_create_personal_space() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  insert into spaces (title, is_personal, created_by) values ('Personal', true, new.id);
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
  if not public.has_role(p_space, 'owner') then
    raise exception 'only owner can invite' using errcode = '42501';
  end if;
  if p_token_hash is null or pg_catalog.octet_length(p_token_hash) <> 32 then
    raise exception 'token hash must be 32 bytes (sha256)' using errcode = '22023';
  end if;
  -- created_by is always the caller (app.user_id), never supplied
  return query
    with ins as (
      insert into public.space_invites as i (space_id, email, role, token_hash, expires_at, created_by)
      values (p_space, p_email, p_role, p_token_hash, pg_catalog.now() + interval '7 days', public.app_user_id())
      returning i.id, i.expires_at)
    select ins.id, ins.expires_at from ins;
end $$;

-- All invites of a space with their derived status (no token hash), newest first. Raises 42501 for
-- anyone but an owner, so a member without the right gets an error instead of an empty list. It
-- returns every invite of the space; the API filters by status and pages over the result (acceptable
-- for invite volumes: a space has few). Security definer: organizer_app has no privilege on
-- space_invites at all (every read and write goes through these functions).
create function list_invites(p_space uuid)
returns table (id uuid, email citext, role space_role, status text, created_at timestamptz,
               created_by uuid, expires_at timestamptz, accepted_at timestamptz, accepted_by uuid,
               revoked_at timestamptz)
language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if not public.has_role(p_space, 'owner') then
    raise exception 'only owner can list invites' using errcode = '42501';
  end if;
  return query
    select i.id, i.email, i.role, public.invite_status(i.revoked_at, i.accepted_at, i.expires_at),
           i.created_at, i.created_by, i.expires_at, i.accepted_at, i.accepted_by, i.revoked_at
      from public.space_invites i
     where i.space_id = p_space
     order by i.created_at desc, i.id desc;
end $$;

-- Revoke = set revoked_at; the row stays and is listed as revoked (para-model i.10). Raises 42501 for
-- anyone but an owner; returns false if no such invite in the space. A used invite: 55000
-- invite_used; already revoked: 55000 invite_revoked (409 in the API). An expired invite can be revoked.
create function revoke_invite(p_space uuid, p_invite uuid) returns boolean
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare v_inv public.space_invites;
begin
  if not public.has_role(p_space, 'owner') then
    raise exception 'only owner can revoke invites' using errcode = '42501';
  end if;
  select * into v_inv from public.space_invites where id = p_invite and space_id = p_space for update;
  if v_inv.id is null then
    return false;
  end if;
  if v_inv.accepted_at is not null then
    raise exception 'invite_used' using errcode = '55000', constraint = 'invite_used';
  end if;
  if v_inv.revoked_at is not null then
    raise exception 'invite_revoked' using errcode = '55000', constraint = 'invite_revoked';
  end if;
  update public.space_invites set revoked_at = pg_catalog.now() where id = v_inv.id;
  return true;
end $$;

-- An email with its local part masked for invite_email_mismatch (SP-12 c5): the first character of
-- the local part, then '***', then '@' and the domain as stored ('sam@gmail.com' -> 's***@gmail.com';
-- a one-character local part too: 'x@y.io' -> 'x***@y.io'). The split is at the last '@'; without a
-- local part the whole result is '***'.
create function mask_email(p_email text) returns text
language sql immutable set search_path = pg_catalog, public, pg_temp as $$
  select case when p_email ~ '^[^@].*@[^@]*$'
              then pg_catalog.regexp_replace(p_email, '^(.).*(@[^@]*)$', '\1***\2')
              else '***' end  -- no local part (never stored: the API checks the email): nothing of it
$$;

-- The checks shared by inspect_invite and accept_invite (para-model i.10, D15): the invite first, then
-- the user, in this order (each a distinct SQLSTATE + constraint the API maps):
--   1 no row (also a NULL or malformed hash; invites of a purged space go with it): P0002 invite_not_found
--   2 revoked: 22023 invite_revoked   3 used: 22023 invite_used   4 expired: 22023 invite_expired
--   5 space in the trash: 22023 space_deleted
--   6 the invite's email is not the user's (citext: case-insensitive): 42501 invite_email_mismatch,
--     DETAIL the masked invite email (mask_email), nothing about the space
--   7 the user's email is not verified: 42501 email_not_verified
--   8 already a member: 23505 already_member, DETAIL {"spaceId", "spaceName"} (only now: the invite is
--     for this user's own email, so it is no membership oracle)
-- 0 no live current user (a deleted account; accept locks the user row first): 42501 account_deleted
-- p_lock: lock the invite row (for update; accept), so a concurrent accept re-reads it after the
-- winner commits and fails with invite_used. Called only from the two security definer functions.
create function invite_require_usable(p_token_hash bytea, p_lock boolean)
returns public.space_invites
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_inv public.space_invites;
  v_me public.users;
  v_space public.spaces;
  v_space_id uuid;
begin
  -- Lock order (accept and delete_account): the user row, then the space, then the invite.
  -- delete_account holds the user row for update before its spaces and invites; accept takes it for
  -- key share first, so an accept racing its own account deletion waits and then sees the tombstone
  -- (no tombstone member, no email left on the invite). A fresh statement: it sees that commit.
  if p_lock then
    select * into v_me from public.users where id = public.app_user_id() for key share;
  else
    select * into v_me from public.users where id = public.app_user_id();
  end if;
  if v_me.id is null or v_me.deleted_at is not null then
    raise exception 'account_deleted' using errcode = '42501', constraint = 'account_deleted';
  end if;
  if p_token_hash is not null and pg_catalog.octet_length(p_token_hash) = 32 then
    if p_lock then
      -- Lock order (all writers): the space first, then its invites. delete_space_forever,
      -- delete_account and purge_trash lock a space and then reach its invites (cascade), so accept
      -- looks the invite's space up without a lock, locks that space (for share: a concurrent trash
      -- or delete waits, or this one sees it), then the invite (for update), and rechecks that the
      -- invite still belongs to that space (space_id cannot change: no client privilege).
      select i.space_id into v_space_id from public.space_invites i where i.token_hash = p_token_hash;
      if v_space_id is not null then
        perform 1 from public.spaces where id = v_space_id for share;
      end if;
      select * into v_inv from public.space_invites where token_hash = p_token_hash for update;
      if v_inv.id is not null and v_inv.space_id is distinct from v_space_id then
        raise exception 'invite moved to another space' using errcode = '40001';
      end if;
    else
      select * into v_inv from public.space_invites where token_hash = p_token_hash;
    end if;
  end if;
  if v_inv.id is null then
    raise exception 'invite_not_found' using errcode = 'P0002', constraint = 'invite_not_found';
  end if;
  if v_inv.revoked_at is not null then
    raise exception 'invite_revoked' using errcode = '22023', constraint = 'invite_revoked';
  end if;
  if v_inv.accepted_at is not null then
    raise exception 'invite_used' using errcode = '22023', constraint = 'invite_used';
  end if;
  if v_inv.expires_at <= pg_catalog.now() then
    raise exception 'invite_expired' using errcode = '22023', constraint = 'invite_expired';
  end if;
  if p_lock then
    -- accept: the space is already held (for share, before the invite row), so a concurrent trash
    -- waits for this transaction, or this one sees it trashed
    select * into v_space from public.spaces where id = v_inv.space_id for share;
  else
    select * into v_space from public.spaces where id = v_inv.space_id;
  end if;
  if v_space.deleted_at is not null then
    raise exception 'space_deleted' using errcode = '22023', constraint = 'space_deleted';
  end if;
  if v_inv.email <> v_me.email then
    raise exception 'invite_email_mismatch' using errcode = '42501', constraint = 'invite_email_mismatch',
      detail = public.mask_email(v_inv.email::text);
  end if;
  if not v_me.email_verified then
    raise exception 'email_not_verified' using errcode = '42501', constraint = 'email_not_verified',
      hint = 'verify your email in Keycloak before accepting an invite';
  end if;
  if exists (select 1 from public.space_members where space_id = v_inv.space_id and user_id = v_me.id) then
    raise exception 'already_member' using errcode = '23505', constraint = 'already_member',
      detail = pg_catalog.json_build_object('spaceId', v_space.id, 'spaceName', v_space.title)::text;
  end if;
  return v_inv;
end $$;

-- GET /api/invites/:token (SP-11 c2): the invite screen. Every check of invite_require_usable passes
-- first; only then the space name, the inviter's name (null if that account is gone), role and expiry.
create function inspect_invite(p_token_hash bytea)
returns table (space_id uuid, space_name text, inviter_name text, inviter_avatar_url text, role space_role,
               expires_at timestamptz)
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare v_inv public.space_invites;
begin
  v_inv := public.invite_require_usable(p_token_hash, false);
  return query
    select s.id, s.title, case when u.deleted_at is null then u.shown_name end,
           case when u.deleted_at is null then u.avatar_url end, v_inv.role, v_inv.expires_at
      from public.spaces s left join public.users u on u.id = v_inv.created_by
     where s.id = v_inv.space_id;
end $$;

-- Accept (members are added only here and at sign-up, decided 2026-12-15): the invite row is locked,
-- checked like inspect_invite, the member inserted (t9_former drops a former member row on rejoin) and
-- the invite marked used (accepted_at, accepted_by), all in the caller's transaction.
create function accept_invite(p_token_hash bytea) returns uuid
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_inv public.space_invites;
begin
  v_inv := public.invite_require_usable(p_token_hash, true);
  begin
    insert into public.space_members (space_id, user_id, role, invited_by)
    values (v_inv.space_id, public.app_user_id(), v_inv.role, v_inv.created_by);
  exception when unique_violation then  -- a concurrent accept of another invite to the same space
    raise exception 'already_member' using errcode = '23505', constraint = 'already_member',
      detail = (select pg_catalog.json_build_object('spaceId', s.id, 'spaceName', s.title)::text
                  from public.spaces s where s.id = v_inv.space_id);
  end;
  update public.space_invites set accepted_at = pg_catalog.now(), accepted_by = public.app_user_id()
   where id = v_inv.id;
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
--   projects:  title, description, deadline, status, completed_at, position;
--   areas:     title, description, position;
--   folders:   title, parent_id, position;
--   documents: title, home, folder_id, position only (never content, ydoc, plain_text or
--              has_unversioned_changes: the text is co-edited, versioned through
--              collab_create_checkpoint and restored through the co-editing server, ADR-018);
--   tasks:     title, description, status, priority, assignee_id, due_date, completed_at, labels, home,
--              folder_id, position, repeat_rule, repeat_start, repeat_mode (repeat_count is not
--              written here: organizer_app has no grant on it; trigger t1_routine resets it to 0 when the
--              rule or its start changes, else it keeps counting the logged completions, which a restore
--              never touches; a snapshot that is done with a rule, over a task that is not done, is 422
--              use_complete); the snapshot's assignee is restored if it is the current assignee
--              or a current member of the space, else the assignee becomes null (a restore never fails
--              on an assignee who left, D5);
--   events:    title, description, all_day, start_local, end_local, start_date, end_date, timezone,
--              rrule, exceptions, location, reminders, attendee_ids, labels, home, folder_id,
--              position. The derived start_at, end_at, recurrence_end_at are left as they are: the
--              API writes the snapshot's values just before calling this, in the same transaction
--              (that write makes no version: meta_changed_fields excludes them), so the new
--              revision snapshots them;
--   inbox:     title, text, position (0009; the home is always the Inbox).
-- The usual rules apply through the triggers and constraints (cycle, folder_too_deep, the home CHECK,
-- position CHECK); that the target folder is live (parent_trashed) is checked by the API before
-- calling, as for a move. A snapshot folder that no longer exists for the caller (deleted forever by
-- purge_trash, or invisible: folder_exists applies RLS) is replaced: an item goes to the Inbox (home
-- 'inbox', folder_id null), a folder to the Resources root (parent_id null; a folder moved out of P
-- keeps old revisions with parent P after P is purged). A folder that still exists, even in the
-- trash, is kept (the API answers 409 parent_trashed first). Restoring an active snapshot over a
-- completed project appends it at the end of the Active list (position_after), as reopen does. If the
-- snapshot equals the current state no version is created and the current version is returned.
-- The fractional-index key after p_last (npm fractional-indexing generateKeyBetween(p_last, null), base
-- 62, heads A-Z / a-z): the integer part of p_last incremented. 'a0' when p_last is NULL or not a valid
-- key, or when no integer can follow (head 'z' at its maximum); ties are then ordered by id, as in the API.
create function position_after(p_last text) returns text
language plpgsql immutable set search_path = pg_catalog, public, pg_temp as $$
declare
  c_digits constant text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  v_head text;
  v_len int;
  v_int text;
  v_trailing text := '';
  v_d int;
  v_new text;
  i int;
begin
  if p_last is null or not is_valid_position(p_last) then return 'a0'; end if;
  v_head := substr(p_last, 1, 1);
  v_len := case when ascii(v_head) >= ascii('a') then ascii(v_head) - ascii('a') + 2
                else ascii('Z') - ascii(v_head) + 2 end;
  v_int := substr(p_last, 1, v_len);
  for i in reverse v_len..2 loop
    v_d := strpos(c_digits, substr(v_int, i, 1));   -- index + 1 = the next digit's position
    if v_d = 62 then
      v_trailing := '0' || v_trailing;
    else
      return substr(v_int, 1, i - 1) || substr(c_digits, v_d + 1, 1) || v_trailing;
    end if;
  end loop;
  if v_head = 'z' then return 'a0'; end if;
  v_new := case when v_head = 'Z' then 'a' else chr(ascii(v_head) + 1) end;
  -- positive heads grow the digit run by one, negative heads shrink it ('Z' -> 'a' keeps it)
  if ascii(v_new) > ascii('a') then return v_new || v_trailing || '0'; end if;
  if v_head = 'Z' then return v_new || v_trailing; end if;
  return v_new || substr(v_trailing, 2);
end $$;

-- True if the caller sees a folder with this id (in or out of the trash). Not security definer: RLS
-- applies, so a folder of a space the caller is not a member of counts as gone, exactly like a folder
-- deleted forever (nothing about other spaces leaks).
create function folder_exists(p_folder uuid) returns boolean
language sql stable set search_path = pg_catalog, public, pg_temp as $$
  select exists (select 1 from public.folders where id = p_folder)
$$;

-- True if p_user is a current member of p_space; the membership row is locked FOR KEY SHARE, so a
-- concurrent removal waits (restore_revision keeps an assignee it saw as a member, t1_assignee then
-- agrees). Security definer: the lock needs no owner rights of the caller (RLS on space_members would
-- apply the update policy to a locking read).
create function member_key_share(p_space uuid, p_user uuid) returns boolean
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  -- only for an editor or owner of the space (restore_revision's own rule): no probing, no foreign locks
  if p_user is null or not has_role(p_space, 'editor') then return false; end if;
  perform 1 from space_members where space_id = p_space and user_id = p_user for key share;
  return found;
end $$;

create function restore_revision(p_type entity_type, p_entity uuid, p_version int) returns int
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_rev revisions;
  v_new int;
  v_gone boolean;
  v_col smallint;
  v_title text;
  v_desc text;
  n int;
begin
  select * into v_rev from revisions
   where entity_type = p_type and entity_id = p_entity and version = p_version;
  if v_rev.id is null or p_type = 'space' then
    raise exception 'revision not found' using errcode = 'P0002';
  end if;
  if not has_role(v_rev.space_id, 'editor') then
    raise exception 'only owner or editor can restore a version' using errcode = '42501';
  end if;
  if entity_state(p_type, p_entity) = 'archived' then
    raise exception 'archived objects are read only' using errcode = '55000', constraint = 'archived';
  end if;

  v_gone := (p_type = 'document'
             and (v_rev.snapshot ->> 'folder_id') is not null
             and not folder_exists((v_rev.snapshot ->> 'folder_id')::uuid))
         or (p_type = 'folder'
             and (v_rev.snapshot ->> 'parent_id') is not null
             and not folder_exists((v_rev.snapshot ->> 'parent_id')::uuid));

  perform mark_restore(p_type, p_entity, p_version);

  if p_type in ('document', 'task', 'event', 'inbox') then
    v_title := coalesce(v_rev.snapshot ->> 'title', '');
    -- Old-shape snapshots (before 0012): inbox used 'text', document had no 'description'
    v_desc := coalesce(
      v_rev.snapshot ->> 'description',
      case when p_type = 'inbox' then v_rev.snapshot ->> 'text' end,
      ''
    );
    update entities e set title = v_title, description = v_desc where e.id = p_entity;
  end if;

  if p_type = 'project' then
    select case when count(*) filter (where p."column" = 1) < count(*) filter (where p."column" = 0)
                then 1 else 0 end
      into v_col
      from projects p
     where p.space_id = v_rev.space_id and p.status = 'active'
       and p.deleted_at is null and p.archived_at is null;
    update projects x set title = r.title, description = r.description, deadline = r.deadline,
           status = r.status, completed_at = r.completed_at,
           "column" = case when r.status = 'active' and x.status = 'completed' then v_col
                           else x."column" end,
           position = case when r.status = 'active' and x.status = 'completed'
                           then position_after((select max(p.position) filter (where is_valid_position(p.position))
                                                  from projects p
                                                 where p.space_id = x.space_id and p.status = 'active'
                                                   and p."column" = v_col))
                           else r.position end
      from jsonb_populate_record(null::projects, v_rev.snapshot) r
     where x.id = p_entity;
  elsif p_type = 'area' then
    update areas x set title = r.title, description = r.description, position = r.position
      from jsonb_populate_record(null::areas, v_rev.snapshot) r
     where x.id = p_entity;
  elsif p_type = 'folder' then
    update folders x set title = r.title,
           parent_id = case when v_gone then null else r.parent_id end, position = r.position
      from jsonb_populate_record(null::folders, v_rev.snapshot) r
     where x.id = p_entity;
  elsif p_type = 'document' then
    update documents d set home = case when v_gone then 'inbox' else r.home end,
           folder_id = case when v_gone then null else r.folder_id end, position = r.position
      from jsonb_populate_record(null::documents, v_rev.snapshot) r
     where d.id = p_entity and not d.dormant;
  elsif p_type = 'task' then
    update tasks t set status = r.status,
           priority = r.priority,
           assignee_id = case when r.assignee_id is not distinct from t.assignee_id
                                or member_key_share(t.space_id, r.assignee_id)
                              then r.assignee_id end,
           due_date = r.due_date, completed_at = r.completed_at, labels = r.labels,
           repeat_rule = r.repeat_rule, repeat_start = r.repeat_start,
           repeat_mode = coalesce(r.repeat_mode, t.repeat_mode),
           home = case when r.home = 'inbox' then 'inbox' else 'tasks' end::item_home,
           folder_id = null, position = r.position
      from jsonb_populate_record(null::tasks, v_rev.snapshot) r
     where t.id = p_entity and not t.dormant;
  elsif p_type = 'event' then
    update events e set all_day = r.all_day,
           start_local = r.start_local, end_local = r.end_local, start_date = r.start_date,
           end_date = r.end_date, timezone = r.timezone, rrule = r.rrule,
           exceptions = r.exceptions, location = r.location,
           reminders = r.reminders, attendee_ids = r.attendee_ids,
           labels = r.labels, home = case when r.home = 'inbox' then 'inbox' else 'calendar' end::item_home,
           folder_id = null, position = r.position
      from jsonb_populate_record(null::events, v_rev.snapshot) r
     where e.id = p_entity and not e.dormant;
  elsif p_type = 'inbox' then
    update inbox_entries x set position = r.position
      from jsonb_populate_record(null::inbox_entries, v_rev.snapshot) r
     where x.id = p_entity and not x.dormant;
  else
    raise exception 'restore_revision: % is not restorable', p_type using errcode = '22023';
  end if;
  get diagnostics n = row_count;

  perform clear_restore_mark();

  if n = 0 then
    raise exception 'object not found' using errcode = 'P0002';
  end if;

  select e.version into v_new from entities e where e.id = p_entity;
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
-- app.user_id. Those that write documents clear app.system_move on entry (para-model c.2). EXECUTE is revoked from PUBLIC and granted to organizer_collab only (grants below).

-- users.id of the token's sub, or NULL for an unknown user (collab never creates users: the API does).
create function collab_resolve_user(p_sub text) returns uuid
language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if p_sub is null or p_sub = '' then
    raise exception 'sub is required' using errcode = '22023';
  end if;
  return (select id from users where keycloak_sub = p_sub);
end $$;

-- The user's role in the document's space, or NULL: no such document, not a member, or the document is
-- trashed (item_state: it, its folder chain or its space is in the trash). At most viewer while the
-- document is effectively archived (it or a folder above it; para-model c.2): read only for everyone.
create function collab_check_access(p_user uuid, p_doc uuid) returns space_role
language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_state text;
  v_role space_role;
begin
  if p_user is null or p_doc is null then return null; end if;
  select m.role, item_state(e.kind::text::entity_type, e.id) into v_role, v_state
    from entities e
    join space_members m on m.space_id = e.space_id and m.user_id = p_user
   where e.id = p_doc and e.kind in ('document', 'task', 'event', 'inbox');
  if v_state = 'live' then return v_role; end if;
  if v_state = 'archived' then return 'viewer'; end if;
  return null;
end $$;

-- The stored Yjs state (ydoc NULL: never stored, an empty document) and the document's space (the
-- co-editing server scopes folder notifications by it). P0002 for a missing or trashed document.
create function collab_load_document(p_doc uuid) returns table (ydoc bytea, space_id uuid, content jsonb)
language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_e entities;
  v_state text;
  v_doc documents;
begin
  select * into v_e from entities e
   where e.id = p_doc and e.kind in ('document', 'task', 'event', 'inbox');
  if v_e.id is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  v_state := item_state(v_e.kind::text::entity_type, v_e.id);
  if v_state is null or v_state not in ('live', 'archived') then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  select * into v_doc from documents d where d.id = p_doc;
  if v_doc.id is not null then
    return query select v_doc.ydoc, v_e.space_id, case when v_doc.ydoc is null then v_doc.content end;
  else
    return query select null::bytea, v_e.space_id, '[]'::jsonb;
  end if;
end $$;

-- The archive time of a document (para-model c.2): the earliest archived_at of the document
-- (p_own) and of the folders above it (from p_folder up), or NULL if none is archived. Every folder of
-- the chain is locked FOR KEY SHARE before it is read (archiving a folder locks it FOR UPDATE), so a
-- caller waits for an uncommitted folder archive and then sees it. Used only inside the security
-- definer collab_* functions (EXECUTE revoked from the API roles).
create function document_archive_time(p_own timestamptz, p_folder uuid) returns timestamptz
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_at timestamptz := p_own;
  v_folder uuid := p_folder;
  v_parent uuid;
  v_archived timestamptz;
  v_depth int := 0;
begin
  while v_folder is not null and v_depth < 1000 loop
    select f.parent_id, f.archived_at into v_parent, v_archived
      from folders f where f.id = v_folder for key share;
    if not found then exit; end if;
    v_at := least(v_at, v_archived);
    v_folder := v_parent;
    v_depth := v_depth + 1;
  end loop;
  return v_at;
end $$;

-- Autosave: writes ydoc, content, plain_text (search text, trigram index documents_plain_text_trgm_idx),
-- has_unversioned_changes = true and content_updated_at only (no
-- revision, no new version: the triggers treat it as a content-only edit), then notifies
-- {"type":"document.content","id","spaceId","contentUpdatedAt"} on organizer_changes. P0002 for a
-- missing or trashed document. An effectively archived document (it or a folder above it archived) is
-- read only (c.2): the store is refused (P0002) unless p_edited_at, the time of the last edit the store
-- contains (the co-editing server's clock), is not later than the archive time (the earliest
-- archived_at of the document and the archived folders above it; document_archive_time, which locks
-- the folder chain FOR KEY SHARE). That final store of edits made before the archive is written like
-- any store (content only: no revision, no new version), so no edit made before an archive is lost.
-- p_edited_at NULL counts as now. Clock assumption: p_edited_at comes from the co-editing server's
-- clock and is compared with archived_at, set from the database's now(); the hosts must be
-- clock-synced (NTP), skew shifts the cut-off by as much. Returns content_updated_at.
create function collab_store_document(p_doc uuid, p_ydoc bytea, p_content jsonb, p_plain_text text,
                                                 p_edited_at timestamptz default null)
returns timestamptz
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_e entities;
  v_doc documents;
  v_archived timestamptz;
  v_deleted timestamptz;
  v_created_by uuid;
  v_at timestamptz;
begin
  -- a store is never a checkpoint nor a system move, whatever the session set
  perform set_config('app.checkpoint', '', true);
  perform set_config('app.system_move', '', true);
  perform set_config('app.completing', '', true);   -- only complete_task / undo_task_completion set it
  perform set_config('app.seeding', '', true);      -- only collab_seed_document sets it
  if p_ydoc is null or p_content is null or jsonb_typeof(p_content) <> 'array' or p_plain_text is null then
    raise exception 'ydoc, a content array and plain_text are required' using errcode = '22023';
  end if;
  select * into v_e from entities e
   where e.id = p_doc and e.kind in ('document', 'task', 'event', 'inbox');
  if v_e.id is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;

  if v_e.kind = 'document' then
    select * into v_doc from documents where id = p_doc and deleted_at is null and not dormant for no key update;
    if v_doc.id is null then
      raise exception 'document not found' using errcode = 'P0002';
    end if;
    v_archived := document_archive_time(v_doc.archived_at, v_doc.folder_id);
    if v_archived is not null and coalesce(p_edited_at, clock_timestamp()) > v_archived then
      raise exception 'document not found' using errcode = 'P0002';
    end if;
    update documents
       set ydoc = p_ydoc, content = p_content, plain_text = p_plain_text, has_unversioned_changes = true,
           content_updated_at = clock_timestamp()
     where id = p_doc
    returning content_updated_at into v_at;
  else
    execute format('select deleted_at, archived_at, created_by from public.%I where id = $1 and not dormant for no key update',
                   entity_table(v_e.kind::text::entity_type))
      into v_deleted, v_archived, v_created_by using p_doc;
    if not found or v_deleted is not null then
      raise exception 'document not found' using errcode = 'P0002';
    end if;
    if v_archived is not null and coalesce(p_edited_at, clock_timestamp()) > v_archived then
      raise exception 'document not found' using errcode = 'P0002';
    end if;
    select * into v_doc from documents where id = p_doc for no key update;
    if v_doc.id is null then
      insert into documents (id, space_id, dormant, created_by, ydoc, content, plain_text,
                             has_unversioned_changes, content_updated_at)
      values (p_doc, v_e.space_id, true, v_created_by, p_ydoc, p_content, p_plain_text,
              true, clock_timestamp())
      returning content_updated_at into v_at;
    else
      update documents
         set ydoc = p_ydoc, content = p_content, plain_text = p_plain_text, has_unversioned_changes = true,
             content_updated_at = clock_timestamp()
       where id = p_doc
      returning content_updated_at into v_at;
    end if;
  end if;

  perform public.organizer_send_notify('organizer_changes', json_build_object(
    'type',             'document.content',
    'id',               p_doc,
    'spaceId',          v_e.space_id,
    'contentUpdatedAt', to_char(v_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))::text);
  return v_at;
end $$;

-- Checkpoint: if the document has content stored since the last checkpoint (has_unversioned_changes),
-- creates a revision with the current content (source checkpoint when p_created_by is NULL, manual
-- otherwise; op restore and restored_from when p_restored_from_version is given), increments version
-- and clears the flag; returns the new version. Without unversioned changes nothing is written and the
-- current version is returned (no empty revisions), except for a restore (p_restored_from_version
-- given), which raises 55000. P0002 for a missing or trashed document or an unknown
-- p_restored_from_version; 22023 unless p_created_by (if given) is a member of the document's space.
-- Null and non-member contributors (a member removed since collab filtered them, a deleted account) are
-- dropped silently (2026-12-17), once, before anything is written; if none is left the checkpoint is
-- still written, with empty contributor_ids. An effectively archived document (it or a folder above it) is read only:
-- nothing is written and the current version is returned, the flag stays set (the checkpoint happens
-- after the unarchive); a restore of one raises P0002.
create function collab_create_checkpoint(p_doc uuid, p_created_by uuid, p_contributor_ids uuid[],
                                                    p_restored_from_version int default null)
returns int
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_e entities;
  v_deleted timestamptz;
  v_archived timestamptz;
  v_doc documents;
  v_contributors uuid[];
begin
  perform set_config('app.system_move', '', true);
  perform set_config('app.completing', '', true);   -- only complete_task / undo_task_completion set it
  perform set_config('app.seeding', '', true);      -- only collab_seed_document sets it
  select * into v_e from entities e
   where e.id = p_doc and e.kind in ('document', 'task', 'event', 'inbox') for update;
  if v_e.id is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  if p_restored_from_version is not null and not exists (
       select 1 from revisions where entity_type = 'document' and entity_id = p_doc
                                 and version = p_restored_from_version) then
    raise exception 'revision not found' using errcode = 'P0002';
  end if;
  if p_created_by is not null and not exists (
       select 1 from space_members where space_id = v_e.space_id and user_id = p_created_by) then
    raise exception 'created_by is not a member of the document''s space' using errcode = '22023';
  end if;
  -- only current members (a deleted account is a member of nothing: delete_account leaves every shared
  -- space and its personal space is trashed, so the live-user check is a guard)
  p_contributor_ids := coalesce((select array_agg(distinct c order by c)
                                   from unnest(p_contributor_ids) c
                                  where c is not null
                                    and exists (select 1 from space_members m join users u on u.id = m.user_id
                                                 where m.space_id = v_e.space_id and m.user_id = c
                                                   and u.deleted_at is null)), '{}');

  select * into v_doc from documents where id = p_doc for update;

  if v_e.kind <> 'document' then
    execute format('select deleted_at, archived_at from public.%I where id = $1 and not dormant for update',
                   entity_table(v_e.kind::text::entity_type))
      into v_deleted, v_archived using p_doc;
    if not found or v_deleted is not null then
      raise exception 'document not found' using errcode = 'P0002';
    end if;
    if v_archived is not null then
      if p_restored_from_version is not null then
        raise exception 'document is archived' using errcode = 'P0002';
      end if;
      if v_doc.id is not null and v_doc.has_unversioned_changes and cardinality(p_contributor_ids) > 0 then
        update documents
           set unversioned_contributor_ids = (select array_agg(distinct c order by c)
                                                from unnest(v_doc.unversioned_contributor_ids || p_contributor_ids) c)
         where id = p_doc;
      end if;
      return v_e.version;
    end if;
    if v_doc.id is null or not v_doc.has_unversioned_changes then
      if p_restored_from_version is not null then
        raise exception 'nothing to checkpoint for a restore' using errcode = '55000';
      end if;
      return v_e.version;
    end if;
    perform set_config('app.checkpoint', 'on', true);
    update documents set has_unversioned_changes = false, unversioned_contributor_ids = '{}' where id = p_doc;
    perform set_config('app.checkpoint', '', true);
    return v_e.version;
  end if;

  if v_doc.id is null or v_doc.deleted_at is not null or v_doc.dormant then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  if document_archive_time(v_doc.archived_at, v_doc.folder_id) is not null then
    if p_restored_from_version is not null then
      raise exception 'document is archived' using errcode = 'P0002';
    end if;
    if v_doc.has_unversioned_changes and cardinality(p_contributor_ids) > 0 then
      update documents
         set unversioned_contributor_ids = (select array_agg(distinct c order by c)
                                              from unnest(v_doc.unversioned_contributor_ids || p_contributor_ids) c)
       where id = p_doc;
    end if;
    return v_doc.version;
  end if;
  if not v_doc.has_unversioned_changes then
    if p_restored_from_version is not null then
      -- a restore must write its revision: its content was stored just before
      raise exception 'nothing to checkpoint for a restore' using errcode = '55000';
    end if;
    return v_doc.version;
  end if;
  -- plus the contributors kept while the document was archived who are still members
  -- (the same rule as the filter above: live users who are members)
  v_contributors := coalesce((select array_agg(distinct c order by c)
                                from unnest(p_contributor_ids || v_doc.unversioned_contributor_ids) c
                               where c is not null
                                 and exists (select 1 from space_members m join users u on u.id = m.user_id
                                              where m.space_id = v_doc.space_id and m.user_id = c
                                                and u.deleted_at is null)), '{}');

  perform set_config('app.checkpoint', 'on', true);
  perform set_config('app.author_ids', array_to_string(v_contributors, ','), true);
  perform set_config('app.revision_created_by', coalesce(p_created_by::text, ''), true);
  perform set_config('app.revision_source',
                     case when p_created_by is null then 'checkpoint' else 'manual' end, true);
  if p_restored_from_version is not null then
    insert into restore_marks (txid, entity_type, entity_id, version)
    values (txid_current(), 'document', p_doc, p_restored_from_version)
    on conflict (txid, entity_type, entity_id) do update set version = excluded.version;
  end if;
  update documents set updated_at = updated_at, unversioned_contributor_ids = '{}' where id = p_doc and not dormant;
  perform set_config('app.checkpoint', '', true);
  perform set_config('app.author_ids', '', true);
  perform set_config('app.revision_created_by', '', true);
  perform set_config('app.revision_source', '', true);
  delete from restore_marks where txid = txid_current();
  return (select version from documents where id = p_doc and not dormant);
end $$;

-- The current version of document p_doc, locked FOR NO KEY UPDATE until the caller's transaction ends
-- (P0002 for a missing or trashed document). collab calls it in the transaction of every checkpoint (manual,
-- interval, all-left, shutdown, restore), before collab_create_checkpoint, so it can tell whether a
-- revision was created (the version moved) or nothing changed since the last checkpoint (same
-- version); the lock (FOR NO KEY UPDATE, so foreign-key checks are not blocked) keeps an API change
-- out between the two reads.
create function collab_lock_document_version(p_doc uuid) returns int
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_e entities;
  v_state text;
begin
  select * into v_e from entities e
   where e.id = p_doc and e.kind in ('document', 'task', 'event', 'inbox') for no key update;
  if v_e.id is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  v_state := item_state(v_e.kind::text::entity_type, v_e.id);
  if v_state is null or v_state not in ('live', 'archived') then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  return v_e.version;
end $$;

-- (0010) The first Yjs state of a document collab never stored (ydoc NULL: created by a type change),
-- built from its content: written only while ydoc is still NULL (row locked), so a second load does
-- not reseed. ydoc only: content, plain_text and has_unversioned_changes stay (is_seeding), no version,
-- no revision, no notification; an archived document is seeded too (once); a dormant or trashed one is
-- not (P0002). Returns true when it wrote the seed, false when a ydoc was already there.
create function collab_seed_document(p_doc uuid, p_ydoc bytea) returns boolean
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_e entities;
  v_state text;
  v_doc documents;
begin
  perform set_config('app.checkpoint', '', true);
  perform set_config('app.system_move', '', true);
  perform set_config('app.completing', '', true);
  if p_ydoc is null then
    raise exception 'ydoc is required' using errcode = '22023';
  end if;
  select * into v_e from entities e
   where e.id = p_doc and e.kind in ('document', 'task', 'event', 'inbox');
  if v_e.id is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  v_state := item_state(v_e.kind::text::entity_type, v_e.id);
  if v_state is null or v_state not in ('live', 'archived') then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  select * into v_doc from documents d where d.id = p_doc for no key update;
  if v_doc.id is null then
    insert into documents (id, space_id, dormant, ydoc)
    values (p_doc, v_e.space_id, true, p_ydoc);
    return true;
  end if;
  if v_doc.ydoc is not null then
    return false;
  end if;
  perform set_config('app.seeding', 'on', true);
  update documents set ydoc = p_ydoc where id = p_doc and ydoc is null;
  perform set_config('app.seeding', '', true);
  return true;
end $$;

-- Content restore: the content of document p_doc as of version p_version (document_content_at: the
-- latest revision content at or before that version; a metadata-only version gives the content valid
-- then). P0002 if the document is missing or trashed, p_version is below 1 or above the current
-- version, or no revision at or before p_version has content (the content was never checkpointed).
create function collab_load_content_at(p_doc uuid, p_version int) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_e entities;
  v_state text;
begin
  select * into v_e from entities e
   where e.id = p_doc and e.kind in ('document', 'task', 'event', 'inbox');
  if v_e.id is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  v_state := item_state(v_e.kind::text::entity_type, v_e.id);
  if v_state is null or v_state not in ('live', 'archived') then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  if p_version is null or p_version < 1 or p_version > v_e.version then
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

-- Live state (ADR-019, para-model b.8). Trashing a folder or a space marks only that row; the
-- subfolders and items under it are hidden with it and come back when it is restored. Not security
-- definer: RLS applies.

-- The state of a folder and its chain up to the Resources root: 'trashed' if any of them is in the
-- trash, else 'archived' if any of them is archived (trashed wins), else 'live'; NULL for a folder that
-- does not exist or is not visible.
create function folder_state(p_folder uuid) returns text
language sql stable set search_path = pg_catalog, public, pg_temp as $$
  with recursive up as (
    select f.id, f.parent_id, f.deleted_at, f.archived_at, 1 as depth from public.folders f where f.id = p_folder
    union all
    select f.id, f.parent_id, f.deleted_at, f.archived_at, up.depth + 1
      from public.folders f join up on f.id = up.parent_id
     where up.depth < 1000
  )
  select case when not exists (select 1 from up) then null
              when exists (select 1 from up where deleted_at is not null) then 'trashed'
              when exists (select 1 from up where archived_at is not null) then 'archived'
              else 'live' end
$$;

-- The state of an item (document, task, event): 'trashed' if it, its folder chain or its space is in
-- the trash; else 'archived' if it or a folder above it is archived; else 'live'. NULL for an unknown
-- or invisible item.
create function item_state(p_type entity_type, p_id uuid) returns text
language plpgsql stable set search_path = pg_catalog, public, pg_temp as $$
declare
  v_space uuid;
  v_folder uuid;
  v_deleted timestamptz;
  v_archived timestamptz;
  v_fstate text;
begin
  if p_type = 'document' then
    select space_id, folder_id, deleted_at, archived_at into v_space, v_folder, v_deleted, v_archived
      from public.documents where id = p_id and not dormant;
  elsif p_type = 'task' then
    select space_id, folder_id, deleted_at, archived_at into v_space, v_folder, v_deleted, v_archived
      from public.tasks where id = p_id and not dormant;
  elsif p_type = 'event' then
    select space_id, folder_id, deleted_at, archived_at into v_space, v_folder, v_deleted, v_archived
      from public.events where id = p_id and not dormant;
  elsif p_type = 'inbox' then
    select space_id, folder_id, deleted_at, archived_at into v_space, v_folder, v_deleted, v_archived
      from public.inbox_entries where id = p_id and not dormant;
  else
    raise exception 'item_state: % is not an item type', p_type using errcode = '22023';
  end if;
  if v_space is null then return null; end if;
  if v_deleted is not null
     or not exists (select 1 from public.spaces s where s.id = v_space and s.deleted_at is null) then
    return 'trashed';
  end if;
  if v_folder is not null then
    v_fstate := public.folder_state(v_folder);
    if v_fstate is distinct from 'live' and v_fstate is distinct from 'archived' then
      return 'trashed';
    end if;
  end if;
  if v_archived is not null or v_fstate = 'archived' then return 'archived'; end if;
  return 'live';
end $$;

-- An item is active (shown in working views, para-model b.8) when item_state is 'live': not in the
-- trash, not archived, its folder chain live (or no folder) and its space not in the trash. False for
-- an unknown or invisible item.
create function item_is_active(p_type entity_type, p_id uuid) returns boolean
language plpgsql stable set search_path = pg_catalog, public, pg_temp as $$
begin
  if p_type not in ('document', 'task', 'event', 'inbox') then
    raise exception 'item_is_active: % is not an item type', p_type using errcode = '22023';
  end if;
  return coalesce(public.item_state(p_type, p_id) = 'live', false);
end $$;

-- The state of any content object (project, area, folder, document, task, event): 'trashed' (it, a
-- folder above it or its space in the trash), 'archived' (it or a folder above it archived) or 'live';
-- NULL for an unknown or invisible one. Not security definer: RLS applies.
create function entity_state(p_type entity_type, p_id uuid) returns text
language plpgsql stable set search_path = pg_catalog, public, pg_temp as $$
declare
  v_space uuid;
  v_deleted timestamptz;
  v_archived timestamptz;
  v_state text;
begin
  if p_type in ('document', 'task', 'event', 'inbox') then
    return public.item_state(p_type, p_id);
  elsif p_type = 'folder' then
    select space_id, public.folder_state(id) into v_space, v_state from public.folders where id = p_id;
  elsif p_type = 'project' then
    select space_id, deleted_at, archived_at into v_space, v_deleted, v_archived from public.projects where id = p_id;
  elsif p_type = 'area' then
    select space_id, deleted_at, archived_at into v_space, v_deleted, v_archived from public.areas where id = p_id;
  else
    return null;
  end if;
  if v_space is null then return null; end if;
  if not exists (select 1 from public.spaces s where s.id = v_space and s.deleted_at is null) then
    return 'trashed';
  end if;
  if p_type = 'folder' then return v_state; end if;
  return case when v_deleted is not null then 'trashed'
              when v_archived is not null then 'archived' else 'live' end;
end $$;

-- The number of items (documents, tasks, events) hidden in a trashed folder (TR-01 c2): the items of
-- the folder and of its subfolders that are not themselves in the trash (a subfolder trashed
-- separately, and its contents, are listed on their own). Not security definer: RLS applies.
create function trash_items_inside(p_folder uuid) returns int
language sql stable set search_path = pg_catalog, public, pg_temp as $$
  with recursive sub as (
    select f.id from public.folders f where f.id = p_folder
    union all
    select f.id from public.folders f join sub on f.parent_id = sub.id where f.deleted_at is null
  )
  select ((select count(*) from public.documents x where x.folder_id in (select id from sub) and x.deleted_at is null)
        + (select count(*) from public.tasks x     where x.folder_id in (select id from sub) and x.deleted_at is null)
        + (select count(*) from public.events x    where x.folder_id in (select id from sub) and x.deleted_at is null))::int
$$;

-- Batch resolve (para-model i.7, DC-11): for each distinct id, 'visible' if a project, area, folder,
-- document, task or event with that id is in a space the caller is a member of (the API then reads it
-- under RLS), else only whether such a row exists anywhere: 'no_access' (it exists) or 'purged' (it
-- does not). No data of a row the caller cannot see is returned. Security definer (it must see rows
-- RLS hides); this leaks the existence of a uuid, accepted (2026-12-12). organizer_app only.
create function resolve_items(p_ids uuid[]) returns table (id uuid, state text)
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  with ids as (select distinct x as id from unnest(p_ids) as x where x is not null),
  found as (
    select r.id, r.space_id from public.projects r where r.id in (select id from ids)
    union all select r.id, r.space_id from public.areas r where r.id in (select id from ids)
    union all select r.id, r.space_id from public.folders r where r.id in (select id from ids)
    union all select r.id, r.space_id from public.documents r where r.id in (select id from ids) and not r.dormant
    union all select r.id, r.space_id from public.tasks r where r.id in (select id from ids) and not r.dormant
    union all select r.id, r.space_id from public.events r where r.id in (select id from ids) and not r.dormant
    union all select r.id, r.space_id from public.inbox_entries r where r.id in (select id from ids) and not r.dormant
  )
  select ids.id,
         case when exists (select 1 from found r join public.space_members m on m.space_id = r.space_id
                            where r.id = ids.id and m.user_id = public.app_user_id()) then 'visible'
              when exists (select 1 from found r where r.id = ids.id) then 'no_access'
              else 'purged' end
    from ids
$$;

-- Global search candidates (para-model i.6, ADR-026). Under RLS the planner never uses the trigram
-- indexes (ILIKE is not leakproof, so it is evaluated after the policy), so the API asks this security
-- definer function for the ids of a page and then reads those rows under RLS. Safety: the spaces come
-- only from app.user_id and space_members (no app.user_id: no rows; trashed spaces excluded), never
-- from an argument; the result is only (type, id, updated_at, rank), no title or text; organizer_app
-- only. Visibility as the route: not trashed, not under a trashed folder; archived included.
-- p_pattern: an ILIKE pattern (`\` escapes, the API's likePattern). p_pass 'title': title matches of
-- the seven kinds (0009: inbox entries too); 'text': documents and inbox entries (0009) whose text
-- matches and title does not. rank 0 = p_boost_space,
-- 1 = the rest. Order: rank, updated_at desc, id, type; the cursor (p_after_*) is the last row
-- returned (all null, or all set; p_after_type only for 'title'). At most p_limit (1–101) rows.
-- 'text' refuses (22023 search_text_too_short) a pattern without a run of 3 letters or digits.
-- Plan, per kind, the form the planner estimates cheaper for this pattern (both planned per call with
-- the pattern, EXECUTE ... USING): per space a LIMIT over the (space_id, updated_at desc, id) index
-- filtered by the pattern (stops early when hits are common), or one query over all the caller's
-- spaces (one trigram bitmap scan and a top-N sort when hits are rare).
create function search_candidates(p_pattern text, p_pass text, p_limit int,
                                  p_boost_space uuid default null, p_after_rank int default null,
                                  p_after_at timestamptz default null, p_after_id uuid default null,
                                  p_after_type entity_type default null)
returns table (type entity_type, id uuid, updated_at timestamptz, rank int)
-- volatile only because it runs EXPLAIN (not allowed in a stable function); it writes nothing
language plpgsql volatile security definer set search_path = pg_catalog, public, pg_temp as $$
#variable_conflict use_column
declare
  v_user uuid := public.app_user_id();
  v_spaces uuid[];
  v_hidden uuid[];
  v_cursor boolean := p_after_rank is not null;
  v_branch text;
  v_kind text;
  v_is_item boolean;
  v_from text;
  v_where text;
  v_per_space text;
  v_all text;
  v_plan json;
  v_cost float8;
  v_form text := current_setting('app.search_form', true);
  v_sql text := '';
begin
  if p_pass is null or p_pass not in ('title', 'text') then
    raise exception 'search_candidates: unknown pass %', p_pass using errcode = '22023';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 101 then
    raise exception 'search_candidates: limit must be 1–101' using errcode = '22023';
  end if;
  if p_pattern is null or p_pattern = '' or char_length(p_pattern) > 1000 then
    raise exception 'search_candidates: bad pattern' using errcode = '22023';
  end if;
  if p_pass = 'text' and regexp_replace(p_pattern, '\\(.)', '\1', 'g') !~ '[[:alnum:]]{3}' then
    raise exception 'search_candidates: the text pass needs 3 letters or digits in a row'
      using errcode = '22023', constraint = 'search_text_too_short';
  end if;
  if (p_after_at is not null) <> v_cursor or (p_after_id is not null) <> v_cursor
     or (p_after_type is not null) <> (v_cursor and p_pass = 'title')
     or (v_cursor and p_after_rank not in (0, 1))
     or p_after_type not in ('project', 'area', 'folder', 'document', 'task', 'event', 'inbox') then
    raise exception 'search_candidates: bad cursor' using errcode = '22023';
  end if;
  if v_user is null then return; end if;

  select array_agg(s.id) into v_spaces
    from public.space_members m join public.spaces s on s.id = m.space_id
   where m.user_id = v_user and s.deleted_at is null;
  if v_spaces is null then return; end if;

  with recursive ff (id, trashed) as (
    select f.id, f.deleted_at is not null from public.folders f
     where f.space_id = any(v_spaces) and f.parent_id is null
    union all
    select f.id, ff.trashed or f.deleted_at is not null
      from public.folders f join ff on f.parent_id = ff.id
     where f.space_id = any(v_spaces)
  )
  select coalesce(array_agg(ff.id) filter (where ff.trashed), '{}') into v_hidden from ff;

  -- title pass: all 7 kinds (items match entities.title).
  -- text pass: all 4 item kinds (entities.description, plus documents.plain_text for documents),
  -- excluding items whose entities.title already matched (so title matches rank first).
  foreach v_branch in array case when p_pass = 'title'
      then array['project:projects', 'area:areas', 'folder:folders', 'document:documents',
                 'task:tasks', 'event:events', 'inbox:inbox_entries']
      else array['document:documents', 'task:tasks', 'event:events', 'inbox:inbox_entries'] end loop
    v_kind := split_part(v_branch, ':', 1);
    v_is_item := v_kind in ('document', 'task', 'event', 'inbox');
    v_from := case
      when v_is_item then format('public.%I t join public.entities e on e.id = t.id', split_part(v_branch, ':', 2))
      else format('public.%I t', split_part(v_branch, ':', 2))
    end;
    v_where := format('%s and %s',
      case v_kind
        when 'folder' then 'not (t.id = any($3))'
        when 'project' then 't.deleted_at is null'
        when 'area' then 't.deleted_at is null'
        else 'not t.dormant and t.deleted_at is null and (t.folder_id is null or not (t.folder_id = any($3)))' end,
      case
        when p_pass = 'title' and v_is_item then 'e.title ilike $1'
        when p_pass = 'title' then 't.title ilike $1'
        when v_kind = 'document' then '(e.description ilike $1 or t.plain_text ilike $1) and not (e.title ilike $1)'
        else 'e.description ilike $1 and not (e.title ilike $1)' end);
    v_per_space := format(
      'select c.type, c.id, c.updated_at, sp.rank
         from (select x as space_id, case when x = $5 then 0 else 1 end as rank
                 from unnest($2) as x) sp
         cross join lateral (
           select %1$L::public.entity_type as type, t.id, t.updated_at from %2$s
            where t.space_id = sp.space_id and %3$s
              and t.updated_at <= case when sp.rank = $6 then $7 else ''infinity''::timestamptz end
              and (sp.rank is distinct from $6 or t.updated_at < $7
                   or (t.updated_at = $7
                       and (t.id > $8 or (t.id = $8 and %1$L::public.entity_type > $9))))
            order by t.updated_at desc, t.id limit $4) c
        where $6 is null or sp.rank >= $6
        order by sp.rank, c.updated_at desc, c.id limit $4',
      v_kind, v_from, v_where);
    v_all := format(
      'select x.type, x.id, x.updated_at, x.rank
         from (select %1$L::public.entity_type as type, t.id, t.updated_at,
                      case when t.space_id = $5 then 0 else 1 end as rank
                 from %2$s where t.space_id = any($2) and %3$s) x
        where $6 is null or x.rank > $6
           or (x.rank = $6 and (x.updated_at < $7
               or (x.updated_at = $7 and (x.id > $8 or (x.id = $8 and x.type > $9)))))
        order by x.rank, x.updated_at desc, x.id limit $4',
      v_kind, v_from, v_where);
    if v_form = 'all' then
      v_sql := v_sql || case when v_sql = '' then '' else ' union all ' end || '(' || v_all || ')';
      continue;
    elsif v_form = 'per_space' then
      v_sql := v_sql || case when v_sql = '' then '' else ' union all ' end
        || '(' || v_per_space || ')';
      continue;
    end if;
    execute 'explain (format json) ' || v_per_space into v_plan
      using p_pattern, v_spaces, v_hidden, p_limit, p_boost_space, p_after_rank, p_after_at,
            p_after_id, p_after_type;
    v_cost := (v_plan -> 0 -> 'Plan' ->> 'Total Cost')::float8;
    execute 'explain (format json) ' || v_all into v_plan
      using p_pattern, v_spaces, v_hidden, p_limit, p_boost_space, p_after_rank, p_after_at,
            p_after_id, p_after_type;
    v_sql := v_sql || case when v_sql = '' then '' else ' union all ' end || '('
      || case when (v_plan -> 0 -> 'Plan' ->> 'Total Cost')::float8 < v_cost then v_all
              else v_per_space end || ')';
  end loop;

  return query execute format(
    'select c.type, c.id, c.updated_at, c.rank from (%s) c
      order by c.rank, c.updated_at desc, c.id, c.type
      limit $4', v_sql)
    using p_pattern, v_spaces, v_hidden, p_limit, p_boost_space, p_after_rank, p_after_at,
          p_after_id, p_after_type;
end $$;

-- The table of a content kind (0009): the plural of the type, inbox_entries for inbox.
create function entity_table(p_type entity_type) returns text
language sql immutable set search_path = pg_catalog, public, pg_temp as $$
  select case p_type when 'inbox' then 'inbox_entries' else p_type::text || 's' end
$$;

-- The trash section of an item (0008): its home (inbox, resources, tasks, calendar); tasks and events
-- are not Resources anywhere, the trash included (decided 2026-12-28).
create function trash_section(p_home item_home) returns text
language sql immutable set search_path = pg_catalog, public, pg_temp as $$
  select p_home::text
$$;

-- The trash of a space (TR-01, para-model d.2): every project, area, folder, document, task and event
-- of it whose own deleted_at is set (rows hidden by a trashed folder are not listed; they count in the
-- folder's trash_items_inside, which the API computes only for the rows of the page it returns). Any member (viewers read the trash): raises 42501 for a non-member.
-- section: inbox (items in the Inbox), projects, areas, resources (folders and documents in Resources),
-- tasks (tasks in Tasks), calendar (events in the Calendar), by trash_section;
-- NULL lists every section, another value raises 22023. p_q: title contains p_q (case-insensitive,
-- literal: %, _ and \ are escaped). purge_at = deleted_at + 30 days (purge_trash). Unordered: the API
-- pages it (deleted_at desc, id).
create function list_trash(p_space uuid, p_section text default null, p_q text default null)
returns table (entity_type entity_type, id uuid, title text, deleted_at timestamptz, deleted_by uuid,
               section text, purge_at timestamptz)
language plpgsql stable set search_path = pg_catalog, public, pg_temp as $$
#variable_conflict use_column
declare
  v_like text;
begin
  if not has_role(p_space, 'viewer') then
    raise exception 'only members can list the trash' using errcode = '42501';
  end if;
  if p_section is not null and p_section not in ('inbox', 'projects', 'areas', 'resources', 'tasks', 'calendar') then
    raise exception 'list_trash: unknown section %', p_section using errcode = '22023';
  end if;
  if p_q is not null then
    v_like := '%' || replace(replace(replace(p_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;
  return query
    with entries as (
      select 'project'::entity_type as t, x.id, x.title, x.deleted_at, x.deleted_by, 'projects' as sec
        from projects x where x.space_id = p_space and x.deleted_at is not null
      union all
      select 'area'::entity_type, x.id, x.title, x.deleted_at, x.deleted_by, 'areas'
        from areas x where x.space_id = p_space and x.deleted_at is not null
      union all
      select 'folder'::entity_type, x.id, x.title, x.deleted_at, x.deleted_by, 'resources'
        from folders x where x.space_id = p_space and x.deleted_at is not null
      union all
      select 'document'::entity_type, x.id, e.title, x.deleted_at, x.deleted_by, trash_section(x.home)
        from documents x join entities e on e.id = x.id
       where x.space_id = p_space and x.deleted_at is not null and not x.dormant
      union all
      select 'task'::entity_type, x.id, e.title, x.deleted_at, x.deleted_by, trash_section(x.home)
        from tasks x join entities e on e.id = x.id
       where x.space_id = p_space and x.deleted_at is not null and not x.dormant
      union all
      select 'event'::entity_type, x.id, e.title, x.deleted_at, x.deleted_by, trash_section(x.home)
        from events x join entities e on e.id = x.id
       where x.space_id = p_space and x.deleted_at is not null and not x.dormant
      union all
      select 'inbox'::entity_type, x.id, e.title, x.deleted_at, x.deleted_by, trash_section(x.home)
        from inbox_entries x join entities e on e.id = x.id
       where x.space_id = p_space and x.deleted_at is not null and not x.dormant
    )
    select e.t, e.id, e.title, e.deleted_at, e.deleted_by, e.sec, e.deleted_at + interval '30 days'
      from entries e
     where (p_section is null or e.sec = p_section)
       and (v_like is null or e.title ilike v_like);
end $$;

-- Delete forever (para-model d.3, D31): the one removal of a trash entry, shared by delete_forever,
-- empty_trash and purge_trash (the callers check roles, lock the row and re-read deleted_at). Runs
-- with the caller's rights: only inside those security definer functions (EXECUTE revoked from the
-- API roles), so as the table owner.
-- - A space: its revisions and link log, then the row (the FKs cascade to everything in it).
-- - A folder: the folder and its subfolders hidden with it (deleted_at null) go with every item in
--   them; first, items there that were trashed separately (own deleted_at) move to the Inbox (home
--   inbox, folder null, appended) and subfolders trashed separately are detached to the Resources root
--   (parent null, appended) with their contents: both stay in the trash (TR-03 c3, c4). These moves may
--   touch archived rows, so app.system_move is set right before them and cleared right after (c.2).
--   The item -> folder FK has no action: an item missed here makes the delete fail, never vanish.
-- - Any other row: deleted.
-- Rows are deleted through the registry (0006): deleting the entities row cascades to every kind row
-- of the id (live and dormant). Then the revisions and link_log rows of every removed row (revisions have no FK). Links and
-- project_areas cascade with their ends (not logged as unlinks, t9_log); each deleted row notifies
-- <kind>.deleted (t9_notify). Returns false if the row no longer exists.
create function trash_remove_entry(p_type entity_type, p_id uuid) returns boolean
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_ids uuid[];
  v_folders uuid[];
  v_space uuid;
  v_table text;
  v_r record;
  v_gone uuid[];
  n int;
begin
  if p_type = 'space' then
    delete from revisions where space_id = p_id;
    delete from link_log where space_id = p_id;
    delete from spaces where id = p_id;
    get diagnostics n = row_count;
    return n > 0;
  end if;
  if p_type = 'folder' then
    select space_id into v_space from folders where id = p_id;
    if v_space is null then return false; end if;
    with recursive sub as (
      select f.id from folders f where f.id = p_id
      union all
      select f.id from folders f join sub on f.parent_id = sub.id where f.deleted_at is null
    )
    select array_agg(id) into v_folders from sub;
    perform set_config('app.system_move', 'on', true);
    -- one row at a time, in id order, each appended after the last sibling of its new place (as the
    -- API's appendPosition): subfolders at the Resources root (folders and items share that order),
    -- items at the end of their kind in the Inbox
    for v_r in select f.id from folders f
                where f.parent_id = any (v_folders) and f.deleted_at is not null order by f.id loop
      update folders set parent_id = null,
             position = position_after(greatest(
               (select max(x.position) filter (where is_valid_position(x.position)) from folders x
                 where x.space_id = v_space and x.parent_id is null),
               (select max(x.position) filter (where is_valid_position(x.position)) from documents x
                 where x.space_id = v_space and x.home = 'resources' and x.folder_id is null),
               (select max(x.position) filter (where is_valid_position(x.position)) from tasks x
                 where x.space_id = v_space and x.home = 'resources' and x.folder_id is null),
               (select max(x.position) filter (where is_valid_position(x.position)) from events x
                 where x.space_id = v_space and x.home = 'resources' and x.folder_id is null)))
       where id = v_r.id;
    end loop;
    foreach v_table in array array['events', 'tasks', 'documents'] loop
      for v_r in execute format('select id from %I where folder_id = any ($1) and deleted_at is not null and not dormant order by id',
                              v_table) using v_folders loop
        execute format(
          'update %1$I set home = ''inbox'', folder_id = null,
                  position = position_after((select max(x.position) filter (where is_valid_position(x.position))
                                               from %1$I x where x.space_id = $2 and x.home = ''inbox'' and not x.dormant))
            where id = $1 and not dormant', v_table) using v_r.id, v_space;
      end loop;
    end loop;
    perform set_config('app.system_move', '', true);
    perform set_config('app.completing', '', true);   -- only complete_task / undo_task_completion set it
    v_ids := v_folders;
    -- lock order (0006): the kind rows first, in id order (as bump_version: kind row, then registry),
    -- then the registry rows; the cascade removes every kind row of each id (live and dormant)
    perform 1 from (select f.id from folders f where f.id = any (v_folders) order by f.id for update) l;
    foreach v_table in array array['events', 'tasks', 'documents'] loop
      execute format('select count(*) from (select x.id from %I x where x.folder_id = any ($1) and not x.dormant order by x.id for update) l',
                     v_table) using v_folders;
    end loop;
    foreach v_table in array array['events', 'tasks', 'documents'] loop
      execute format('with d as (delete from entities e where e.id in (select x.id from %I x where x.folder_id = any ($1) and not x.dormant)
                                 returning e.id) select array_agg(id) from d',
                     v_table) into v_gone using v_folders;
      v_ids := v_ids || coalesce(v_gone, '{}');
    end loop;
    delete from entities where id = any (v_folders) and kind = 'folder';
  else
    delete from entities where id = p_id and kind = p_type::text::entity_kind;
    get diagnostics n = row_count;
    if n = 0 then return false; end if;
    v_ids := array[p_id];
  end if;
  delete from revisions where entity_id = any (v_ids);
  delete from link_log where owner_id = any (v_ids) or target_id = any (v_ids);
  return true;
end $$;

-- The space of a content row for delete_forever and empty_trash: P0002 not_found unless the caller is
-- a member of a live space holding it, 42501 unless an owner (D30; the user of a personal space is its
-- owner).
create function trash_require_owner(p_space uuid) returns void
language plpgsql stable set search_path = pg_catalog, public, pg_temp as $$
begin
  if p_space is null or not has_role(p_space, 'viewer')
     or not exists (select 1 from spaces s where s.id = p_space and s.deleted_at is null) then
    raise exception 'not found' using errcode = 'P0002', constraint = 'not_found';
  end if;
  if not has_role(p_space, 'owner') then
    raise exception 'only an owner can delete forever' using errcode = '42501';
  end if;
end $$;

-- Delete one trash entry forever (TR-06, para-model d.3; owner only): 22023 for type space (use
-- delete_space_forever); P0002 not_found for an unknown row, a non-member or a trashed space; 42501
-- for a non-owner; the row is locked FOR UPDATE and deleted_at re-read: not in the trash (restored
-- meanwhile, or only hidden by a trashed folder) 55000 not_in_trash (API 409). Not undoable: the
-- revisions and link log go with it (trash_remove_entry).
create function delete_forever(p_type entity_type, p_id uuid) returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_space uuid;
  v_deleted timestamptz;
  n int;
begin
  perform set_config('app.system_move', '', true);
  perform set_config('app.completing', '', true);   -- only complete_task / undo_task_completion set it
  if p_type is null or p_type = 'space' then
    raise exception 'delete_forever: % is not a content type', p_type using errcode = '22023';
  end if;
  -- the live row of the id only: the registry's kind is p_type (0006; a dormant row is never an entry)
  execute format('select x.space_id from %I x join entities e on e.id = x.id and e.kind = $2 where x.id = $1',
                 entity_table(p_type)) into v_space using p_id, p_type::text::entity_kind;
  perform trash_require_owner(v_space);
  execute format('select x.deleted_at from %I x join entities e on e.id = x.id and e.kind = $2 where x.id = $1 for update of x',
                 entity_table(p_type))
    into v_deleted using p_id, p_type::text::entity_kind;
  get diagnostics n = row_count;
  if n = 0 then
    raise exception 'not found' using errcode = 'P0002', constraint = 'not_found';
  end if;
  if v_deleted is null then
    raise exception 'not in the trash' using errcode = '55000', constraint = 'not_in_trash';
  end if;
  perform trash_remove_entry(p_type, p_id);
end $$;

-- Empty the trash of a space (TR-06; owner only; P0002 not_found / 42501 as delete_forever): every
-- entry (own deleted_at set) is locked FOR UPDATE and re-read, then removed (trash_remove_entry).
-- Entries restored meanwhile are skipped and returned ({type, id, title}) so the client can say so;
-- rows gone meanwhile are ignored. Returns the number removed and the skipped entries.
create function empty_trash(p_space uuid) returns table (deleted int, skipped jsonb)
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_r record;
  v_deleted timestamptz;
  v_title text;
  v_count int := 0;
  v_skipped jsonb := '[]';
  n int;
begin
  perform set_config('app.system_move', '', true);
  perform set_config('app.completing', '', true);
  perform trash_require_owner(p_space);
  for v_r in
    select 'project'::entity_type as t, x.id from projects x where x.space_id = p_space and x.deleted_at is not null
    union all select 'area', x.id from areas x where x.space_id = p_space and x.deleted_at is not null
    union all select 'folder', x.id from folders x where x.space_id = p_space and x.deleted_at is not null
    union all select 'document', x.id from documents x where x.space_id = p_space and x.deleted_at is not null and not x.dormant
    union all select 'task', x.id from tasks x where x.space_id = p_space and x.deleted_at is not null and not x.dormant
    union all select 'event', x.id from events x where x.space_id = p_space and x.deleted_at is not null and not x.dormant
    union all select 'inbox', x.id from inbox_entries x where x.space_id = p_space and x.deleted_at is not null and not x.dormant
    order by 1, 2
  loop
    execute format('select x.deleted_at, %s from %I x join entities e on e.id = x.id and e.kind = $2
                     where x.id = $1 for update of x',
                   case when v_r.t in ('document', 'task', 'event', 'inbox') then 'e.title' else 'x.title' end,
                   entity_table(v_r.t))
      into v_deleted, v_title using v_r.id, v_r.t::text::entity_kind;
    get diagnostics n = row_count;
    if n = 0 then
      continue;
    end if;
    if v_deleted is null then
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('type', v_r.t, 'id', v_r.id, 'title', v_title));
      continue;
    end if;
    if trash_remove_entry(v_r.t, v_r.id) then
      v_count := v_count + 1;
    end if;
  end loop;
  return query select v_count, v_skipped;
end $$;

-- Delete a trashed space forever (TR-04, para-model d.3; owner only, from Deleted spaces):
-- 1. not a member: P0002 not_found; not an owner: 42501;
-- 2. the row is locked FOR UPDATE; not in the trash (restored meanwhile): 55000 not_in_trash (API 409);
-- 3. a personal space: 23514 personal_space (only account deletion removes it);
-- 4. p_confirm_name must equal the title exactly (no trimming, no case folding): else 22023
--    name_mismatch (API 422);
-- 5. its revisions and link log, then the space (the FKs cascade to its content, links, invites and
--    memberships; trash_remove_entry);
-- 6. notifies space.deleted (t9_notify); members' member.deleted follow from the cascade.
create function delete_space_forever(p_space uuid, p_confirm_name text) returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_space spaces;
begin
  perform set_config('app.system_move', '', true);
  perform set_config('app.completing', '', true);   -- only complete_task / undo_task_completion set it
  if p_space is null or not has_role(p_space, 'viewer') then
    raise exception 'not found' using errcode = 'P0002', constraint = 'not_found';
  end if;
  if not has_role(p_space, 'owner') then
    raise exception 'only an owner can delete a space forever' using errcode = '42501';
  end if;
  select * into v_space from spaces where id = p_space for update;
  if v_space.id is null then
    raise exception 'not found' using errcode = 'P0002', constraint = 'not_found';
  end if;
  if v_space.deleted_at is null then
    raise exception 'not in the trash' using errcode = '55000', constraint = 'not_in_trash';
  end if;
  if v_space.is_personal then
    raise exception 'personal space cannot be deleted' using errcode = '23514', constraint = 'personal_space';
  end if;
  if p_confirm_name is distinct from v_space.title then
    raise exception 'the name does not match' using errcode = '22023', constraint = 'name_mismatch';
  end if;
  perform trash_remove_entry('space', p_space);
end $$;

-- Maintenance (daily cron, run as the database owner; para-model d.4): every trash entry deleted more
-- than p_older_than ago is removed with trash_remove_entry (the removal of delete_forever), spaces
-- first (their content goes with them), then projects, areas, folders and items, each locked FOR
-- UPDATE and re-read (restored meanwhile: kept). In a purged folder, items and subfolders trashed
-- separately are moved out and stay in the trash with their own timer. Archived rows that are not
-- effectively trashed are never deleted (no expiry, c.1). A personal space is in the trash only after
-- its user's account deletion (delete_account) and is removed here like any other space.
create function purge_trash(p_older_than interval default interval '30 days') returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_cutoff timestamptz := now() - p_older_than;
  v_table text;
  v_type entity_type;
  v_r record;
  v_deleted timestamptz;
  n int;
begin
  perform set_config('app.system_move', '', true);
  perform set_config('app.completing', '', true);   -- only complete_task / undo_task_completion set it
  foreach v_table in array array['spaces', 'projects', 'areas', 'folders', 'documents', 'tasks', 'events',
                                 'inbox_entries'] loop
    v_type := case v_table when 'inbox_entries' then 'inbox' else rtrim(v_table, 's') end::entity_type;
    -- a dormant row is never trashed (CHECK <table>_dormant_check); the live row's kind is the table's
    -- (0006): spaces are not in the registry
    for v_r in execute format('select id from %I where deleted_at < $1 order by id', v_table)
                 using v_cutoff loop
      if v_table = 'spaces' then
        execute 'select deleted_at from spaces where id = $1 for update' into v_deleted using v_r.id;
      else
        execute format('select x.deleted_at from %I x join entities e on e.id = x.id and e.kind = $2
                         where x.id = $1 for update of x', v_table)
          into v_deleted using v_r.id, v_type::text::entity_kind;
      end if;
      get diagnostics n = row_count;
      if n = 0 or v_deleted is null or v_deleted >= v_cutoff then
        continue;
      end if;
      perform trash_remove_entry(v_type, v_r.id);
    end loop;
  end loop;
end $$;

-- ================================================================ account deletion (ADR-025, para-model i.8)

-- True if p_sub belongs to a deleted account (a deleted_accounts row). resolveUser (organizer_auth)
-- calls it only when no user has that sub, and then answers 403 account_deleted and creates nothing.
-- EXECUTE: organizer_auth only.
create function account_deleted(p_sub text) returns boolean
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select exists (select 1 from public.deleted_accounts d where d.keycloak_sub = p_sub)
$$;

-- Spaces that block account deletion (ST-06 c2): live shared (not personal) spaces where the caller
-- is the only owner, by name, id. Invoker's rights: RLS shows only the caller's spaces.
create function account_deletion_blockers()
returns table (id uuid, name text)
language sql stable set search_path = pg_catalog, public, pg_temp as $$
  select s.id, s.title
    from public.spaces s
    join public.space_members m on m.space_id = s.id and m.user_id = public.app_user_id() and m.role = 'owner'
   where not s.is_personal and s.deleted_at is null
     and not exists (select 1 from public.space_members o
                      where o.space_id = s.id and o.role = 'owner' and o.user_id <> m.user_id)
   order by s.title, s.id
$$;

-- Delete the caller's account (DELETE /api/me; para-model i.8, ADR-025). Called as organizer_app with
-- app.user_id: it always deletes app.user_id, never another user. One transaction (the caller's):
-- 0. lock order: the user row, then the user's spaces before any invite (the cascade of a deleted
--    space), like delete_space_forever and accept_invite (space, then invite), so no deadlock with
--    them: in id order, the trashed shared spaces it alone owns and deletes for update, the others
--    (left, or the personal space trashed) for no key update, the spaces of invites it accepted and
--    no longer belongs to for key share; no current user (also a second, concurrent deletion that
--    waited on the row): 42501 account_deleted (API 403);
-- 1. 55000 sole_owner, DETAIL [{"id","name"}], while the only owner of a live shared space (API 409);
-- 2. shared spaces in the trash it solely owns are deleted for good (trash_remove_entry);
-- 3. every other shared membership is removed (t9_former records a former member row: content stays,
--    shown as "Deleted user"); invites (also those the user accepted) stay as history;
-- 4. the personal space is trashed (app.account_deletion, space_protect_personal); purge_trash
--    removes it after 30 days;
-- 5. the user's id is removed from documents.unversioned_contributor_ids (no version, no revision);
-- 6. every invite it accepted loses its email (space_invites_email_present: accepted ones only;
--    pending invites others sent to that email stay), the sub goes to deleted_accounts and the row becomes an anonymised tombstone (no sub, email,
--    names, avatar, settings; deleted_at set), kept forever.
-- Notifications: member.deleted per left space, space.deleted for the trashed personal space and the
-- deleted spaces (the stream sends access_revoked; collab closes the connections).
create function delete_account() returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_me public.users;
  v_blocked jsonb;
  v_r record;
begin
  perform pg_catalog.set_config('app.system_move', '', true);
  perform pg_catalog.set_config('app.completing', '', true);
  perform pg_catalog.set_config('app.account_deletion', '', true);
  select * into v_me from public.users where id = public.app_user_id() for update;
  if v_me.id is null or v_me.deleted_at is not null then
    -- also a second, concurrent deletion of the same account (it waited on the row lock): 403
    raise exception 'account_deleted' using errcode = '42501', constraint = 'account_deleted';
  end if;
  -- one pass in id order: the trashed shared spaces it alone owns (deleted below) for update, every
  -- other space of the user (left, or the personal one trashed) for no key update, and the spaces of
  -- invites it accepted but is no longer a member of (their email is cleared in 6; lock order: a
  -- space before its invites) for key share
  for v_r in
    select s.id, m.user_id is not null as member,
           (m.role = 'owner' and not s.is_personal and s.deleted_at is not null
            and not exists (select 1 from public.space_members o
                             where o.space_id = s.id and o.role = 'owner' and o.user_id <> v_me.id)) as gone
      from (select x.space_id from public.space_members x where x.user_id = v_me.id
            union
            select i.space_id from public.space_invites i where i.accepted_by = v_me.id) mine
      join public.spaces s on s.id = mine.space_id
      left join public.space_members m on m.space_id = s.id and m.user_id = v_me.id
     order by s.id
  loop
    if v_r.gone then
      perform 1 from public.spaces where id = v_r.id for update;
    elsif v_r.member then
      perform 1 from public.spaces where id = v_r.id for no key update;
    else
      perform 1 from public.spaces where id = v_r.id for key share;
    end if;
  end loop;
  -- 1
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', s.id, 'name', s.title) order by s.title, s.id)
    into v_blocked
    from public.spaces s join public.space_members m on m.space_id = s.id
   where m.user_id = v_me.id and m.role = 'owner' and not s.is_personal and s.deleted_at is null
     and not exists (select 1 from public.space_members o
                      where o.space_id = s.id and o.role = 'owner' and o.user_id <> v_me.id);
  if v_blocked is not null then
    raise exception 'sole_owner' using errcode = '55000', constraint = 'sole_owner', detail = v_blocked::text;
  end if;
  -- 2
  for v_r in
    select s.id from public.spaces s join public.space_members m on m.space_id = s.id
     where m.user_id = v_me.id and m.role = 'owner' and not s.is_personal and s.deleted_at is not null
       and not exists (select 1 from public.space_members o
                        where o.space_id = s.id and o.role = 'owner' and o.user_id <> v_me.id)
     order by s.id
  loop
    perform public.trash_remove_entry('space', v_r.id);
  end loop;
  -- 3
  delete from public.space_members m
   using public.spaces s
   where s.id = m.space_id and m.user_id = v_me.id and not s.is_personal;
  -- 4
  perform pg_catalog.set_config('app.account_deletion', 'on', true);
  update public.spaces set deleted_at = pg_catalog.now()
   where created_by = v_me.id and is_personal and deleted_at is null;
  perform pg_catalog.set_config('app.account_deletion', '', true);
  -- 5 (every row of the id, dormant ones too: no user id is kept anywhere; a dormant row makes no
  --    version or revision, t3_bump_update and t9_revision_update carry WHEN (not new.dormant))
  update public.documents
     set unversioned_contributor_ids = pg_catalog.array_remove(unversioned_contributor_ids, v_me.id)
   where v_me.id = any (unversioned_contributor_ids);
  -- 6
  -- the invites it accepted keep no address of it (history: "used", acceptor "Deleted user"); pending
  -- invites others sent to that email are not touched (a later sign-up with it may accept them)
  update public.space_invites set email = null where accepted_by = v_me.id;
  insert into public.deleted_accounts (keycloak_sub) values (v_me.keycloak_sub)
    on conflict (keycloak_sub) do nothing;
  update public.users
     set keycloak_sub = null, email = null, email_verified = false, idp_name = null,
         display_name = null, avatar_url = null, settings = '{}', deleted_at = pg_catalog.now()
   where id = v_me.id;
end $$;

-- ================================================================ links (ADR-020, para-model b.4, g, h)

-- t0_link_creator: under the API (app.user_id set) a link's creator is always the current user (like
-- L4 in bump_version), and created_at is the insert time.
create function link_set_creator() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
begin
  if app_user_id() is not null then
    new.created_by := app_user_id();
  end if;
  new.created_at := now();
  return new;
end $$;

-- t5_link_check (before insert; existing links are never checked again, they stay when an end is
-- trashed or moves to the Inbox and are hidden by the list queries):
-- - both ends are locked FOR KEY SHARE first (owner, then target: the order archive_container locks
--   in), before their states are read: archiving (archive_container, and the API's archive of an item
--   or folder) locks the row FOR UPDATE, which conflicts, so a link waits for a pending archive and then
--   sees it (READ COMMITTED), and an archive waits for a pending link and counts it;
-- - both ends visible and not trashed (entity_state), else P0002 constraint not_found (API 404);
-- - neither end archived (it or a folder above it), else 55000 constraint archived (API 409; c.2);
-- - both ends in the link's space, else 23514 cross_space (API 422; the composite FKs also hold it);
-- - a folder links only a document whose home is Resources and that does not live directly in that
--   folder (0008: no tasks or events), else 23514 link_folder_target (API 422 invalid_request);
-- - a pair is linked at most once, else 23505 already_linked (API 409; the unique index
--   item_links_pair_idx and the unique constraint of project_areas back it up under concurrency).
-- The allowed pairs: project-area is project_areas; item_links targets an item_id whose registry kind
-- must be document, task, event or inbox (0009, ADR-036: projects and areas link inbox entries; a
-- folder still links only documents, link_folder_target) (checked here).
create function link_check() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_row jsonb := to_jsonb(new);
  v_owner_type entity_type;
  v_owner uuid;
  v_target_type entity_type;
  v_target uuid;
  v_space uuid;
  v_home item_home;
  v_folder uuid;
  v_dup boolean;
  v_state text;
  v_end record;
  v_live text;
begin
  if tg_table_name = 'project_areas' then
    v_owner_type := 'project';
    v_owner := new.project_id;
    v_target_type := 'area';
    v_target := new.area_id;
  else
    if num_nonnulls(v_row ->> 'project_id', v_row ->> 'area_id', v_row ->> 'folder_id') <> 1 then
      return new;   -- the CHECK item_links_one_owner rejects it
    end if;
    v_owner_type := case when v_row ->> 'project_id' is not null then 'project'
                         when v_row ->> 'area_id' is not null then 'area' else 'folder' end;
    v_owner := coalesce(v_row ->> 'project_id', v_row ->> 'area_id', v_row ->> 'folder_id')::uuid;
    v_target := (v_row ->> 'item_id')::uuid;
    if v_target is null then
      return new;   -- NOT NULL rejects it
    end if;
    -- the item's live kind (0007; the registry), read with a share lock (0010, entity_kind_share): a
    -- concurrent type change is waited for and then seen; not an item kind: no such link end
    v_target_type := entity_kind_share(v_target)::text::entity_type;
    if v_target_type is null or v_target_type not in ('document', 'task', 'event', 'inbox') then
      raise exception 'link end not found' using errcode = 'P0002', constraint = 'not_found';
    end if;
  end if;
  if v_owner is null or v_target is null then
    return new;   -- NOT NULL rejects it
  end if;
  -- only the live row of an item (0006): the owner is a project, area or folder (no dormant rows)
  v_live := case when v_target_type in ('document', 'task', 'event', 'inbox') then ' and not dormant' else '' end;
  execute format('select 1 from %I where id = $1 for key share', entity_table(v_owner_type)) using v_owner;
  execute format('select 1 from %I where id = $1' || v_live || ' for key share', entity_table(v_target_type)) using v_target;
  for v_end in select * from (values (1, v_owner_type, v_owner), (2, v_target_type, v_target)) e (n, t, id)
                order by n loop
    v_state := entity_state(v_end.t, v_end.id);
    if v_state is null or v_state = 'trashed' then
      raise exception 'link end not found' using errcode = 'P0002', constraint = 'not_found';
    end if;
    if v_state = 'archived' then
      raise exception 'a link end is archived' using errcode = '55000', constraint = 'archived';
    end if;
    execute format('select space_id from %I where id = $1%s', entity_table(v_end.t),
                   case when v_end.n = 2 then v_live else '' end) into v_space using v_end.id;
    if v_space <> new.space_id then
      raise exception 'link ends must be in the link''s space' using errcode = '23514', constraint = 'cross_space';
    end if;
  end loop;
  if v_owner_type = 'folder' then
    execute format('select home, folder_id from %I where id = $1%s', entity_table(v_target_type), v_live)
      into v_home, v_folder using v_target;
    if v_target_type <> 'document' or v_home is distinct from 'resources'
       or v_folder is not distinct from v_owner then
      raise exception 'a folder links only documents in Resources outside that folder'
        using errcode = '23514', constraint = 'link_folder_target';
    end if;
  end if;
  if tg_table_name = 'project_areas' then
    v_dup := exists (select 1 from project_areas where project_id = v_owner and area_id = v_target);
  else
    v_dup := exists (select 1 from item_links
                      where coalesce(project_id, area_id, folder_id) = v_owner
                        and item_id = v_target);
  end if;
  if v_dup then
    raise exception 'already linked' using errcode = '23505', constraint = 'already_linked';
  end if;
  return new;
end $$;

-- t9_log: writes link_log ('linked' on insert, 'unlinked' on delete; not on position updates).
-- created_by is app.user_id. A delete cascaded from deleting an end or the space (purge_trash,
-- account deletion) is not an unlink and is not logged (the log of a deleted space goes with it).
-- A logged add or remove also moves activity_at of its project and area ends (owner, and the area of
-- project_areas) to now(): no version, revision or notification (meta_changed_fields excludes it).
-- Deadlock-free by construction: each end is updated only if its row lock can be taken at once
-- (FOR NO KEY UPDATE SKIP LOCKED), so this trigger never waits for a row lock. An end skipped because
-- another transaction holds its lock is usually being written by that transaction (a row change through
-- t2_activity, or another link change through this trigger), which moves activity_at itself; if that
-- transaction does not write the row (e.g. a PATCH answered 409) or rolls back, this move is lost.
-- activity_at only orders lists, so that is accepted in exchange for never raising a 40P01.
create function link_write_log() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_row jsonb;
  v_owner_type entity_type;
  v_owner uuid;
  v_target_type entity_type;
  v_target uuid;
  v_space uuid;
  v_exists boolean;
begin
  v_row := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_space := (v_row ->> 'space_id')::uuid;
  if tg_table_name = 'project_areas' then
    v_owner_type := 'project';
    v_owner := (v_row ->> 'project_id')::uuid;
    v_target_type := 'area';
    v_target := (v_row ->> 'area_id')::uuid;
  else
    v_owner_type := case when v_row ->> 'project_id' is not null then 'project'
                         when v_row ->> 'area_id' is not null then 'area' else 'folder' end;
    v_owner := coalesce(v_row ->> 'project_id', v_row ->> 'area_id', v_row ->> 'folder_id')::uuid;
    v_target := (v_row ->> 'item_id')::uuid;
    -- the kind at the time of the change (0007): the item's registry row
    select e.kind::text::entity_type into v_target_type from entities e where e.id = v_target;
  end if;
  if tg_op = 'DELETE' then
    if not exists (select 1 from spaces where id = v_space) or v_target_type is null then
      return null;
    end if;
    -- the target's live row (0006; a dormant row is not the item); owners have no dormant rows
    execute format('select exists (select 1 from %I where id = $1) and exists (select 1 from %I where id = $2%s)',
                   entity_table(v_owner_type), entity_table(v_target_type),
                   case when v_target_type in ('document', 'task', 'event', 'inbox') then ' and not dormant' else '' end)
      into v_exists using v_owner, v_target;
    if not v_exists then
      return null;
    end if;
  end if;
  insert into link_log (space_id, op, owner_type, owner_id, target_type, target_id, link_id, created_by)
  values (v_space, case when tg_op = 'DELETE' then 'unlinked' else 'linked' end,
          v_owner_type, v_owner, v_target_type, v_target, (v_row ->> 'id')::uuid, app_user_id());
  if v_owner_type = 'project' then
    update projects set activity_at = now()
     where id = (select id from projects where id = v_owner for no key update skip locked);
  elsif v_owner_type = 'area' then
    update areas set activity_at = now()
     where id = (select id from areas where id = v_owner for no key update skip locked);
  end if;
  if v_target_type = 'area' then
    update areas set activity_at = now()
     where id = (select id from areas where id = v_target for no key update skip locked);
  end if;
  return null;
end $$;

-- t9_notify: {"type": "link.created" | "link.deleted" | "link.updated", "id": link id, "spaceId",
-- "version": null}; updated only when a position changed (para-model h).
create function notify_link_change() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_row jsonb;
  v_op text;
begin
  if tg_op = 'INSERT' then
    v_row := to_jsonb(new);
    v_op := 'created';
  elsif tg_op = 'DELETE' then
    v_row := to_jsonb(old);
    v_op := 'deleted';
  else
    -- only a position change (not e.g. created_by cleared by account deletion)
    if (to_jsonb(new) ->> 'position', to_jsonb(new) ->> 'project_position', to_jsonb(new) ->> 'area_position')
       is not distinct from
       (to_jsonb(old) ->> 'position', to_jsonb(old) ->> 'project_position', to_jsonb(old) ->> 'area_position') then
      return null;
    end if;
    v_row := to_jsonb(new);
    v_op := 'updated';
  end if;
  perform public.organizer_send_notify('organizer_changes', json_build_object(
    'type',    'link.' || v_op,
    'id',      v_row -> 'id',
    'spaceId', v_row -> 'space_id',
    'version', null)::text);
  return null;
end $$;

do $$
declare
  t text;
begin
  foreach t in array array['project_areas', 'item_links'] loop
    execute format('create trigger t0_link_creator before insert on %I for each row execute function link_set_creator()', t);
    execute format('create trigger t5_link_check before insert on %I for each row execute function link_check()', t);
    execute format('create trigger t9_log after insert or delete on %I for each row execute function link_write_log()', t);
    execute format('create trigger t9_notify after insert or update or delete on %I for each row execute function notify_link_change()', t);
  end loop;
end $$;

-- ================================================================ archive (ADR-021, para-model c.3)

-- The active items linked to project or area p_owner (item_links; folder links are not a "use"), each
-- with is_shared: another active (not trashed, not archived) project or area links it too. A
-- completed project is active. Not security definer: RLS applies.
create function archive_candidates(p_owner uuid)
returns table (item_type entity_type, item_id uuid, is_shared boolean)
language sql stable set search_path = pg_catalog, public, pg_temp as $$
  with linked as (
    select e.kind::text::entity_type as item_type, l.item_id
      from public.item_links l
      join public.entities e on e.id = l.item_id
     where coalesce(l.project_id, l.area_id) = p_owner
  ),
  active as (
    select k.* from linked k where public.item_is_active(k.item_type, k.item_id)
  ),
  shared as (
    select distinct k.item_id
      from active k
      join public.item_links o on o.item_id = k.item_id
                              and coalesce(o.project_id, o.area_id) is not null
                              and coalesce(o.project_id, o.area_id) <> p_owner
      left join public.projects p on p.id = o.project_id
      left join public.areas a    on a.id = o.area_id
     where coalesce(p.deleted_at, a.deleted_at) is null
       and coalesce(p.archived_at, a.archived_at) is null
  )
  select k.item_type, k.item_id, k.item_id in (select item_id from shared) from active k
$$;

-- The archive dialog's counts (PA-11 c2): unique (linked only here) and shared active linked items of
-- a project or area. 22023 for another type.
create function archive_preview(p_type entity_type, p_id uuid)
returns table (unique_count int, shared_count int)
language plpgsql stable set search_path = pg_catalog, public, pg_temp as $$
begin
  if p_type is null or p_type not in ('project', 'area') then
    raise exception 'archive_preview: % is not a project or area', p_type using errcode = '22023';
  end if;
  return query
    select (count(*) filter (where not c.is_shared))::int, (count(*) filter (where c.is_shared))::int
      from archive_candidates(p_id) c;
end $$;

-- Archive a project or area in one transaction (PA-11 c3, para-model c.3), editor or owner:
-- 1. the row is locked FOR UPDATE; p_base_version above its version: 22023 base_version_ahead (API
--    422), below: 22023 base_version_stale (API 409 conflict; the API answers the PATCH-shaped conflict
--    before calling); already
--    archived: 55000 archived; trashed or invisible: P0002 not_found; a viewer: 42501;
-- 2. the candidate items (every item it links) are locked FOR UPDATE in id order, then the unique ones
--    are computed from that locked set (t5_link_check locks its target FOR KEY SHARE, so no link to
--    another project or area can be added in between);
-- 3. p_action on the unique items: keep (nothing moves; Inbox items stay in the Inbox), archive
--    (archived_at set, one revision each), inbox (home inbox, folder null, appended; one revision each);
-- 4. archived_at is set on the project or area; its links are kept.
-- Returns affected (the rows p_action changed) and shared (the active items another active project or
-- area also links). Not security definer: RLS and the triggers apply as for the caller.
create function archive_container(p_type entity_type, p_id uuid, p_base_version int,
                                  p_action text default 'keep')
returns table (affected int, shared int)
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_table text;
  v_space uuid;
  v_version int;
  v_archived timestamptz;
  r record;
  n int;
  v_affected int := 0;
  v_shared int := 0;
begin
  if p_type is null or p_type not in ('project', 'area') then
    raise exception 'archive_container: % is not a project or area', p_type using errcode = '22023';
  end if;
  if p_action is null or p_action not in ('keep', 'archive', 'inbox') then
    raise exception 'archive_container: unknown action %', p_action using errcode = '22023';
  end if;
  v_table := p_type::text || 's';
  execute format('select space_id from %I where id = $1', v_table) into v_space using p_id;
  if v_space is null then
    raise exception 'not found' using errcode = 'P0002', constraint = 'not_found';
  end if;
  if not has_role(v_space, 'editor') then
    raise exception 'only owner or editor can archive' using errcode = '42501';
  end if;
  execute format('select version, archived_at from %I where id = $1 for update', v_table)
    into v_version, v_archived using p_id;
  if entity_state(p_type, p_id) is null or entity_state(p_type, p_id) = 'trashed' then
    raise exception 'not found' using errcode = 'P0002', constraint = 'not_found';
  end if;
  if p_base_version is null or p_base_version > v_version then
    raise exception 'baseVersion is above the current version' using errcode = '22023',
      constraint = 'base_version_ahead';
  end if;
  if p_base_version < v_version then
    raise exception 'changed since baseVersion' using errcode = '22023', constraint = 'base_version_stale';
  end if;
  if v_archived is not null then
    raise exception 'already archived' using errcode = '55000', constraint = 'archived';
  end if;

  for r in select x.t, x.id
             from (select entity_table(e.kind::text::entity_type) as t, l.item_id as id
                     from item_links l join entities e on e.id = l.item_id
                    where coalesce(l.project_id, l.area_id) = p_id) x
            order by x.id loop
    execute format('select 1 from %I where id = $1 and not dormant for update', r.t) using r.id;
  end loop;

  for r in select c.item_type, c.item_id, c.is_shared from archive_candidates(p_id) c order by c.item_id loop
    if r.is_shared then
      v_shared := v_shared + 1;
    elsif p_action = 'archive' then
      execute format('update %I set archived_at = now() where id = $1 and not dormant', entity_table(r.item_type))
        using r.item_id;
      get diagnostics n = row_count;
      v_affected := v_affected + n;
    elsif p_action = 'inbox' then
      execute format(
        'update %1$I x set home = ''inbox'', folder_id = null,
                position = position_after((select max(y.position) filter (where is_valid_position(y.position))
                                             from %1$I y where y.space_id = x.space_id and y.home = ''inbox''
                                              and not y.dormant))
          where x.id = $1 and x.home <> ''inbox'' and not x.dormant', entity_table(r.item_type))
        using r.item_id;
      get diagnostics n = row_count;
      v_affected := v_affected + n;
    end if;
  end loop;

  execute format('update %I set archived_at = now() where id = $1', v_table) using p_id;
  return query select v_affected, v_shared;
end $$;

-- ================================================================ Row Level Security

alter table users         enable row level security;
alter table spaces        enable row level security;
alter table space_members enable row level security;
alter table space_invites enable row level security;
alter table projects      enable row level security;
alter table areas         enable row level security;
alter table folders       enable row level security;
alter table documents     enable row level security;
alter table tasks         enable row level security;
alter table events        enable row level security;
alter table inbox_entries enable row level security;
alter table project_areas enable row level security;
alter table item_links    enable row level security;
alter table revisions     enable row level security;
alter table link_log      enable row level security;
alter table space_former_members enable row level security;
alter table task_log enable row level security;
-- deleted_accounts: RLS on, no policies, no grants (only the security definer functions reach it)
alter table deleted_accounts enable row level security;
alter table entities      enable row level security;

-- users: yourself and people you share a space with. The sub lookup and the first-sign-in insert run as organizer_auth.
create policy users_select on users for select to organizer_app
  using (id = app_user_id() or shares_space_with(id));
-- own live row only: a tombstone (deleted_at set) cannot be changed, also by a request that raced
-- the deletion
create policy users_update on users for update to organizer_app
  using (id = app_user_id() and deleted_at is null) with check (id = app_user_id() and deleted_at is null);
-- organizer_auth (resolveUser) never reaches a tombstone (deleted_at set): it cannot read, revive or
-- reassign one.
create policy users_auth on users for all to organizer_auth
  using (deleted_at is null) with check (deleted_at is null);

-- spaces
-- Visible to members only. Creating a space: organizer_app inserts it with an id it chose and without
-- RETURNING, then selects it by that id in the next statement. The owner membership comes from the AFTER
-- trigger t8_owner, so has_role sees it once the INSERT has ended, not during it: INSERT ... RETURNING
-- is refused (42501).
-- No delete policy: a space is removed only by delete_space_forever, purge_trash and account deletion
-- (security definer).
create policy spaces_select on spaces for select to organizer_app
  using (has_role(id, 'viewer'));
create policy spaces_insert on spaces for insert to organizer_app
  with check (not is_personal  -- personal spaces are created only by the sign-up trigger
              and created_by = app_user_id()
              -- not by a request that raced its own account deletion (a tombstone owns nothing new)
              and exists (select 1 from public.users u where u.id = app_user_id() and u.deleted_at is null));
-- Renaming or trashing a space needs owner.
create policy spaces_update on spaces for update to organizer_app
  using (has_role(id, 'owner')) with check (has_role(id, 'owner'));

-- space_members: visible to all members; owner can change roles; anyone can leave on their own
create policy members_select on space_members for select to organizer_app
  using (has_role(space_id, 'viewer'));
-- No insert policy or grant: members are added only by accept_invite and the space triggers
-- (t8_owner: the creator of a space; personal spaces at sign-up), all security definer (2026-12-15).
create policy members_update on space_members for update to organizer_app
  using (has_role(space_id, 'owner')) with check (has_role(space_id, 'owner'));
create policy members_delete on space_members for delete to organizer_app
  using (has_role(space_id, 'owner') or user_id = app_user_id());

-- space_former_members: visible to all members; written only by the trigger t9_former
create policy former_members_select on space_former_members for select to organizer_app
  using (has_role(space_id, 'viewer'));

-- space_invites: no policy and no privilege for organizer_app (RLS stays on): invites are read and
-- written only by the security definer functions create_invite, list_invites, revoke_invite,
-- inspect_invite and accept_invite, so no client can revive, extend, forge or delete one.

-- Content (projects, areas, folders, documents, tasks, events): select viewer, insert and update
-- editor. No delete policy: hard deletes only through security definer functions (delete_forever,
-- empty_trash, delete_space_forever, purge_trash).
-- Links (project_areas, item_links): select viewer, insert, update (positions only, column grants)
-- and delete (unlink) editor.
do $$
declare
  t text;
begin
  foreach t in array array['projects', 'areas', 'folders', 'project_areas', 'item_links'] loop
    execute format('create policy %I on %I for select to organizer_app using (has_role(space_id, ''viewer''))',
                   t || '_select', t);
    execute format('create policy %I on %I for insert to organizer_app with check (has_role(space_id, ''editor''))',
                   t || '_insert', t);
    execute format('create policy %I on %I for update to organizer_app using (has_role(space_id, ''editor'')) with check (has_role(space_id, ''editor''))',
                   t || '_update', t);
  end loop;
  -- items (0006, capture-classify.md 2.3 layer 1): a dormant row is invisible and cannot be updated;
  -- `not dormant` is a plain column test (leakproof), applied first and usable by the partial indexes
  foreach t in array array['documents', 'tasks', 'events', 'inbox_entries'] loop
    execute format('create policy %I on %I for select to organizer_app using (not dormant and has_role(space_id, ''viewer''))',
                   t || '_select', t);
    execute format('create policy %I on %I for insert to organizer_app with check (has_role(space_id, ''editor''))',
                   t || '_insert', t);
    execute format('create policy %I on %I for update to organizer_app using (not dormant and has_role(space_id, ''editor'')) with check (not dormant and has_role(space_id, ''editor''))',
                   t || '_update', t);
  end loop;
  foreach t in array array['project_areas', 'item_links'] loop
    execute format('create policy %I on %I for delete to organizer_app using (has_role(space_id, ''editor''))',
                   t || '_delete', t);
  end loop;
end $$;

-- entities (0006): members read the registry rows of their spaces; only the security definer
-- triggers t0_entity, t9_entity_gone and bump_version's entity_bump_version write it
create policy entities_select on entities for select to organizer_app
  using (has_role(space_id, 'viewer'));
create policy entities_insert on entities for insert to organizer_app
  with check (kind in ('inbox', 'document', 'task', 'event') and has_role(space_id, 'editor'));
create policy entities_update on entities for update to organizer_app
  using (kind in ('inbox', 'document', 'task', 'event') and has_role(space_id, 'editor'))
  with check (kind in ('inbox', 'document', 'task', 'event') and has_role(space_id, 'editor'));

-- revisions: members can read; only triggers (security definer) can write
create policy revisions_select on revisions for select to organizer_app
  using (has_role(space_id, 'viewer'));

-- task_log: members read live tasks' journal; editors and owners insert/delete own time entries
-- and update own entries (note only on system entries, enforced by t0_task_log_before_write)
create policy task_log_select on task_log for select to organizer_app
  using (has_role(space_id, 'viewer')
         and exists (select 1 from tasks t
                      where t.space_id = task_log.space_id
                        and t.id = task_log.task_id
                        and not t.dormant));
create policy task_log_insert on task_log for insert to organizer_app
  with check (has_role(space_id, 'editor')
              and kind = 'time'
              and user_id = app_user_id()
              and exists (select 1 from tasks t
                           where t.space_id = task_log.space_id
                             and t.id = task_log.task_id
                             and not t.dormant));
create policy task_log_update on task_log for update to organizer_app
  using (has_role(space_id, 'editor')
         and user_id = app_user_id()
         and exists (select 1 from tasks t
                      where t.space_id = task_log.space_id
                        and t.id = task_log.task_id
                        and not t.dormant))
  with check (has_role(space_id, 'editor')
              and user_id = app_user_id()
              and exists (select 1 from tasks t
                           where t.space_id = task_log.space_id
                             and t.id = task_log.task_id
                             and not t.dormant));
create policy task_log_delete on task_log for delete to organizer_app
  using (has_role(space_id, 'editor')
         and kind = 'time'
         and user_id = app_user_id()
         and exists (select 1 from tasks t
                      where t.space_id = task_log.space_id
                        and t.id = task_log.task_id
                        and not t.dormant));

-- link_log: members can read; only the trigger t9_log (security definer) writes it
create policy link_log_select on link_log for select to organizer_app
  using (has_role(space_id, 'viewer'));

-- ================================================================ role grants

grant usage on schema public to organizer_app, organizer_auth;

-- L2 (UPDATE only): on update, created_by, updated_by, deleted_by and archived_by are set only by
-- triggers (bump_version, trash_set_deleted_by, archive_set_archived_by) and cleared only by the FK
-- actions on account deletion (run as the table owner), so the app role may update every other column
-- but never these four.
-- INSERT is column-level too: only the columns the API supplies on create. Never version, created_at,
-- updated_at (bump_version), updated_by, deleted_*, archived_* (a new row is neither trashed nor
-- archived), home_changed_at (t2_home), nor the co-editing columns of documents (content, ydoc,
-- plain_text, has_unversioned_changes, unversioned_contributor_ids, content_updated_at: only
-- collab_* functions, ADR-018). created_by only on spaces (the spaces_insert policy checks it; L4:
-- bump_version sets it to app.user_id anyway). A column outside the list is 42501.
-- No DELETE: hard deletes only through security definer functions.
grant select on spaces, projects, areas, folders, documents, tasks, events, inbox_entries to organizer_app;
grant insert (id, title, is_personal, created_by) on spaces to organizer_app;
grant insert (id, space_id, title, description, deadline, status, completed_at, position)
  on projects to organizer_app;
grant insert (id, space_id, title, description, position) on areas to organizer_app;
grant insert (id, space_id, parent_id, title, position) on folders to organizer_app;
grant insert (id, space_id, home, folder_id, labels, position, is_pinned)
  on documents to organizer_app;
grant insert (id, space_id, home, folder_id, status, priority, assignee_id,
              due_date, completed_at, labels, position, repeat_rule, repeat_start, repeat_mode)
  on tasks to organizer_app;
-- events: the derived start_at, end_at, recurrence_end_at are written by the API (computed with the
-- expansion's zone code, para-model f.2); exceptions may be written on create (the new series of a
-- "this and following" split, f.4; CHECK events_exceptions_check guards it).
grant insert (id, space_id, home, folder_id, all_day, start_local, end_local,
              start_date, end_date, timezone, rrule, exceptions, start_at, end_at, recurrence_end_at,
              location, reminders, attendee_ids, labels, position)
  on events to organizer_app;
-- inbox entries (0009): home and folder_id never (always the Inbox, defaults and CHECK)
grant insert (id, space_id, position) on inbox_entries to organizer_app;
-- UPDATE: version, created_at and updated_at are trigger-owned (bump_version) and not granted (an
-- UPDATE naming them is 42501); neither are *_by, home_changed_at, repeat_count or the co-editing
-- columns. The derived event instants (start_at, end_at, recurrence_end_at) are written by the API.
grant update (id, is_personal, title, deleted_at)
  on spaces to organizer_app;
grant update (id, space_id, title, description, deadline, status, completed_at, position,
              deleted_at, archived_at)
  on projects to organizer_app;
grant update (id, space_id, title, description, position, deleted_at, archived_at)
  on areas to organizer_app;
-- card column (0011): written by create, move and reopen
grant insert ("column") on projects, areas to organizer_app;
grant update ("column") on projects, areas to organizer_app;
grant update (id, space_id, parent_id, title, position, deleted_at, archived_at)
  on folders to organizer_app;
-- content, ydoc, plain_text and has_unversioned_changes are written only by the co-editing server
-- (collab_store_document, collab_create_checkpoint; ADR-018). home_changed_at only by trigger t2_home.
grant update (id, space_id, home, folder_id, labels, position, is_pinned,
              deleted_at, archived_at)
  on documents to organizer_app;
-- repeat_count: never (complete_task, undo_task_completion and trigger t1_routine write it).
grant update (id, space_id, home, folder_id, status, priority, assignee_id,
              due_date, completed_at, labels, position, repeat_rule, repeat_start, repeat_mode,
              deleted_at, archived_at)
  on tasks to organizer_app;
grant update (id, space_id, home, folder_id, all_day, start_local, end_local,
              start_date, end_date, timezone, rrule, exceptions, start_at, end_at, recurrence_end_at,
              location, reminders, attendee_ids, labels, position, deleted_at, archived_at)
  on events to organizer_app;
grant update (id, space_id, position, deleted_at, archived_at)
  on inbox_entries to organizer_app;
-- Links: created_by and created_at are set by trigger t0_link_creator; only positions change after insert.
grant select, delete on project_areas, item_links to organizer_app;
grant insert (id, space_id, project_id, area_id, project_position, area_position)
  on project_areas to organizer_app;
grant update (project_position, area_position) on project_areas to organizer_app;
grant insert (id, space_id, project_id, area_id, folder_id, position, item_id)
  on item_links to organizer_app;
grant update (position) on item_links to organizer_app;
-- space_members: no INSERT (members only through invites); UPDATE of role only, so a membership
-- cannot be moved to another user or space.
grant select, delete on space_members to organizer_app;
grant update (role) on space_members to organizer_app;
grant select on revisions to organizer_app;
grant select on link_log to organizer_app;
grant select, delete on task_log to organizer_app;
grant insert (id, space_id, task_id, kind, user_id, occurred_at, source, started_at, ended_at,
              event_id, completion_id, note)
  on task_log to organizer_app;
grant update (started_at, ended_at, occurred_at, note, completion_id)
  on task_log to organizer_app;
grant select on task_log_stats, task_completion_stats to organizer_app;
grant select on space_former_members to organizer_app;
-- entities: read + item title/description write (0006, 0012); no DELETE (triggers write it)
grant select on entities to organizer_app;
grant insert (id, space_id, kind, title, description) on entities to organizer_app;
grant update (title, description) on entities to organizer_app;

-- keycloak_sub is resolved to users.id by organizer_auth; the app role does not read it
-- UPDATE: only the name set in Organizer and the preferences, and only the own row (users_update);
-- email, email_verified, idp_name and avatar_url come from the token (resolveUser).
grant select (id, email, email_verified, idp_name, display_name, shown_name, avatar_url, settings,
              created_at, deleted_at)
  on users to organizer_app;
grant update (display_name, settings) on users to organizer_app;

-- organizer_auth (resolveUser): look up by sub, create on first sign-in, refresh the token fields.
-- No DELETE (no hard user delete: delete_account leaves a tombstone), never keycloak_sub after insert.
grant select on users to organizer_auth;
grant insert (keycloak_sub, email, email_verified, idp_name, avatar_url) on users to organizer_auth;
grant update (email, email_verified, idp_name, avatar_url) on users to organizer_auth;
grant select on spaces, space_members to organizer_auth;
-- No function is executable by PUBLIC (also those created later in this schema): organizer_collab must
-- not reach the security definer functions that trust app.user_id (create_invite, accept_invite, ...),
-- which it could otherwise call after setting app.user_id itself. The API roles get every function back
-- explicitly (RLS policies, CHECKs and triggers call them with the invoker's rights), except maintenance
-- and the co-editing functions.
revoke execute on all functions in schema public from public;
alter default privileges in schema public revoke execute on functions from public;
grant execute on all functions in schema public to organizer_app, organizer_auth;
-- delete_forever, empty_trash and delete_space_forever: organizer_app only; trash_remove_entry: only
-- inside them and purge_trash (security definer, as the table owner).
revoke execute on function delete_forever(entity_type, uuid), empty_trash(uuid),
  delete_space_forever(uuid, text), trash_require_owner(uuid) from organizer_auth;
revoke execute on function member_key_share(uuid, uuid) from organizer_auth;
revoke execute on function lock_membership(uuid, uuid) from organizer_auth;
-- restore marks (write_revision): mark_restore and clear_restore_mark for organizer_app (restore_revision)
revoke execute on function mark_restore(entity_type, uuid, int), clear_restore_mark() from organizer_auth;
-- system marks (0008): mark_system_change for the table owner only (the migrations)
revoke execute on function mark_system_change(entity_type, uuid) from organizer_app, organizer_auth;
-- Invites: inspect_invite and accept_invite (security definer, trust app.user_id) for organizer_app
-- only; the shared checks and the mask only inside them.
revoke execute on function inspect_invite(bytea), accept_invite(bytea), create_invite(uuid, space_role, citext, bytea),
  list_invites(uuid), revoke_invite(uuid, uuid) from organizer_auth;
revoke execute on function invite_require_usable(bytea, boolean), mask_email(text)
  from organizer_app, organizer_auth;
revoke execute on function resolve_items(uuid[]) from organizer_auth;
-- the registry counter (0006): only through bump_version as organizer_app (or the table owner)
revoke execute on function entity_bump_version(uuid) from organizer_auth;
-- the type change (0010): change_item_kind and item_dormant_values for organizer_app only
revoke execute on function change_item_kind(uuid, entity_type, int, jsonb, int),
  item_dormant_values(uuid, entity_type), entity_kind_share(uuid) from organizer_auth;
-- Account deletion (ADR-025): delete_account and its blocker list for organizer_app only;
-- account_deleted for organizer_auth only (never organizer_app); the users trigger for nobody.
revoke execute on function delete_account(), account_deletion_blockers() from organizer_auth;
revoke execute on function account_deleted(text) from organizer_app;
revoke execute on function users_refuse_deleted() from organizer_app, organizer_auth;
revoke execute on function search_candidates(text, text, int, uuid, int, timestamptz, uuid, entity_type)
  from organizer_auth;
revoke execute on function complete_task(uuid, int),
  close_task_period(uuid, int, date, boolean),
  undo_task_period_close(uuid, int),
  undo_task_completion(uuid),
  start_task_timer(uuid),
  stop_task_timer(uuid, timestamptz),
  log_event_time(uuid, uuid),
  task_require_editable(uuid) from organizer_auth;
revoke execute on function trash_remove_entry(entity_type, uuid), document_archive_time(timestamptz, uuid)
  from organizer_app, organizer_auth;
revoke execute on function purge_trash(interval), collab_resolve_user(text), collab_check_access(uuid, uuid),
  collab_load_document(uuid), collab_store_document(uuid, bytea, jsonb, text, timestamptz),
  collab_create_checkpoint(uuid, uuid, uuid[], int), collab_load_content_at(uuid, int),
  collab_lock_document_version(uuid), collab_seed_document(uuid, bytea)
  from organizer_app, organizer_auth;

-- organizer_collab: schema usage and the collab_* functions only (no table privileges).
grant usage on schema public to organizer_collab;
grant execute on function collab_resolve_user(text), collab_check_access(uuid, uuid),
  collab_load_document(uuid), collab_store_document(uuid, bytea, jsonb, text, timestamptz),
  collab_create_checkpoint(uuid, uuid, uuid[], int), collab_load_content_at(uuid, int),
  collab_lock_document_version(uuid), collab_seed_document(uuid, bytea)
  to organizer_collab;

-- ---------------------------------------------------------------- database privileges

-- No temporary tables for PUBLIC (2026-12-26): the API and collab roles never need them, and without
-- TEMP no login of theirs can create objects at all (a pg_temp function or table shadowing nothing is
-- then moot). Database level, so it runs on whatever database the schema is loaded into.
do $$
begin
  execute format('revoke temp on database %I from public', current_database());
end $$;
