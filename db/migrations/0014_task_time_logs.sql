-- Task time logs (Stage 8, #39 & #44): time entries logged against a task, optionally linked
-- 1-to-1 with a calendar event.
create table task_time_logs (
  id               uuid primary key default gen_random_uuid(),
  space_id         uuid not null references spaces (id) on delete cascade,
  task_id          uuid not null,
  started_at       timestamptz not null,
  ended_at         timestamptz not null,
  duration_seconds integer not null,
  event_id         uuid,
  note             text not null default '',
  created_by       uuid references users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_by       uuid references users (id) on delete set null,
  updated_at       timestamptz not null default now(),
  constraint task_time_logs_task_fkey
    foreign key (space_id, task_id) references tasks (space_id, id) on delete cascade,
  constraint task_time_logs_event_fkey
    foreign key (space_id, event_id) references events (space_id, id) on delete set null,
  constraint task_time_logs_interval_check check (ended_at > started_at),
  constraint task_time_logs_duration_check check (duration_seconds > 0),
  constraint task_time_logs_note_check check (char_length(note) <= 2000)
);

create index task_time_logs_task_idx
  on task_time_logs (space_id, task_id, started_at desc, id desc);
create unique index task_time_logs_event_unique_idx
  on task_time_logs (event_id) where event_id is not null;

create function task_time_logs_before_write() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_user text := current_setting('app.user_id', true);
begin
  if tg_op = 'INSERT' then
    if v_user is not null and v_user <> '' then
      new.created_by := v_user::uuid;
      new.updated_by := new.created_by;
    end if;
  elsif tg_op = 'UPDATE' then
    new.updated_at := now();
    if v_user is not null and v_user <> '' then
      new.updated_by := v_user::uuid;
    end if;
  end if;
  return new;
end $$;

create trigger t0_task_time_logs_before_write
  before insert or update on task_time_logs
  for each row execute function task_time_logs_before_write();

revoke execute on function task_time_logs_before_write() from public;
grant execute on function task_time_logs_before_write() to organizer_app, organizer_auth;

alter table task_time_logs enable row level security;

create policy task_time_logs_select on task_time_logs for select to organizer_app
  using (has_role(space_id, 'viewer'));
create policy task_time_logs_insert on task_time_logs for insert to organizer_app
  with check (has_role(space_id, 'editor'));
create policy task_time_logs_update on task_time_logs for update to organizer_app
  using (has_role(space_id, 'editor'))
  with check (has_role(space_id, 'editor'));
create policy task_time_logs_delete on task_time_logs for delete to organizer_app
  using (has_role(space_id, 'editor'));

grant select, delete on task_time_logs to organizer_app;
grant insert (id, space_id, task_id, started_at, ended_at, duration_seconds, event_id, note)
  on task_time_logs to organizer_app;
grant update (started_at, ended_at, duration_seconds, event_id, note)
  on task_time_logs to organizer_app;
