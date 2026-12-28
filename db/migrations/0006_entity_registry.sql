-- 0006 (2026-12-28): the entity registry and the dormant guard (ADR-029, ADR-035; capture-classify.md
-- 2.1–2.3, PR 3). Every project, area, folder, document, task and event id gets a row in `entities`
-- (kind, the shared version counter); the per-kind tables reference it ((space_id, id), on delete
-- cascade). Documents, tasks and events get `dormant` (all false: no kind change exists yet, PR 8) and
-- the guard: RLS (`not dormant`), partial indexes, and an explicit filter in every function that reads
-- them while RLS is bypassed or not applied. The per-kind `version` columns stay as a copy written by
-- bump_version, which locks and bumps the registry row (decided 2026-12-28).

-- ---------------------------------------------------------------- the registry
create table entities (
  id              uuid primary key default gen_random_uuid(),
  space_id        uuid not null references spaces (id) on delete cascade,
  kind            entity_kind not null,
  -- shared version counter of the id across its kinds (ADR-035)
  version         int not null default 1,
  kind_changed_at timestamptz,           -- last type change (collab store cut-off; PR 8)
  created_at      timestamptz not null default now(),
  unique (space_id, id)
);

-- one row per existing row; ids are unique across the six tables (else the primary key refuses)
insert into entities (id, space_id, kind, version, created_at)
select id, space_id, 'project'::entity_kind, version, created_at from projects
union all select id, space_id, 'area', version, created_at from areas
union all select id, space_id, 'folder', version, created_at from folders
union all select id, space_id, 'document', version, created_at from documents
union all select id, space_id, 'task', version, created_at from tasks
union all select id, space_id, 'event', version, created_at from events;

alter table entities enable row level security;
create policy entities_select on entities for select to organizer_app
  using (has_role(space_id, 'viewer'));
grant select on entities to organizer_app;

-- ---------------------------------------------------------------- columns and constraints
alter table projects add constraint projects_entity_fkey
  foreign key (space_id, id) references entities (space_id, id) on delete cascade;
alter table areas add constraint areas_entity_fkey
  foreign key (space_id, id) references entities (space_id, id) on delete cascade;
alter table folders add constraint folders_entity_fkey
  foreign key (space_id, id) references entities (space_id, id) on delete cascade;
alter table documents add column dormant boolean not null default false;
alter table documents add constraint documents_entity_fkey
  foreign key (space_id, id) references entities (space_id, id) on delete cascade;
alter table documents add constraint documents_dormant_check check (not dormant or (home = 'inbox'
  and folder_id is null and archived_at is null and deleted_at is null));
alter table tasks add column dormant boolean not null default false;
alter table tasks add constraint tasks_entity_fkey
  foreign key (space_id, id) references entities (space_id, id) on delete cascade;
alter table tasks add constraint tasks_dormant_check check (not dormant or (home = 'inbox'
  and folder_id is null and archived_at is null and deleted_at is null));
alter table events add column dormant boolean not null default false;
alter table events add constraint events_entity_fkey
  foreign key (space_id, id) references entities (space_id, id) on delete cascade;
alter table events add constraint events_dormant_check check (not dormant or (home = 'inbox'
  and folder_id is null and archived_at is null and deleted_at is null));

-- ---------------------------------------------------------------- registry functions (the same text as schema.sql)
create function entity_register() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if exists (select 1 from public.entities e where e.id = new.id) then
    raise exception 'this id is already an entity' using errcode = '42501', constraint = 'entity_exists';
  end if;
  insert into public.entities (id, space_id, kind) values (new.id, new.space_id, tg_argv[0]::public.entity_kind);
  return new;
end $$;

create function entity_unregister() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  delete from public.entities e
   where e.id = old.id
     and not exists (select 1 from public.documents x where x.id = old.id)
     and not exists (select 1 from public.tasks x where x.id = old.id)
     and not exists (select 1 from public.events x where x.id = old.id);
  return null;
end $$;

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

create function entity_kind_change() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
begin
  if new.kind is distinct from old.kind then
    raise exception 'kind changes arrive with change_item_kind (PR 8)' using errcode = '55000',
      constraint = 'entity_kind_change';
  end if;
  return null;
