-- Behavioural tests for schema.sql. Run as superuser on an empty database:
--   psql -v ON_ERROR_STOP=1 -f schema.sql -f tests.sql
-- Every check prints "ok: ..." or aborts the script with an exception.

\set ON_ERROR_STOP on
set client_min_messages = notice;

create schema test;

create function test.check(p_ok boolean, p_msg text) returns void language plpgsql as $$
begin
  if p_ok is not true then raise exception 'FAILED: %', p_msg; end if;
  raise notice 'ok: %', p_msg;
end $$;

-- the statement must raise an error (and nothing of it must stay)
create function test.fails(p_sql text, p_msg text) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
    set constraints all immediate;   -- fire deferred constraint triggers inside the checked block
    set constraints all deferred;
  exception when others then
    raise notice 'ok: % (%)', p_msg, sqlerrm;
    return;
  end;
  raise exception 'FAILED (no error raised): %', p_msg;
end $$;

-- the statement must affect 0 rows (RLS hides the rows instead of raising an error)
create function test.zero_rows(p_sql text, p_msg text) returns void language plpgsql as $$
declare n int;
begin
  execute p_sql;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAILED (% rows affected): %', n, p_msg; end if;
  raise notice 'ok: % (0 rows)', p_msg;
end $$;

create function test.as_user(p_name text) returns void language plpgsql as $$
begin
  reset role;
  perform set_config('app.user_id', current_setting('t.' || p_name), false);
  set role organizer_app;
end $$;

create function test.as_admin() returns void language plpgsql as $$
begin
  reset role;
  perform set_config('app.user_id', '', false);
end $$;

create function test.id(p_name text) returns uuid language sql stable as $$
  select current_setting('t.' || p_name)::uuid $$;

grant usage on schema test to organizer_app;
grant execute on all functions in schema test to organizer_app;

-- ---------------------------------------------------------------- users and personal spaces

do $$
declare a uuid; b uuid; c uuid; g uuid;
begin
  insert into users (email, password_hash, display_name) values ('a@x.io', 'h', 'Alice') returning id into a;
  insert into users (email, password_hash, display_name) values ('b@x.io', 'h', 'Bob')   returning id into b;
  insert into users (email, password_hash, display_name) values ('c@x.io', 'h', 'Carol') returning id into c;
  insert into users (email, password_hash, display_name, is_guest, guest_expires_at)
    values ('g@guest.io', 'h', 'Guest', true, now() - interval '1 hour') returning id into g;
  perform set_config('t.a', a::text, false);
  perform set_config('t.b', b::text, false);
  perform set_config('t.c', c::text, false);
  perform set_config('t.g', g::text, false);

  perform test.check((select count(*) from areas where is_personal) = 4, 'each user gets a personal space');
  perform test.check((select count(*) from space_members where role = 'owner') = 4, 'creator is owner of the personal space');
  perform test.check((select count(*) from revisions where entity_type = 'area' and op = 'create') = 4,
                     'creating a space writes revision 1');
end $$;

-- ---------------------------------------------------------------- creating entities as a normal user

select test.as_user('a');

do $$
declare sp uuid; d uuid; t uuid; e uuid;
begin
  select id into sp from areas where is_personal;      -- RLS: only Alice's own space is visible
  perform test.check((select count(*) from areas) = 1, 'Alice sees only her own space');
  perform set_config('t.space_a', sp::text, false);

  insert into documents (space_id, area_id, title) values (sp, sp, 'Notes') returning id into d;
  insert into tasks (space_id, area_id, title) values (sp, sp, 'Write schema') returning id into t;
  insert into events (space_id, area_id, title, start_at, end_at)
    values (sp, sp, 'Review', now(), now() + interval '1 hour') returning id into e;
  perform set_config('t.doc', d::text, false);
  perform set_config('t.task', t::text, false);
  perform set_config('t.event', e::text, false);

  perform test.check((select version from tasks where id = t) = 1, 'new task has version 1');
  perform test.check((select created_by from tasks where id = t) = test.id('a'), 'created_by is taken from app.user_id');
  perform test.check((select count(*) from revisions where entity_id in (d, t, e) and op = 'create') = 3,
                     'create writes one revision for each of document, task, event');
end $$;

-- ---------------------------------------------------------------- versions on update

