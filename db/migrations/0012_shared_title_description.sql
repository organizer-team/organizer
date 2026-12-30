-- 0012_shared_title_description.sql
--
-- Shared title and description in the entities registry for the four switchable item kinds
-- (inbox, document, task, event). Projects, areas and folders keep their own columns.
--
-- Not additive for rollback: drops title/description/text from documents, tasks, events and
-- inbox_entries after backfilling entities. Take a pre-migration dump before deploying.

-- ---------------------------------------------------------------- 1. Add columns & backfill

alter table entities
  add column title text not null default ''
    constraint entities_title_check check (title = btrim(title) and char_length(title) <= 200),
  add column description text not null default ''
    constraint entities_description_check check (char_length(description) <= 10000);

-- Backfill from the kind row changed most recently (highest updated_at; ties: active kind first).
with all_rows as (
  select id, title, ''::text as description, updated_at, dormant from documents
  union all
  select id, title, description, updated_at, dormant from tasks
  union all
  select id, title, description, updated_at, dormant from events
  union all
  select id, title, text as description, updated_at, dormant from inbox_entries
),
picked as (
  select distinct on (id) id, title, description
    from all_rows
   order by id, updated_at desc, dormant asc
),
active as (
  select id, title from all_rows where not dormant
)
update entities e
   set title = case
                 when e.kind in ('task', 'event') and picked.title = ''
                 then coalesce(nullif(active.title, ''), 'Untitled')
                 else picked.title
               end,
       description = picked.description
  from picked
  left join active on active.id = picked.id
 where e.id = picked.id
   and e.kind in ('inbox', 'document', 'task', 'event');

alter table entities
  add constraint entities_title_required_check
    check (kind not in ('task', 'event') or char_length(title) >= 1);

-- ---------------------------------------------------------------- 2. Drop old columns & indexes

drop index documents_title_trgm_idx;
drop index tasks_title_trgm_idx;
drop index events_title_trgm_idx;
drop index inbox_entries_title_trgm_idx;
drop index inbox_entries_text_trgm_idx;

alter table documents drop column title;
alter table tasks drop column title, drop column description;
alter table events drop column title, drop column description;
alter table inbox_entries drop column title, drop column text;

-- Trigram indexes on entities for the four switchable item kinds (search_candidates, ADR-026)
create index entities_title_trgm_idx on entities using gin (title gin_trgm_ops)
  where kind in ('inbox', 'document', 'task', 'event');
create index entities_description_trgm_idx on entities using gin (description gin_trgm_ops)
  where kind in ('inbox', 'document', 'task', 'event');

-- ---------------------------------------------------------------- 3. Entity meta change marks

-- Owner-only (no grants): records an UPDATE of entities.title / entities.description in the
-- current transaction so a combined PATCH (entities + kind table) produces one version and one
-- revision, while a title/description-only UPDATE flushes at commit via t9_entity_revision.
create table entity_meta_changes (
  txid            bigint not null,
  entity_id       uuid not null,
  old_title       text not null,
  old_description text not null,
  primary key (txid, entity_id)
);

-- ---------------------------------------------------------------- 4. Updated triggers & functions

create or replace function entity_archive_guard() returns trigger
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

create or replace function entity_meta_bump() returns trigger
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

create or replace function entity_meta_flush() returns trigger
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

create trigger t1_archived before update of title, description on entities
  for each row execute function entity_archive_guard();
create trigger t3_entity_meta before update of title, description on entities
  for each row execute function entity_meta_bump();
create constraint trigger t9_entity_revision after update of title, description on entities
  deferrable initially deferred for each row execute function entity_meta_flush();

create or replace function entity_register() returns trigger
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
    raise exception 'this id is already an entity' using errcode = '42501', constraint = 'entity_exists';
  end if;
  insert into public.entities (id, space_id, kind) values (new.id, new.space_id, tg_argv[0]::public.entity_kind);
  return new;
end $$;

create or replace function kind_change_columns(p_type entity_type) returns text[]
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

create or replace function change_item_kind(p_id uuid, p_kind entity_type, p_base_version int, p_values jsonb,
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

-- Helper so bump_version (invoker's rights) can check entity_meta_changes without granting table access
create or replace function entity_meta_pending(p_id uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select exists (select 1 from public.entity_meta_changes m
                  where m.txid = txid_current() and m.entity_id = p_id)
$$;

create or replace function bump_version() returns trigger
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

create or replace function write_revision() returns trigger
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
  v_undid int;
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

  if tg_op = 'UPDATE' and v_type = 'task' then
    select m.undid_version into v_undid from undo_marks m
     where m.txid = txid_current() and m.task_id = new.id;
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
                         changed_fields, author_ids, contributor_ids, created_by, source, restored_from,
                         undid_version)
  values (new.space_id, v_type, new.id, new.version, v_op,
          v_new - 'ydoc' - 'has_unversioned_changes' - 'unversioned_contributor_ids'
                - 'content' - 'plain_text' - 'content_updated_at',
          case when v_type = 'document' and v_cp then v_new -> 'content' end,
          v_changed, v_authors, v_contributors, v_created_by, v_source, v_restored, v_undid);
  return null;
end $$;

create or replace function restore_revision(p_type entity_type, p_entity uuid, p_version int) returns int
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

create or replace function search_candidates(p_pattern text, p_pass text, p_limit int,
                                             p_boost_space uuid default null, p_after_rank int default null,
                                             p_after_at timestamptz default null, p_after_id uuid default null,
                                             p_after_type entity_type default null)
returns table (type entity_type, id uuid, updated_at timestamptz, rank int)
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

create or replace function list_trash(p_space uuid, p_section text default null, p_q text default null)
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

create or replace function empty_trash(p_space uuid) returns table (deleted int, skipped jsonb)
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

-- ---------------------------------------------------------------- 5. RLS & grants on entities

create policy entities_insert on entities for insert to organizer_app
  with check (kind in ('inbox', 'document', 'task', 'event') and has_role(space_id, 'editor'));

create policy entities_update on entities for update to organizer_app
  using (kind in ('inbox', 'document', 'task', 'event') and has_role(space_id, 'editor'))
  with check (kind in ('inbox', 'document', 'task', 'event') and has_role(space_id, 'editor'));

grant insert (id, space_id, kind, title, description) on entities to organizer_app;
grant update (title, description) on entities to organizer_app;

revoke execute on function entity_archive_guard(), entity_meta_bump(), entity_meta_flush(),
  entity_meta_pending(uuid) from public;
grant execute on function entity_archive_guard(), entity_meta_bump(), entity_meta_flush(),
  entity_meta_pending(uuid) to organizer_app, organizer_auth;
