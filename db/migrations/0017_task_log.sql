-- 0017: task_log journal (ADR-041, docs/architecture/task-log.md).
-- Replaces task_completions, task_time_logs, undo_marks, revisions.undid_version and tasks.repeat_count.

-- 1. Drop obsolete triggers, functions, tables, indexes and columns
drop trigger if exists t9_task_one_off_completion on tasks;
drop function if exists task_log_one_off_completion();
drop trigger if exists t0_task_time_logs_before_write on task_time_logs;
drop function if exists task_time_logs_before_write();
drop function if exists complete_task(uuid, int, date, boolean);
drop function if exists undo_task_completion(uuid, uuid, int);

drop table if exists task_time_logs;
drop table if exists task_completions;
drop table if exists undo_marks;

drop index if exists revisions_undid_idx;
drop index if exists revisions_done_task_idx;
alter table revisions drop column if exists undid_version;
create index revisions_done_task_idx on revisions (space_id, created_at desc, id desc)
  where entity_type = 'task' and (snapshot ->> 'status') = 'done';

alter table tasks drop column if exists repeat_count;

-- 2. Update write_revision (remove undo_marks / undid_version)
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

-- 3. Update task_routine_guard (remove repeat_count reset)
create or replace function task_routine_guard() returns trigger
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

-- 4. Create task_log table and indexes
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

-- 5. Triggers on task_log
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

create trigger t9_notify
  after insert or update or delete on task_log
  for each row execute function notify_task_log_change();

revoke execute on function task_log_before_write(), task_log_check_link(), notify_task_log_change() from public;
grant execute on function task_log_before_write(), task_log_check_link(), notify_task_log_change()
  to organizer_app, organizer_auth;

-- 6. RLS and grants on task_log
alter table task_log enable row level security;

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

grant select, delete on task_log to organizer_app;
grant insert (id, space_id, task_id, kind, user_id, occurred_at, source, started_at, ended_at,
              event_id, completion_id, note)
  on task_log to organizer_app;
grant update (started_at, ended_at, occurred_at, note, completion_id)
  on task_log to organizer_app;

-- 7. Security definer functions for task_log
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

revoke execute on function complete_task(uuid, int),
  close_task_period(uuid, int, date, boolean),
  undo_task_period_close(uuid, int),
  undo_task_completion(uuid),
  start_task_timer(uuid),
  stop_task_timer(uuid, timestamptz),
  log_event_time(uuid, uuid) from public;
grant execute on function complete_task(uuid, int),
  close_task_period(uuid, int, date, boolean),
  undo_task_period_close(uuid, int),
  undo_task_completion(uuid),
  start_task_timer(uuid),
  stop_task_timer(uuid, timestamptz),
  log_event_time(uuid, uuid) to organizer_app;

-- 8. Status change trigger on tasks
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

revoke execute on function task_log_status_change() from public;
grant execute on function task_log_status_change() to organizer_app, organizer_auth;

create trigger t9_task_log_status
  after update of status on tasks
  for each row
  when (old.status is distinct from new.status and not new.dormant)
  execute function task_log_status_change();

-- 9. Views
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

grant select on task_log_stats, task_completion_stats to organizer_app;
