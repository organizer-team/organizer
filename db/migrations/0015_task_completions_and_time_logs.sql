-- Task completions for all tasks (one-off and routines) and linking task_time_logs to completions.

-- 1. Support composite FK from task_time_logs (space_id, task_id, completion_id) -> task_completions
alter table task_completions
  add constraint task_completions_space_task_id_key unique (space_id, task_id, id);

-- 2. Optional completion_id on task_time_logs with composite FK and partial index
alter table task_time_logs
  add column completion_id uuid;

alter table task_time_logs
  add constraint task_time_logs_completion_fkey
  foreign key (space_id, task_id, completion_id)
  references task_completions (space_id, task_id, id)
  on delete set null (completion_id);

create index task_time_logs_completion_idx
  on task_time_logs (completion_id) where completion_id is not null;

grant insert (completion_id) on task_time_logs to organizer_app;
grant update (completion_id) on task_time_logs to organizer_app;

-- 3. Extend complete_task to handle both one-off tasks and routines, and auto-link unlinked time logs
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
  perform set_config('app.completing', 'on', true);
  if v_task.repeat_rule is null then
    update tasks set status = 'done', completed_at = now()
     where id = p_task and not dormant returning version into v_version;
  elsif coalesce(p_ended, false) then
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
          case when v_task.repeat_rule is null or coalesce(p_ended, false) then null else p_next_due end,
          jsonb_build_object('status', v_task.status, 'due_date', v_task.due_date,
                             'completed_at', v_task.completed_at, 'repeat_rule', v_task.repeat_rule,
                             'repeat_start', v_task.repeat_start, 'repeat_count', v_task.repeat_count),
          v_version)
  returning id into v_id;
  update task_time_logs
     set completion_id = v_id
   where space_id = v_space and task_id = p_task and completion_id is null;
  return v_id;
end $$;

-- 4. Automatically log a task_completions row and link unlinked time logs when a one-off task
-- is marked done via PATCH (outside complete_task).
create function task_log_one_off_completion() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_id uuid;
begin
  if coalesce(current_setting('app.completing', true), '') = 'on' then
    return null;
  end if;
  insert into task_completions (space_id, task_id, completed_by, due_date, next_due_date,
                                before_state, task_version)
  values (new.space_id, new.id, app_user_id(), old.due_date, null,
          jsonb_build_object('status', old.status, 'due_date', old.due_date,
                             'completed_at', old.completed_at, 'repeat_rule', old.repeat_rule,
                             'repeat_start', old.repeat_start, 'repeat_count', old.repeat_count),
          new.version)
  returning id into v_id;
  update task_time_logs
     set completion_id = v_id
   where space_id = new.space_id and task_id = new.id and completion_id is null;
  return null;
end $$;

revoke execute on function task_log_one_off_completion() from public;
grant execute on function task_log_one_off_completion() to organizer_app, organizer_auth;

create trigger t9_task_one_off_completion
  after update on tasks
  for each row
  when (new.repeat_rule is null and old.status <> 'done' and new.status = 'done' and not new.dormant)
  execute function task_log_one_off_completion();
