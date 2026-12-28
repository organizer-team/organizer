-- 0008 (2026-12-28): homes per kind (capture-classify.md 3, 14 PR 5; ADR-034, ADR-037). Tasks live in
-- the Inbox or Tasks, events in the Inbox or the Calendar, documents in the Inbox or Resources.
-- 1. A trusted system-revision path: system_marks and mark_system_change (owner only); for a marked
--    row bump_version keeps updated_by, write_revision writes source system with no authors and no
--    creator, and the trash / archive triggers keep a supplied deleted_by / archived_by.
-- 2. Folder links to tasks and events are deleted (one link_log 'unlinked' row each, created_by null).
-- 3. Live tasks and events in Resources move to their kind's home, one UPDATE per row (one system
--    revision each), folder_id null; one hidden by a trashed or archived folder chain takes deleted_at /
--    deleted_by and archived_at / archived_by from the topmost trashed / archived folder. Typed items in
--    the Inbox stay; documents are unchanged. Dormant rows are always in the Inbox (dormant CHECKs).
-- 4. Per-table home CHECKs and the t5_link_check folder rule (documents only).
-- Runs as the table owner (organizer_owner), so is_system_move() honours app.system_move (the
-- archive guards let the move through archived chains). Rollback after this migration: only the
-- pre-migration dump.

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
revoke execute on function mark_system_change(entity_type, uuid) from public;
revoke execute on function system_marked(uuid) from public;
grant execute on function system_marked(uuid) to organizer_app, organizer_auth;

-- ---------------------------------------------------------------- the trusted system-revision path
create or replace function trash_set_deleted_by() returns trigger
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

create or replace function archive_set_archived_by() returns trigger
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

create or replace function bump_version() returns trigger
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
    -- ADR-035 (0006): the registry row is the counter; it is locked and bumped, the kind row keeps a
    -- copy (the same number). Spaces are not in the registry.
    if tg_table_name = 'spaces' then
      new.version := old.version + 1;
    else
      new.version := entity_bump_version(new.id);
    end if;
    new.updated_at := now();
    -- a system change (0008, system_marks) is nobody's edit: the last editor stays
    if tg_table_name <> 'spaces' and system_marked(new.id) then
      new.updated_by := old.updated_by;
    else
      new.updated_by := coalesce(app_user_id(), old.updated_by);
    end if;
  else
    -- a content-only edit is tracked by content_updated_at (set by collab_store_document)
    new.version := old.version;
    new.updated_at := old.updated_at;
    -- NULL passes so the FK action on delete set null (a superuser deleting a user row) can clear it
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
  -- A genuine checkpoint: this function is security definer, so is_checkpoint() alone would be true
  -- for any caller that sets app.checkpoint. Only document_content_guard (invoker's rights, where
  -- is_checkpoint() cannot be forged) clears the flag in a checkpoint, so that transition proves it.
  v_cp boolean := false;
begin
  -- a dormant row makes no revision (0006, capture-classify.md 2.2; the update triggers also carry
  -- WHEN (not new.dormant))
  if coalesce((v_new ->> 'dormant')::boolean, false) then return null; end if;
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

  -- a restore only for a row marked by restore_revision or collab_create_checkpoint (restore_marks)
  if tg_op = 'UPDATE' then
    select m.version into v_restored from restore_marks m
     where m.txid = txid_current() and m.entity_type = v_type and m.entity_id = new.id;
  end if;

  -- the undo of a routine completion: only for a task row marked by undo_task_completion (undo_marks)
  if tg_op = 'UPDATE' and v_type = 'task' then
    select m.undid_version into v_undid from undo_marks m
     where m.txid = txid_current() and m.task_id = new.id;
  end if;

  v_op := case
    when tg_op = 'INSERT' then 'create'
    when v_restored is not null then 'restore'
    when old.deleted_at is null and new.deleted_at is not null then 'delete'
    when old.deleted_at is not null and new.deleted_at is null then 'restore'
    else 'update'
  end;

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

  -- a system change (0008): only for a row marked by mark_system_change (system_marks, the table
  -- owner only) in this transaction; authored by nobody, source system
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

-- ---------------------------------------------------------------- the data
do $$
declare
  r record;
  v_del_at timestamptz;
  v_del_by uuid;
  v_arch_at timestamptz;
  v_arch_by uuid;