end $$;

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
     or exists (select 1 from public.events x where x.id = v_id and not x.dormant) <> (v_kind = 'event') then
    raise exception 'an entity needs exactly one live row, of its kind' using errcode = '23514',
      constraint = 'entity_one_live';
  end if;
  return null;
end $$;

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

revoke execute on function entity_register(), entity_unregister(), entity_kind_guard(), entity_kind_change(),
  entity_check_one_live(), entity_bump_version(uuid) from public;
grant execute on function entity_register(), entity_unregister(), entity_kind_guard(), entity_kind_change(),
  entity_check_one_live(), entity_bump_version(uuid) to organizer_app, organizer_auth;
revoke execute on function entity_bump_version(uuid) from organizer_auth;

-- ---------------------------------------------------------------- functions: version copy and the guard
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
    new.updated_by := coalesce(app_user_id(), old.updated_by);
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

create or replace function task_require_editable(p_task uuid) returns uuid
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

create or replace function complete_task(p_task uuid, p_base_version int, p_next_due date, p_ended boolean)
returns uuid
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
  if v_task.repeat_rule is null then
    raise exception 'not a repeating task' using errcode = '22023', constraint = 'not_a_routine';
  end if;
  perform set_config('app.completing', 'on', true);
  if coalesce(p_ended, false) then
    update tasks set status = 'done', completed_at = now(), repeat_rule = null,
                     repeat_count = repeat_count + 1
     where id = p_task and not dormant returning version into v_version;
  else
    update tasks set due_date = p_next_due, status = 'todo', completed_at = null,
                     repeat_count = repeat_count + 1
     where id = p_task and not dormant returning version into v_version;
  end if;
  perform set_config('app.completing', '', true);
  insert into task_completions (space_id, task_id, completed_by, due_date, next_due_date,
                                before_state, task_version)
  values (v_space, p_task, app_user_id(), v_task.due_date,
          case when coalesce(p_ended, false) then null else p_next_due end,
          jsonb_build_object('status', v_task.status, 'due_date', v_task.due_date,
                             'completed_at', v_task.completed_at, 'repeat_rule', v_task.repeat_rule,
                             'repeat_start', v_task.repeat_start, 'repeat_count', v_task.repeat_count),
          v_version)
  returning id into v_id;
  return v_id;
end $$;

create or replace function undo_task_completion(p_task uuid, p_completion uuid, p_base_version int) returns int
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_space uuid := task_require_editable(p_task);
  v_task tasks;
  v_c task_completions;
  v_b jsonb;
  v_version int;
begin
  select * into v_task from tasks where id = p_task and not dormant for no key update;
  select * into v_c from task_completions where id = p_completion and task_id = p_task for update;
  if v_c.id is null then
    raise exception 'completion not found' using errcode = 'P0002', constraint = 'not_found';
  end if;
  if p_base_version > v_task.version then
    raise exception 'baseVersion is ahead' using errcode = '22023', constraint = 'base_version_ahead';
  end if;
  if p_base_version < v_task.version or v_task.version <> v_c.task_version
     or exists (select 1 from task_completions x
                 where x.task_id = p_task and x.task_version > v_c.task_version) then
    raise exception 'not the latest completion, or the task changed since' using errcode = '22023',
      constraint = 'base_version_stale';
  end if;
  v_b := v_c.before_state;
  perform set_config('app.completing', 'on', true);
  -- the undo's revision records the version the completion produced (undo_marks, 0004)
  insert into undo_marks (txid, task_id, undid_version) values (txid_current(), p_task, v_c.task_version)
    on conflict (txid, task_id) do update set undid_version = excluded.undid_version;
  update tasks set status = (v_b ->> 'status')::task_status,
                   due_date = (v_b ->> 'due_date')::date,
                   completed_at = (v_b ->> 'completed_at')::timestamptz,
                   repeat_rule = v_b ->> 'repeat_rule',
                   repeat_start = (v_b ->> 'repeat_start')::date,
                   repeat_count = (v_b ->> 'repeat_count')::int
   where id = p_task and not dormant returning version into v_version;
  perform set_config('app.completing', '', true);
  delete from undo_marks where txid = txid_current() and task_id = p_task;
  delete from task_completions where id = p_completion;
  return v_version;