do $$
declare t uuid := test.id('task'); r revisions;
begin
  update tasks set title = 'Write the schema', priority = 2 where id = t;
  select * into r from revisions where entity_id = t and version = 2;
  perform test.check(r.op = 'update' and r.changed_fields = array['priority','title'],
                     'update bumps version and records changed_fields: ' || r.changed_fields::text);
  perform test.check((r.snapshot ->> 'title') = 'Write the schema', 'snapshot holds the full state after the change');

  update tasks set title = 'Write the schema' where id = t;
  perform test.check((select version from tasks where id = t) = 2, 'a no-op update does not create a version');

  update tasks set status = 'done', completed_at = now() where id = t;
  perform test.check((select version from tasks where id = t) = 3, 'status change creates version 3');

  perform test.check(changed_fields_since(t, 1) = array['completed_at','priority','status','title'],
                     'changed_fields_since(base 1) is the union of later changes');
  perform test.check(changed_fields_since(t, 2) = array['completed_at','status'],
                     'changed_fields_since(base 2) lists only later changes');
end $$;

-- ---------------------------------------------------------------- optimistic locking pattern

do $$
declare n int;
begin
  update tasks set title = 'Stale write' where id = test.id('task') and version = 1;
  get diagnostics n = row_count;
  perform test.check(n = 0, 'UPDATE ... WHERE version = <stale base> touches 0 rows (server answers 409)');
end $$;

-- ---------------------------------------------------------------- documents: content edits vs checkpoints

do $$
declare d uuid := test.id('doc'); r revisions;
begin
  update documents set content = '[{"type":"paragraph","text":"hello"}]', plain_text = 'hello', ydoc = '\x0102'::bytea
   where id = d;
  update documents set content = '[{"type":"paragraph","text":"hello world"}]', plain_text = 'hello world', ydoc = '\x010203'::bytea
   where id = d;
  perform test.check((select version from documents where id = d) = 1, 'content edits do not create versions');
  perform test.check((select has_unversioned_changes from documents where id = d), 'content edits mark the document dirty');
  perform test.check((select count(*) from revisions where entity_id = d) = 1, 'no revision rows for autosaves');
end $$;

do $$
declare d uuid := test.id('doc'); v int; r revisions;
begin
  v := create_document_checkpoint(d, array[test.id('a'), test.id('b')]);
  perform test.check(v = 2, 'checkpoint creates version 2');
  select * into r from revisions where entity_id = d and version = 2;
  perform test.check(r.source = 'checkpoint' and r.changed_fields = array['content'], 'checkpoint revision: source and changed_fields');
  perform test.check(r.author_ids = array[test.id('a'), test.id('b')], 'checkpoint records all co-authors');
  perform test.check(r.ydoc_snapshot = '\x010203'::bytea, 'checkpoint stores the Yjs state');
  perform test.check(not (r.snapshot ? 'ydoc') and not (r.snapshot ? 'search'), 'snapshot excludes ydoc and search');
  perform test.check(not (select has_unversioned_changes from documents where id = d), 'checkpoint clears the dirty flag');

  v := create_document_checkpoint(d, array[test.id('a')]);
  perform test.check(v = 2, 'checkpoint without changes does not create a version');

  update documents set title = 'Renamed notes' where id = d;
  perform test.check((select version from documents where id = d) = 3, 'metadata change on a document creates a version');
  perform test.check((select search @@ to_tsquery('russian', 'renamed') from documents where id = d), 'full-text search works');
end $$;

-- ---------------------------------------------------------------- soft delete and restore

do $$
declare t uuid := test.id('task'); n int;
begin
  update tasks set deleted_at = now() where id = t;
  perform test.check((select op from revisions where entity_id = t order by version desc limit 1) = 'delete',
                     'setting deleted_at writes op = delete');
  update tasks set deleted_at = null where id = t;
  perform test.check((select op from revisions where entity_id = t order by version desc limit 1) = 'restore',
                     'clearing deleted_at writes op = restore');
  n := restore_revision('task', t, 1);
  perform test.check(n = 6, 'restoring version 1 creates version 6');
  perform test.check((select title from tasks where id = t) = 'Write schema' and (select status from tasks where id = t) = 'todo',
                     'restored task has the state of version 1');
  perform test.check((select restored_from from revisions where entity_id = t and version = 6) = 1
                     and (select op from revisions where entity_id = t and version = 6) = 'restore',
                     'restore revision records restored_from');
  perform test.check((select count(*) from revisions where entity_id = t) = 6, 'history keeps every version');
end $$;

do $$
declare d uuid := test.id('doc'); n int;
begin
  n := restore_revision('document', d, 2);
  perform test.check((select plain_text from documents where id = d) = 'hello world'
                     and (select ydoc from documents where id = d) = '\x010203'::bytea,
                     'document restore brings back content and Yjs state');