begin
  perform set_config('app.system_move', 'on', true);

  -- folders link documents only: one link_log 'unlinked' row each (t9_log, created_by null)
  delete from item_links l
   using entities e
   where l.folder_id is not null and e.id = l.item_id and e.kind in ('task', 'event');

  for r in
    select 'task'::entity_type as t, 'tasks' as tbl, 'tasks'::item_home as home, id, folder_id
      from tasks where home = 'resources' and not dormant
    union all
    select 'event'::entity_type, 'events', 'calendar'::item_home, id, folder_id
      from events where home = 'resources' and not dormant
    order by 1, 4
  loop
    v_del_at := null; v_del_by := null; v_arch_at := null; v_arch_by := null;
    if r.folder_id is not null then
      -- the topmost trashed / archived folder of the chain (the farthest from the item)
      with recursive up as (
        select f.id, f.parent_id, f.deleted_at, f.deleted_by, f.archived_at, f.archived_by, 1 as depth
          from folders f where f.id = r.folder_id
        union all
        select f.id, f.parent_id, f.deleted_at, f.deleted_by, f.archived_at, f.archived_by, up.depth + 1
          from folders f join up on f.id = up.parent_id
         where up.depth < 1000
      )
      select (select u.deleted_at from up u where u.deleted_at is not null order by u.depth desc limit 1),
             (select u.deleted_by from up u where u.deleted_at is not null order by u.depth desc limit 1),
             (select u.archived_at from up u where u.archived_at is not null order by u.depth desc limit 1),
             (select u.archived_by from up u where u.archived_at is not null order by u.depth desc limit 1)
        into v_del_at, v_del_by, v_arch_at, v_arch_by;
    end if;
    perform mark_system_change(r.t, r.id);
    -- the item's own trash / archive state wins over the folder's
    execute format(
      'update %I set home = $2, folder_id = null,
              deleted_by = case when deleted_at is null then $4 else deleted_by end,
              deleted_at = coalesce(deleted_at, $3),
              archived_by = case when archived_at is null then $6 else archived_by end,
              archived_at = coalesce(archived_at, $5)
        where id = $1', r.tbl)
      using r.id, r.home, v_del_at, v_del_by, v_arch_at, v_arch_by;
  end loop;

  delete from system_marks where txid = txid_current();
end $$;

-- ---------------------------------------------------------------- homes per kind and the folder rule
alter table documents drop constraint documents_home_check,
  add constraint documents_home_check check (home in ('inbox', 'resources') and (home = 'resources' or folder_id is null));
alter table tasks drop constraint tasks_home_check,
  add constraint tasks_home_check check (home in ('inbox', 'tasks') and folder_id is null);
alter table events drop constraint events_home_check,
  add constraint events_home_check check (home in ('inbox', 'calendar') and folder_id is null);

create or replace function link_check() returns trigger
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
    -- the item's live kind (0007; the registry, RLS: members); not an item kind: no such link end
    select e.kind::text::entity_type into v_target_type from entities e where e.id = v_target;
    if v_target_type is null or v_target_type not in ('document', 'task', 'event') then
      raise exception 'link end not found' using errcode = 'P0002', constraint = 'not_found';
    end if;
  end if;
  if v_owner is null or v_target is null then
    return new;   -- NOT NULL rejects it
  end if;
  -- only the live row of an item (0006): the owner is a project, area or folder (no dormant rows)
  v_live := case when v_target_type in ('document', 'task', 'event') then ' and not dormant' else '' end;
  execute format('select 1 from %I where id = $1 for key share', v_owner_type::text || 's') using v_owner;
  execute format('select 1 from %I where id = $1' || v_live || ' for key share', v_target_type::text || 's') using v_target;
  for v_end in select * from (values (1, v_owner_type, v_owner), (2, v_target_type, v_target)) e (n, t, id)
                order by n loop
    v_state := entity_state(v_end.t, v_end.id);
    if v_state is null or v_state = 'trashed' then
      raise exception 'link end not found' using errcode = 'P0002', constraint = 'not_found';
    end if;
    if v_state = 'archived' then
      raise exception 'a link end is archived' using errcode = '55000', constraint = 'archived';
    end if;
    execute format('select space_id from %I where id = $1%s', v_end.t::text || 's',
                   case when v_end.n = 2 then v_live else '' end) into v_space using v_end.id;
    if v_space <> new.space_id then
      raise exception 'link ends must be in the link''s space' using errcode = '23514', constraint = 'cross_space';
    end if;
  end loop;
  if v_owner_type = 'folder' then
    execute format('select home, folder_id from %I where id = $1%s', v_target_type::text || 's', v_live)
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

-- ---------------------------------------------------------------- restore of a task or event: its kind's home
create or replace function restore_revision(p_type entity_type, p_entity uuid, p_version int) returns int
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_rev revisions;
  v_new int;
  v_gone boolean;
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
    update projects x set title = r.title, description = r.description, deadline = r.deadline,
           status = r.status, completed_at = r.completed_at,
           -- an active snapshot over a completed project: appended to the Active list, as reopen
           position = case when r.status = 'active' and x.status = 'completed'
                           then position_after((select max(p.position) filter (where is_valid_position(p.position))
                                                  from projects p
                                                 where p.space_id = x.space_id and p.status = 'active'))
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
  else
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

-- ---------------------------------------------------------------- trash sections of the new homes
-- The trash section of an item (0008): its home (inbox, resources, tasks, calendar); tasks and events
-- are not Resources anywhere, the trash included (decided 2026-12-28).
create function trash_section(p_home item_home) returns text
language sql immutable set search_path = pg_catalog, public, pg_temp as $$
  select p_home::text
$$;
revoke execute on function trash_section(item_home) from public;
grant execute on function trash_section(item_home) to organizer_app, organizer_auth;

-- list_trash: section inbox, projects, areas, resources (folders and documents in Resources), tasks
-- (tasks in Tasks), calendar (events in the Calendar), by trash_section; NULL lists every section.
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
      select 'document'::entity_type, x.id, x.title, x.deleted_at, x.deleted_by, trash_section(x.home)
        from documents x where x.space_id = p_space and x.deleted_at is not null and not x.dormant
      union all
      select 'task'::entity_type, x.id, x.title, x.deleted_at, x.deleted_by, trash_section(x.home)
        from tasks x where x.space_id = p_space and x.deleted_at is not null and not x.dormant
      union all
      select 'event'::entity_type, x.id, x.title, x.deleted_at, x.deleted_by, trash_section(x.home)
        from events x where x.space_id = p_space and x.deleted_at is not null and not x.dormant
    )
    select e.t, e.id, e.title, e.deleted_at, e.deleted_by, e.sec, e.deleted_at + interval '30 days'
      from entries e
     where (p_section is null or e.sec = p_section)
       and (v_like is null or e.title ilike v_like);
end $$;
