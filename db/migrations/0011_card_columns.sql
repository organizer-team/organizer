-- 0011 (2026-12-29): two card columns on Projects (Active list) and Areas (decision of 2026-12-29).
-- projects."column" and areas."column" (0 = left, 1 = right); the manual order is ("column", position).
-- Written only by a move (and on create / reopen): like activity_at it makes no version, no revision
-- and is not in changed_fields (meta_changed_fields excludes it), but a change of it alone still
-- notifies <kind>.updated (notify_change), so other clients refetch. Backfill keeps today's look: in
-- each space's current manual order card i goes to column i % 2, positions kept (still increasing
-- within each column). Additive: rolling back the application leaves the schema usable.

alter table projects add column "column" smallint not null default 0;
alter table projects add constraint projects_column_check check ("column" in (0, 1));
alter table areas add column "column" smallint not null default 0;
alter table areas add constraint areas_column_check check ("column" in (0, 1));

create or replace function meta_changed_fields(p_old jsonb, p_new jsonb) returns text[]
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

create or replace function notify_change() returns trigger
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

-- backfill: card i of each space's manual order goes to column i % 2 (Active projects and live areas
-- first, so the visible order alternates exactly; the others follow in the same numbering)
update projects x set "column" = o.c
  from (select p.id, ((row_number() over (
                 partition by p.space_id
                 order by (p.status = 'active' and p.deleted_at is null and p.archived_at is null) desc,
                          p.position collate "C", p.id) - 1) % 2)::smallint as c
          from projects p) o
 where x.id = o.id and x."column" <> o.c;
update areas x set "column" = o.c
  from (select a.id, ((row_number() over (
                 partition by a.space_id
                 order by (a.deleted_at is null and a.archived_at is null) desc,
                          a.position collate "C", a.id) - 1) % 2)::smallint as c
          from areas a) o
 where x.id = o.id and x."column" <> o.c;

-- after the backfill (which also moves archived rows): an archived project or area is read only for
-- "column" too (t1_archived; exempt with position in an unarchive or a restore to the Inbox)
create or replace function archive_guard() returns trigger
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

-- a restore of an active snapshot over a completed project appends like a reopen: to the card column
-- with fewer active cards (ties: left), after the last card of that column
create or replace function restore_revision(p_type entity_type, p_entity uuid, p_version int) returns int
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_rev revisions;
  v_new int;
  v_gone boolean;
  v_col smallint;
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
  -- an archived object is read only (c.2), also when the snapshot equals the current state
  if entity_state(p_type, p_entity) = 'archived' then
    raise exception 'archived objects are read only' using errcode = '55000', constraint = 'archived';
  end if;

  -- a document whose snapshot folder was deleted forever goes to the Inbox (tasks and events have
  -- no folder since 0008)
  v_gone := (p_type = 'document'
             and (v_rev.snapshot ->> 'folder_id') is not null
             and not folder_exists((v_rev.snapshot ->> 'folder_id')::uuid))
         or (p_type = 'folder'
             and (v_rev.snapshot ->> 'parent_id') is not null
             and not folder_exists((v_rev.snapshot ->> 'parent_id')::uuid));

  perform mark_restore(p_type, p_entity, p_version);

  if p_type = 'project' then
    -- an active snapshot over a completed project is appended like a reopen (0011): to the card column
    -- with fewer active cards (ties: left), after the last card of that column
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
    update documents d set title = r.title, home = case when v_gone then 'inbox' else r.home end,
           folder_id = case when v_gone then null else r.folder_id end, position = r.position
      from jsonb_populate_record(null::documents, v_rev.snapshot) r
     where d.id = p_entity and not d.dormant;
  elsif p_type = 'task' then
    update tasks t set title = r.title, description = r.description, status = r.status,
           priority = r.priority,
           assignee_id = case when r.assignee_id is not distinct from t.assignee_id
                                or member_key_share(t.space_id, r.assignee_id)
                              then r.assignee_id end,
           due_date = r.due_date, completed_at = r.completed_at, labels = r.labels,
           repeat_rule = r.repeat_rule, repeat_start = r.repeat_start,
           repeat_mode = coalesce(r.repeat_mode, t.repeat_mode),
           -- homes per kind (0008): a snapshot from Resources (a folder) restores into Tasks
           home = case when r.home = 'inbox' then 'inbox' else 'tasks' end::item_home,
           folder_id = null, position = r.position
      from jsonb_populate_record(null::tasks, v_rev.snapshot) r
     where t.id = p_entity and not t.dormant;
  elsif p_type = 'event' then
    update events e set title = r.title, description = r.description, all_day = r.all_day,
           start_local = r.start_local, end_local = r.end_local, start_date = r.start_date,
           end_date = r.end_date, timezone = r.timezone, rrule = r.rrule,
           exceptions = r.exceptions, location = r.location,
           reminders = r.reminders, attendee_ids = r.attendee_ids,
           -- homes per kind (0008): a snapshot from Resources (a folder) restores into the Calendar
           labels = r.labels, home = case when r.home = 'inbox' then 'inbox' else 'calendar' end::item_home,
           folder_id = null, position = r.position
      from jsonb_populate_record(null::events, v_rev.snapshot) r
     where e.id = p_entity and not e.dormant;
  elsif p_type = 'inbox' then
    -- inbox entries (0009): title, text, position; the home is always the Inbox
    update inbox_entries x set title = r.title, text = r.text, position = r.position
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

  -- the version the restore wrote: the registry counter, which the row copies (ADR-035, 0006)
  select e.version into v_new from entities e where e.id = p_entity;
  return v_new;
end $$;

create index projects_column_idx on projects (space_id, status, "column", position)
  where deleted_at is null and archived_at is null;
create index areas_column_idx on areas (space_id, "column", position)
  where deleted_at is null and archived_at is null;

grant insert ("column") on projects, areas to organizer_app;
grant update ("column") on projects, areas to organizer_app;
