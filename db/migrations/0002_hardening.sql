-- 0002 hardening (2026-12-26): no TEMP for PUBLIC; restores are recorded only through restore_marks
-- (write_revision no longer trusts the GUCs app.revision_op / app.restored_from, review item 16).
-- db/schema.sql carries the same objects (the snapshot equality check compares both).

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

revoke execute on function mark_restore(entity_type, uuid, int), clear_restore_mark() from public;
grant execute on function mark_restore(entity_type, uuid, int), clear_restore_mark() to organizer_app;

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

  -- a restore only for a row marked by restore_revision or collab_create_checkpoint (restore_marks)
  if tg_op = 'UPDATE' then
    select m.version into v_restored from restore_marks m
     where m.txid = txid_current() and m.entity_type = v_type and m.entity_id = new.id;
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
                         changed_fields, author_ids, contributor_ids, created_by, source, restored_from)
  values (new.space_id, v_type, new.id, new.version, v_op,
          v_new - 'ydoc' - 'has_unversioned_changes' - 'unversioned_contributor_ids'
                - 'content' - 'plain_text' - 'content_updated_at',
          case when v_type = 'document' and v_cp then v_new -> 'content' end,
          v_changed, v_authors, v_contributors, v_created_by, v_source, v_restored);
  return null;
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
     where d.id = p_entity;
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
     where t.id = p_entity;
  else
    update events e set title = r.title, description = r.description, all_day = r.all_day,
           start_local = r.start_local, end_local = r.end_local, start_date = r.start_date,
           end_date = r.end_date, timezone = r.timezone, rrule = r.rrule,
           exceptions = r.exceptions, location = r.location,
           reminders = r.reminders, attendee_ids = r.attendee_ids,
           labels = r.labels, home = case when v_gone then 'inbox' else r.home end,
           folder_id = case when v_gone then null else r.folder_id end, position = r.position
      from jsonb_populate_record(null::events, v_rev.snapshot) r
     where e.id = p_entity;
  end if;
  get diagnostics n = row_count;

  perform clear_restore_mark();

  if n = 0 then
    raise exception 'object not found' using errcode = 'P0002';
  end if;

  execute format('select version from %I where id = $1',
                 case p_type when 'project' then 'projects' when 'area' then 'areas'
                             when 'folder' then 'folders' when 'document' then 'documents'
                             when 'task' then 'tasks' else 'events' end)
    into v_new using p_entity;
  return v_new;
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
  update documents set updated_at = updated_at, unversioned_contributor_ids = '{}' where id = p_doc;
  perform set_config('app.checkpoint', '', true);
  perform set_config('app.author_ids', '', true);
  perform set_config('app.revision_created_by', '', true);
  perform set_config('app.revision_source', '', true);
  delete from restore_marks where txid = txid_current();
  return (select version from documents where id = p_doc);
end $$;

-- ---------------------------------------------------------------- database privileges

-- No temporary tables for PUBLIC (2026-12-26): the API and collab roles never need them, and without
-- TEMP no login of theirs can create objects at all (a pg_temp function or table shadowing nothing is
-- then moot). Database level, so it runs on whatever database the schema is loaded into.
do $$
begin
  execute format('revoke temp on database %I from public', current_database());
end $$;
