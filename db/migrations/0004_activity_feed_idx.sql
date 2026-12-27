-- 0004 (2026-12-27): the Activity feed (ADR-028). GET /api/activity reads each source by space, newest
-- first (`space_id = any(…)`, leakproof under RLS) with the cursor on (time, id): routine completions
-- and link_log had only per-task / per-end indexes. Revisions use revisions_feed_idx.
create index task_completions_feed_idx on task_completions (space_id, completed_at desc, id desc);
create index link_log_feed_idx on link_log (space_id, created_at desc, id desc);

-- The undo of a routine completion: revisions.undid_version is the task version the undone completion
-- produced, set only on the undo's own revision as it is inserted (write_revision reads undo_marks,
-- written by undo_task_completion; the restore_marks pattern of 0002). Revisions are never updated.
alter table revisions add column undid_version int;
create table undo_marks (
  txid          bigint not null,
  task_id       uuid not null,
  undid_version int not null,
  primary key (txid, task_id)
);

-- The completions filter (types=completion) reads only done task revisions (a one-off completion is
-- one of them) and undo revisions; without this the revision branch read every revision of the space
-- (RLS check each). revisions_undid_idx finds the undo of a version (the undone completion's revision).
create index revisions_done_task_idx on revisions (space_id, created_at desc, id desc)
  where entity_type = 'task' and ((snapshot ->> 'status') = 'done' or undid_version is not null);
create index revisions_undid_idx on revisions (entity_id, undid_version)
  where undid_version is not null;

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

create or replace function undo_task_completion(p_task uuid, p_completion uuid, p_base_version int) returns int
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_space uuid := task_require_editable(p_task);
  v_task tasks;
  v_c task_completions;
  v_b jsonb;
  v_version int;
begin
  select * into v_task from tasks where id = p_task for no key update;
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
   where id = p_task returning version into v_version;
  perform set_config('app.completing', '', true);
  delete from undo_marks where txid = txid_current() and task_id = p_task;
  delete from task_completions where id = p_completion;
  return v_version;
end $$;
