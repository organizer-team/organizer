-- Organizer: PostgreSQL 16 clean-slate schema (Stage 1).
-- Unified `registry`, Google-Calendar-style `calendars`, custom `task_statuses` & `task_instances`,
-- multi-assignees, append-only `task_execution_logs`, `task_time_logs`, `entity_links`, `revisions`,
-- Row Level Security, and hardened roles (`organizer_app`, `organizer_auth`, `organizer_collab`).

create extension if not exists citext;
create extension if not exists pg_trgm;

-- ================================================================ types

create type para_role_enum as enum ('inbox', 'project', 'area', 'resource');
create type project_status_enum as enum ('active', 'completed');
create type task_repeat_mode as enum ('by_schedule', 'from_completion', 'ask');
create type entity_type as enum ('space', 'registry');
create type task_status_category as enum ('open', 'in_progress', 'done', 'skipped');
create type revision_op as enum ('create', 'update', 'delete', 'restore');
create type revision_source as enum ('user', 'checkpoint', 'manual', 'system');
-- order matters: viewer < editor < owner, comparison works with >=
create type space_role as enum ('viewer', 'editor', 'owner');

-- ---------------------------------------------------------------- roles

do $$
begin
  if not exists (select from pg_roles where rolname = 'organizer_app') then
    create role organizer_app nologin;
  end if;
  if not exists (select from pg_roles where rolname = 'organizer_auth') then
    create role organizer_auth nologin;
  end if;
  if not exists (select from pg_roles where rolname = 'organizer_collab') then
    create role organizer_collab nologin;
  end if;
end $$;

-- ---------------------------------------------------------------- users & deleted_accounts

create table users (
  id             uuid primary key default gen_random_uuid(),
  keycloak_sub   text unique,
  email          citext,
  email_verified boolean not null default false,
  idp_name       text check (char_length(idp_name) between 1 and 80),
  display_name   text check (display_name = btrim(display_name)
                             and char_length(display_name) between 1 and 100),
  shown_name     text not null generated always as (coalesce(display_name, idp_name, 'Deleted user')) stored,
  avatar_url     text check (char_length(avatar_url) <= 2048 and avatar_url ~ '^https://[!-~]+$'),
  settings       jsonb not null default '{}' check (jsonb_typeof(settings) = 'object'),
  created_at     timestamptz not null default now(),
  deleted_at     timestamptz,
  constraint users_live_identity check (deleted_at is not null
                                        or (keycloak_sub is not null and email is not null and idp_name is not null)),
  constraint users_tombstone_anonymous check (deleted_at is null
                                              or (keycloak_sub is null and email is null and idp_name is null
                                                  and display_name is null and avatar_url is null
                                                  and settings = '{}'::jsonb and not email_verified))
);
create index users_email_idx on users (email);

create table deleted_accounts (
  keycloak_sub text primary key,
  deleted_on   date not null default current_date
);

-- ================================================================ current-user & validation helpers

create function app_user_id() returns uuid
language sql stable as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;

create function is_valid_position(p text) returns boolean
language plpgsql immutable set search_path = pg_catalog as $$
declare
  c int;
  n int;
begin
  if p is null or p !~ '^[0-9A-Za-z]{2,128}$' then return false; end if;
  c := ascii(p);
  if c between 97 and 122 then n := c - 97 + 2;
  elsif c between 65 and 90 then n := 90 - c + 2;
  else return false;
  end if;
  if length(p) < n then return false; end if;
  if length(p) > n and right(p, 1) = '0' then return false; end if;
  return p <> 'A' || repeat('0', 26);
end $$;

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

create function jsonb_key_count(p jsonb) returns int
language sql immutable set search_path = pg_catalog as $$
  select case when jsonb_typeof(p) = 'object' then (select count(*)::int from jsonb_object_keys(p)) else 0 end
$$;

create function is_valid_exception_time(p text, p_all_day boolean) returns boolean
language plpgsql immutable set search_path = pg_catalog as $$
declare
  y int;
  m int;
  d int;
begin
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

-- ================================================================ spaces & membership