end $$;

-- ---------------------------------------------------------------- isolation between users

select test.as_user('b');

do $$
begin
  perform test.check((select count(*) from tasks) = 0 and (select count(*) from documents) = 0
                     and (select count(*) from revisions where space_id = test.id('space_a')::uuid) = 0,
                     'Bob cannot read Alice''s data or history');
  perform test.fails(format('insert into tasks (space_id, area_id, title) values (%L, %L, %L)',
                            test.id('space_a'), test.id('space_a'), 'intruder'),
                     'Bob cannot insert into Alice''s space');
  perform test.fails('select password_hash from users', 'app role cannot read password_hash');
  perform test.check((select count(*) from users) = 1, 'Bob sees only himself in users');
end $$;

-- ---------------------------------------------------------------- invites and roles

select test.as_user('a');

do $$
declare t_viewer text; t_editor text;
begin
  t_viewer := create_invite(test.id('space_a'), 'viewer', 'b@x.io', interval '1 day');
  t_editor := create_invite(test.id('space_a'), 'editor', 'c@x.io', interval '1 day');
  perform set_config('t.tok_b', t_viewer, false);
  perform set_config('t.tok_c', t_editor, false);
  perform test.check((select count(*) from space_invites where token_hash = sha256(convert_to(t_viewer, 'UTF8'))) = 1,
                     'invite stores only the token hash');
  perform test.check((select count(*) from space_invites where token_hash = convert_to(t_viewer, 'UTF8')) = 0, 'token is not stored in plain text');
end $$;

select test.as_user('b');

do $$
begin
  perform test.fails(format('select accept_invite(%L)', current_setting('t.tok_c')), 'invite for another email is rejected');
  perform accept_invite(current_setting('t.tok_b'));
  perform test.check((select role from space_members where user_id = test.id('b') and space_id = test.id('space_a')) = 'viewer',
                     'Bob joined as viewer');
  perform test.check((select count(*) from tasks) = 1, 'viewer can read tasks');
  perform test.fails(format('insert into tasks (space_id, area_id, title) values (%L, %L, %L)',
                            test.id('space_a'), test.id('space_a'), 'viewer write'),
                     'viewer cannot insert');
end $$;

do $$
declare n int;
begin
  update tasks set title = 'hacked' where id = test.id('task');
  get diagnostics n = row_count;
  perform test.check(n = 0, 'viewer cannot update (0 rows)');
  perform test.fails('select accept_invite(' || quote_literal(current_setting('t.tok_b')) || ')', 'invite cannot be used twice');
  perform test.fails(format('select create_invite(%L, ''viewer'', null, interval ''1 day'')', test.id('space_a')),
                     'viewer cannot create invites');
end $$;

select test.as_user('c');

do $$
declare t2 uuid;
begin
  perform accept_invite(current_setting('t.tok_c'));
  insert into tasks (space_id, area_id, title) values (test.id('space_a'), test.id('space_a'), 'by Carol') returning id into t2;
  perform test.check((select created_by from tasks where id = t2) = test.id('c'), 'editor can create; author recorded');
  perform set_config('t.task_c', t2::text, false);
  perform test.zero_rows(format('delete from tasks where id = %L', t2), 'editor cannot hard-delete');
  perform test.fails(format('insert into space_members (space_id, user_id, role) values (%L, %L, ''viewer'')',
                            test.id('space_a'), test.id('a')), 'editor cannot manage members');
end $$;

-- ---------------------------------------------------------------- integrity constraints

select test.as_user('a');

do $$
declare other_space uuid; x uuid;
begin
  -- Alice creates a second, shared space through a plain INSERT ... RETURNING
  insert into areas (title) values ('Team') returning id into other_space;
  perform set_config('t.space_team', other_space::text, false);
  perform test.check((select space_id from areas where id = other_space) = other_space
                     and (select role from space_members where space_id = other_space and user_id = test.id('a')) = 'owner',
                     'a new top-level area becomes a space with its creator as owner');

  perform test.fails(format('insert into tasks (space_id, area_id, title) values (%L, %L, %L)',
                            test.id('space_a'), other_space, 'wrong area'),
                     'task cannot point to an area of another space');
  perform test.fails(format('update tasks set space_id = %L where id = %L', other_space, test.id('task')),
                     'space_id is immutable');
  perform test.fails(format('insert into tasks (space_id, area_id, title, assignee_id) values (%L, %L, %L, %L)',
                            test.id('space_a'), test.id('space_a'), 'bad assignee', test.id('g')),
                     'assignee must be a member of the space');

  insert into areas (parent_id, title) values (other_space, 'Backend') returning id into x;
  perform test.check((select space_id from areas where id = x) = other_space, 'nested area inherits space_id from the parent');
  perform set_config('t.area_backend', x::text, false);
  perform test.fails(format('update areas set parent_id = %L where id = %L', x, other_space),
                     'a space cannot become nested');
  perform test.fails(format('update areas set deleted_at = now() where id = %L', test.id('space_a')),
                     'personal space cannot be trashed');
  perform test.fails(format('delete from areas where id = %L', test.id('space_a')), 'personal space cannot be deleted');