end $$;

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

  -- an item whose snapshot folder was deleted forever goes to the Inbox
  v_gone := (p_type in ('document', 'task', 'event')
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
           home = case when v_gone then 'inbox' else r.home end,
           folder_id = case when v_gone then null else r.folder_id end, position = r.position
      from jsonb_populate_record(null::tasks, v_rev.snapshot) r
     where t.id = p_entity and not t.dormant;
  else
    update events e set title = r.title, description = r.description, all_day = r.all_day,
           start_local = r.start_local, end_local = r.end_local, start_date = r.start_date,
           end_date = r.end_date, timezone = r.timezone, rrule = r.rrule,
           exceptions = r.exceptions, location = r.location,
           reminders = r.reminders, attendee_ids = r.attendee_ids,
           labels = r.labels, home = case when v_gone then 'inbox' else r.home end,
           folder_id = case when v_gone then null else r.folder_id end, position = r.position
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

create or replace function collab_check_access(p_user uuid, p_doc uuid) returns space_role
language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_state text;
  v_role space_role;
begin
  if p_user is null or p_doc is null then return null; end if;
  select m.role, item_state('document', d.id) into v_role, v_state
    from documents d
    join space_members m on m.space_id = d.space_id and m.user_id = p_user
   where d.id = p_doc and not d.dormant;
  if v_state = 'live' then return v_role; end if;
  if v_state = 'archived' then return 'viewer'; end if;
  return null;
end $$;

create or replace function collab_load_document(p_doc uuid) returns table (ydoc bytea, space_id uuid)
language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_doc documents;
begin
  select * into v_doc from documents d where d.id = p_doc and d.deleted_at is null and not d.dormant;
  if v_doc.id is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  return query select v_doc.ydoc, v_doc.space_id;
end $$;

create or replace function collab_store_document(p_doc uuid, p_ydoc bytea, p_content jsonb, p_plain_text text,
                                      p_edited_at timestamptz default null)
returns timestamptz
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_doc documents;
  v_archived timestamptz;
  v_at timestamptz;
begin
  -- a store is never a checkpoint nor a system move, whatever the session set
  perform set_config('app.checkpoint', '', true);
  perform set_config('app.system_move', '', true);
  perform set_config('app.completing', '', true);   -- only complete_task / undo_task_completion set it
  if p_ydoc is null or p_content is null or jsonb_typeof(p_content) <> 'array' or p_plain_text is null then
    raise exception 'ydoc, a content array and plain_text are required' using errcode = '22023';
  end if;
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
   where id = p_doc and not dormant
  returning content_updated_at into v_at;
  perform public.organizer_send_notify('organizer_changes', json_build_object(
    'type',             'document.content',
    'id',               p_doc,
    'spaceId',          v_doc.space_id,
    'contentUpdatedAt', to_char(v_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))::text);
  return v_at;
end $$;

create or replace function collab_create_checkpoint(p_doc uuid, p_created_by uuid, p_contributor_ids uuid[],
                                         p_restored_from_version int default null)
returns int
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_doc documents;
  v_contributors uuid[];
begin
  perform set_config('app.system_move', '', true);
  perform set_config('app.completing', '', true);   -- only complete_task / undo_task_completion set it
  select * into v_doc from documents where id = p_doc and deleted_at is null and not dormant for update;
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
  -- only current members (a deleted account is a member of nothing: delete_account leaves every shared
  -- space and its personal space is trashed, so the live-user check is a guard)
  p_contributor_ids := coalesce((select array_agg(distinct c order by c)
                                   from unnest(p_contributor_ids) c
                                  where c is not null
                                    and exists (select 1 from space_members m join users u on u.id = m.user_id
                                                 where m.space_id = v_doc.space_id and m.user_id = c
                                                   and u.deleted_at is null)), '{}');
  -- An effectively archived document is read only: nothing to checkpoint (no revision, no new
  -- version); has_unversioned_changes stays set, so the checkpoint happens after the unarchive, and
  -- the contributors are kept in unversioned_contributor_ids for it (not metadata: no version, no
  -- notification). A content restore of an archived document is refused (P0002).
  if document_archive_time(v_doc.archived_at, v_doc.folder_id) is not null then
    if p_restored_from_version is not null then
      raise exception 'document is archived' using errcode = 'P0002';
    end if;
    if v_doc.has_unversioned_changes and cardinality(p_contributor_ids) > 0 then
      update documents
         set unversioned_contributor_ids = (select array_agg(distinct c order by c)
                                              from unnest(v_doc.unversioned_contributor_ids || p_contributor_ids) c)
       where id = p_doc and not dormant;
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

create or replace function collab_lock_document_version(p_doc uuid) returns int
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_version int;
begin
  select d.version into v_version from documents d
   where d.id = p_doc and d.deleted_at is null and not d.dormant for no key update;
  if v_version is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  return v_version;
end $$;

create or replace function collab_load_content_at(p_doc uuid, p_version int) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_current int;
begin
  select d.version into v_current from documents d where d.id = p_doc and d.deleted_at is null and not d.dormant;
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

create or replace function item_state(p_type entity_type, p_id uuid) returns text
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

create or replace function resolve_items(p_ids uuid[]) returns table (id uuid, state text)
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  with ids as (select distinct x as id from unnest(p_ids) as x where x is not null),
  found as (
    select r.id, r.space_id from public.projects r where r.id in (select id from ids)
    union all select r.id, r.space_id from public.areas r where r.id in (select id from ids)
    union all select r.id, r.space_id from public.folders r where r.id in (select id from ids)
    union all select r.id, r.space_id from public.documents r where r.id in (select id from ids) and not r.dormant
    union all select r.id, r.space_id from public.tasks r where r.id in (select id from ids) and not r.dormant
    union all select r.id, r.space_id from public.events r where r.id in (select id from ids) and not r.dormant
  )
  select ids.id,
         case when exists (select 1 from found r join public.space_members m on m.space_id = r.space_id
                            where r.id = ids.id and m.user_id = public.app_user_id()) then 'visible'
              when exists (select 1 from found r where r.id = ids.id) then 'no_access'
              else 'purged' end
    from ids
$$;

create or replace function search_candidates(p_pattern text, p_pass text, p_limit int,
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
  v_where text;
  v_per_space text;
  v_all text;
  v_plan json;
  v_cost float8;
  -- tests only: app.search_form = 'per_space' | 'all' forces one form (both give the same rows; it
  -- changes only the plan, never which spaces or rows qualify)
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
  -- the text pass needs a run of 3 letters or digits (2026-12-16): without one the pattern has no
  -- trigram and would read every document. Unescaped (`\x` is x); `%`, `_` (wildcards or literal)
  -- are not alnum, so they break a run. [[:alnum:]] under the database's ctype is what pg_trgm
  -- treats as word characters (iswalnum); the API's hasTextRun agrees. The API never asks.
  if p_pass = 'text' and regexp_replace(p_pattern, '\\(.)', '\1', 'g') !~ '[[:alnum:]]{3}' then
    raise exception 'search_candidates: the text pass needs 3 letters or digits in a row'
      using errcode = '22023', constraint = 'search_text_too_short';
  end if;
  if (p_after_at is not null) <> v_cursor or (p_after_id is not null) <> v_cursor
     or (p_after_type is not null) <> (v_cursor and p_pass = 'title')
     or (v_cursor and p_after_rank not in (0, 1))
     or p_after_type not in ('project', 'area', 'folder', 'document', 'task', 'event') then
    raise exception 'search_candidates: bad cursor' using errcode = '22023';
  end if;
  if v_user is null then return; end if;

  select array_agg(s.id) into v_spaces
    from public.space_members m join public.spaces s on s.id = m.space_id
   where m.user_id = v_user and s.deleted_at is null;
  if v_spaces is null then return; end if;

  -- folders in the trash themselves or under a trashed folder (their items are hidden with them)
  with recursive ff (id, trashed) as (
    select f.id, f.deleted_at is not null from public.folders f
     where f.space_id = any(v_spaces) and f.parent_id is null
    union all
    select f.id, ff.trashed or f.deleted_at is not null
      from public.folders f join ff on f.parent_id = ff.id
     where f.space_id = any(v_spaces)
  )
  select coalesce(array_agg(ff.id) filter (where ff.trashed), '{}') into v_hidden from ff;

  -- one branch per kind: $1 pattern, $2 spaces, $3 hidden folders, $4 limit, $5 boost space,
  -- $6..$9 cursor. Each kind takes the cheaper of two forms by the planner's estimate for this
  -- pattern: per space a LIMIT over <table>_search_idx (early stop for common patterns), or one
  -- query over all the caller's spaces (one trigram bitmap scan and a top-N sort for rare ones).
  foreach v_branch in array case when p_pass = 'title'
      then array['project:projects', 'area:areas', 'folder:folders', 'document:documents',
                 'task:tasks', 'event:events']
      else array['document:documents'] end loop
    v_kind := split_part(v_branch, ':', 1);
    v_where := format('%s and %s',
      case v_kind
        when 'folder' then 'not (t.id = any($3))'
        when 'project' then 't.deleted_at is null'
        when 'area' then 't.deleted_at is null'
        else 'not t.dormant and t.deleted_at is null and (t.folder_id is null or not (t.folder_id = any($3)))' end,
      case when p_pass = 'title' then 't.title ilike $1'
           else 't.plain_text ilike $1 and not (t.title ilike $1)' end);
    v_per_space := format(
      'select c.type, c.id, c.updated_at, sp.rank
         from (select x as space_id, case when x = $5 then 0 else 1 end as rank
                 from unnest($2) as x) sp
         cross join lateral (
           select %1$L::public.entity_type as type, t.id, t.updated_at from public.%2$I t
            where t.space_id = sp.space_id and %3$s
              and t.updated_at <= case when sp.rank = $6 then $7 else ''infinity''::timestamptz end
              and (sp.rank is distinct from $6 or t.updated_at < $7
                   or (t.updated_at = $7
                       and (t.id > $8 or (t.id = $8 and %1$L::public.entity_type > $9))))
            order by t.updated_at desc, t.id limit $4) c
        where $6 is null or sp.rank >= $6
        order by sp.rank, c.updated_at desc, c.id limit $4',
      v_kind, split_part(v_branch, ':', 2), v_where);
    v_all := format(
      'select x.type, x.id, x.updated_at, x.rank
         from (select %1$L::public.entity_type as type, t.id, t.updated_at,
                      case when t.space_id = $5 then 0 else 1 end as rank
                 from public.%2$I t where t.space_id = any($2) and %3$s) x
        where $6 is null or x.rank > $6
           or (x.rank = $6 and (x.updated_at < $7
               or (x.updated_at = $7 and (x.id > $8 or (x.id = $8 and x.type > $9)))))
        order by x.rank, x.updated_at desc, x.id limit $4',
      v_kind, split_part(v_branch, ':', 2), v_where);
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
  if p_section is not null and p_section not in ('inbox', 'projects', 'areas', 'resources') then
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
      select 'document'::entity_type, x.id, x.title, x.deleted_at, x.deleted_by, x.home::text
        from documents x where x.space_id = p_space and x.deleted_at is not null and not x.dormant
      union all
      select 'task'::entity_type, x.id, x.title, x.deleted_at, x.deleted_by, x.home::text
        from tasks x where x.space_id = p_space and x.deleted_at is not null and not x.dormant
      union all
      select 'event'::entity_type, x.id, x.title, x.deleted_at, x.deleted_by, x.home::text
        from events x where x.space_id = p_space and x.deleted_at is not null and not x.dormant
    )
    select e.t, e.id, e.title, e.deleted_at, e.deleted_by, e.sec, e.deleted_at + interval '30 days'
      from entries e
     where (p_section is null or e.sec = p_section)
       and (v_like is null or e.title ilike v_like);
end $$;

create or replace function trash_remove_entry(p_type entity_type, p_id uuid) returns boolean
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

create or replace function delete_forever(p_type entity_type, p_id uuid) returns void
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
                 p_type::text || 's') into v_space using p_id, p_type::text::entity_kind;
  perform trash_require_owner(v_space);
  execute format('select x.deleted_at from %I x join entities e on e.id = x.id and e.kind = $2 where x.id = $1 for update of x',
                 p_type::text || 's')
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
  perform set_config('app.completing', '', true);   -- only complete_task / undo_task_completion set it
  perform trash_require_owner(p_space);
  for v_r in
    select 'project'::entity_type as t, x.id from projects x where x.space_id = p_space and x.deleted_at is not null
    union all select 'area', x.id from areas x where x.space_id = p_space and x.deleted_at is not null
    union all select 'folder', x.id from folders x where x.space_id = p_space and x.deleted_at is not null
    union all select 'document', x.id from documents x where x.space_id = p_space and x.deleted_at is not null and not x.dormant
    union all select 'task', x.id from tasks x where x.space_id = p_space and x.deleted_at is not null and not x.dormant
    union all select 'event', x.id from events x where x.space_id = p_space and x.deleted_at is not null and not x.dormant
    order by 1, 2
  loop
    execute format('select x.deleted_at, x.title from %I x join entities e on e.id = x.id and e.kind = $2
                     where x.id = $1 for update of x', v_r.t::text || 's')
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

create or replace function purge_trash(p_older_than interval default interval '30 days') returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_cutoff timestamptz := now() - p_older_than;
  v_table text;
  v_r record;
  v_deleted timestamptz;
  n int;
begin
  perform set_config('app.system_move', '', true);
  perform set_config('app.completing', '', true);   -- only complete_task / undo_task_completion set it
  foreach v_table in array array['spaces', 'projects', 'areas', 'folders', 'documents', 'tasks', 'events'] loop
    -- a dormant row is never trashed (CHECK <table>_dormant_check); the live row's kind is the table's
    -- (0006): spaces are not in the registry
    for v_r in execute format('select id from %I where deleted_at < $1 order by id', v_table)
                 using v_cutoff loop
      if v_table = 'spaces' then
        execute 'select deleted_at from spaces where id = $1 for update' into v_deleted using v_r.id;
      else
        execute format('select x.deleted_at from %I x join entities e on e.id = x.id and e.kind = $2
                         where x.id = $1 for update of x', v_table)
          into v_deleted using v_r.id, rtrim(v_table, 's')::entity_kind;
      end if;
      get diagnostics n = row_count;
      if n = 0 or v_deleted is null or v_deleted >= v_cutoff then
        continue;
      end if;
      perform trash_remove_entry(rtrim(v_table, 's')::entity_type, v_r.id);
    end loop;
  end loop;
end $$;

create or replace function delete_account() returns void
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
    if num_nonnulls(v_row ->> 'project_id', v_row ->> 'area_id', v_row ->> 'folder_id') <> 1
       or num_nonnulls(v_row ->> 'document_id', v_row ->> 'task_id', v_row ->> 'event_id') <> 1 then
      return new;   -- the CHECKs item_links_one_owner / item_links_one_target reject it
    end if;
    v_owner_type := case when v_row ->> 'project_id' is not null then 'project'
                         when v_row ->> 'area_id' is not null then 'area' else 'folder' end;
    v_owner := coalesce(v_row ->> 'project_id', v_row ->> 'area_id', v_row ->> 'folder_id')::uuid;
    v_target_type := case when v_row ->> 'document_id' is not null then 'document'
                          when v_row ->> 'task_id' is not null then 'task' else 'event' end;
    v_target := coalesce(v_row ->> 'document_id', v_row ->> 'task_id', v_row ->> 'event_id')::uuid;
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
    if v_home is distinct from 'resources' or v_folder is not distinct from v_owner then
      raise exception 'a folder links only items in Resources outside that folder'
        using errcode = '23514', constraint = 'link_folder_target';
    end if;
  end if;
  if tg_table_name = 'project_areas' then
    v_dup := exists (select 1 from project_areas where project_id = v_owner and area_id = v_target);
  else
    v_dup := exists (select 1 from item_links
                      where coalesce(project_id, area_id, folder_id) = v_owner
                        and coalesce(document_id, task_id, event_id) = v_target);
  end if;
  if v_dup then
    raise exception 'already linked' using errcode = '23505', constraint = 'already_linked';
  end if;
  return new;
end $$;

create or replace function link_write_log() returns trigger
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
    v_target_type := case when v_row ->> 'document_id' is not null then 'document'
                          when v_row ->> 'task_id' is not null then 'task' else 'event' end;
    v_target := coalesce(v_row ->> 'document_id', v_row ->> 'task_id', v_row ->> 'event_id')::uuid;
  end if;
  if tg_op = 'DELETE' then
    if not exists (select 1 from spaces where id = v_space) then
      return null;
    end if;
    -- the target's live row (0006; a dormant row is not the item); owners have no dormant rows
    execute format('select exists (select 1 from %I where id = $1) and exists (select 1 from %I where id = $2%s)',
                   v_owner_type::text || 's', v_target_type::text || 's',
                   case when v_target_type in ('document', 'task', 'event') then ' and not dormant' else '' end)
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

create or replace function archive_container(p_type entity_type, p_id uuid, p_base_version int,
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
             from (select case when l.document_id is not null then 'documents'
                               when l.task_id is not null then 'tasks' else 'events' end as t,
                          coalesce(l.document_id, l.task_id, l.event_id) as id
                     from item_links l where coalesce(l.project_id, l.area_id) = p_id) x
            order by x.id loop
    execute format('select 1 from %I where id = $1 and not dormant for update', r.t) using r.id;
  end loop;

  for r in select c.item_type, c.item_id, c.is_shared from archive_candidates(p_id) c order by c.item_id loop
    if r.is_shared then
      v_shared := v_shared + 1;
    elsif p_action = 'archive' then
      execute format('update %I set archived_at = now() where id = $1 and not dormant', r.item_type::text || 's')
        using r.item_id;
      get diagnostics n = row_count;
      v_affected := v_affected + n;
    elsif p_action = 'inbox' then
      execute format(
        'update %1$I x set home = ''inbox'', folder_id = null,
                position = position_after((select max(y.position) filter (where is_valid_position(y.position))
                                             from %1$I y where y.space_id = x.space_id and y.home = ''inbox''
                                              and not y.dormant))
          where x.id = $1 and x.home <> ''inbox'' and not x.dormant', r.item_type::text || 's')
        using r.item_id;
      get diagnostics n = row_count;
      v_affected := v_affected + n;
    end if;
  end loop;

  execute format('update %I set archived_at = now() where id = $1', v_table) using p_id;
  return query select v_affected, v_shared;
end $$;

-- ---------------------------------------------------------------- triggers
do $$
declare
  t text;
begin
  foreach t in array array['projects', 'areas', 'folders', 'documents', 'tasks', 'events'] loop
    execute format('create trigger t0_entity before insert on %I for each row execute function entity_register(%L)',
                   t, rtrim(t, 's'));
    execute format('create trigger t9_entity_gone after delete on %I for each row execute function entity_unregister()', t);
  end loop;
  -- a dormant row makes no version, revision or notification: UPDATE firings WHEN (not new.dormant)
  foreach t in array array['documents', 'tasks', 'events'] loop
    execute format('drop trigger t3_bump on %I', t);
    execute format('drop trigger t9_revision on %I', t);
    execute format('drop trigger t9_notify on %I', t);
    execute format('create trigger t3_bump before insert on %I for each row execute function bump_version()', t);
    execute format('create trigger t3_bump_update before update on %I for each row when (not new.dormant) execute function bump_version()', t);
    execute format('create trigger t9_revision after insert on %I for each row execute function write_revision(%L)', t, rtrim(t, 's'));
    execute format('create trigger t9_revision_update after update on %I for each row when (not new.dormant) execute function write_revision(%L)', t, rtrim(t, 's'));
    execute format('create trigger t9_notify after insert or delete on %I for each row execute function notify_change(%L)',
                   t, rtrim(t, 's'));
    execute format('create trigger t9_notify_update after update on %I for each row when (not new.dormant) execute function notify_change(%L)',
                   t, rtrim(t, 's'));
    execute format('create constraint trigger t9_one_live after insert or update of dormant or delete on %I deferrable initially deferred for each row execute function entity_check_one_live()', t);
  end loop;
end $$;
create trigger t1_entity_kind before update of kind on entities
  for each row execute function entity_kind_guard();
create trigger t2_entity_kind after update of kind on entities
  for each row execute function entity_kind_change();
create constraint trigger t9_one_live after insert or update of kind on entities
  deferrable initially deferred for each row execute function entity_check_one_live();

-- ---------------------------------------------------------------- RLS: a dormant row is invisible
do $$
declare
  t text;
begin
  foreach t in array array['documents', 'tasks', 'events'] loop
    execute format('alter policy %I on %I using (not dormant and has_role(space_id, ''viewer''))', t || '_select', t);
    execute format('alter policy %I on %I using (not dormant and has_role(space_id, ''editor'')) with check (not dormant and has_role(space_id, ''editor''))',
                   t || '_update', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- partial indexes (same names)
drop index documents_home_idx, documents_inbox_idx, documents_title_trgm_idx, documents_search_idx,
  documents_plain_text_trgm_idx;
create index documents_home_idx   on documents (space_id, home, folder_id, position)
  where deleted_at is null and archived_at is null and not dormant;
create index documents_inbox_idx  on documents (space_id, home_changed_at desc, id)
  where home = 'inbox' and deleted_at is null and archived_at is null and not dormant;
create index documents_title_trgm_idx on documents using gin (title gin_trgm_ops) where not dormant;
create index documents_search_idx on documents (space_id, updated_at desc, id) where not dormant;
create index documents_plain_text_trgm_idx on documents using gin (plain_text gin_trgm_ops) where not dormant;

drop index tasks_home_idx, tasks_inbox_idx, tasks_due_idx, tasks_created_idx, tasks_title_idx,
  tasks_assignee_idx, tasks_title_trgm_idx, tasks_search_idx;
create index tasks_home_idx     on tasks (space_id, home, folder_id, position)
  where deleted_at is null and archived_at is null and not dormant;
create index tasks_inbox_idx    on tasks (space_id, home_changed_at desc, id)
  where home = 'inbox' and deleted_at is null and archived_at is null and not dormant;
create index tasks_due_idx      on tasks (space_id, due_date, id)
  where deleted_at is null and archived_at is null and not dormant;
create index tasks_created_idx  on tasks (space_id, created_at, id)
  where deleted_at is null and archived_at is null and not dormant;
create index tasks_title_idx    on tasks (space_id, title collate "C", id)
  where deleted_at is null and archived_at is null and not dormant;
create index tasks_assignee_idx on tasks (space_id, assignee_id)
  where deleted_at is null and archived_at is null and not dormant;
create index tasks_title_trgm_idx on tasks using gin (title gin_trgm_ops) where not dormant;
create index tasks_search_idx on tasks (space_id, updated_at desc, id) where not dormant;

drop index events_home_idx, events_inbox_idx, events_range_idx, events_exceptions_idx, events_title_trgm_idx,
  events_search_idx;
create index events_home_idx   on events (space_id, home, folder_id, position)
  where deleted_at is null and archived_at is null and not dormant;
create index events_inbox_idx  on events (space_id, home_changed_at desc, id)
  where home = 'inbox' and deleted_at is null and archived_at is null and not dormant;
create index events_range_idx  on events (space_id, start_at, recurrence_end_at)
  where deleted_at is null and archived_at is null and not dormant;
create index events_exceptions_idx on events (space_id)
  where rrule is not null and exceptions <> '{}'::jsonb and deleted_at is null and archived_at is null
    and not dormant;
create index events_title_trgm_idx on events using gin (title gin_trgm_ops) where not dormant;
create index events_search_idx on events (space_id, updated_at desc, id) where not dormant;