create table spaces (
  id          uuid primary key default gen_random_uuid(),
  space_id    uuid generated always as (id) stored,
  title       text not null check (title = btrim(title) and char_length(title) between 1 and 200),
  is_personal boolean not null default false,
  version     int not null default 1,
  created_by  uuid references users (id) on delete set null,
  updated_by  uuid references users (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz,
  deleted_by  uuid references users (id) on delete set null
);

create table space_members (
  space_id   uuid not null references spaces (id) on delete cascade,
  user_id    uuid not null references users (id) on delete cascade,
  role       space_role not null,
  invited_by uuid references users (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (space_id, user_id)
);
create index space_members_user_idx on space_members (user_id);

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
  email       citext,
  role        space_role not null check (role <> 'owner'),
  token_hash  bytea not null unique check (octet_length(token_hash) = 32),
  expires_at  timestamptz not null,
  accepted_at timestamptz,
  accepted_by uuid references users (id) on delete set null,
  revoked_at  timestamptz,
  created_by  uuid references users (id) on delete set null,
  created_at  timestamptz not null default now(),
  constraint space_invites_used_or_revoked check (accepted_at is null or revoked_at is null),
  constraint space_invites_email_present check (email is not null or accepted_at is not null)
);
create index space_invites_accepted_by_idx on space_invites (accepted_by) where accepted_by is not null;

create function invite_status(p_revoked_at timestamptz, p_accepted_at timestamptz, p_expires_at timestamptz)
returns text language sql stable set search_path = pg_catalog, public, pg_temp as $$
  select case when p_revoked_at is not null then 'revoked'
              when p_accepted_at is not null then 'used'
              when p_expires_at <= pg_catalog.now() then 'expired'
              else 'pending' end
$$;

-- ================================================================ calendars

create table calendars (
  id         uuid primary key default gen_random_uuid(),
  space_id   uuid not null references spaces (id) on delete cascade,
  name       text not null check (name = btrim(name) and char_length(name) between 1 and 200),
  color      text not null default '#3b82f6' check (color = btrim(color) and char_length(color) between 1 and 50),
  timezone   text not null default 'UTC' check (timezone = btrim(timezone) and char_length(timezone) between 1 and 100),
  is_default boolean not null default false,
  position   text not null default 'a0' check (is_valid_position(position)),
  created_at timestamptz not null default now(),
  created_by uuid references users (id) on delete set null,
  updated_at timestamptz not null default now(),
  updated_by uuid references users (id) on delete set null,
  deleted_at timestamptz,
  deleted_by uuid references users (id) on delete set null,
  unique (space_id, id)
);
create unique index calendars_default_idx on calendars (space_id) where is_default and deleted_at is null;
create index calendars_space_idx on calendars (space_id, position) where deleted_at is null;

create table calendar_user_settings (
  calendar_id    uuid not null references calendars (id) on delete cascade,
  user_id        uuid not null references users (id) on delete cascade,
  is_visible     boolean not null default true,
  color_override text check (color_override is null
                             or (color_override = btrim(color_override) and char_length(color_override) between 1 and 50)),
  updated_at     timestamptz not null default now(),
  primary key (calendar_id, user_id)
);

-- ================================================================ unified registry

create table registry (
  -- Core & PARA
  id                          uuid primary key default gen_random_uuid(),
  space_id                    uuid not null references spaces (id) on delete cascade,
  parent_id                   uuid,
  para_role                   para_role_enum not null default 'inbox',
  title                       text not null check (title = btrim(title) and char_length(title) <= 200),
  description                 text not null default '' check (char_length(description) <= 10000),
  position                    text not null default 'a0' check (is_valid_position(position)),
  "column"                    smallint not null default 0 check ("column" in (0, 1)),
  home_changed_at             timestamptz not null default now(),
  activity_at                 timestamptz not null default now(),

  -- Document / Collab (available on any entity)
  content_yjs                 bytea,
  content_text                text,
  content_updated_at          timestamptz,
  has_unversioned_changes     boolean not null default false,
  unversioned_contributor_ids uuid[] not null default '{}',
  has_doc                     boolean generated always as (content_yjs is not null) stored,

  -- Task Definition
  is_task                     boolean not null default false,
  default_assignee_ids        uuid[] not null default '{}',
  repeat_rule                 text check (repeat_rule is null or is_valid_rrule(repeat_rule)),
  repeat_start                date,
  repeat_mode                 task_repeat_mode not null default 'by_schedule',

  -- Calendar Event
  calendar_id                 uuid,
  all_day                     boolean not null default false,
  start_local                 timestamp,
  end_local                   timestamp,
  start_date                  date,
  end_date                    date,
  timezone                    text check (timezone is null or (timezone = btrim(timezone) and char_length(timezone) between 1 and 100)),
  rrule                       text check (rrule is null or is_valid_rrule(rrule)),
  exceptions                  jsonb not null default '{}' check (jsonb_key_count(exceptions) <= 500
                                                                 and is_valid_exceptions(exceptions, all_day)),
  location                    text check (location is null or char_length(location) <= 500),
  start_at                    timestamptz,
  end_at                      timestamptz,
  recurrence_end_at           timestamptz,

  -- Project
  project_status              project_status_enum,
  deadline                    date,

  -- Lifecycle
  version                     int not null default 1,
  created_at                  timestamptz not null default now(),
  created_by                  uuid references users (id) on delete set null,
  updated_at                  timestamptz not null default now(),
  updated_by                  uuid references users (id) on delete set null,
  archived_at                 timestamptz,
  archived_by                 uuid references users (id) on delete set null,
  deleted_at                  timestamptz,
  deleted_by                  uuid references users (id) on delete set null,

  unique (space_id, id),
  constraint registry_parent_fkey foreign key (space_id, parent_id) references registry (space_id, id) on delete cascade,
  constraint registry_calendar_fkey foreign key (space_id, calendar_id) references calendars (space_id, id) on delete set null (calendar_id),
  constraint registry_event_all_day_check check (
    not all_day
    or (start_local is null and end_local is null
        and (start_date is null) = (end_date is null)
        and (start_date is null or end_date >= start_date))
  ),
  constraint registry_event_timed_check check (
    all_day
    or (start_date is null and end_date is null
        and (start_local is null) = (end_local is null)
        and (start_local is null or (end_local > start_local and timezone is not null)))
  ),
  constraint registry_event_instants_check check (
    (start_at is null) = (end_at is null)
    and (start_at is null or end_at > start_at)
  )
);

create index registry_tree_idx on registry (space_id, parent_id, position) where deleted_at is null;
create index registry_para_idx on registry (space_id, para_role, position) where deleted_at is null and archived_at is null;
create index registry_inbox_idx on registry (space_id, home_changed_at desc, id)
  where para_role = 'inbox' and deleted_at is null and archived_at is null;
create index registry_column_idx on registry (space_id, para_role, "column", position)
  where deleted_at is null and archived_at is null;
create index registry_tasks_idx on registry (space_id, id)
  where is_task and deleted_at is null and archived_at is null;
create index events_range_idx on registry (space_id, start_at, recurrence_end_at)
  where start_at is not null and deleted_at is null and archived_at is null;
create index events_exceptions_idx on registry (space_id)
  where exceptions <> '{}'::jsonb and deleted_at is null and archived_at is null;
create index registry_title_trgm_idx on registry using gin (title gin_trgm_ops) where deleted_at is null;
create index registry_text_trgm_idx on registry using gin (content_text gin_trgm_ops)
  where deleted_at is null and content_text is not null;
create index registry_search_idx on registry (space_id, updated_at desc, id) where deleted_at is null;

-- ================================================================ task statuses, instances, assignees, logs

create table task_statuses (
  id         uuid primary key default gen_random_uuid(),
  space_id   uuid not null references spaces (id) on delete cascade,
  name       text not null check (name = btrim(name) and char_length(name) between 1 and 100),
  category   task_status_category not null,
  color      text not null default '#6b7280' check (color = btrim(color) and char_length(color) between 1 and 50),
  position   text not null default 'a0' check (is_valid_position(position)),
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  unique (space_id, id),
  constraint task_statuses_default_open_check check (not is_default or category = 'open')
);
create unique index task_statuses_default_idx on task_statuses (space_id) where is_default;
create index task_statuses_space_idx on task_statuses (space_id, position);

create table task_instances (
  id               uuid primary key default gen_random_uuid(),
  space_id         uuid not null references spaces (id) on delete cascade,
  entity_id        uuid not null,
  status_id        uuid not null,
  occurrence_index int not null default 0 check (occurrence_index >= 0),
  due_date         date,
  completed_at     timestamptz,
  completed_by     uuid references users (id) on delete set null,
  version          int not null default 1,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (space_id, id),
  unique (entity_id, occurrence_index),
  constraint task_instances_entity_fkey foreign key (space_id, entity_id)
    references registry (space_id, id) on delete cascade,
  constraint task_instances_status_fkey foreign key (space_id, status_id)
    references task_statuses (space_id, id) on delete restrict
);
create index task_instances_entity_idx on task_instances (space_id, entity_id, occurrence_index desc);
create index task_instances_due_idx on task_instances (space_id, due_date, id);

create table task_instance_assignees (
  space_id    uuid not null references spaces (id) on delete cascade,
  instance_id uuid not null,
  user_id     uuid not null references users (id) on delete cascade,
  assigned_at timestamptz not null default now(),
  assigned_by uuid references users (id) on delete set null,
  primary key (instance_id, user_id),
  constraint task_instance_assignees_instance_fkey foreign key (space_id, instance_id)
    references task_instances (space_id, id) on delete cascade
);
create index task_instance_assignees_user_idx on task_instance_assignees (space_id, user_id);

create table task_execution_logs (
  id             bigint generated always as identity primary key,
  space_id       uuid not null references spaces (id) on delete cascade,
  entity_id      uuid not null,
  instance_id    uuid not null,
  from_status_id uuid,
  to_status_id   uuid not null,
  changed_by     uuid references users (id) on delete set null,
  changed_at     timestamptz not null default now(),
  note           text check (note is null or char_length(note) <= 2000),
  constraint task_execution_logs_entity_fkey foreign key (space_id, entity_id)
    references registry (space_id, id) on delete cascade,
  constraint task_execution_logs_instance_fkey foreign key (space_id, instance_id)
    references task_instances (space_id, id) on delete cascade,
  constraint task_execution_logs_from_status_fkey foreign key (space_id, from_status_id)
    references task_statuses (space_id, id) on delete restrict,
  constraint task_execution_logs_to_status_fkey foreign key (space_id, to_status_id)
    references task_statuses (space_id, id) on delete restrict
);
create index task_execution_logs_instance_idx on task_execution_logs (space_id, instance_id, changed_at desc, id desc);
create index task_execution_logs_feed_idx on task_execution_logs (space_id, changed_at desc, id desc);

create table task_time_logs (
  id               uuid primary key default gen_random_uuid(),
  space_id         uuid not null references spaces (id) on delete cascade,
  entity_id        uuid not null,
  instance_id      uuid,
  event_entity_id  uuid,
  user_id          uuid not null references users (id) on delete cascade,
  started_at       timestamptz not null,
  ended_at         timestamptz not null,
  duration_seconds int not null generated always as (extract(epoch from (ended_at - started_at))::int) stored,
  note             text check (note is null or char_length(note) <= 2000),
  created_at       timestamptz not null default now(),
  constraint task_time_logs_range_check check (ended_at > started_at),
  constraint task_time_logs_duration_check check (duration_seconds > 0),
  constraint task_time_logs_entity_fkey foreign key (space_id, entity_id)
    references registry (space_id, id) on delete cascade,
  constraint task_time_logs_instance_fkey foreign key (space_id, instance_id)
    references task_instances (space_id, id) on delete set null (instance_id),
  constraint task_time_logs_event_fkey foreign key (space_id, event_entity_id)
    references registry (space_id, id) on delete set null (event_entity_id)
);
create unique index task_time_logs_event_idx on task_time_logs (event_entity_id) where event_entity_id is not null;
create index task_time_logs_entity_idx on task_time_logs (space_id, entity_id, started_at desc);

-- ================================================================ links, history & internal marks

create table entity_links (
  id         uuid primary key default gen_random_uuid(),
  space_id   uuid not null references spaces (id) on delete cascade,
  source_id  uuid not null,
  target_id  uuid not null,
  position   text not null default 'a0' check (is_valid_position(position)),
  created_by uuid references users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (space_id, source_id, target_id),
  constraint entity_links_no_self_check check (source_id <> target_id),
  constraint entity_links_source_fkey foreign key (space_id, source_id)
    references registry (space_id, id) on delete cascade,
  constraint entity_links_target_fkey foreign key (space_id, target_id)
    references registry (space_id, id) on delete cascade
);
create index entity_links_source_idx on entity_links (source_id, position);
create index entity_links_target_idx on entity_links (target_id);

create table link_log (
  id         bigint generated always as identity primary key,
  space_id   uuid not null references spaces (id) on delete cascade,
  op         text not null check (op in ('linked', 'unlinked')),
  source_id  uuid not null,
  target_id  uuid not null,
  link_id    uuid not null,
  created_by uuid references users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index link_log_source_idx on link_log (source_id, created_at desc, id);
create index link_log_target_idx on link_log (target_id, created_at desc, id);
create index link_log_feed_idx on link_log (space_id, created_at desc, id desc);

create table revisions (
  id              bigint generated always as identity primary key,
  space_id        uuid not null references spaces (id) on delete cascade,
  entity_type     entity_type not null,
  entity_id       uuid not null,
  version         int not null,
  op              revision_op not null,
  snapshot        jsonb not null,
  content         jsonb,
  changed_fields  text[] not null default '{}',
  author_ids      uuid[] not null default '{}',
  contributor_ids uuid[] not null default '{}',
  created_by      uuid references users (id) on delete set null,
  source          revision_source not null default 'user',
  restored_from   int,
  undid_version   int,
  created_at      timestamptz not null default now(),
  unique (entity_id, version)
);
create index revisions_feed_idx on revisions (space_id, created_at desc);
create index revisions_undid_idx on revisions (entity_id, undid_version) where undid_version is not null;

-- Internal mark tables (owner-only, RLS on, no policies, no grants)
create table restore_marks (
  txid        bigint not null,
  entity_type entity_type not null,
  entity_id   uuid not null,
  version     int not null,
  primary key (txid, entity_type, entity_id)
);

create table undo_marks (
  txid          bigint not null,
  entity_id     uuid not null,
  undid_version int not null,
  primary key (txid, entity_id)
);

create table system_marks (
  txid        bigint not null,
  entity_type entity_type not null,
  entity_id   uuid not null,
  primary key (txid, entity_type, entity_id)
);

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

create function clear_restore_mark() returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  delete from restore_marks where txid = txid_current();
end $$;

create function mark_system_change(p_type entity_type, p_entity uuid) returns void
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
begin
  insert into system_marks (txid, entity_type, entity_id)
  values (txid_current(), p_type, p_entity)
  on conflict do nothing;
end $$;

create function system_marked(p_entity uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select exists (select 1 from system_marks where txid = txid_current() and entity_id = p_entity)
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

-- ================================================================ versioning, archive & content triggers

create function meta_changed_fields(p_old jsonb, p_new jsonb) returns text[]
language sql immutable as $$
  with
    o as (select p_old - array['version','updated_at','updated_by','content_yjs','content_text',
                               'has_unversioned_changes','content_updated_at','has_doc',
                               'deleted_by','archived_by','created_by','space_id','home_changed_at',
                               'unversioned_contributor_ids','start_at','end_at',
                               'recurrence_end_at','activity_at','column'] as j),
    n as (select p_new - array['version','updated_at','updated_by','content_yjs','content_text',
                               'has_unversioned_changes','content_updated_at','has_doc',
                               'deleted_by','archived_by','created_by','space_id','home_changed_at',
                               'unversioned_contributor_ids','start_at','end_at',
                               'recurrence_end_at','activity_at','column'] as j)
  select coalesce(array_agg(key order by key), '{}')
  from n, jsonb_each(n.j)
  where value is distinct from (select j from o) -> key
$$;

create function content_changed(p_old jsonb, p_new jsonb) returns boolean
language sql immutable as $$
  select (p_old -> 'content_yjs') is distinct from (p_new -> 'content_yjs')
      or (p_old -> 'content_text') is distinct from (p_new -> 'content_text')
$$;

create function is_checkpoint() returns boolean
language sql stable set search_path = pg_catalog, public, pg_temp as $$
  select coalesce(current_setting('app.checkpoint', true), '') = 'on'
     and current_user = (select pg_catalog.pg_get_userbyid(relowner) from pg_catalog.pg_class
                          where oid = 'public.registry'::regclass)
$$;

create function is_seeding() returns boolean
language sql stable set search_path = pg_catalog, public, pg_temp as $$
  select coalesce(current_setting('app.seeding', true), '') = 'on'
     and current_user = (select pg_catalog.pg_get_userbyid(relowner) from pg_catalog.pg_class
                          where oid = 'public.registry'::regclass)
$$;

create function guard_immutable() returns trigger
language plpgsql as $$
begin
  if new.id <> old.id then raise exception 'id is immutable'; end if;
  if new.space_id <> old.space_id then
    raise exception 'space_id is immutable: move between spaces is not supported'
      using errcode = '23514', constraint = 'cross_space';
  end if;
  new.created_at := old.created_at;
  new.created_by := case when new.created_by is null then null else old.created_by end;
  return new;
end $$;

create function registry_content_guard() returns trigger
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

create function trash_set_deleted_by() returns trigger
language plpgsql as $$
begin
  if new.deleted_at is null then
    new.deleted_by := null;
  elsif tg_op = 'INSERT' or old.deleted_at is null then
    if tg_op = 'INSERT' or not system_marked(new.id) then
      new.deleted_by := app_user_id();
    end if;
  else
    new.deleted_by := case when new.deleted_by is null then null else old.deleted_by end;
  end if;
  return new;
end $$;

create function archive_set_archived_by() returns trigger
language plpgsql as $$
begin
  if new.archived_at is null then
    new.archived_by := null;
  elsif tg_op = 'INSERT' or old.archived_at is null then
    if tg_op = 'INSERT' or not system_marked(new.id) then
      new.archived_by := app_user_id();
    end if;
  else
    new.archived_by := case when new.archived_by is null then null else old.archived_by end;
  end if;
  return new;
end $$;

create function registry_chain_archived(p_parent uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  with recursive up as (
    select id, parent_id, archived_at, 1 as n from public.registry where id = p_parent
    union all
    select r.id, r.parent_id, r.archived_at, up.n + 1
      from public.registry r join up on r.id = up.parent_id where up.n <= 21
  )
  select exists (select 1 from up where archived_at is not null)
$$;

create function archive_guard() returns trigger
language plpgsql as $$
declare
  v_fields text[];
  v_archived boolean;
begin
  v_archived := old.archived_at is not null
    or (old.parent_id is not null and registry_chain_archived(old.parent_id));
  if not v_archived then
    return new;
  end if;
  if is_seeding() then
    return new;
  end if;
  v_fields := meta_changed_fields(to_jsonb(old), to_jsonb(new));
  if new."column" is distinct from old."column" then
    v_fields := array_append(v_fields, 'column');
  end if;
  -- Only unarchiving (archived_at -> null) or trashing (deleted_at changed) is allowed on an archived row.
  if array_length(v_fields, 1) is null then
    return new;
  end if;
  if v_fields <@ array['archived_at', 'deleted_at']::text[] then
    if 'archived_at' = any (v_fields) and new.archived_at is not null then
      raise exception 'archived' using errcode = '55000', constraint = 'archived';
    end if;
    return new;
  end if;
  raise exception 'archived' using errcode = '55000', constraint = 'archived';
end $$;

create function registry_set_home_changed_at() returns trigger
language plpgsql as $$
begin
  if new.para_role is distinct from old.para_role then
    new.home_changed_at := now();
  else
    new.home_changed_at := old.home_changed_at;
  end if;
  return new;
end $$;

create function registry_set_activity_at() returns trigger
language plpgsql as $$
begin
  if cardinality(meta_changed_fields(to_jsonb(old), to_jsonb(new))) > 0 then
    new.activity_at := now();
  else
    new.activity_at := greatest(old.activity_at, coalesce(new.activity_at, old.activity_at));
  end if;
  return new;
end $$;

create function bump_version() returns trigger
language plpgsql as $$
declare
  v_actor uuid := app_user_id();
  v_fields text[];
begin
  if tg_op = 'INSERT' then
    new.version := 1;
    if v_actor is not null then
      new.created_by := v_actor;
      new.updated_by := v_actor;
    elsif new.updated_by is null then
      new.updated_by := new.created_by;
    end if;
    return new;
  end if;

  v_fields := meta_changed_fields(to_jsonb(old), to_jsonb(new));
  if cardinality(v_fields) = 0 and not is_checkpoint() then
    new.version := old.version;
    new.updated_at := old.updated_at;
    new.updated_by := case when new.updated_by is null then null else old.updated_by end;
    return new;
  end if;

  new.version := old.version + 1;
  new.updated_at := now();
  if not system_marked(new.id) and v_actor is not null then
    new.updated_by := v_actor;
  end if;
  return new;
end $$;

create function organizer_send_notify(p_channel text, p_payload text) returns void
language sql security definer set search_path = pg_catalog, public, pg_temp as $$
  select pg_catalog.pg_notify(p_channel, p_payload)
$$;

create function write_revision() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_type entity_type := tg_argv[0]::entity_type;
  v_old jsonb;
  v_new jsonb;
  v_snap jsonb;
  v_fields text[] := '{}';
  v_op revision_op;
  v_source revision_source := 'user';
  v_restored_from int;
  v_undid int;
  v_actor uuid := public.app_user_id();
  v_authors uuid[] := '{}';
  v_contributors uuid[] := '{}';
  v_content jsonb := null;
  v_sys boolean := false;
begin
  if tg_op = 'UPDATE' and new.version = old.version then
    return null;
  end if;

  v_new := to_jsonb(new);
  v_snap := v_new - array['content_yjs', 'has_unversioned_changes', 'unversioned_contributor_ids', 'has_doc'];

  if tg_op = 'INSERT' then
    v_op := 'create';
    if v_actor is not null then
      v_authors := array[v_actor];
      v_contributors := array[v_actor];
    elsif new.created_by is not null then
      v_authors := array[new.created_by];
      v_contributors := array[new.created_by];
    end if;
  else
    v_old := to_jsonb(old);
    v_fields := public.meta_changed_fields(v_old, v_new);
    v_sys := public.system_marked(new.id);

    select rm.version into v_restored_from
      from public.restore_marks rm
     where rm.txid = txid_current() and rm.entity_type = v_type and rm.entity_id = new.id;

    select um.undid_version into v_undid
      from public.undo_marks um
     where um.txid = txid_current() and um.entity_id = new.id;

    if v_restored_from is not null then
      v_op := 'restore';
    elsif new.deleted_at is not null and old.deleted_at is null then
      v_op := 'delete';
    else
      v_op := 'update';
    end if;

    if v_sys then
      v_source := 'system';
      v_actor := null;
      v_authors := '{}';
      v_contributors := '{}';
    elsif public.is_checkpoint() then
      v_source := case when v_actor is null then 'checkpoint' else 'manual' end;
      v_content := case when new.content_text is not null then to_jsonb(new.content_text) else null end;
      v_contributors := coalesce(old.unversioned_contributor_ids, '{}');
      v_authors := case when v_actor is not null then array[v_actor] else v_contributors end;
    else
      if v_actor is not null then
        v_authors := array[v_actor];
        v_contributors := array[v_actor];
      end if;
    end if;
  end if;

  insert into public.revisions (
    space_id, entity_type, entity_id, version, op, snapshot, content,
    changed_fields, author_ids, contributor_ids, created_by, source, restored_from, undid_version
  ) values (
    new.space_id, v_type, new.id, new.version, v_op, v_snap, v_content,
    v_fields, v_authors, v_contributors,
    case when v_sys then null when public.is_checkpoint() then v_actor else coalesce(v_actor, new.created_by) end,
    v_source, v_restored_from, v_undid
  );
  return null;
end $$;

create function notify_change() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_kind text := tg_argv[0];
  v_event text;
begin
  if tg_op = 'INSERT' then
    v_event := v_kind || '.created';
  elsif tg_op = 'DELETE' then
    perform public.organizer_send_notify('organizer_changes', json_build_object(
      'type', v_kind || '.deleted', 'id', old.id, 'spaceId', old.space_id)::text);
    return null;
  else
    if new.deleted_at is not null and old.deleted_at is null then
      v_event := v_kind || '.deleted';
    elsif new.deleted_at is null and old.deleted_at is not null then
      v_event := v_kind || '.restored';
    elsif v_kind = 'registry' and new.archived_at is not null and old.archived_at is null then
      v_event := 'registry.archived';
    elsif v_kind = 'registry' and new.archived_at is null and old.archived_at is not null then
      v_event := 'registry.unarchived';
    elsif new.version = old.version then
      if v_kind = 'registry' and new."column" is distinct from old."column" then
        v_event := v_kind || '.updated';
      else
        return null;
      end if;
    else
      v_event := v_kind || '.updated';
    end if;
  end if;

  perform public.organizer_send_notify('organizer_changes', json_build_object(
    'type', v_event, 'id', new.id, 'spaceId', new.space_id, 'version', new.version)::text);
  return null;
end $$;

-- ================================================================ space triggers

create function space_check_owner() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
begin
  if coalesce(new.created_by, public.app_user_id()) is null then
    raise exception 'space needs an owner (created_by)';
  end if;
  return new;
end $$;
create trigger t0_space before insert on spaces for each row execute function space_check_owner();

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

create function space_seed_default_calendar() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  insert into public.calendars (space_id, name, is_default, position, created_by, updated_by)
  values (new.id, 'Calendar', true, 'a0', new.created_by, new.created_by);
  return null;
end $$;
create trigger t8_seed_calendar after insert on spaces
  for each row execute function space_seed_default_calendar();

create function space_seed_task_statuses() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  insert into public.task_statuses (space_id, name, category, position, is_default) values
    (new.id, 'To do',       'open',        'a0', true),
    (new.id, 'In progress', 'in_progress', 'a1', false),
    (new.id, 'Done',        'done',        'a2', false),
    (new.id, 'Skipped',     'skipped',     'a3', false);
  return null;
end $$;
create trigger t8_seed_task_statuses after insert on spaces
  for each row execute function space_seed_task_statuses();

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
create trigger t0_immutable before update on spaces for each row execute function guard_immutable();
create trigger t2_trash before insert or update on spaces for each row execute function trash_set_deleted_by();
create trigger t3_bump before insert or update on spaces for each row execute function bump_version();
create trigger t9_revision after insert or update on spaces for each row execute function write_revision('space');
create trigger t9_notify after insert or update or delete on spaces for each row execute function notify_change('space');

-- ================================================================ calendar triggers

create function calendar_set_audit() returns trigger
language plpgsql as $$
declare v_actor uuid := app_user_id();
begin
  if tg_op = 'INSERT' then
    if v_actor is not null then
      new.created_by := v_actor;
      new.updated_by := v_actor;
    elsif new.updated_by is null then
      new.updated_by := new.created_by;
    end if;
    return new;
  end if;
  new.updated_at := now();
  if v_actor is not null then
    new.updated_by := v_actor;
  end if;
  return new;
end $$;
create trigger t0_immutable before update on calendars for each row execute function guard_immutable();
create trigger t2_trash before insert or update on calendars for each row execute function trash_set_deleted_by();
create trigger t3_audit before insert or update on calendars for each row execute function calendar_set_audit();

create function calendar_user_settings_touch() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;
create trigger t3_touch before update on calendar_user_settings
  for each row execute function calendar_user_settings_touch();

-- ================================================================ registry triggers (hierarchy + lifecycle)

create function registry_lock_tree() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
begin
  if (tg_op = 'INSERT' and new.parent_id is not null)
     or (tg_op = 'UPDATE' and new.parent_id is distinct from old.parent_id) then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('registry:' || new.space_id::text, 0));
  end if;
  return new;
end $$;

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

create function registry_check_depth() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_above int;
  v_below int;
begin
  if new.parent_id is not null
     and not exists (select 1 from public.registry r where r.id = new.parent_id and r.space_id = new.space_id) then
    return new;
  end if;
  if new.parent_id is null then
    v_above := 0;
  else
    with recursive up as (
      select r.id, r.parent_id, 1 as n from public.registry r where r.id = new.parent_id
      union all
      select r.id, r.parent_id, up.n + 1 from public.registry r join up on r.id = up.parent_id where up.n <= 21
    )
    select coalesce(max(n), 0) into v_above from up;
  end if;
  if tg_op = 'INSERT' then
    v_below := 0;
  else
    with recursive down as (
      select r.id, 1 as n from public.registry r where r.parent_id = new.id
      union all
      select r.id, down.n + 1 from public.registry r join down on r.parent_id = down.id where down.n <= 21
    )
    select coalesce(max(n), 0) into v_below from down;
  end if;
  if v_above + 1 + v_below > 20 then
    raise exception 'registry hierarchy nests at most 20 levels'
      using errcode = '23514', constraint = 'hierarchy_too_deep';
  end if;
  return new;
end $$;

create trigger t0_immutable before update on registry for each row execute function guard_immutable();
create trigger t1_archived before update on registry for each row execute function archive_guard();
create trigger t2_content before update on registry for each row execute function registry_content_guard();
create trigger t2_trash before insert or update on registry for each row execute function trash_set_deleted_by();
create trigger t2_archive before insert or update on registry for each row execute function archive_set_archived_by();
create trigger t2_home before update on registry for each row execute function registry_set_home_changed_at();
create trigger t2_activity before update on registry for each row execute function registry_set_activity_at();
create trigger t3_bump before insert or update on registry for each row execute function bump_version();
create trigger t4_0lock before insert or update of parent_id on registry for each row execute function registry_lock_tree();
create trigger t4_cycles before update on registry
  for each row when (new.parent_id is distinct from old.parent_id)
  execute function forbid_cycles('parent_id');
create trigger t4_depth before insert or update of parent_id on registry
  for each row execute function registry_check_depth();
create trigger t9_revision after insert or update on registry for each row execute function write_revision('registry');
create trigger t9_notify after insert or update or delete on registry for each row execute function notify_change('registry');

-- ================================================================ task status, instance, assignee & log triggers

create function task_status_protect_last() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  -- Allow cascade delete when the space itself is being deleted
  if not exists (select 1 from public.spaces where id = old.space_id) then
    return old;
  end if;
  if not exists (
    select 1 from public.task_statuses
     where space_id = old.space_id and category = old.category and id <> old.id
  ) then
    raise exception 'cannot delete the last status in category %', old.category
      using errcode = '23514', constraint = 'last_status_in_category';
  end if;
  return old;
end $$;
create trigger t1_protect_last before delete on task_statuses
  for each row execute function task_status_protect_last();

create function task_instance_before_write() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_new_cat task_status_category;
  v_old_cat task_status_category;
begin
  if tg_op = 'UPDATE' then
    if new.id <> old.id then raise exception 'id is immutable'; end if;
    if new.space_id <> old.space_id then
      raise exception 'space_id is immutable' using errcode = '23514', constraint = 'cross_space';
    end if;
    if new.entity_id <> old.entity_id then raise exception 'entity_id is immutable'; end if;
    new.created_at := old.created_at;
    new.version := old.version + 1;
    new.updated_at := now();
  else
    new.version := 1;
  end if;

  select category into v_new_cat from public.task_statuses
   where space_id = new.space_id and id = new.status_id;

  if tg_op = 'UPDATE' then
    select category into v_old_cat from public.task_statuses
     where space_id = old.space_id and id = old.status_id;
  end if;

  if v_new_cat in ('done', 'skipped') then
    if tg_op = 'INSERT' or v_old_cat not in ('done', 'skipped') then
      new.completed_at := coalesce(new.completed_at, now());
      new.completed_by := public.app_user_id();
    else
      new.completed_at := coalesce(new.completed_at, old.completed_at);
      new.completed_by := case when new.completed_by is null then null else old.completed_by end;
    end if;
  else
    new.completed_at := null;
    new.completed_by := null;
  end if;

  return new;
end $$;
create trigger t1_before_write before insert or update on task_instances
  for each row execute function task_instance_before_write();

create function task_instance_log_execution() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if tg_op = 'INSERT' then
    insert into public.task_execution_logs (
      space_id, entity_id, instance_id, from_status_id, to_status_id, changed_by
    ) values (
      new.space_id, new.entity_id, new.id, null, new.status_id, public.app_user_id()
    );
  elsif old.status_id is distinct from new.status_id then
    insert into public.task_execution_logs (
      space_id, entity_id, instance_id, from_status_id, to_status_id, changed_by
    ) values (
      new.space_id, new.entity_id, new.id, old.status_id, new.status_id, public.app_user_id()
    );
  end if;
  return null;
end $$;
create trigger t9_log_execution after insert or update of status_id on task_instances
  for each row execute function task_instance_log_execution();

create function task_assignee_check_member() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if not exists (
    select 1 from public.space_members m
     where m.space_id = new.space_id and m.user_id = new.user_id
  ) then
    raise exception 'not_a_member' using errcode = '22023', constraint = 'not_a_member';
  end if;
  if public.app_user_id() is not null then
    new.assigned_by := public.app_user_id();
  end if;
  return new;
end $$;
create trigger t1_check_member before insert on task_instance_assignees
  for each row execute function task_assignee_check_member();

create function complete_task_instance(
  p_instance_id uuid,
  p_status_id uuid,
  p_next_due_date date default null,
  p_spawn_next boolean default false
) returns uuid
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_inst public.task_instances;
  v_cat task_status_category;
  v_default_status uuid;
  v_next_idx int;
  v_new_id uuid;
  v_defaults uuid[];
  v_uid uuid;
begin
  select * into v_inst from public.task_instances where id = p_instance_id for update;
  if v_inst.id is null then
    raise exception 'task instance not found' using errcode = 'P0002';
  end if;
  if not public.has_role(v_inst.space_id, 'editor') then
    raise exception 'editor role required' using errcode = '42501';
  end if;
  select category into v_cat from public.task_statuses
   where space_id = v_inst.space_id and id = p_status_id;
  if v_cat is null or v_cat not in ('done', 'skipped') then
    raise exception 'status must be a done or skipped status in the same space' using errcode = '22023';
  end if;

  update public.task_instances
     set status_id = p_status_id
   where id = v_inst.id;

  if not p_spawn_next then
    return null;
  end if;

  select id into v_default_status from public.task_statuses
   where space_id = v_inst.space_id and is_default;
  if v_default_status is null then
    raise exception 'no default open status for space' using errcode = '55000';
  end if;

  select coalesce(max(occurrence_index), -1) + 1 into v_next_idx
    from public.task_instances
   where entity_id = v_inst.entity_id;

  insert into public.task_instances (space_id, entity_id, status_id, occurrence_index, due_date)
  values (v_inst.space_id, v_inst.entity_id, v_default_status, v_next_idx, p_next_due_date)
  returning id into v_new_id;

  select default_assignee_ids into v_defaults from public.registry where id = v_inst.entity_id;
  if v_defaults is not null and cardinality(v_defaults) > 0 then
    foreach v_uid in array v_defaults loop
      if exists (select 1 from public.space_members m where m.space_id = v_inst.space_id and m.user_id = v_uid) then
        insert into public.task_instance_assignees (space_id, instance_id, user_id, assigned_by)
        values (v_inst.space_id, v_new_id, v_uid, public.app_user_id())
        on conflict do nothing;
      end if;
    end loop;
  end if;

  return v_new_id;
end $$;

create function undo_task_instance_completion(p_instance_id uuid) returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_inst public.task_instances;
  v_cat task_status_category;
  v_prev_status uuid;
begin
  select * into v_inst from public.task_instances where id = p_instance_id for update;
  if v_inst.id is null then
    raise exception 'task instance not found' using errcode = 'P0002';
  end if;
  if not public.has_role(v_inst.space_id, 'editor') then
    raise exception 'editor role required' using errcode = '42501';
  end if;
  select category into v_cat from public.task_statuses
   where space_id = v_inst.space_id and id = v_inst.status_id;
  if v_cat not in ('done', 'skipped') then
    raise exception 'instance is not completed or skipped' using errcode = '55000';
  end if;

  select l.from_status_id into v_prev_status
    from public.task_execution_logs l
   where l.instance_id = v_inst.id and l.to_status_id = v_inst.status_id
   order by l.changed_at desc, l.id desc
   limit 1;

  if v_prev_status is null then
    select id into v_prev_status from public.task_statuses
     where space_id = v_inst.space_id and is_default;
  end if;

  update public.task_instances
     set status_id = v_prev_status
   where id = v_inst.id;
end $$;

-- ================================================================ member & user triggers

create function check_space_has_owner() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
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

create function notify_member() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_event text;
  v_uid uuid;
  v_sid uuid;
begin
  if tg_op = 'INSERT' then
    v_event := 'member.created';
    v_uid := new.user_id;
    v_sid := new.space_id;
  elsif tg_op = 'DELETE' then
    v_event := 'member.deleted';
    v_uid := old.user_id;
    v_sid := old.space_id;
  else
    if new.role is not distinct from old.role then
      return null;
    end if;
    v_event := 'member.updated';
    v_uid := new.user_id;
    v_sid := new.space_id;
  end if;
  perform public.organizer_send_notify('organizer_changes', json_build_object(
    'type', v_event, 'id', v_uid, 'spaceId', v_sid)::text);
  return null;
end $$;

create trigger t9_notify after insert or update or delete on space_members
  for each row execute function notify_member();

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

create function user_create_personal_space() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  insert into spaces (title, is_personal, created_by) values ('Personal', true, new.id);
  return null;
end $$;
create trigger t9_personal after insert on users
  for each row execute function user_create_personal_space();

-- ================================================================ invites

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
  return query
    with ins as (
      insert into public.space_invites as i (space_id, email, role, token_hash, expires_at, created_by)
      values (p_space, p_email, p_role, p_token_hash, pg_catalog.now() + interval '7 days', public.app_user_id())
      returning i.id, i.expires_at)
    select ins.id, ins.expires_at from ins;
end $$;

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

create function mask_email(p_email text) returns text
language sql immutable set search_path = pg_catalog, public, pg_temp as $$
  select case when p_email ~ '^[^@].*@[^@]*$'
              then pg_catalog.regexp_replace(p_email, '^(.).*(@[^@]*)$', '\1***\2')
              else '***' end
$$;

create function invite_require_usable(p_token_hash bytea, p_lock boolean)
returns public.space_invites
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_inv public.space_invites;
  v_me public.users;
  v_space public.spaces;
  v_space_id uuid;
begin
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

create function accept_invite(p_token_hash bytea) returns uuid
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_inv public.space_invites;
begin
  v_inv := public.invite_require_usable(p_token_hash, true);
  begin
    insert into public.space_members (space_id, user_id, role, invited_by)
    values (v_inv.space_id, public.app_user_id(), v_inv.role, v_inv.created_by);
  exception when unique_violation then
    raise exception 'already_member' using errcode = '23505', constraint = 'already_member',
      detail = (select pg_catalog.json_build_object('spaceId', s.id, 'spaceName', s.title)::text
                  from public.spaces s where s.id = v_inv.space_id);
  end;
  update public.space_invites set accepted_at = pg_catalog.now(), accepted_by = public.app_user_id()
   where id = v_inv.id;
  return v_inv.space_id;
end $$;

-- ================================================================ state, links, search, trash, restore & collab

create function registry_state(p_id uuid) returns text
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  with recursive chain as (
    select r.id, r.space_id, r.parent_id, r.deleted_at, r.archived_at, 1 as n
      from public.registry r where r.id = p_id
    union all
    select p.id, p.space_id, p.parent_id, p.deleted_at, p.archived_at, c.n + 1
      from public.registry p join chain c on p.id = c.parent_id where c.n <= 21
  )
  select case
    when not exists (select 1 from chain) then null
    when exists (select 1 from chain c join public.spaces s on s.id = c.space_id where s.deleted_at is not null)
      or exists (select 1 from chain where deleted_at is not null) then 'trashed'
    when exists (select 1 from chain where archived_at is not null) then 'archived'
    else 'live'
  end
$$;

-- Links triggers
create function link_set_creator() returns trigger
language plpgsql as $$
begin
  if app_user_id() is not null then
    new.created_by := app_user_id();
  end if;
  return new;
end $$;
create trigger t0_link_creator before insert on entity_links
  for each row execute function link_set_creator();

create function link_check() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if public.registry_state(new.source_id) <> 'live' then
    raise exception 'source entity is not live' using errcode = '55000', constraint = 'link_target_not_live';
  end if;
  if public.registry_state(new.target_id) <> 'live' then
    raise exception 'target entity is not live' using errcode = '55000', constraint = 'link_target_not_live';
  end if;
  return new;
end $$;
create trigger t5_link_check before insert on entity_links
  for each row execute function link_check();

create function link_write_log() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if tg_op = 'INSERT' then
    insert into public.link_log (space_id, op, source_id, target_id, link_id, created_by)
    values (new.space_id, 'linked', new.source_id, new.target_id, new.id, public.app_user_id());
  elsif tg_op = 'DELETE' then
    if exists (select 1 from public.spaces where id = old.space_id) then
      insert into public.link_log (space_id, op, source_id, target_id, link_id, created_by)
      values (old.space_id, 'unlinked', old.source_id, old.target_id, old.id, public.app_user_id());
    end if;
  end if;
  return null;
end $$;
create trigger t9_link_log after insert or delete on entity_links
  for each row execute function link_write_log();

-- Collab functions (operating directly on registry)
create function collab_resolve_user(p_sub text) returns uuid
language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if p_sub is null or p_sub = '' then
    raise exception 'sub is required' using errcode = '22023';
  end if;
  return (select id from public.users where keycloak_sub = p_sub);
end $$;

create function collab_check_access(p_user uuid, p_doc uuid) returns space_role
language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_state text;
  v_role space_role;
begin
  if p_user is null or p_doc is null then return null; end if;
  select m.role, public.registry_state(r.id) into v_role, v_state
    from public.registry r
    join public.space_members m on m.space_id = r.space_id and m.user_id = p_user
   where r.id = p_doc;
  if v_state = 'live' then return v_role; end if;
  if v_state = 'archived' then return 'viewer'; end if;
  return null;
end $$;

create function collab_load_document(p_doc uuid)
returns table (content_yjs bytea, space_id uuid, content_text text)
language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_r public.registry;
  v_state text;
begin
  select * into v_r from public.registry where id = p_doc;
  if v_r.id is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  v_state := public.registry_state(v_r.id);
  if v_state is null or v_state not in ('live', 'archived') then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  return query select v_r.content_yjs, v_r.space_id, v_r.content_text;
end $$;

create function registry_archive_time(p_own timestamptz, p_parent uuid) returns timestamptz
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_at timestamptz := p_own;
  v_cur uuid := p_parent;
  v_parent uuid;
  v_archived timestamptz;
  v_depth int := 0;
begin
  while v_cur is not null and v_depth < 1000 loop
    select r.parent_id, r.archived_at into v_parent, v_archived
      from public.registry r where r.id = v_cur for key share;
    if not found then exit; end if;
    v_at := least(v_at, v_archived);
    v_cur := v_parent;
    v_depth := v_depth + 1;
  end loop;
  return v_at;
end $$;

create function collab_store_document(p_doc uuid, p_yjs bytea, p_text text,
                                      p_edited_at timestamptz default null)
returns timestamptz
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_r public.registry;
  v_archived timestamptz;
  v_at timestamptz;
begin
  perform pg_catalog.set_config('app.checkpoint', '', true);
  perform pg_catalog.set_config('app.seeding', '', true);
  if p_yjs is null or p_text is null then
    raise exception 'content_yjs and content_text are required' using errcode = '22023';
  end if;
  select * into v_r from public.registry where id = p_doc and deleted_at is null for no key update;
  if v_r.id is null or public.registry_state(v_r.id) = 'trashed' then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  v_archived := public.registry_archive_time(v_r.archived_at, v_r.parent_id);
  if v_archived is not null and coalesce(p_edited_at, clock_timestamp()) > v_archived then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  update public.registry
     set content_yjs = p_yjs,
         content_text = p_text,
         has_unversioned_changes = true,
         content_updated_at = clock_timestamp()
   where id = p_doc
  returning content_updated_at into v_at;

  perform public.organizer_send_notify('organizer_changes', json_build_object(
    'type', 'registry.content', 'id', p_doc, 'spaceId', v_r.space_id,
    'contentUpdatedAt', to_char(v_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))::text);
  return v_at;
end $$;

create function collab_create_checkpoint(p_doc uuid, p_created_by uuid, p_contributor_ids uuid[],
                                         p_restored_from_version int default null)
returns int
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_r public.registry;
  v_state text;
  v_valid_contribs uuid[] := '{}';
  v_ver int;
begin
  select * into v_r from public.registry where id = p_doc for no key update;
  if v_r.id is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  v_state := public.registry_state(v_r.id);
  if v_state is null or v_state = 'trashed' then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  if p_created_by is not null and not exists (
    select 1 from public.space_members m where m.space_id = v_r.space_id and m.user_id = p_created_by
  ) then
    raise exception 'initiator is not a space member' using errcode = '22023';
  end if;

  select coalesce(array_agg(distinct u), '{}') into v_valid_contribs
    from unnest(coalesce(p_contributor_ids, '{}') || coalesce(v_r.unversioned_contributor_ids, '{}')) u
   where u is not null
     and exists (select 1 from public.space_members m where m.space_id = v_r.space_id and m.user_id = u);

  if v_state = 'archived' then
    if p_restored_from_version is not null then
      raise exception 'document not found' using errcode = 'P0002';
    end if;
    update public.registry set unversioned_contributor_ids = v_valid_contribs where id = p_doc;
    return v_r.version;
  end if;

  if not v_r.has_unversioned_changes then
    if p_restored_from_version is not null then
      raise exception 'no unversioned changes to restore' using errcode = '55000';
    end if;
    return v_r.version;
  end if;

  if p_restored_from_version is not null then
    if not exists (
      select 1 from public.revisions
       where entity_type = 'registry' and entity_id = p_doc and version = p_restored_from_version
    ) then
      raise exception 'version not found' using errcode = 'P0002';
    end if;
    insert into public.restore_marks (txid, entity_type, entity_id, version)
    values (txid_current(), 'registry', p_doc, p_restored_from_version)
    on conflict (txid, entity_type, entity_id) do update set version = excluded.version;
  end if;

  update public.registry
     set unversioned_contributor_ids = v_valid_contribs
   where id = p_doc;

  perform pg_catalog.set_config('app.checkpoint', 'on', true);
  perform pg_catalog.set_config('app.user_id', coalesce(p_created_by::text, ''), true);

  update public.registry
     set has_unversioned_changes = false,
         unversioned_contributor_ids = '{}'
   where id = p_doc
  returning version into v_ver;

  perform pg_catalog.set_config('app.checkpoint', '', true);
  perform pg_catalog.set_config('app.user_id', '', true);
  delete from public.restore_marks where txid = txid_current() and entity_type = 'registry' and entity_id = p_doc;
  return v_ver;
end $$;

create function collab_lock_document_version(p_doc uuid) returns int
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare v_ver int;
begin
  select version into v_ver from public.registry
   where id = p_doc and public.registry_state(id) in ('live', 'archived')
   for no key update;
  if v_ver is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  return v_ver;
end $$;

create function collab_seed_document(p_doc uuid, p_yjs bytea) returns boolean
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare v_r public.registry;
begin
  if p_yjs is null then
    raise exception 'content_yjs is required' using errcode = '22023';
  end if;
  select * into v_r from public.registry where id = p_doc for no key update;
  if v_r.id is null or public.registry_state(v_r.id) not in ('live', 'archived') then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  if v_r.content_yjs is not null then
    return false;
  end if;
  perform pg_catalog.set_config('app.seeding', 'on', true);
  update public.registry set content_yjs = p_yjs where id = p_doc;
  perform pg_catalog.set_config('app.seeding', '', true);
  return true;
end $$;

create function collab_load_content_at(p_doc uuid, p_version int) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp as $$
declare v_cur int;
begin
  if p_version is null or p_version < 1 then
    raise exception 'version not found' using errcode = 'P0002';
  end if;
  select version into v_cur from public.registry
   where id = p_doc and public.registry_state(id) in ('live', 'archived');
  if v_cur is null or p_version > v_cur then
    raise exception 'version not found' using errcode = 'P0002';
  end if;
  return (
    select r.content from public.revisions r
     where r.entity_type = 'registry' and r.entity_id = p_doc and r.version <= p_version
       and r.content is not null
     order by r.version desc limit 1
  );
end $$;

-- Search candidates across caller's live spaces
create function search_candidates(p_pattern text, p_pass text, p_limit int default 50)
returns table (id uuid, space_id uuid, updated_at timestamptz, rank int)
language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp as $$
declare v_lim int := least(greatest(coalesce(p_limit, 50), 1), 101);
begin
  if p_pass = 'title' then
    return query
      select r.id, r.space_id, r.updated_at, 1 as rank
        from public.registry r
        join public.spaces s on s.id = r.space_id and s.deleted_at is null
        join public.space_members m on m.space_id = s.id and m.user_id = public.app_user_id()
       where r.deleted_at is null
         and public.registry_state(r.id) in ('live', 'archived')
         and r.title ilike p_pattern escape '\'
       order by r.updated_at desc, r.id
       limit v_lim;
  elsif p_pass = 'text' then
    return query
      select r.id, r.space_id, r.updated_at, 2 as rank
        from public.registry r
        join public.spaces s on s.id = r.space_id and s.deleted_at is null
        join public.space_members m on m.space_id = s.id and m.user_id = public.app_user_id()
       where r.deleted_at is null
         and public.registry_state(r.id) in ('live', 'archived')
         and r.content_text is not null
         and r.content_text ilike p_pattern escape '\'
         and not (r.title ilike p_pattern escape '\')
       order by r.updated_at desc, r.id
       limit v_lim;
  else
    raise exception 'invalid search pass' using errcode = '22023';
  end if;
end $$;

-- Trash & restore functions
create function trash_require_owner(p_space uuid) returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if not public.has_role(p_space, 'owner') then
    raise exception 'only owner can permanently delete from trash' using errcode = '42501';
  end if;
end $$;

create function list_trash(p_space uuid, p_q text default null)
returns table (kind text, id uuid, title text, deleted_at timestamptz, deleted_by uuid)
language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if not public.has_role(p_space, 'viewer') then
    raise exception 'not a member' using errcode = '42501';
  end if;
  return query
    select 'registry'::text, r.id, r.title, r.deleted_at, r.deleted_by
      from public.registry r
     where r.space_id = p_space and r.deleted_at is not null
       and (p_q is null or r.title ilike p_q escape '\')
    union all
    select 'calendar'::text, c.id, c.name, c.deleted_at, c.deleted_by
      from public.calendars c
     where c.space_id = p_space and c.deleted_at is not null
       and (p_q is null or c.name ilike p_q escape '\')
    order by 4 desc, 2;
end $$;

create function trash_remove_entry(p_type entity_type, p_id uuid) returns boolean
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if p_type = 'space' then
    delete from public.spaces where id = p_id and deleted_at is not null;
    return found;
  elsif p_type = 'registry' then
    delete from public.revisions where entity_type = 'registry' and entity_id = p_id;
    delete from public.link_log where source_id = p_id or target_id = p_id;
    delete from public.registry where id = p_id and deleted_at is not null;
    return found;
  end if;
  return false;
end $$;

create function delete_forever(p_type entity_type, p_id uuid) returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare v_space uuid;
begin
  if p_type = 'registry' then
    select space_id into v_space from public.registry where id = p_id and deleted_at is not null;
  elsif p_type = 'space' then
    select id into v_space from public.spaces where id = p_id and deleted_at is not null;
  end if;
  if v_space is null then
    raise exception 'not found in trash' using errcode = 'P0002';
  end if;
  perform public.trash_require_owner(v_space);
  perform public.trash_remove_entry(p_type, p_id);
end $$;

create function empty_trash(p_space uuid) returns int
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_count int := 0;
  v_r record;
begin
  perform public.trash_require_owner(p_space);
  for v_r in select id from public.registry where space_id = p_space and deleted_at is not null loop
    if public.trash_remove_entry('registry', v_r.id) then
      v_count := v_count + 1;
    end if;
  end loop;
  delete from public.calendars where space_id = p_space and deleted_at is not null;
  return v_count;
end $$;

create function delete_space_forever(p_space uuid, p_confirm_name text) returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare v_s public.spaces;
begin
  perform public.trash_require_owner(p_space);
  select * into v_s from public.spaces where id = p_space for update;
  if v_s.id is null or v_s.deleted_at is null then
    raise exception 'space not in trash' using errcode = 'P0002';
  end if;
  if v_s.is_personal then
    raise exception 'personal space cannot be deleted' using errcode = '23514', constraint = 'personal_space';
  end if;
  if v_s.title is distinct from p_confirm_name then
    raise exception 'confirm name mismatch' using errcode = '22023';
  end if;
  perform public.trash_remove_entry('space', p_space);
end $$;

create function purge_trash(p_older_than interval default interval '30 days') returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_cutoff timestamptz := pg_catalog.now() - p_older_than;
  v_r record;
begin
  for v_r in select id from public.registry where deleted_at is not null and deleted_at <= v_cutoff loop
    perform public.trash_remove_entry('registry', v_r.id);
  end loop;
  delete from public.calendars where deleted_at is not null and deleted_at <= v_cutoff;
  for v_r in select id from public.spaces where deleted_at is not null and deleted_at <= v_cutoff loop
    perform public.trash_remove_entry('space', v_r.id);
  end loop;
end $$;

create function restore_revision(p_type entity_type, p_entity uuid, p_version int) returns int
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_snap jsonb;
  v_ver int;
begin
  select snapshot into v_snap from public.revisions
   where entity_type = p_type and entity_id = p_entity and version = p_version;
  if v_snap is null then
    raise exception 'revision not found' using errcode = 'P0002';
  end if;

  perform mark_restore(p_type, p_entity, p_version);
  begin
    if p_type = 'space' then
      update public.spaces
         set title = v_snap ->> 'title',
             deleted_at = (v_snap ->> 'deleted_at')::timestamptz
       where id = p_entity
      returning version into v_ver;
    elsif p_type = 'registry' then
      update public.registry
         set parent_id = (v_snap ->> 'parent_id')::uuid,
             para_role = (v_snap ->> 'para_role')::para_role_enum,
             title = v_snap ->> 'title',
             description = v_snap ->> 'description',
             position = v_snap ->> 'position',
             is_task = (v_snap ->> 'is_task')::boolean,
             repeat_rule = v_snap ->> 'repeat_rule',
             repeat_start = (v_snap ->> 'repeat_start')::date,
             repeat_mode = (v_snap ->> 'repeat_mode')::task_repeat_mode,
             calendar_id = (v_snap ->> 'calendar_id')::uuid,
             all_day = (v_snap ->> 'all_day')::boolean,
             start_local = (v_snap ->> 'start_local')::timestamp,
             end_local = (v_snap ->> 'end_local')::timestamp,
             start_date = (v_snap ->> 'start_date')::date,
             end_date = (v_snap ->> 'end_date')::date,
             timezone = v_snap ->> 'timezone',
             rrule = v_snap ->> 'rrule',
             exceptions = coalesce(v_snap -> 'exceptions', '{}'::jsonb),
             location = v_snap ->> 'location',
             project_status = (v_snap ->> 'project_status')::project_status_enum,
             deadline = (v_snap ->> 'deadline')::date,
             archived_at = (v_snap ->> 'archived_at')::timestamptz,
             deleted_at = (v_snap ->> 'deleted_at')::timestamptz
       where id = p_entity
      returning version into v_ver;
    end if;
    perform clear_restore_mark();
  exception when others then
    perform clear_restore_mark();
    raise;
  end;
  return v_ver;
end $$;

-- ================================================================ account deletion

create function account_deleted(p_sub text) returns boolean
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select exists (select 1 from public.deleted_accounts d where d.keycloak_sub = p_sub)
$$;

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

create function delete_account() returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_me public.users;
  v_blocked jsonb;
  v_r record;
begin
  perform pg_catalog.set_config('app.account_deletion', '', true);
  select * into v_me from public.users where id = public.app_user_id() for update;
  if v_me.id is null or v_me.deleted_at is not null then
    raise exception 'account_deleted' using errcode = '42501', constraint = 'account_deleted';
  end if;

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

  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', s.id, 'name', s.title) order by s.title, s.id)
    into v_blocked
    from public.spaces s join public.space_members m on m.space_id = s.id
   where m.user_id = v_me.id and m.role = 'owner' and not s.is_personal and s.deleted_at is null
     and not exists (select 1 from public.space_members o
                      where o.space_id = s.id and o.role = 'owner' and o.user_id <> v_me.id);
  if v_blocked is not null then
    raise exception 'sole_owner' using errcode = '55000', constraint = 'sole_owner', detail = v_blocked::text;
  end if;

  for v_r in
    select s.id from public.spaces s join public.space_members m on m.space_id = s.id
     where m.user_id = v_me.id and m.role = 'owner' and not s.is_personal and s.deleted_at is not null
       and not exists (select 1 from public.space_members o
                        where o.space_id = s.id and o.role = 'owner' and o.user_id <> v_me.id)
     order by s.id
  loop
    perform public.trash_remove_entry('space', v_r.id);
  end loop;

  delete from public.space_members m
   using public.spaces s
   where s.id = m.space_id and m.user_id = v_me.id and not s.is_personal;

  perform pg_catalog.set_config('app.account_deletion', 'on', true);
  update public.spaces set deleted_at = pg_catalog.now()
   where created_by = v_me.id and is_personal and deleted_at is null;
  perform pg_catalog.set_config('app.account_deletion', '', true);

  update public.registry
     set unversioned_contributor_ids = pg_catalog.array_remove(unversioned_contributor_ids, v_me.id)
   where v_me.id = any (unversioned_contributor_ids);

  update public.space_invites set email = null where accepted_by = v_me.id;
  insert into public.deleted_accounts (keycloak_sub) values (v_me.keycloak_sub)
    on conflict (keycloak_sub) do nothing;
  update public.users
     set keycloak_sub = null, email = null, email_verified = false, idp_name = null,
         display_name = null, avatar_url = null, settings = '{}', deleted_at = pg_catalog.now()
   where id = v_me.id;
end $$;

-- ================================================================ Row Level Security

alter table users                   enable row level security;
alter table deleted_accounts        enable row level security;
alter table spaces                  enable row level security;
alter table space_members           enable row level security;
alter table space_former_members    enable row level security;
alter table space_invites           enable row level security;
alter table calendars               enable row level security;
alter table calendar_user_settings  enable row level security;
alter table registry                enable row level security;
alter table task_statuses           enable row level security;
alter table task_instances          enable row level security;
alter table task_instance_assignees enable row level security;
alter table task_execution_logs     enable row level security;
alter table task_time_logs          enable row level security;
alter table entity_links            enable row level security;
alter table link_log                enable row level security;
alter table revisions               enable row level security;
alter table restore_marks           enable row level security;
alter table undo_marks              enable row level security;
alter table system_marks            enable row level security;

-- users
create policy users_select on users for select to organizer_app
  using (id = app_user_id() or shares_space_with(id));
create policy users_update on users for update to organizer_app
  using (id = app_user_id() and deleted_at is null) with check (id = app_user_id() and deleted_at is null);
create policy users_auth on users for all to organizer_auth
  using (deleted_at is null) with check (deleted_at is null);

-- spaces
create policy spaces_select on spaces for select to organizer_app
  using (has_role(id, 'viewer'));
create policy spaces_insert on spaces for insert to organizer_app
  with check (not is_personal
              and created_by = app_user_id()
              and exists (select 1 from public.users u where u.id = app_user_id() and u.deleted_at is null));
create policy spaces_update on spaces for update to organizer_app
  using (has_role(id, 'owner')) with check (has_role(id, 'owner'));

-- space_members & space_former_members
create policy members_select on space_members for select to organizer_app
  using (has_role(space_id, 'viewer'));
create policy members_update on space_members for update to organizer_app
  using (has_role(space_id, 'owner')) with check (has_role(space_id, 'owner'));
create policy members_delete on space_members for delete to organizer_app
  using (has_role(space_id, 'owner') or user_id = app_user_id());
create policy former_members_select on space_former_members for select to organizer_app
  using (has_role(space_id, 'viewer'));

-- calendars
create policy calendars_select on calendars for select to organizer_app
  using (has_role(space_id, 'viewer'));
create policy calendars_insert on calendars for insert to organizer_app
  with check (has_role(space_id, 'editor'));
create policy calendars_update on calendars for update to organizer_app
  using (has_role(space_id, 'editor')) with check (has_role(space_id, 'editor'));

-- calendar_user_settings (per-user visibility & color override for calendars in spaces they belong to)
create policy cal_settings_select on calendar_user_settings for select to organizer_app
  using (user_id = app_user_id()
         and exists (select 1 from public.calendars c where c.id = calendar_user_settings.calendar_id
                        and has_role(c.space_id, 'viewer')));
create policy cal_settings_insert on calendar_user_settings for insert to organizer_app
  with check (user_id = app_user_id()
              and exists (select 1 from public.calendars c where c.id = calendar_user_settings.calendar_id
                             and has_role(c.space_id, 'viewer')));
create policy cal_settings_update on calendar_user_settings for update to organizer_app
  using (user_id = app_user_id()
         and exists (select 1 from public.calendars c where c.id = calendar_user_settings.calendar_id
                        and has_role(c.space_id, 'viewer')))
  with check (user_id = app_user_id()
              and exists (select 1 from public.calendars c where c.id = calendar_user_settings.calendar_id
                             and has_role(c.space_id, 'viewer')));
create policy cal_settings_delete on calendar_user_settings for delete to organizer_app
  using (user_id = app_user_id()
         and exists (select 1 from public.calendars c where c.id = calendar_user_settings.calendar_id
                        and has_role(c.space_id, 'viewer')));

-- registry
create policy registry_select on registry for select to organizer_app
  using (has_role(space_id, 'viewer'));
create policy registry_insert on registry for insert to organizer_app
  with check (has_role(space_id, 'editor'));
create policy registry_update on registry for update to organizer_app
  using (has_role(space_id, 'editor')) with check (has_role(space_id, 'editor'));

-- task_statuses
create policy task_statuses_select on task_statuses for select to organizer_app
  using (has_role(space_id, 'viewer'));
create policy task_statuses_insert on task_statuses for insert to organizer_app
  with check (has_role(space_id, 'editor'));
create policy task_statuses_update on task_statuses for update to organizer_app
  using (has_role(space_id, 'editor')) with check (has_role(space_id, 'editor'));
create policy task_statuses_delete on task_statuses for delete to organizer_app
  using (has_role(space_id, 'editor'));

-- task_instances
create policy task_instances_select on task_instances for select to organizer_app
  using (has_role(space_id, 'viewer'));
create policy task_instances_insert on task_instances for insert to organizer_app
  with check (has_role(space_id, 'editor'));
create policy task_instances_update on task_instances for update to organizer_app
  using (has_role(space_id, 'editor')) with check (has_role(space_id, 'editor'));

-- task_instance_assignees
create policy task_assignees_select on task_instance_assignees for select to organizer_app
  using (has_role(space_id, 'viewer'));
create policy task_assignees_insert on task_instance_assignees for insert to organizer_app
  with check (has_role(space_id, 'editor'));
create policy task_assignees_delete on task_instance_assignees for delete to organizer_app
  using (has_role(space_id, 'editor'));

-- task_execution_logs (append-only, read-only for organizer_app)
create policy task_exec_logs_select on task_execution_logs for select to organizer_app
  using (has_role(space_id, 'viewer'));

-- task_time_logs
create policy task_time_logs_select on task_time_logs for select to organizer_app
  using (has_role(space_id, 'viewer'));
create policy task_time_logs_insert on task_time_logs for insert to organizer_app
  with check (has_role(space_id, 'editor') and user_id = app_user_id());
create policy task_time_logs_update on task_time_logs for update to organizer_app
  using (has_role(space_id, 'editor') and user_id = app_user_id())
  with check (has_role(space_id, 'editor') and user_id = app_user_id());
create policy task_time_logs_delete on task_time_logs for delete to organizer_app
  using (has_role(space_id, 'editor') and user_id = app_user_id());

-- entity_links
create policy entity_links_select on entity_links for select to organizer_app
  using (has_role(space_id, 'viewer'));
create policy entity_links_insert on entity_links for insert to organizer_app
  with check (has_role(space_id, 'editor'));
create policy entity_links_update on entity_links for update to organizer_app
  using (has_role(space_id, 'editor')) with check (has_role(space_id, 'editor'));
create policy entity_links_delete on entity_links for delete to organizer_app
  using (has_role(space_id, 'editor'));

-- link_log & revisions
create policy link_log_select on link_log for select to organizer_app
  using (has_role(space_id, 'viewer'));
create policy revisions_select on revisions for select to organizer_app
  using (has_role(space_id, 'viewer'));

-- ================================================================ role grants

grant usage on schema public to organizer_app, organizer_auth;

-- spaces
grant select on spaces to organizer_app;
grant insert (id, title, is_personal, created_by) on spaces to organizer_app;
grant update (id, is_personal, title, deleted_at) on spaces to organizer_app;

-- space_members & space_former_members
grant select, delete on space_members to organizer_app;
grant update (role) on space_members to organizer_app;
grant select on space_former_members to organizer_app;

-- calendars & calendar_user_settings
grant select on calendars to organizer_app;
grant insert (id, space_id, name, color, timezone, is_default, position) on calendars to organizer_app;
grant update (name, color, timezone, is_default, position, deleted_at) on calendars to organizer_app;

grant select, delete on calendar_user_settings to organizer_app;
grant insert (calendar_id, user_id, is_visible, color_override) on calendar_user_settings to organizer_app;
grant update (is_visible, color_override) on calendar_user_settings to organizer_app;

-- registry (no DELETE; no collab columns; no *_by, version, timestamps, home_changed_at, activity_at)
grant select on registry to organizer_app;
grant insert (
  id, space_id, parent_id, para_role, title, description, position, "column",
  is_task, default_assignee_ids, repeat_rule, repeat_start, repeat_mode,
  calendar_id, all_day, start_local, end_local, start_date, end_date, timezone,
  rrule, exceptions, location, start_at, end_at, recurrence_end_at,
  project_status, deadline
) on registry to organizer_app;
grant update (
  id, space_id, parent_id, para_role, title, description, position, "column",
  is_task, default_assignee_ids, repeat_rule, repeat_start, repeat_mode,
  calendar_id, all_day, start_local, end_local, start_date, end_date, timezone,
  rrule, exceptions, location, start_at, end_at, recurrence_end_at,
  project_status, deadline, archived_at, deleted_at
) on registry to organizer_app;

-- task_statuses
grant select, delete on task_statuses to organizer_app;
grant insert (id, space_id, name, category, color, position, is_default) on task_statuses to organizer_app;
grant update (name, category, color, position, is_default) on task_statuses to organizer_app;

-- task_instances (no DELETE)
grant select on task_instances to organizer_app;
grant insert (id, space_id, entity_id, status_id, occurrence_index, due_date) on task_instances to organizer_app;
grant update (status_id, due_date) on task_instances to organizer_app;

-- task_instance_assignees
grant select, delete on task_instance_assignees to organizer_app;
grant insert (space_id, instance_id, user_id) on task_instance_assignees to organizer_app;

-- task_execution_logs (append-only via trigger: SELECT only for organizer_app)
grant select on task_execution_logs to organizer_app;

-- task_time_logs
grant select, delete on task_time_logs to organizer_app;
grant insert (id, space_id, entity_id, instance_id, event_entity_id, user_id, started_at, ended_at, note)
  on task_time_logs to organizer_app;
grant update (instance_id, event_entity_id, started_at, ended_at, note) on task_time_logs to organizer_app;

-- entity_links, link_log, revisions
grant select, delete on entity_links to organizer_app;
grant insert (id, space_id, source_id, target_id, position) on entity_links to organizer_app;
grant update (position) on entity_links to organizer_app;
grant select on link_log to organizer_app;
grant select on revisions to organizer_app;

-- users
grant select (id, email, email_verified, idp_name, display_name, shown_name, avatar_url, settings,
              created_at, deleted_at)
  on users to organizer_app;
grant update (display_name, settings) on users to organizer_app;

-- organizer_auth
grant select on users to organizer_auth;
grant insert (keycloak_sub, email, email_verified, idp_name, avatar_url) on users to organizer_auth;
grant update (email, email_verified, idp_name, avatar_url) on users to organizer_auth;
grant select on spaces, space_members to organizer_auth;

-- Function privileges
revoke execute on all functions in schema public from public;
alter default privileges in schema public revoke execute on functions from public;
grant execute on all functions in schema public to organizer_app, organizer_auth;

revoke execute on function delete_forever(entity_type, uuid), empty_trash(uuid),
  delete_space_forever(uuid, text), trash_require_owner(uuid), list_trash(uuid, text) from organizer_auth;
revoke execute on function lock_membership(uuid, uuid) from organizer_auth;
revoke execute on function mark_restore(entity_type, uuid, int), clear_restore_mark() from organizer_auth;
revoke execute on function mark_system_change(entity_type, uuid) from organizer_app, organizer_auth;
revoke execute on function inspect_invite(bytea), accept_invite(bytea), create_invite(uuid, space_role, citext, bytea),
  list_invites(uuid), revoke_invite(uuid, uuid) from organizer_auth;
revoke execute on function invite_require_usable(bytea, boolean), mask_email(text)
  from organizer_app, organizer_auth;
revoke execute on function delete_account(), account_deletion_blockers() from organizer_auth;
revoke execute on function account_deleted(text) from organizer_app;
revoke execute on function users_refuse_deleted() from organizer_app, organizer_auth;
revoke execute on function search_candidates(text, text, int) from organizer_auth;
revoke execute on function complete_task_instance(uuid, uuid, date, boolean),
  undo_task_instance_completion(uuid) from organizer_auth;
revoke execute on function trash_remove_entry(entity_type, uuid), registry_archive_time(timestamptz, uuid)
  from organizer_app, organizer_auth;
revoke execute on function purge_trash(interval), collab_resolve_user(text), collab_check_access(uuid, uuid),
  collab_load_document(uuid), collab_store_document(uuid, bytea, text, timestamptz),
  collab_create_checkpoint(uuid, uuid, uuid[], int), collab_load_content_at(uuid, int),
  collab_lock_document_version(uuid), collab_seed_document(uuid, bytea)
  from organizer_app, organizer_auth;

-- organizer_collab
grant usage on schema public to organizer_collab;
grant execute on function collab_resolve_user(text), collab_check_access(uuid, uuid),
  collab_load_document(uuid), collab_store_document(uuid, bytea, text, timestamptz),
  collab_create_checkpoint(uuid, uuid, uuid[], int), collab_load_content_at(uuid, int),
  collab_lock_document_version(uuid), collab_seed_document(uuid, bytea)
  to organizer_collab;

-- ================================================================ database privileges

do $$
begin
  execute format('revoke temp on database %I from public', current_database());
end $$;