end $$;

do $$
declare t1 uuid; t2 uuid; t3 uuid; sp uuid := test.id('space_team');
begin
  insert into tasks (space_id, area_id, title) values (sp, sp, 'parent') returning id into t1;
  insert into tasks (space_id, area_id, title, parent_task_id) values (sp, sp, 'child', t1) returning id into t2;
  insert into tasks (space_id, area_id, title, parent_task_id) values (sp, sp, 'grandchild', t2) returning id into t3;
  perform test.fails(format('update tasks set parent_task_id = %L where id = %L', t3, t1), 'task tree cannot contain a cycle');
  perform test.check((select count(*) from tasks where parent_task_id is not null) = 2, 'subtasks are ordinary tasks');
end $$;

do $$
begin
  perform test.fails(format('insert into events (space_id, area_id, title, start_at, end_at) values (%L, %L, ''bad'', now(), now() - interval ''1 hour'')',
                            test.id('space_a'), test.id('space_a')), 'event end cannot be before start');
  perform test.fails(format('insert into tasks (space_id, area_id, title, status) values (%L, %L, ''x'', ''done'')',
                            test.id('space_a'), test.id('space_a')), 'done task requires completed_at');
end $$;

-- assignee is nulled when the member leaves the space
do $$
declare t uuid;
begin
  insert into space_members (space_id, user_id, role) values (test.id('space_team'), test.id('c'), 'editor');
  insert into tasks (space_id, area_id, title, assignee_id)
    values (test.id('space_team'), test.id('space_team'), 'assigned', test.id('c')) returning id into t;
  delete from space_members where space_id = test.id('space_team') and user_id = test.id('c');
  perform test.check((select assignee_id from tasks where id = t) is null, 'assignee is cleared when the member is removed');
end $$;

-- the last owner cannot leave
do $$
begin
  perform test.fails(format('delete from space_members where space_id = %L and user_id = %L',
                            test.id('space_team'), test.id('a')),
                     'the last owner cannot be removed');
end $$;

-- guests cannot join someone else''s space
do $$
begin
  perform test.fails(format('insert into space_members (space_id, user_id, role) values (%L, %L, ''editor'')',
                            test.id('space_team'), test.id('g')), 'a guest cannot be added to another user''s space');
end $$;

-- ---------------------------------------------------------------- feed, maintenance

do $$
begin
  perform test.check((select count(*) from revisions where space_id = test.id('space_team')) >= 5,
                     'activity feed reads revisions by (space_id, created_at)');
end $$;

select test.as_admin();

-- guest cleanup removes the guest, their personal space and the journal
do $$
declare sp uuid;
begin
  select id into sp from areas where created_by = test.id('g') and is_personal;
  perform test.check(sp is not null, 'guest has a personal space before cleanup');
  perform delete_expired_guests();
  perform test.check(not exists (select 1 from users where id = test.id('g'))
                     and not exists (select 1 from areas where space_id = sp)
                     and not exists (select 1 from revisions where space_id = sp),
                     'expired guest is removed with their space and revisions');
end $$;

-- trash purge removes records and their versions, keeps everything else
do $$
declare t uuid;
begin
  select id into t from tasks where title = 'by Carol';
  update tasks set deleted_at = now() - interval '40 days' where id = t;
  perform purge_deleted(interval '30 days');
  perform test.check(not exists (select 1 from tasks where id = t) and not exists (select 1 from revisions where entity_id = t),
                     'purge removes old trashed records together with their versions');
  perform test.check(exists (select 1 from tasks where id = test.id('task')), 'purge keeps live records');
end $$;

-- account deletion cascades
do $$
begin
  delete from users where id = test.id('b');
  perform test.check(not exists (select 1 from space_members where user_id = test.id('b'))
                     and not exists (select 1 from areas where is_personal and created_by = test.id('b')),
                     'deleting a user removes memberships and their personal space');
end $$;

select 'ALL TESTS PASSED' as result;
