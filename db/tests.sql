-- Behavioural tests for schema.sql. Run as superuser on an empty database (run.sh does this):
--   psql -v ON_ERROR_STOP=1 -v rrule_vectors="$(cat ../packages/rules/src/rrule-vectors.json)" \
--     -f schema.sql -f tests.sql
-- rrule_vectors: the shared RRULE test vectors, also used by the @organizer/rules tests.
-- Every check prints "ok: ..." or aborts the script with an exception.

\set ON_ERROR_STOP on
set client_min_messages = notice;

create schema test;

-- The shared RRULE vectors (packages/rules/src/rrule-vectors.json, passed in by run.sh).
create table test.rrule_vectors as
  select v->>'rule' as rule, (v->>'valid')::boolean as valid
    from jsonb_array_elements((:'rrule_vectors')::jsonb -> 'vectors') v;

create function test.check(p_ok boolean, p_msg text) returns void language plpgsql as $$
begin
  if p_ok is not true then raise exception 'FAILED: %', p_msg; end if;
  raise notice 'ok: %', p_msg;
end $$;

-- the statement must raise an error with SQLSTATE p_state (and, if p_errm is given, a message
-- containing p_errm); nothing of it must stay
create function test.fails(p_sql text, p_msg text, p_state text, p_errm text default null)
returns void language plpgsql as $$
declare v_state text; v_errm text;
begin
  begin
    execute p_sql;
    set constraints all immediate;   -- fire deferred constraint triggers inside the checked block
    set constraints all deferred;
  exception when others then
    v_state := sqlstate;
    v_errm := sqlerrm;
  end;
  if v_state is null then
    raise exception 'FAILED (no error raised): %', p_msg;
  end if;
  if v_state = p_state and (p_errm is null or strpos(v_errm, p_errm) > 0) then
    raise notice 'ok: % (% %)', p_msg, v_state, v_errm;
    return;
  end if;
  raise exception 'FAILED (expected %, got %: %): %',
    p_state || case when p_errm is null then '' else format(' with "%s"', p_errm) end, v_state, v_errm, p_msg;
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

-- like test.fails, and the error must carry the constraint name p_constraint (RAISE ... CONSTRAINT)
create function test.fails_c(p_sql text, p_msg text, p_state text, p_constraint text)
returns void language plpgsql as $$
declare v_state text; v_con text; v_errm text;
begin
  begin
    execute p_sql;
    set constraints all immediate;
    set constraints all deferred;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_con = constraint_name, v_errm = message_text;
  end;
  if v_state is null then
    raise exception 'FAILED (no error raised): %', p_msg;
  end if;
  if v_state = p_state and v_con = p_constraint then
    raise notice 'ok: % (% %)', p_msg, v_state, v_con;
    return;
  end if;
  raise exception 'FAILED (expected % %, got % %: %): %', p_state, p_constraint, v_state, v_con, v_errm, p_msg;
end $$;

-- the DETAIL of the error the statement raises (null if it raises none)
create function test.error_detail(p_sql text) returns text language plpgsql as $$
declare v_detail text;
begin
  begin
    execute p_sql;
  exception when others then
    get stacked diagnostics v_detail = pg_exception_detail;
  end;
  return v_detail;
end $$;

-- id of the invite with this test token, read as the superuser (organizer_app cannot read space_invites)
create function test.invite_id(p_token text) returns uuid language sql security definer as $$
  select id from public.space_invites where token_hash = sha256(convert_to(p_token, 'UTF8')) $$;

-- number of invites of a space, read as the superuser
create function test.invite_count(p_space uuid) returns bigint language sql security definer as $$
  select count(*) from public.space_invites where space_id = p_space $$;

-- sha256 of a test token name: the 32-byte hash the API would pass
create function test.h(p_token text) returns bytea language sql immutable as $$
  select sha256(convert_to(p_token, 'UTF8')) $$;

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

-- Seeds a membership as the superuser (security definer): organizer_app has no INSERT on
-- space_members (members are added only by accept_invite and the space triggers, 2026-12-15).
create function test.add_member(p_space uuid, p_user uuid, p_role space_role) returns void
language sql security definer as $$
  insert into public.space_members (space_id, user_id, role) values (p_space, p_user, p_role) $$;

-- Deletes an account the way the API does (delete_account as organizer_app with app.user_id = that
-- user), from any role (restores the caller's role and app.user_id afterwards).
create function test.delete_account(p_user uuid) returns void language plpgsql as $$
declare v_role text := current_user; v_uid text := current_setting('app.user_id', true);
begin
  reset role;
  perform set_config('app.user_id', p_user::text, true);
  set local role organizer_app;
  perform public.delete_account();
  reset role;
  perform set_config('app.user_id', coalesce(v_uid, ''), true);
  execute format('set local role %I', v_role);
end $$;

-- Sets activity_at back to 2000-01-01 with triggers off (t2_activity never moves it backwards).
create function test.reset_activity(p_table text, p_ids uuid[]) returns void language plpgsql as $$
begin
  set local session_replication_role = replica;
  execute format('update %I set activity_at = ''2000-01-01'' where id = any ($1)', p_table) using p_ids;
  set local session_replication_role = origin;
end $$;

grant usage on schema test to organizer_app;
grant execute on all functions in schema test to organizer_app;

-- self-test: test.fails must reject an error with the wrong SQLSTATE or message
do $$
declare v_errm text;
begin
  begin
    perform test.fails('select 1/0', 'wrong code', '23505');
  exception when others then v_errm := sqlerrm;
  end;
  perform test.check(v_errm like 'FAILED%' and strpos(v_errm, '23505') > 0 and strpos(v_errm, '22012') > 0,
                     'test.fails rejects an error with another SQLSTATE');
  v_errm := null;
  begin
    perform test.fails('select 1/0', 'wrong fragment', '22012', 'no such text');
  exception when others then v_errm := sqlerrm;
  end;
  perform test.check(v_errm like 'FAILED%' and strpos(v_errm, 'no such text') > 0,
                     'test.fails rejects the right SQLSTATE with another message');
end $$;

-- ---------------------------------------------------------------- users and personal spaces

do $$
declare a uuid; b uuid; c uuid; d uuid;
begin
  insert into users (keycloak_sub, email, idp_name) values ('sub-a', 'a@x.io', 'Alice') returning id into a;
  -- Bob stays unverified until the invite section checks that accept_invite refuses him
  update users set email_verified = true where id = a;
  insert into users (keycloak_sub, email, idp_name) values ('sub-b', 'b@x.io', 'Bob')   returning id into b;
  insert into users (keycloak_sub, email, idp_name) values ('sub-c', 'c@x.io', 'Carol') returning id into c;
  update users set email_verified = true where id = c;
  insert into users (keycloak_sub, email, idp_name) values ('sub-d', 'd@x.io', 'Dave')  returning id into d;
  perform set_config('t.a', a::text, false);
  perform set_config('t.b', b::text, false);
  perform set_config('t.c', c::text, false);
  perform set_config('t.d', d::text, false);

  perform test.fails('insert into users (email, idp_name) values (''e@x.io'', ''Eve'')',
                     'keycloak_sub is required for a live user', '23514', 'users_live_identity');
  perform test.fails('insert into users (keycloak_sub, email, idp_name) values (''sub-a'', ''e@x.io'', ''Eve'')',
                     'keycloak_sub is unique', '23505', 'users_keycloak_sub_key');

  perform test.check((select count(*) from spaces where is_personal) = 4, 'each user gets a personal space');
  perform test.check((select count(*) from space_members where role = 'owner') = 4, 'creator is owner of the personal space');
  perform test.check((select bool_and(a.is_personal and m.user_id = a.created_by and m.role = 'owner')
                        from space_members m join spaces a on a.id = m.space_id) and (select count(*) from space_members) = 4,
                     'the sign-up trigger creates is_personal spaces whose only member is the creator as owner');
  perform test.check(not (select email_verified from users where id = b), 'email_verified defaults to false');
  perform test.check((select count(*) from revisions where entity_type = 'space' and op = 'create') = 4,
                     'creating a space writes revision 1');
  perform test.check((select bool_and(r.space_id = r.entity_id and (r.snapshot ->> 'space_id')::uuid = r.entity_id)
                        from revisions r where r.entity_type = 'space') and (select bool_and(space_id = id) from spaces),
                     'spaces.space_id = id; a space revision carries it as space_id and in the snapshot');
  -- email is not unique: two Keycloak accounts may share one (removed again so later counts hold)
  insert into users (keycloak_sub, email, idp_name) values ('sub-e', 'a@x.io', 'Alice 2');
  perform test.check((select count(*) from users where email = 'a@x.io') = 2,
                     'two users with different keycloak_sub may share an email');
  delete from spaces where is_personal and created_by = (select id from users where keycloak_sub = 'sub-e');
  delete from users where keycloak_sub = 'sub-e';
end $$;

-- ---------------------------------------------------------------- creating entities as a normal user

select test.as_user('a');

do $$
declare sp uuid; d uuid; t uuid; e uuid;
begin
  select id into sp from spaces where is_personal;      -- RLS: only Alice's own space is visible
  perform test.check((select count(*) from spaces) = 1, 'Alice sees only her own space');
  perform set_config('t.space_a', sp::text, false);

  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Notes') returning id)
  insert into documents (id, space_id) select _e.id, sp from _e returning id into d;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Write schema') returning id)
  insert into tasks (id, space_id) select _e.id, sp from _e returning id into t;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'event', 'Review') returning id)
  insert into events (id, space_id, start_at, end_at, start_local, end_local) select _e.id, sp, now(), now() + interval '1 hour', localtimestamp, localtimestamp from _e returning id into e;
  perform set_config('t.doc', d::text, false);
  perform set_config('t.task', t::text, false);
  perform set_config('t.event', e::text, false);

  perform test.check((select version from tasks where id = t) = 1, 'new task has version 1');
  perform test.check((select bool_and(home = 'inbox' and folder_id is null and home_changed_at = now())
                        from (select home, folder_id, home_changed_at from documents where id = d
                              union all select home, folder_id, home_changed_at from tasks where id = t
                              union all select home, folder_id, home_changed_at from events where id = e) x),
                     'a new item is in the Inbox (home inbox, no folder), home_changed_at set on insert');
  perform test.check((select created_by from tasks where id = t) = test.id('a'), 'created_by is taken from app.user_id');
  perform test.check((select count(*) from revisions where entity_id in (d, t, e) and op = 'create') = 3,
                     'create writes one revision for each of document, task, event');
end $$;

-- ---------------------------------------------------------------- versions on update

do $$
declare t uuid := test.id('task'); r revisions;
begin
  update entities set title = 'Write the schema' where id = t;
  update tasks set priority = 2 where id = t;
  select * into r from revisions where entity_id = t and version = 2;
  perform test.check(r.op = 'update' and r.changed_fields = array['priority','title'],
                     'update bumps version and records changed_fields: ' || r.changed_fields::text);
  perform test.check((r.snapshot ->> 'title') = 'Write the schema', 'snapshot holds the full state after the change');

  update entities set title = 'Write the schema' where id = t;
  set constraints t9_entity_revision immediate;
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
  update entities set title = 'Stale write' where id = test.id('task') and version = 1;
  set constraints t9_entity_revision immediate;
  get diagnostics n = row_count;
  perform test.check(n = 0, 'UPDATE ... WHERE version = <stale base> touches 0 rows (server answers 409)');
end $$;

-- ---------------------------------------------------------------- documents: content edits vs checkpoints

do $$
declare d uuid := test.id('doc'); r revisions;
begin
  -- content is written only by the co-editing server (collab_store_document) and the table owner
  perform test.fails(format('update documents set content = ''[]'' where id = %L', d),
                     'organizer_app cannot update documents.content', '42501');
  perform test.fails(format('update documents set ydoc = ''\x01''::bytea where id = %L', d),
                     'organizer_app cannot update documents.ydoc', '42501');
  perform test.fails(format('update documents set has_unversioned_changes = true where id = %L', d),
                     'organizer_app cannot update documents.has_unversioned_changes', '42501');
  perform test.as_admin();
  perform collab_store_document(d, '\x0102'::bytea, '[{"type":"paragraph","text":"hello"}]', 'hello');
  perform collab_store_document(d, '\x010203'::bytea, '[{"type":"paragraph","text":"hello world"}]', 'hello world');
  perform test.as_user('a');
  -- the checkpoint marker cannot be forged by organizer_app
  perform set_config('app.checkpoint', 'on', false);
  perform set_config('app.author_ids', test.id('b')::text, false);
  update entities set title = title where id = d;
  set constraints t9_entity_revision immediate;
  perform test.check((select version from documents where id = d) = 1
                     and (select has_unversioned_changes from documents where id = d),
                     'organizer_app with app.checkpoint = on: an update creates no version and keeps the flag');
  perform set_config('app.checkpoint', '', false);
  perform set_config('app.author_ids', '', false);
  perform test.check((select version from documents where id = d) = 1, 'content edits do not create versions');
  perform test.check((select has_unversioned_changes from documents where id = d), 'content edits mark the document dirty');
  perform test.check((select count(*) from revisions where entity_id = d) = 1, 'no revision rows for autosaves');
end $$;

do $$
declare d uuid := test.id('doc'); v int; r revisions;
begin
  perform test.check((select count(*) from revisions where entity_id = d and content is not null) = 0,
                     'the create revision of a document stores no content (NULL)');
  perform test.as_admin();   -- collab_create_checkpoint is not executable by organizer_app
  v := collab_create_checkpoint(d, null, array[test.id('a'), test.id('a')]);
  perform test.check(v = 2, 'checkpoint creates version 2');
  select * into r from revisions where entity_id = d and version = 2;
  perform test.check(r.source = 'checkpoint' and r.changed_fields = array['content'], 'checkpoint revision: source and changed_fields');
  perform test.check(r.contributor_ids = array[test.id('a')] and r.author_ids = r.contributor_ids,
                     'checkpoint records all contributors (deduplicated)');
  perform test.check(r.created_by is null, 'an automatic checkpoint has created_by NULL');
  perform test.check(r.content = '[{"type":"paragraph","text":"hello world"}]'::jsonb, 'checkpoint stores the content');
  perform test.check(not (r.snapshot ? 'ydoc') and not (r.snapshot ? 'content')
                     and not (r.snapshot ? 'plain_text'),
                     'snapshot excludes ydoc, content and plain_text');
  perform test.check(not (select has_unversioned_changes from documents where id = d), 'checkpoint clears the dirty flag');

  v := collab_create_checkpoint(d, test.id('a'), array[test.id('a')]);
  perform test.check(v = 2 and (select count(*) from revisions where entity_id = d) = 2,
                     'collab_create_checkpoint creates nothing when has_unversioned_changes is false');
  perform test.as_user('a');

  update entities set title = 'Renamed notes' where id = d;
  set constraints t9_entity_revision immediate;
  perform test.check((select version from documents where id = d) = 3, 'metadata change on a document creates a version');
  select * into r from revisions where entity_id = d and version = 3;
  perform test.check(r.content is null and r.created_by = test.id('a') and r.contributor_ids = array[test.id('a')],
                     'a metadata revision stores content NULL, created_by and contributor_ids = {created_by}');
  perform test.check((select title ilike '%nam%' from entities where id = d), 'title substring search (ILIKE) works');
end $$;

-- ---------------------------------------------------------------- soft delete and restore

do $$
declare t uuid := test.id('task'); n int; h text;
begin
  update tasks set deleted_at = now() where id = t;
  perform test.check((select op from revisions where entity_id = t order by version desc limit 1) = 'delete',
                     'setting deleted_at writes op = delete');
  update tasks set deleted_at = null where id = t;
  perform test.check((select op from revisions where entity_id = t order by version desc limit 1) = 'restore',
                     'clearing deleted_at writes op = restore');
  h := (select md5(string_agg(r::text, ',' order by version)) from revisions r where entity_id = t);
  n := restore_revision('task', t, 1);
  perform test.check(n = 6, 'restoring version 1 creates version 6');
  perform test.check((select title from entities where id = t) = 'Write schema' and (select status from tasks where id = t) = 'todo'
                     and (select completed_at is null from tasks where id = t),
                     'restored task has the state of version 1');
  perform test.check((select restored_from from revisions where entity_id = t and version = 6) = 1
                     and (select op from revisions where entity_id = t and version = 6) = 'restore'
                     and (select source from revisions where entity_id = t and version = 6) = 'user',
                     'restore revision records op = restore and restored_from');
  perform test.check((select count(*) from revisions where entity_id = t) = 6, 'history keeps every version');
  perform test.check((select md5(string_agg(r::text, ',' order by version)) from revisions r
                       where entity_id = t and version <= 5) = h,
                     'restore leaves the older revisions unchanged');
  -- version 4 is the trashed state: restoring it brings back its fields, not the trash
  n := restore_revision('task', t, 4);
  perform test.check(n = 7 and (select x.deleted_at is null and e.title = 'Write the schema' and x.status = 'done'
                                  from tasks x join entities e on e.id = x.id where x.id = t),
                     'restore never changes deleted_at (trash is separate)');
  perform test.check(not exists (select 1 from revisions where entity_id = t and version = 7 and 'deleted_at' = any (changed_fields)),
                     'a restore revision does not list deleted_at');
  n := restore_revision('task', t, 7);
  perform test.check(n = 7 and (select count(*) from revisions where entity_id = t) = 7,
                     'restoring a version equal to the current state creates no version');
  perform test.fails(format('select restore_revision(''task'', %L, 99)', t), 'restoring an unknown version fails', 'P0002');
  perform test.fails(format('select restore_revision(''space'', %L, 1)', test.id('space_a')),
                     'a space cannot be restored through restore_revision', 'P0002');
end $$;

do $$
declare d uuid := test.id('doc'); n int; v int := (select version from documents where id = test.id('doc'));
begin
  update documents set labels = '{x}', is_pinned = true where id = d;
  n := restore_revision('document', d, 2);
  perform test.check(n = v + 2 and (select title from entities where id = d) = 'Notes',
                     'document restore brings back the title of the version');
  perform test.check((select plain_text from documents where id = d) = 'hello world'
                     and (select ydoc from documents where id = d) = '\x010203'::bytea
                     and (select content from documents where id = d) = '[{"type":"paragraph","text":"hello world"}]'::jsonb,
                     'document restore leaves content, plain_text and ydoc untouched');
  perform test.check((select labels = '{x}' and is_pinned from documents where id = d),
                     'document restore touches only title, home, folder and position');
  perform test.check((select changed_fields from revisions where entity_id = d and version = n) = array['title'],
                     'document restore is not a checkpoint: changed_fields has no content');
end $$;

-- ---------------------------------------------------------------- isolation between users

select test.as_user('b');

do $$
begin
  perform test.check((select count(*) from tasks) = 0 and (select count(*) from documents) = 0
                     and (select count(*) from revisions where space_id = test.id('space_a')::uuid) = 0,
                     'Bob cannot read Alice''s data or history');
  perform test.fails(format('insert into entities (space_id, kind, title) values (%L, ''task'', %L)',
                            test.id('space_a'), 'intruder'),
                     'Bob cannot insert into Alice''s space', '42501', 'row-level security policy');
  perform test.fails('select keycloak_sub from users', 'app role cannot read keycloak_sub', '42501', 'permission denied');
  perform test.check((select count(*) from users) = 1, 'Bob sees only himself in users');
end $$;

-- ---------------------------------------------------------------- personal space is single-user

select test.as_user('a');

do $$
declare sp uuid := test.id('space_a');
begin
  perform test.fails('insert into spaces (title, is_personal, created_by) values (''Fake'', true, app_user_id())',
                     'a client cannot create a personal space', '42501', 'row-level security policy');
  perform test.fails(format('update spaces set is_personal = false where id = %L', sp),
                     'is_personal cannot be changed', '23514', 'is_personal is immutable');
  perform test.fails(format('insert into space_members (space_id, user_id, role) values (%L, %L, ''viewer'')', sp, test.id('b')),
                     'the owner cannot add a member to a personal space (no INSERT grant)', '42501', 'permission denied for table space_members');
  perform test.fails(format('insert into space_members (space_id, user_id, role) values (%L, %L, ''owner'')', sp, test.id('b')),
                     'the owner cannot add a second owner to a personal space (no INSERT grant)', '42501', 'permission denied for table space_members');
  perform test.fails_c(format('select create_invite(%L, ''viewer'', ''b@x.io'', test.h(''p1''))', sp),
                     'create_invite on a personal space is rejected', '23514', 'personal_space');
  perform test.fails(format('insert into space_invites (space_id, email, role, token_hash, expires_at) values (%L, ''b@x.io'', ''viewer'', test.h(''p2''), now() + interval ''1 day'')', sp),
                     'a direct invite insert on a personal space is rejected (no privilege on space_invites)', '42501', 'permission denied for table space_invites');
  perform test.fails_c(format('delete from space_members where space_id = %L and user_id = %L', sp, test.id('a')),
                     'personal-space member errors carry constraint personal_space', '23514', 'personal_space');
  perform test.fails(format('delete from spaces where id = %L', sp),
                     'the app role cannot hard-delete a space (no DELETE grant)', '42501', 'permission denied');
  perform test.fails_c(format('update spaces set deleted_at = now() where id = %L', sp),
                     'trashing a personal space carries constraint personal_space', '23514', 'personal_space');
  perform test.fails(format('delete from space_members where space_id = %L and user_id = %L', sp, test.id('a')),
                     'the creator cannot leave the personal space', '23514', 'personal space owner cannot be removed');
  perform test.fails(format('update space_members set role = ''editor'' where space_id = %L and user_id = %L', sp, test.id('a')),
                     'the creator''s role in the personal space cannot be changed', '23514', 'personal space membership cannot be changed');
  -- the old session switch app.allow_personal_delete grants nothing
  perform set_config('app.allow_personal_delete', 'on', true);
  perform test.fails(format('delete from spaces where id = %L', sp),
                     'the app role cannot delete a personal space, even with app.allow_personal_delete on', '42501', 'permission denied');
  perform test.fails(format('delete from space_members where space_id = %L and user_id = %L', sp, test.id('a')),
                     'the creator row cannot be deleted, even with app.allow_personal_delete on', '23514', 'personal space owner cannot be removed');
  perform set_config('app.allow_personal_delete', '', true);
end $$;

select test.as_admin();

do $$
begin
  perform test.fails(format('insert into space_members (space_id, user_id, role) values (%L, %L, ''editor'')', test.id('space_a'), test.id('b')),
                     'a personal space cannot get other members even past RLS', '23514', 'personal space cannot have other members');
  perform test.check((select count(*) from space_members where space_id = test.id('space_a')) = 1,
                     'the personal space keeps only its owner row');
end $$;

-- ---------------------------------------------------------------- temp tables cannot shadow schema objects
-- Every function that reads tables has search_path pg_catalog, public, pg_temp (pg_temp last), so a
-- temp table of the caller named like a catalog or schema table is never used by it.
-- TEMP on the database is revoked from PUBLIC (0002_hardening), so the API roles cannot create temp
-- tables at all; the blocks below grant it to them for themselves only (defence in depth), then revoke it.

do $$
begin
  perform test.check(not has_database_privilege('organizer_app', current_database(), 'temp')
                     and not has_database_privilege('organizer_auth', current_database(), 'temp')
                     and not has_database_privilege('organizer_collab', current_database(), 'temp'),
                     'no TEMP on the database for organizer_app, organizer_auth, organizer_collab');
  perform test.as_user('a');
  perform test.fails('create temp table t_forbidden (x int)',
                     'organizer_app cannot create a temp table', '42501');
  perform test.as_admin();
end $$;

do $$ begin execute format('grant temp on database %I to organizer_app, organizer_auth', current_database()); end $$;

select set_config('t.space_b', (select id::text from spaces where is_personal and created_by = test.id('b')), false);
select test.check((select bool_and(p.proowner = (select c.relowner from pg_catalog.pg_class c
                                                  where c.oid = 'public.spaces'::regclass))
                     from pg_catalog.pg_proc p
                    where p.oid in ('public.delete_account()'::regprocedure, 'public.purge_trash(interval)'::regprocedure)),
                  'delete_account and purge_trash are owned by the owner of spaces (space_protect_personal relies on it)');

-- The personal-space delete guard, for a role that may delete spaces but is not the table owner:
-- organizer_auth gets a DELETE grant and policy for this block only.
grant delete on spaces to organizer_auth;
create policy test_auth_delete on spaces for all to organizer_auth using (true);
grant usage on schema test to organizer_auth;
grant execute on all functions in schema test to organizer_auth;
set role organizer_auth;
do $$
declare sp uuid := test.id('space_a');
begin
  perform test.fails_c(format('delete from spaces where id = %L', sp),
                       'a non-owner role cannot delete a personal space (constraint personal_space)', '23514', 'personal_space');
  create temp table pg_class (oid oid, relowner oid);
  insert into pg_temp.pg_class values ('public.spaces'::regclass, (select oid from pg_catalog.pg_roles where rolname = current_user));
  perform test.fails(format('delete from public.spaces where id = %L', sp),
                     'a temp pg_class with a forged owner does not allow deleting a personal space', '23514', 'personal space cannot be deleted');
  drop table pg_temp.pg_class;
end $$;
reset role;
drop policy test_auth_delete on spaces;
revoke delete on spaces from organizer_auth;

select test.as_user('a');

do $$
declare sp uuid := test.id('space_a');
begin
  create temp table space_members (space_id uuid, user_id uuid, role space_role);
  insert into pg_temp.space_members values (test.id('space_b'), test.id('a'), 'owner');
  create temp table spaces (id uuid, is_personal boolean, created_by uuid);
  insert into pg_temp.spaces values (sp, false, test.id('a'));

  perform test.check((select count(*) from public.spaces where id = test.id('space_b')) = 0,
                     'a temp space_members with a forged membership does not reveal a foreign space');
  -- (organizer_app cannot insert members at all, so the trigger is checked on a role change)
  perform test.fails(format('update public.space_members set role = ''editor'' where space_id = %L and user_id = %L', sp, test.id('a')),
                     'a temp spaces row marking the space as not personal does not allow changing its membership', '23514', 'personal space membership cannot be changed');
  drop table pg_temp.space_members, pg_temp.spaces;
end $$;

select test.as_admin();
do $$ begin execute format('revoke temp on database %I from organizer_app, organizer_auth', current_database()); end $$;

-- ---------------------------------------------------------------- invites and roles

select test.as_user('a');

do $$
declare team uuid := gen_random_uuid(); t uuid; r record;
begin
  -- Alice creates a second, shared space: her own id, no RETURNING, then a select (spaces_select)
  insert into spaces (id, title) values (team, 'Team');
  perform set_config('t.space_team', team::text, false);
  perform test.check((select space_id from spaces where id = team) = team
                     and (select role from space_members where space_id = team and user_id = test.id('a')) = 'owner',
                     'a new space gets space_id = id and its creator as owner');
  perform test.fails(format('update spaces set space_id = %L where id = %L', test.id('space_a'), team),
                     'spaces.space_id is generated and cannot be written', '428C9');
  with _e as (insert into entities (space_id, kind, title) values (team, 'task', 'Team task') returning id)
  insert into tasks (id, space_id) select _e.id, team from _e returning id into t;
  perform set_config('t.task_team', t::text, false);

  select * into r from create_invite(team, 'viewer', 'b@x.io', test.h('tok_b'));
  perform create_invite(team, 'editor', 'c@x.io', test.h('tok_c'));
  perform test.check(test.invite_id('tok_b') = r.id,
                     'create_invite stores exactly the given 32-byte hash');
  perform test.check(not exists (select 1 from information_schema.columns
                                  where table_name = 'space_invites' and column_name ~ 'token' and column_name <> 'token_hash'),
                     'space_invites has no token column, only token_hash');
  perform test.check(r.expires_at between now() + interval '7 days' - interval '1 minute' and now() + interval '7 days',
                     'invite expires after 7 days');
  perform test.fails(format('select create_invite(%L, ''viewer'', ''x@x.io'', %L::bytea)', team, '\x' || repeat('ab', 31)),
                     'a 31-byte hash is rejected', '22023', 'token hash must be 32 bytes');
  perform test.fails(format('select create_invite(%L, ''owner'', ''x@x.io'', test.h(''own''))', team),
                     'an invite cannot grant owner', '23514', 'space_invites_role_check');
  perform test.fails(format('select create_invite(%L, ''viewer'', null, test.h(''nul''))', team),
                     'an invite needs an email (only an accepted one may lose it)', '23514', 'space_invites_email_present');
end $$;

select test.as_user('b');

do $$
begin
  perform test.fails_c('select accept_invite(test.h(''tok_b''))',
                     'an unverified email cannot accept an invite', '42501', 'email_not_verified');
end $$;

select test.as_admin();
update users set email_verified = true where id = test.id('b');
select test.as_user('b');

do $$
begin
  perform test.fails_c('select accept_invite(test.h(''tok_c''))', 'accept: invite for another email', '42501', 'invite_email_mismatch');
  perform test.fails_c('select inspect_invite(test.h(''tok_c''))', 'inspect: invite for another email', '42501', 'invite_email_mismatch');
  perform test.check(test.error_detail('select inspect_invite(test.h(''tok_c''))') = 'c***@x.io',
                     'invite_email_mismatch carries only the masked invite email');
  perform test.fails_c('select accept_invite(test.h(''nope''))', 'accept: an unknown token is invite_not_found', 'P0002', 'invite_not_found');
  perform test.fails_c('select inspect_invite(test.h(''nope''))', 'inspect: an unknown token is invite_not_found', 'P0002', 'invite_not_found');
  perform test.fails_c('select inspect_invite(''\x00''::bytea)', 'inspect: a malformed hash is invite_not_found', 'P0002', 'invite_not_found');
  perform test.fails_c('select inspect_invite(null)', 'inspect: a null hash is invite_not_found', 'P0002', 'invite_not_found');
  perform test.check((select (space_id, space_name, inviter_name, role) = (test.id('space_team'), 'Team', 'Alice', 'viewer'::space_role)
                             and expires_at > now()
                        from inspect_invite(test.h('tok_b'))),
                     'inspect_invite returns space, space name, inviter name, role and expiry');
  perform test.check((select count(*) from space_members where space_id = test.id('space_team') and user_id = test.id('b')) = 0,
                     'inspect_invite adds no member');
  perform accept_invite(test.h('tok_b'));
  perform test.check((select role from space_members where user_id = test.id('b') and space_id = test.id('space_team')) = 'viewer',
                     'a verified Bob joined as viewer');
  perform test.fails_c('select inspect_invite(test.h(''tok_b''))', 'inspect: a used invite', '22023', 'invite_used');
  perform test.check((select count(*) from tasks) = 1, 'viewer can read tasks');
  perform test.fails(format('insert into entities (space_id, kind, title) values (%L, ''task'', %L)',
                            test.id('space_team'), 'viewer write'),
                     'viewer cannot insert', '42501', 'row-level security policy');
end $$;

do $$
declare n int;
begin
  update entities set title = 'hacked' where id = test.id('task_team');
  set constraints t9_entity_revision immediate;
  get diagnostics n = row_count;
  perform test.check(n = 0, 'viewer cannot update (0 rows)');
  perform test.fails_c('select accept_invite(test.h(''tok_b''))', 'invite cannot be used twice', '22023', 'invite_used');
  perform test.fails(format('select create_invite(%L, ''viewer'', ''z@x.io'', test.h(''v1''))', test.id('space_team')),
                     'viewer cannot create invites', '42501', 'only owner can invite');
end $$;

select test.as_user('c');

do $$
declare t2 uuid;
begin
  perform accept_invite(test.h('tok_c'));
  with _e as (insert into entities (space_id, kind, title) values (test.id('space_team'), 'task', 'by Carol') returning id)
  insert into tasks (id, space_id) select _e.id, test.id('space_team') from _e returning id into t2;
  perform test.check((select created_by from tasks where id = t2) = test.id('c'), 'editor can create; author recorded');
  perform set_config('t.task_c', t2::text, false);
  perform test.fails(format('delete from tasks where id = %L', t2), 'editor cannot hard-delete (no DELETE grant)',
                     '42501', 'permission denied');
  perform test.fails(format('insert into space_members (space_id, user_id, role) values (%L, %L, ''viewer'')',
                            test.id('space_team'), test.id('d')), 'editor cannot add members (no INSERT grant)', '42501', 'permission denied for table space_members');
end $$;

-- ---------------------------------------------------------------- integrity constraints

select test.as_user('a');

do $$
declare other_space uuid := test.id('space_team'); x uuid;
begin

  insert into folders (space_id, title) values (other_space, 'Team folder') returning id into x;
  perform test.fails(format('insert into documents (space_id, home, folder_id) values (%L, ''resources'', %L)',
                            test.id('space_a'), x),
                     'document cannot point to a folder of another space', '23503', 'documents_space_id_folder_id_fkey');
  perform test.fails(format('insert into documents (space_id, home, folder_id) values (%L, ''inbox'', %L)',
                            other_space, x),
                     'an Inbox item cannot have a folder', '23514', 'documents_home_check');
  -- homes per kind (0008): tasks inbox | tasks, events inbox | calendar, documents inbox | resources;
  -- tasks and events never have a folder
  perform test.fails(format('with _e as (insert into entities (space_id, kind, title) values (%L, ''task'', ''task in Resources'') returning id) insert into tasks (id, space_id, home) select _e.id, %L, ''resources'' from _e', other_space, other_space),
                     'a task cannot live in Resources', '23514', 'tasks_home_check');
  perform test.fails(format('with _e as (insert into entities (space_id, kind, title) values (%L, ''task'', ''task in folder'') returning id) insert into tasks (id, space_id, home, folder_id) select _e.id, %L, ''tasks'', %L from _e', other_space, other_space, x),
                     'a task cannot live in a folder', '23514', 'tasks_home_check');
  perform test.fails(format('with _e as (insert into entities (space_id, kind, title) values (%L, ''task'', ''task in Calendar'') returning id) insert into tasks (id, space_id, home) select _e.id, %L, ''calendar'' from _e', other_space, other_space),
                     'a task cannot live in the Calendar', '23514', 'tasks_home_check');
  perform test.fails(format('with _e as (insert into entities (space_id, kind, title) values (%L, ''event'', ''e'') returning id) insert into events (id, space_id, home, start_at, end_at, start_local, end_local) select _e.id, %L, ''resources'', now(), now(), localtimestamp, localtimestamp from _e', other_space, other_space),
                     'an event cannot live in Resources', '23514', 'events_home_check');
  perform test.fails(format('with _e as (insert into entities (space_id, kind, title) values (%L, ''event'', ''e'') returning id) insert into events (id, space_id, home, start_at, end_at, start_local, end_local) select _e.id, %L, ''tasks'', now(), now(), localtimestamp, localtimestamp from _e', other_space, other_space),
                     'an event cannot live in Tasks', '23514', 'events_home_check');
  perform test.fails(format('insert into documents (space_id, home) values (%L, ''tasks'')', other_space),
                     'a document cannot live in Tasks', '23514', 'documents_home_check');
  perform test.fails(format('update tasks set space_id = %L where id = %L', other_space, test.id('task')),
                     'space_id is immutable', '23514', 'space_id is immutable');
  perform test.fails_c(format('with _e as (insert into entities (space_id, kind, title) values (%1$L, ''task'', %2$L) returning id) insert into tasks (id, space_id, assignee_id) select _e.id, %1$L, %3$L from _e',
                              test.id('space_a'), 'bad assignee', test.id('d')),
                       'assignee must be a member of the space', '23514', 'not_a_member');

  insert into areas (space_id, title) values (other_space, 'Backend') returning id into x;
  perform set_config('t.area_backend', x::text, false);
  perform test.fails(format('update spaces set deleted_at = now() where id = %L', test.id('space_a')),
                     'personal space cannot be trashed', '23514', 'personal space cannot be trashed or deleted');
end $$;

do $$
begin
  perform test.check(not exists (select 1 from information_schema.columns
                                  where table_schema = 'public' and table_name in ('documents', 'tasks', 'events')
                                    and column_name in ('area_id', 'parent_document_id', 'parent_task_id', 'links')),
                     'items have no area_id, parent_document_id, parent_task_id or links (one home each)');
end $$;

do $$
begin
  perform test.fails(format('with _e as (insert into entities (space_id, kind, title) values (%1$L, ''event'', ''bad'') returning id) insert into events (id, space_id, start_at, end_at, start_local, end_local) select _e.id, %1$L, now(), now() - interval ''1 hour'', localtimestamp, localtimestamp from _e',
                            test.id('space_a')), 'event end cannot be before start', '23514', 'events_check');
  perform test.fails(format('with _e as (insert into entities (space_id, kind, title) values (%1$L, ''task'', ''x'') returning id) insert into tasks (id, space_id, status) select _e.id, %1$L, ''done'' from _e',
                            test.id('space_a')), 'done task requires completed_at', '23514', 'tasks_check');
end $$;

-- memberships and invites cannot be moved into a personal space
do $$
begin
  perform test.fails(format('update space_members set space_id = %L where space_id = %L and user_id = %L',
                            test.id('space_a'), test.id('space_team'), test.id('b')),
                     'a team membership cannot be moved into a personal space (UPDATE of role only)', '42501', 'permission denied for table space_members');
  perform test.fails(format('update space_members set user_id = %L where space_id = %L and user_id = %L',
                            test.id('d'), test.id('space_team'), test.id('b')),
                     'a membership cannot be handed to another user (UPDATE of role only)', '42501', 'permission denied for table space_members');
  perform test.fails(format('update space_invites set space_id = %L where space_id = %L', test.id('space_a'), test.id('space_team')),
                     'an invite cannot be moved into a personal space (no privilege on space_invites)', '42501', 'permission denied for table space_invites');
end $$;

-- invites are written only by the security definer functions: the owner cannot write them directly
do $$
declare sp uuid := test.id('space_team'); stmt text;
begin
  perform test.fails(format('insert into space_invites (space_id, email, role, token_hash, expires_at, created_by) values (%L, ''f@x.io'', ''viewer'', test.h(''forge''), now() + interval ''1 year'', %L)',
                            sp, test.id('b')),
                     'owner: a direct invite INSERT is refused', '42501', 'permission denied for table space_invites');
  foreach stmt in array array['accepted_at = null', 'accepted_by = null', 'revoked_at = null', 'revoked_at = now()',
                              format('expires_at = now() + interval ''1 year'''), format('created_by = %L', test.id('b'))] loop
    perform test.fails(format('update space_invites set %s where space_id = %L', stmt, sp),
                       'owner: a direct invite UPDATE (' || stmt || ') is refused', '42501', 'permission denied for table space_invites');
  end loop;
  perform test.fails(format('delete from space_invites where space_id = %L', sp),
                     'owner: a direct invite DELETE is refused', '42501', 'permission denied for table space_invites');
  perform test.fails('select count(*) from space_invites',
                     'owner: a direct invite SELECT is refused (list_invites only)', '42501', 'permission denied for table space_invites');
end $$;

-- ---------------------------------------------------------------- tasks: columns (para-model e.1, D4, D20)

do $$
declare sp uuid := test.id('space_team'); t uuid;
begin
  perform test.check(enum_range(null::task_status)::text = '{todo,in_progress,done}',
                     'task_status is todo, in_progress, done (no cancelled)');
  perform test.fails(format('with _e as (insert into entities (space_id, kind, title) values (%1$L, ''task'', ''x'') returning id) insert into tasks (id, space_id, status) select _e.id, %1$L, ''cancelled'' from _e', sp),
                     'cancelled is not a task status', '22P02');
  perform test.check((select data_type from information_schema.columns
                       where table_schema = 'public' and table_name = 'tasks' and column_name = 'due_date') = 'date'
                     and not exists (select 1 from information_schema.columns
                                      where table_schema = 'public' and table_name = 'tasks' and column_name = 'due_at'),
                     'tasks have due_date (a date), no due_at');
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Dated') returning id)
  insert into tasks (id, space_id, due_date) select _e.id, sp, '2027-01-31' from _e returning id into t;
  perform test.check((select x.due_date = date '2027-01-31' and e.description = '' from tasks x join entities e on e.id = x.id where x.id = t),
                     'a task stores its due date as a date; the description defaults to empty text');
  update entities set description = repeat('é', 10000) where id = t;
  set constraints t9_entity_revision immediate;
  perform test.check((select char_length(description) = 10000 from entities where id = t),
                     'a task description of 10000 characters is accepted');
  perform test.fails_c(format('update entities set description = repeat(''x'', 10001) where id = %L', t),
                       'a task description of 10001 characters is rejected', '23514', 'entities_description_check');
end $$;

-- ---------------------------------------------------------------- tasks: assignees, former members (i.9, D5)
-- As Alice (owner of Team; Bob viewer, Carol editor; Dave not a member).

do $$
declare sp uuid := test.id('space_team'); t uuid; t2 uuid; t3 uuid; v int;
begin
  perform test.fails_c(format('with _e as (insert into entities (space_id, kind, title) values (%1$L, ''task'', ''x'') returning id) insert into tasks (id, space_id, assignee_id) select _e.id, %1$L, %2$L from _e', sp, test.id('d')),
                       'a task cannot be assigned to a non-member on insert', '23514', 'not_a_member');
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Assigned to Carol') returning id)
  insert into tasks (id, space_id, assignee_id) select _e.id, sp, test.id('c') from _e returning id into t;
  perform test.fails_c(format('update tasks set assignee_id = %L where id = %L', test.id('d'), t),
                       'a task cannot be reassigned to a non-member', '23514', 'not_a_member');
  with _e as (insert into entities (space_id, kind, title) values (test.id('space_a'), 'task', 'Mine') returning id)
  insert into tasks (id, space_id, assignee_id) select _e.id, test.id('space_a'), test.id('a') from _e;
  perform test.check(true, 'a task in my personal space can be assigned to me');
  perform test.fails_c(format('with _e as (insert into entities (space_id, kind, title) values (%1$L, ''task'', ''x'') returning id) insert into tasks (id, space_id, assignee_id) select _e.id, %1$L, %2$L from _e',
                              test.id('space_a'), test.id('c')),
                       'a task in a personal space cannot be assigned to anyone else', '23514', 'not_a_member');

  -- Dave joins, is assigned, leaves
  perform test.add_member(sp, test.id('d'), 'editor');
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Dave 1') returning id)
  insert into tasks (id, space_id, assignee_id) select _e.id, sp, test.id('d') from _e returning id into t2;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Dave 2') returning id)
  insert into tasks (id, space_id, assignee_id) select _e.id, sp, test.id('d') from _e returning id into t3;
  perform set_config('t.task_dave', t2::text, false);
  delete from space_members where space_id = sp and user_id = test.id('d');
  perform test.check((select assignee_id = test.id('d') from tasks where id = t2),
                     'a task keeps its assignee when the assignee leaves the space');
  perform test.check((select count(*) from space_former_members
                       where space_id = sp and user_id = test.id('d') and left_at = now()) = 1,
                     'removing a member records a former member row');
  update entities set title = 'Dave 2 edited' where id = t3;
  set constraints t9_entity_revision immediate;
  perform test.check((select e.title = 'Dave 2 edited' and x.assignee_id = test.id('d') from tasks x join entities e on e.id = x.id where x.id = t3),
                     'a task assigned to a former member can still be edited');
  update tasks set assignee_id = test.id('d'), priority = 1 where id = t3;
  perform test.check((select priority = 1 from tasks where id = t3),
                     'setting the same former assignee again is no change and is allowed');
  perform test.fails_c(format('update tasks set assignee_id = %L where id = %L', test.id('d'), t),
                       'another task cannot be assigned to the former member', '23514', 'not_a_member');

  -- restore_revision: a snapshot assignee who left is kept only while it is the current assignee
  v := restore_revision('task', t3, 1);
  perform test.check((select e.title = 'Dave 2' and x.assignee_id = test.id('d') from tasks x join entities e on e.id = x.id where x.id = t3),
                     'restore keeps a departed snapshot assignee who is still the current assignee');
  update tasks set assignee_id = test.id('c') where id = t2;
  v := restore_revision('task', t2, 1);
  perform test.check((select assignee_id is null and version = v from tasks where id = t2),
                     'restore of a version assigned to a departed member sets the assignee to null');
  v := restore_revision('task', t2, 2);
  perform test.check((select assignee_id = test.id('c') from tasks where id = t2),
                     'restore keeps a snapshot assignee who is a current member');

  -- joining again drops the former member row
  perform test.add_member(sp, test.id('d'), 'viewer');
  perform test.check(not exists (select 1 from space_former_members where space_id = sp and user_id = test.id('d')),
                     'joining again removes the former member row');
  update tasks set assignee_id = test.id('d') where id = t;
  perform test.check((select assignee_id = test.id('d') from tasks where id = t), 'a member who rejoined can be assigned');
end $$;

-- member_key_share: only for an editor or owner of the space; organizer_auth cannot call it
select test.as_user('d');
select test.check(not member_key_share(current_setting('t.space_a')::uuid, current_setting('t.a')::uuid),
                  'member_key_share is false for a non-member caller');
select test.as_user('b');
select test.check(not member_key_share(current_setting('t.space_team')::uuid, current_setting('t.a')::uuid),
                  'member_key_share is false for a viewer');
select test.as_user('a');
select test.check(member_key_share(current_setting('t.space_team')::uuid, current_setting('t.c')::uuid),
                  'member_key_share is true for an owner asking about a member');
select test.as_admin();
select test.check(not has_function_privilege('organizer_auth', 'member_key_share(uuid, uuid)', 'execute')
                  and not has_function_privilege('public', 'member_key_share(uuid, uuid)', 'execute'),
                  'organizer_auth and PUBLIC cannot execute member_key_share');
do $$
begin
  set local role organizer_auth;
  perform test.fails('select member_key_share(gen_random_uuid(), gen_random_uuid())',
                     'organizer_auth calling member_key_share gets 42501', '42501');
end $$;
reset role;
select test.as_user('a');

-- leaving on one's own records a former member too; RLS: any member reads, others and writes do not
select test.as_user('d');
delete from space_members where space_id = current_setting('t.space_team')::uuid and user_id = app_user_id();
do $$
begin
  perform test.check((select count(*) from space_former_members) = 0,
                     'a former member does not see the former member rows of the space they left');
  perform test.check(not exists (select 1 from tasks where id = test.id('task_dave')),
                     'a former member no longer sees the tasks of the space');
end $$;
select test.as_user('b');
do $$
begin
  perform test.check((select count(*) from space_former_members
                       where space_id = test.id('space_team') and user_id = test.id('d')) = 1,
                     'leaving on one''s own records a former member row, readable by a viewer');
  perform test.check((select shown_name from users where id = test.id('d')) = 'Dave'
                     and (select email from users where id = test.id('d')) is not null,
                     'members still read a former member''s name and email (shares_space_with)');
  perform test.check(shares_space_with(test.id('d')), 'shares_space_with is true for a former member of my space');
end $$;
select test.as_user('a');
do $$
begin
  perform test.fails(format('insert into space_former_members (space_id, user_id) values (%L, %L)',
                            test.id('space_team'), test.id('c')),
                     'an owner cannot insert former member rows', '42501', 'permission denied');
  perform test.fails(format('update space_former_members set left_at = now() where space_id = %L', test.id('space_team')),
                     'an owner cannot update former member rows', '42501', 'permission denied');
  perform test.fails(format('delete from space_former_members where space_id = %L', test.id('space_team')),
                     'an owner cannot delete former member rows', '42501', 'permission denied');
  perform test.check(shares_space_with(test.id('d')),
                     'shares_space_with stays true for the owner of the space a member left');
end $$;

-- memberships removed with their space record nothing (and do not fail); account deletion records them
select test.as_admin();
do $$
declare u uuid; sp uuid;
begin
  insert into users (keycloak_sub, email, idp_name) values ('former-x', 'x@example.com', 'X') returning id into u;
  insert into spaces (title, created_by) values ('Former X space', test.id('a')) returning id into sp;
  perform test.add_member(sp, u, 'editor');
  perform test.delete_account(u);
  perform test.check(exists (select 1 from space_former_members where user_id = u and space_id = sp),
                     'deleting an account leaves its shared spaces as a former member (tombstone)');
  insert into users (keycloak_sub, email, idp_name) values ('former-y', 'y@example.com', 'Y') returning id into u;
  perform test.add_member(sp, u, 'editor');
  delete from spaces where id = sp;
  perform test.check(not exists (select 1 from space_former_members where space_id = sp),
                     'deleting a space records no former member rows');
end $$;
select test.as_user('a');

-- the last owner cannot leave
do $$
begin
  perform test.fails_c(format('delete from space_members where space_id = %L and user_id = %L',
                            test.id('space_team'), test.id('a')),
                     'the last owner cannot be removed', '23514', 'last_owner');
end $$;

-- ---------------------------------------------------------------- owners: at least one (D2)
-- Team: Alice owner, Bob viewer, Carol editor.

do $$
declare sp uuid := test.id('space_team');
begin
  perform test.fails_c(format('update space_members set role = ''editor'' where space_id = %L and user_id = %L', sp, test.id('a')),
                       'the sole owner cannot be downgraded', '23514', 'last_owner');
  update space_members set role = 'owner' where space_id = sp and user_id = test.id('c');
  update space_members set role = 'editor' where space_id = sp and user_id = test.id('c');
  set constraints all immediate; set constraints all deferred;
  perform test.check((select role from space_members where space_id = sp and user_id = test.id('c')) = 'editor',
                     'with a second owner, an owner can be downgraded');
  update space_members set role = 'owner' where space_id = sp and user_id = test.id('c');
end $$;

select test.as_user('c');
do $$
declare sp uuid := test.id('space_team');
begin
  delete from space_members where space_id = sp and user_id = test.id('c');
  set constraints all immediate; set constraints all deferred;
  perform test.check((select count(*) from space_members where space_id = sp and user_id = test.id('c')) = 0,
                     'with a second owner, an owner can leave');
end $$;

select test.as_user('a');
do $$
declare sp uuid := test.id('space_team');
begin
  perform test.add_member(sp, test.id('c'), 'editor');
  perform test.fails_c(format('delete from space_members where space_id = %L and user_id = %L', sp, test.id('a')),
                       'the sole owner cannot leave', '23514', 'last_owner');
end $$;

-- ---------------------------------------------------------------- invite acceptance (D3)

select test.as_admin();
update users set email_verified = true where id = test.id('d');
do $$
declare e uuid;
begin
  -- Eve: unverified at first; her stored email differs in case from the invites (citext compare)
  insert into users (keycloak_sub, email, idp_name) values ('sub-e', 'Eve.Long@X.io', 'Eve') returning id into e;
  perform set_config('t.e', e::text, false);
end $$;
select test.as_user('a');
do $$
declare sp uuid := test.id('space_team'); r record;
begin
  perform create_invite(sp, 'viewer', 'd@x.io', test.h('tok_exp'));
  perform create_invite(sp, 'viewer', 'c@x.io', test.h('tok_exp_c'));
  perform create_invite(sp, 'viewer', 'd@x.io', test.h('tok_rev'));
  perform create_invite(sp, 'viewer', 'c@x.io', test.h('tok_mem'));
  perform create_invite(sp, 'viewer', 'z@x.io', test.h('tok_pending'));
  perform create_invite(sp, 'editor', 'eve.long@x.io', test.h('tok_e'));
  perform create_invite(sp, 'viewer', 'eve.long@x.io', test.h('tok_e2'));
  perform test.check(revoke_invite(sp, test.invite_id('tok_rev')),
                     'the owner revokes an invite');
  perform test.check((select revoked_at = now() from list_invites(sp) where id = test.invite_id('tok_rev')),
                     'revoke keeps the row and sets revoked_at');
  perform test.check(not revoke_invite(sp, gen_random_uuid()), 'revoking an unknown invite returns false');
  perform test.fails_c(format('select revoke_invite(%L, %L)', sp, test.invite_id('tok_rev')),
                       'revoking a revoked invite: invite_revoked', '55000', 'invite_revoked');
  perform test.fails_c(format('select revoke_invite(%L, %L)', sp, test.invite_id('tok_b')),
                       'revoking a used invite: invite_used', '55000', 'invite_used');
  select * into r from list_invites(sp) where id = test.invite_id('tok_b');
  perform test.check(r.status = 'used' and r.accepted_by = test.id('b') and r.accepted_at is not null
                     and r.revoked_at is null and r.created_by = test.id('a'),
                     'list_invites: a used invite with accepted_at and accepted_by');
  perform test.check((select status from list_invites(sp) where id = test.invite_id('tok_rev')) = 'revoked',
                     'list_invites: a revoked invite');
  perform test.check((select count(*) from list_invites(sp) where status = 'pending') = 6
                     and (select count(*) from list_invites(sp)) = test.invite_count(sp),
                     'list_invites returns every invite of the space with its status');
end $$;

select test.as_admin();
update space_invites set expires_at = now() - interval '1 minute' where token_hash in (test.h('tok_exp'), test.h('tok_exp_c'));
select test.check(invite_status(now(), now(), now() - interval '1 day') = 'revoked'
                  and invite_status(null, now(), now() - interval '1 day') = 'used'
                  and invite_status(null, null, now()) = 'expired'
                  and invite_status(null, null, now() + interval '1 second') = 'pending',
                  'invite status precedence: revoked > used > expired > pending');
select test.check(mask_email('sam@gmail.com') = 's***@gmail.com' and mask_email('x@y.io') = 'x***@y.io'
                  and mask_email('a@b@c.io') = 'a***@c.io' and mask_email('@c.io') = '***' and mask_email('none') = '***',
                  'mask_email: first character, ***, @domain; nothing without a local part');
select test.check((select count(*) from pg_proc p
                    where p.proname in ('inspect_invite', 'accept_invite', 'create_invite', 'list_invites', 'revoke_invite')
                     and p.pronamespace = 'public'::regnamespace and p.prosecdef
                     and p.proconfig = array['search_path=pg_catalog, public, pg_temp']) = 5,
                  'the five invite functions are security definer with a pinned search_path');
select test.check(not has_table_privilege('organizer_app', 'space_invites', 'select')
                  and not has_table_privilege('organizer_app', 'space_invites', 'insert')
                  and not has_table_privilege('organizer_app', 'space_invites', 'update')
                  and not has_table_privilege('organizer_app', 'space_invites', 'delete')
                  and not exists (select 1 from pg_policies where tablename = 'space_invites'),
                  'space_invites: no privilege and no policy for organizer_app');
select test.check((select bool_and(has_function_privilege('organizer_app', f, 'execute')
                                   and not has_function_privilege('organizer_auth', f, 'execute')
                                   and not has_function_privilege('organizer_collab', f, 'execute')
                                   and not has_function_privilege('public', f, 'execute'))
                     from unnest(array['create_invite(uuid, space_role, citext, bytea)', 'list_invites(uuid)',
                                       'revoke_invite(uuid, uuid)']) f),
                  'create_invite, list_invites, revoke_invite: EXECUTE for organizer_app only');
select test.check(has_function_privilege('organizer_app', 'inspect_invite(bytea)', 'execute')
                  and has_function_privilege('organizer_app', 'accept_invite(bytea)', 'execute')
                  and not has_function_privilege('organizer_auth', 'inspect_invite(bytea)', 'execute')
                  and not has_function_privilege('organizer_auth', 'accept_invite(bytea)', 'execute')
                  and not has_function_privilege('organizer_collab', 'inspect_invite(bytea)', 'execute')
                  and not has_function_privilege('organizer_collab', 'accept_invite(bytea)', 'execute')
                  and not has_function_privilege('public', 'inspect_invite(bytea)', 'execute')
                  and not has_function_privilege('public', 'accept_invite(bytea)', 'execute')
                  and not has_function_privilege('organizer_app', 'invite_require_usable(bytea, boolean)', 'execute')
                  and not has_function_privilege('organizer_app', 'mask_email(text)', 'execute'),
                  'invite functions: EXECUTE for organizer_app only; the shared checks not at all');
select test.check(not has_table_privilege('organizer_app', 'space_members', 'insert')
                  and not has_column_privilege('organizer_app', 'space_members', 'user_id', 'update')
                  and not has_column_privilege('organizer_app', 'space_members', 'space_id', 'update')
                  and has_column_privilege('organizer_app', 'space_members', 'role', 'update')
                  and has_table_privilege('organizer_app', 'space_members', 'delete')
                  and not exists (select 1 from pg_policies where tablename = 'space_members' and cmd = 'INSERT'),
                  'space_members: no INSERT grant or policy for organizer_app; UPDATE of role only; DELETE kept');
select test.as_user('a');
select test.check((select count(*) from list_invites(test.id('space_team')) where status = 'expired') = 2,
                  'expired invites are listed as expired');

select test.as_user('d');
do $$
begin
  perform test.fails_c('select accept_invite(test.h(''tok_exp''))', 'an expired invite is rejected', '22023', 'invite_expired');
  perform test.fails_c('select inspect_invite(test.h(''tok_exp''))', 'inspect: an expired invite', '22023', 'invite_expired');
  perform test.fails_c('select accept_invite(test.h(''tok_exp_c''))',
                       'an expired invite for another email is expired (the invite is checked first)', '22023', 'invite_expired');
  perform test.fails_c('select accept_invite(test.h(''tok_rev''))', 'accept: a revoked invite', '22023', 'invite_revoked');
  perform test.fails_c('select inspect_invite(test.h(''tok_rev''))', 'inspect: a revoked invite', '22023', 'invite_revoked');
end $$;

select test.as_user('e');
do $$
begin
  perform test.fails_c('select inspect_invite(test.h(''tok_mem''))',
                       'an unverified user with another email''s invite: mismatch (before verification)', '42501', 'invite_email_mismatch');
  perform test.fails_c('select inspect_invite(test.h(''tok_e''))', 'inspect: email not verified', '42501', 'email_not_verified');
  perform test.fails_c('select accept_invite(test.h(''tok_e''))', 'accept: email not verified', '42501', 'email_not_verified');
end $$;

select test.as_admin();
update users set email_verified = true where id = test.id('e');
select test.as_user('e');
do $$
begin
  perform accept_invite(test.h('tok_e'));
  perform test.check((select role from space_members where space_id = test.id('space_team') and user_id = test.id('e')) = 'editor',
                     'an invite email differing only in case is accepted (citext)');
end $$;
select test.as_admin();
select test.check((select accepted_by = test.id('e') and accepted_at is not null from space_invites where token_hash = test.h('tok_e')),
                  'accept sets accepted_at and accepted_by');
select test.as_user('a');
delete from space_members where space_id = test.id('space_team') and user_id = test.id('e');
select test.as_user('e');
do $$
begin
  perform test.fails('select 1 from space_invites', 'a member who left cannot read invites', '42501', 'permission denied for table space_invites');
  perform accept_invite(test.h('tok_e2'));
  perform test.check(not exists (select 1 from space_former_members where space_id = test.id('space_team') and user_id = test.id('e')),
                     'accepting an invite as a former member drops the former member row');
end $$;

select test.as_user('c');
do $$
declare v_detail jsonb := test.error_detail('select inspect_invite(test.h(''tok_mem''))')::jsonb;
begin
  perform test.fails_c('select accept_invite(test.h(''tok_mem''))', 'an existing member cannot accept', '23505', 'already_member');
  perform test.fails_c('select inspect_invite(test.h(''tok_mem''))', 'inspect: already a member', '23505', 'already_member');
  perform test.check(v_detail = jsonb_build_object('spaceId', test.id('space_team'),
                                                   'spaceName', (select title from spaces where id = test.id('space_team'))),
                     'already_member carries spaceId and spaceName');
  perform test.fails_c('select inspect_invite(test.h(''tok_pending''))',
                       'a member with another email''s invite gets the mismatch, not already_member (no oracle)', '42501', 'invite_email_mismatch');
end $$;

select test.as_admin();
select test.check((select accepted_at is null from space_invites where token_hash = test.h('tok_mem')),
                  'the invite stays unused after already_member');

-- ---------------------------------------------------------------- editors and viewers manage nothing (D4)

do $$
declare who text;
begin
  foreach who in array array['c', 'b'] loop
    perform test.as_user(who);
    perform test.zero_rows(format('update space_members set role = ''viewer'' where space_id = %L and user_id = %L',
                                  test.id('space_team'), test.id('a')), who || ': cannot change another member''s role');
    perform test.zero_rows(format('delete from space_members where space_id = %L and user_id = %L',
                                  test.id('space_team'), test.id('a')), who || ': cannot remove another member');
    perform test.fails(format('select create_invite(%L, ''viewer'', ''y@x.io'', test.h(''y''))', test.id('space_team')),
                       who || ': cannot create invites', '42501', 'only owner can invite');
    perform test.fails('select count(*) from space_invites', who || ': cannot read invites', '42501', 'permission denied for table space_invites');
    perform test.fails(format('insert into space_invites (space_id, email, role, token_hash, expires_at) values (%L, ''y@x.io'', ''viewer'', test.h(''y2''), now() + interval ''1 day'')',
                              test.id('space_team')), who || ': cannot insert invites', '42501', 'permission denied for table space_invites');
    perform test.fails(format('delete from space_invites where space_id = %L', test.id('space_team')), who || ': cannot delete invites',
                       '42501', 'permission denied for table space_invites');
    perform test.fails(format('select list_invites(%L)', test.id('space_team')), who || ': list_invites is forbidden', '42501', 'only owner');
    perform test.fails(format('select revoke_invite(%L, gen_random_uuid())', test.id('space_team')),
                       who || ': revoke_invite is forbidden', '42501', 'only owner');
    perform test.zero_rows(format('update spaces set title = ''Renamed'' where id = %L', test.id('space_team')),
                           who || ': cannot rename the space');
    perform test.fails(format('delete from spaces where id = %L', test.id('space_team')), who || ': cannot delete the space',
                       '42501', 'permission denied');
  end loop;
end $$;

select test.as_user('c');
do $$
declare n int;
begin
  update areas set title = 'Backend 2' where id = test.id('area_backend');
  get diagnostics n = row_count;
  perform test.check(n = 1, 'an editor can update an area');
end $$;

select test.as_user('a');
do $$
declare n int;
begin
  update spaces set title = 'Team' where id = test.id('space_team');
  get diagnostics n = row_count;
  perform test.check(n = 1, 'the owner can rename the space');
end $$;

-- ---------------------------------------------------------------- live-update notifications
-- organizer_send_notify is replaced by a recording version for this section and restored after it,
-- so the checks see exactly what the triggers send (delivery itself is PostgreSQL's job).

reset role;
create table test.notices (n serial, channel text, payload jsonb);
create or replace function public.organizer_send_notify(p_channel text, p_payload text) returns void
language sql set search_path = pg_catalog, public as $$
  insert into test.notices (channel, payload) values (p_channel, p_payload::jsonb)
$$;
grant select, insert, delete on test.notices to organizer_app;
grant usage on sequence test.notices_n_seq to organizer_app;
grant execute on function public.organizer_send_notify(text, text) to organizer_app;
-- the single notice recorded since the last call must equal the expected payload
create function test.one_notice(p_expected jsonb, p_msg text) returns void language plpgsql as $$
declare v_count int; v_ok boolean;
begin
  select count(*), bool_and(channel = 'organizer_changes' and payload = p_expected)
    into v_count, v_ok from test.notices;
  delete from test.notices;
  perform test.check(v_count = 1 and v_ok, p_msg || ' (' || v_count || ' notices)');
end $$;
create function test.no_notice(p_msg text) returns void language plpgsql as $$
declare v_count int;
begin
  select count(*) into v_count from test.notices;
  delete from test.notices;
  perform test.check(v_count = 0, p_msg || ' (' || v_count || ' notices)');
end $$;

grant execute on all functions in schema test to organizer_app;
-- the expected payload: exactly the keys type, id, spaceId, version
create function test.n(p_type text, p_id uuid, p_space uuid, p_version int) returns jsonb language sql as $$
  select jsonb_build_object('type', p_type, 'id', p_id, 'spaceId', p_space, 'version', p_version) $$;
-- the recorded notices must equal the expected set (any order)
create function test.notices_are(p_expected jsonb[], p_msg text) returns void language plpgsql as $$
declare v_count int; v_ok boolean;
begin
  select count(*), coalesce(bool_and(channel = 'organizer_changes' and payload = any (p_expected)), true)
    into v_count, v_ok from test.notices;
  v_ok := v_ok and v_count = cardinality(p_expected)
          and (select bool_and(exists (select 1 from test.notices where payload = x)) from unnest(p_expected) x);
  delete from test.notices;
  perform test.check(v_ok, p_msg || ' (' || v_count || ' notices)');
end $$;
grant execute on all functions in schema test to organizer_app;

select test.as_user('a');

do $$
declare sp uuid := test.id('space_team'); pr uuid; ar uuid; f uuid; d uuid; t uuid; e uuid; lv uuid; inv uuid; inv2 uuid;
        tbl text; x uuid; lk uuid;
begin
  delete from test.notices;

  -- project, area, folder
  insert into projects (space_id, title) values (sp, 'Notify') returning id into pr;
  perform test.check((select array_agg(k order by k) from test.notices, jsonb_object_keys(payload) k)
                       = array['id', 'spaceId', 'type', 'version'],
                     'a notice payload has exactly the keys type, id, spaceId, version');
  perform test.one_notice(test.n('project.created', pr, sp, 1), 'project insert notifies project.created');
  insert into areas (space_id, title) values (sp, 'Notify') returning id into ar;
  perform test.one_notice(test.n('area.created', ar, sp, 1), 'area insert notifies area.created');
  insert into folders (space_id, title) values (sp, 'Notify') returning id into f;
  perform test.one_notice(test.n('folder.created', f, sp, 1), 'folder insert notifies folder.created');
  foreach tbl in array array['projects', 'areas', 'folders'] loop
    x := case tbl when 'projects' then pr when 'areas' then ar else f end;
    execute format('update %I set title = ''Notify 2'' where id = %L', tbl, x);
    perform test.one_notice(test.n(rtrim(tbl, 's') || '.updated', x, sp, 2), tbl || ': update notifies <kind>.updated');
    execute format('update %I set deleted_at = now() where id = %L', tbl, x);
    perform test.one_notice(test.n(rtrim(tbl, 's') || '.deleted', x, sp, 3), tbl || ': trashing notifies <kind>.deleted');
    execute format('update %I set deleted_at = null where id = %L', tbl, x);
    perform test.one_notice(test.n(rtrim(tbl, 's') || '.restored', x, sp, 4), tbl || ': restoring notifies <kind>.restored');
  end loop;
  perform set_config('t.notify_project', pr::text, false);
  perform set_config('t.notify_area', ar::text, false);
  perform set_config('t.notify_folder', f::text, false);

  -- links are not entities: no version, no revision; they notify link.* with the link id, version null
  insert into project_areas (space_id, project_id, area_id) values (sp, pr, ar) returning id into lk;
  perform test.one_notice(test.n('link.created', lk, sp, null), 'a project_areas insert notifies link.created');
  update project_areas set area_position = 'a5' where id = lk;
  perform test.one_notice(test.n('link.updated', lk, sp, null), 'a link position change notifies link.updated');
  update project_areas set area_position = 'a5' where id = lk;
  perform test.no_notice('a no-op link update does not notify');
  perform test.as_admin();
  update project_areas set created_by = null where id = lk;   -- as the FK action on account deletion
  perform test.no_notice('clearing a link''s created_by (account deletion) does not notify');
  perform test.as_user('a');
  perform test.check((select version from projects where id = pr) = 4 and (select version from areas where id = ar) = 4,
                     'linking does not create a version of either end');

  -- document
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Doc') returning id)
  insert into documents (id, space_id, home, folder_id) select _e.id, sp, 'resources', f from _e returning id into d;
  perform test.one_notice(test.n('document.created', d, sp, 1), 'document insert notifies document.created');
  update entities set title = 'Doc 2' where id = d;
  set constraints t9_entity_revision immediate;
  perform test.one_notice(test.n('document.updated', d, sp, 2), 'document metadata update notifies document.updated');
  perform test.as_admin();   -- content columns: only the table owner and the collab functions
  update documents set ydoc = '\x01'::bytea where id = d;
  perform test.no_notice('document ydoc-only update does not notify');
  update documents set content = '[{"type":"paragraph"}]', plain_text = 'x' where id = d;
  perform test.no_notice('document content-only update does not notify');
  perform collab_create_checkpoint(d, null, array[test.id('a')]);
  perform test.as_user('a');
  perform test.check((select version from documents where id = d) = 3, 'checkpoint created version 3');
  perform test.one_notice(test.n('document.updated', d, sp, 3),
                          'document checkpoint notifies document.updated with the new version');

  -- task
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Task') returning id)
  insert into tasks (id, space_id, home) select _e.id, sp, 'tasks' from _e returning id into t;
  perform test.one_notice(test.n('task.created', t, sp, 1), 'task insert notifies task.created');
  update tasks set priority = 3 where id = t;
  perform test.one_notice(test.n('task.updated', t, sp, 2), 'task update notifies task.updated');
  update tasks set priority = 3 where id = t;
  perform test.no_notice('no-op task update does not notify');
  update tasks set deleted_at = now() where id = t;
  perform test.one_notice(test.n('task.deleted', t, sp, 3), 'trashing a task notifies task.deleted with the new version');
  update tasks set deleted_at = null where id = t;
  perform test.one_notice(test.n('task.restored', t, sp, 4), 'restoring a task notifies task.restored');

  -- event
  with _e as (insert into entities (space_id, kind, title) values (sp, 'event', 'Event') returning id)
  insert into events (id, space_id, home, start_at, end_at, start_local, end_local) select _e.id, sp, 'calendar', now(), now() + interval '1 hour', localtimestamp, localtimestamp from _e returning id into e;
  perform test.one_notice(test.n('event.created', e, sp, 1), 'event insert notifies event.created');
  update events set location = 'Room 1' where id = e;
  perform test.one_notice(test.n('event.updated', e, sp, 2), 'event update notifies event.updated');

  -- hard deletes (only the table owner, e.g. purge_trash) notify <kind>.deleted with the last version
  perform test.as_admin();
  delete from events where id = e;
  perform test.one_notice(test.n('event.deleted', e, sp, 2), 'event hard delete notifies event.deleted');
  delete from tasks where id = t;
  perform test.one_notice(test.n('task.deleted', t, sp, 4), 'task hard delete notifies task.deleted');
  delete from documents where id = d;
  perform test.one_notice(test.n('document.deleted', d, sp, 3), 'document hard delete notifies document.deleted');
  delete from projects where id = pr;
  perform test.notices_are(array[test.n('project.deleted', pr, sp, 4), test.n('link.deleted', lk, sp, null)],
                           'project hard delete notifies project.deleted and link.deleted for its cascaded link');
  perform test.check(not exists (select 1 from project_areas where project_id = pr), 'deleting a project deletes its links');
  delete from areas where id = ar;
  perform test.one_notice(test.n('area.deleted', ar, sp, 4), 'area hard delete notifies area.deleted');
  delete from folders where id = f;
  perform test.one_notice(test.n('folder.deleted', f, sp, 4), 'folder hard delete notifies folder.deleted');
  perform test.as_user('a');

  -- spaces and their owner membership
  lv := gen_random_uuid();
  insert into spaces (id, title) values (lv, 'Live');
  perform test.notices_are(array[test.n('space.created', lv, lv, 1), test.n('member.created', test.id('a'), lv, null)],
                           'creating a space notifies space.created and member.created for the owner');
  update spaces set title = 'Live 2' where id = lv;
  perform test.one_notice(test.n('space.updated', lv, lv, 2), 'renaming a space notifies space.updated');

  -- members (owner adds, changes the role, removes)
  perform test.add_member(lv, test.id('d'), 'viewer');
  perform test.one_notice(test.n('member.created', test.id('d'), lv, null), 'adding a member notifies member.created');
  update space_members set role = 'editor' where space_id = lv and user_id = test.id('d');
  perform test.one_notice(test.n('member.updated', test.id('d'), lv, null), 'changing a role notifies member.updated');
  delete from space_members where space_id = lv and user_id = test.id('d');
  perform test.one_notice(test.n('member.deleted', test.id('d'), lv, null), 'removing a member notifies member.deleted');

  -- invites
  select id into inv from create_invite(lv, 'editor', 'c@x.io', test.h('live-c'));
  perform test.one_notice(test.n('invite.created', inv, lv, null), 'creating an invite notifies invite.created');
  perform set_config('t.live_invite', inv::text, false);
  select id into inv2 from create_invite(lv, 'viewer', 'd@x.io', test.h('live-d'));
  delete from test.notices;
  perform revoke_invite(lv, inv2);
  perform test.one_notice(test.n('invite.updated', inv2, lv, null), 'revoking an invite notifies invite.updated (the row stays)');
end $$;

select test.as_user('c');
do $$
declare lv uuid;
begin
  lv := accept_invite(test.h('live-c'));
  perform test.notices_are(array[test.n('member.created', test.id('c'), lv, null),
                                 test.n('invite.updated', test.id('live_invite'), lv, null)],
                           'accepting an invite notifies member.created and invite.updated');
  perform set_config('t.space_live', lv::text, false);
end $$;

select test.as_user('a');
do $$
declare lv uuid := test.id('space_live');
begin
  update spaces set deleted_at = now() where id = lv;
  perform test.one_notice(test.n('space.deleted', lv, lv, 3), 'trashing a space notifies space.deleted');
  update spaces set deleted_at = null where id = lv;
  perform test.one_notice(test.n('space.restored', lv, lv, 4), 'restoring a space notifies space.restored');
  perform test.check((select bool_and(space_id = lv) from revisions where entity_type = 'space' and entity_id = lv)
                     and (select count(*) from revisions where entity_type = 'space' and entity_id = lv) = 4,
                     'every revision of a space carries spaces.space_id');
  perform test.as_admin();
  delete from spaces where id = lv;
  perform test.check(exists (select 1 from test.notices where payload = test.n('space.deleted', lv, lv, 4))
                     and exists (select 1 from test.notices where payload = test.n('member.deleted', test.id('c'), lv, null)),
                     'hard-deleting a space notifies space.deleted (and its cascaded members)');
  delete from test.notices;
end $$;

-- Card columns (0011): "column" is 0 or 1; a column move makes no version, no revision and no
-- changed_fields (like activity_at), but still notifies <kind>.updated; editors write it, viewers cannot.
select test.as_user('a');
do $$
declare sp uuid := gen_random_uuid(); pr uuid; ar uuid; v int; r int;
begin
  insert into spaces (id, title) values (sp, 'Columns');
  perform test.add_member(sp, test.id('b'), 'viewer');
  perform test.add_member(sp, test.id('c'), 'editor');
  insert into projects (space_id, title, "column") values (sp, 'Col', 1) returning id into pr;
  insert into areas (space_id, title) values (sp, 'Col') returning id into ar;
  perform test.check((select "column" from projects where id = pr) = 1
                     and (select "column" from areas where id = ar) = 0,
                     'organizer_app may insert a project''s column; it defaults to 0 (left)');
  perform test.fails_c(format('update projects set "column" = 2 where id = %L', pr),
                       'a project column is 0 or 1', '23514', 'projects_column_check');
  perform test.fails_c(format('update areas set "column" = -1 where id = %L', ar),
                       'an area column is 0 or 1', '23514', 'areas_column_check');
  delete from test.notices;
  perform test.as_user('c');
  select version into v from projects where id = pr;
  select count(*) into r from revisions where entity_id = pr;
  update projects set "column" = 0 where id = pr;
  perform test.check((select "column" from projects where id = pr) = 0, 'an editor moves a project to another column');
  perform test.check((select version from projects where id = pr) = v
                     and (select count(*) from revisions where entity_id = pr) = r,
                     'a column move makes no version and no revision');
  perform test.one_notice(test.n('project.updated', pr, sp, v), 'a column move alone notifies project.updated');
  update projects set "column" = 1, position = 'a1' where id = pr;
  perform test.check((select changed_fields from revisions where entity_id = pr and version = v + 1) = array['position'],
                     'a move with a new position: one version, column not in changed_fields');
  delete from test.notices;
  update areas set "column" = 1 where id = ar;
  perform test.check((select version from areas where id = ar) = 1
                     and (select count(*) from revisions where entity_id = ar) = 1,
                     'an area column move makes no version and no revision');
  perform test.one_notice(test.n('area.updated', ar, sp, 1), 'a column move alone notifies area.updated');
  perform test.as_user('b');
  perform test.zero_rows(format('update areas set "column" = 0 where id = %L', ar),
                         'a viewer cannot change an area''s column (RLS)');
  perform test.as_admin();
  perform test.check((select "column" from areas where id = ar) = 1, 'the viewer''s update changed nothing');
  delete from test.notices;
end $$;

-- Card columns (0011): archived projects and areas are read only for "column"; restoring an active
-- version over a completed project appends it like a reopen, to the column with fewer active cards.
select test.as_user('c');
do $$
declare sp uuid; pr uuid; ar uuid; p0 uuid; p1 uuid; pz uuid; n int;
begin
  select id into sp from spaces where title = 'Columns';
  insert into projects (space_id, title, "column") values (sp, 'Arch', 0) returning id into pr;
  insert into areas (space_id, title, "column") values (sp, 'Arch', 0) returning id into ar;
  update projects set archived_at = now() where id = pr;
  update areas set archived_at = now() where id = ar;
  perform test.fails_c(format('update projects set "column" = 1 where id = %L', pr),
                       'an archived project''s column cannot change', '55000', 'archived');
  perform test.fails_c(format('update areas set "column" = 1 where id = %L', ar),
                       'an archived area''s column cannot change', '55000', 'archived');
  -- live projects of the space: the earlier "Col" (column 1); add two on the left and one to complete
  insert into projects (space_id, title, "column", position) values (sp, 'L0', 0, 'a0') returning id into p0;
  insert into projects (space_id, title, "column", position) values (sp, 'L1', 0, 'a5') returning id into p1;
  insert into projects (space_id, title, "column", position) values (sp, 'Z', 0, 'a9') returning id into pz;
  update projects set status = 'completed', completed_at = now() where id = pz;
  -- active now: left L0, L1; right Col: the right column is shorter
  n := restore_revision('project', pz, 1);
  perform test.check((select status = 'active' and "column" = 1
                             and position > (select max(position) from projects
                                              where space_id = sp and status = 'active' and "column" = 1 and id <> pz)
                        from projects where id = pz),
                     'restoring an active version over a completed project appends it to the shorter column');
  perform test.as_admin();
  delete from test.notices;
end $$;

reset role;
-- restore the real sender, identical to schema.sql
create or replace function public.organizer_send_notify(p_channel text, p_payload text) returns void
language sql set search_path = pg_catalog, public, pg_temp as $$
  select pg_catalog.pg_notify(p_channel, p_payload)
$$;
select test.check((select prosrc like '%pg_catalog.pg_notify%' and prosrc not like '%test.notices%'
                   from pg_proc where oid = 'public.organizer_send_notify(text, text)'::regprocedure),
                  'organizer_send_notify is restored to the real pg_notify');
select test.as_user('a');

-- L4: under the API (app.user_id set) created_by is always the current user, whatever the insert supplies
do $$
declare sp uuid := test.id('space_team'); b uuid := test.id('b'); a uuid := test.id('a');
        pr uuid; ar uuid; f uuid; d uuid; t uuid; e uuid; s2 uuid;
begin
  insert into projects (space_id, title) values (sp, 'L4') returning id into pr;
  insert into areas (space_id, title) values (sp, 'L4') returning id into ar;
  insert into folders (space_id, title) values (sp, 'L4') returning id into f;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'L4') returning id)
  insert into documents (id, space_id) select _e.id, sp from _e returning id into d;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'L4') returning id)
  insert into tasks (id, space_id) select _e.id, sp from _e returning id into t;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'event', 'L4') returning id)
  insert into events (id, space_id, start_at, end_at, start_local, end_local) select _e.id, sp, now(), now() + interval '1 hour', localtimestamp, localtimestamp from _e returning id into e;
  s2 := gen_random_uuid();
  insert into spaces (id, title, created_by) values (s2, 'L4 space', b);
  perform test.check((select (created_by, updated_by) = (a, a) from projects where id = pr)
                     and (select (created_by, updated_by) = (a, a) from areas where id = ar)
                     and (select (created_by, updated_by) = (a, a) from folders where id = f)
                     and (select (created_by, updated_by) = (a, a) from documents where id = d)
                     and (select (created_by, updated_by) = (a, a) from tasks where id = t)
                     and (select (created_by, updated_by) = (a, a) from events where id = e),
                     'L4: a new content row records the current user as creator and updater');
  perform test.check((select created_by from spaces where id = s2) = a
                     and exists (select 1 from space_members where space_id = s2 and user_id = a and role = 'owner')
                     and not exists (select 1 from space_members where space_id = s2 and user_id = b),
                     'L4: a new space supplying another created_by is owned by the current user');
  perform test.fails(format('insert into project_areas (space_id, project_id, area_id, created_by) values (%L, %L, %L, %L)',
                            sp, pr, ar, b),
                     'a link''s created_by cannot be supplied (column-level INSERT grant)', '42501', 'permission denied');
  insert into project_areas (space_id, project_id, area_id) values (sp, pr, ar);
  perform test.check((select created_by from project_areas where project_id = pr) = a,
                     'a link''s created_by is the current user');
  perform test.as_admin();
  delete from events where id = e;
  delete from tasks where id = t;
  delete from documents where id = d;
  delete from folders where id = f;
  delete from projects where id = pr;
  delete from areas where id = ar;
  delete from spaces where id = s2;
  perform test.as_user('a');
end $$;

-- Column-level INSERT grants (step 5 leftover): organizer_app supplies only the columns the API
-- creates with; trigger-owned, archive, trash and co-editing columns are 42501.
do $$
declare sp uuid := test.id('space_team'); b uuid := test.id('b'); c text; tbl text;
begin
  foreach c in array array['content', 'ydoc', 'has_unversioned_changes', 'unversioned_contributor_ids',
                           'plain_text', 'content_updated_at'] loop
    perform test.fails(format('insert into documents (space_id, %I) select %L, %I from documents limit 1',
                              c, sp, c),
                       format('organizer_app cannot supply documents.%s on insert', c), '42501', 'permission denied');
  end loop;
  foreach tbl in array array['projects', 'areas', 'folders', 'documents', 'tasks'] loop
    perform test.fails(format('insert into %I (space_id, archived_at) values (%L, now())', tbl, sp),
                       format('organizer_app cannot supply %s.archived_at on insert', tbl), '42501', 'permission denied');
    perform test.fails(format('insert into %I (space_id, deleted_at) values (%L, now())', tbl, sp),
                       format('organizer_app cannot supply %s.deleted_at on insert', tbl), '42501', 'permission denied');
    foreach c in array array['created_by', 'updated_by', 'deleted_by', 'archived_by'] loop
      perform test.fails(format('insert into %I (space_id, %I) values (%L, %L)', tbl, c, sp, b),
                         format('organizer_app cannot supply %s.%s on insert', tbl, c), '42501', 'permission denied');
    end loop;
    perform test.fails(format('insert into %I (space_id, version, created_at) values (%L, 7, now())', tbl, sp),
                       format('organizer_app cannot supply %s.version or created_at on insert', tbl), '42501', 'permission denied');
  end loop;
  perform test.fails(format('insert into events (space_id, start_at, end_at, start_local, end_local, archived_at) values (%L, now(), now(), localtimestamp, localtimestamp, now())', sp),
                     'organizer_app cannot supply events.archived_at on insert', '42501', 'permission denied');
  perform test.fails(format('insert into tasks (space_id, home_changed_at) values (%L, now())', sp),
                     'organizer_app cannot supply tasks.home_changed_at on insert', '42501', 'permission denied');
  perform test.fails('insert into spaces (title, deleted_at) values (''x'', now())',
                     'organizer_app cannot supply spaces.deleted_at on insert', '42501', 'permission denied');
end $$;

-- ---------------------------------------------------------------- projects, areas, folders: basics

do $$
declare sp uuid := test.id('space_team'); pr uuid;
begin
  insert into projects (space_id, title, description, deadline) values (sp, 'Launch', 'Plain text', '2027-01-31')
    returning id into pr;
  perform test.check((select status = 'active' and completed_at is null and version = 1 from projects where id = pr),
                     'a new project is active, version 1');
  update projects set status = 'completed', completed_at = now() where id = pr;
  perform test.check((select version from projects where id = pr) = 2
                     and (select changed_fields from revisions where entity_id = pr and version = 2) = array['completed_at', 'status'],
                     'completing a project creates a version');
  perform test.fails_c(format('update projects set status = ''active'' where id = %L', pr),
                       'a project is completed exactly when completed_at is set', '23514', 'projects_check');
  perform test.fails_c(format('insert into projects (space_id, title) values (%L, '' padded'')', sp),
                       'titles are trimmed in the database', '23514', 'projects_title_check');
  perform test.fails_c(format('insert into areas (space_id, title) values (%L, ''   '')', sp),
                       'a whitespace-only title is rejected', '23514', 'areas_title_check');
  perform test.fails_c(format('insert into folders (space_id, title) values (%L, %L)', sp, repeat('x', 201)),
                       'a title has at most 200 code points', '23514', 'folders_title_check');
  perform test.fails_c(format('insert into entities (space_id, kind, title) values (%L, ''task'', '''')', sp),
                       'a task needs a title', '23514', 'entities_title_required_check');
  perform test.fails_c(format('insert into entities (space_id, kind, title) values (%L, ''document'', ''x '')', sp),
                       'a document title is trimmed too', '23514', 'entities_title_check');
  perform test.fails_c(format('insert into spaces (title) values (''Team '')'),
                       'a space title is trimmed', '23514', 'spaces_title_check');
  perform test.fails_c(format('insert into areas (space_id, title, description) values (%L, ''A'', %L)', sp, repeat('x', 10001)),
                       'a description has at most 10 000 code points', '23514', 'areas_description_check');
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', '') returning id)
  insert into documents (id, space_id) select _e.id, sp from _e;
  perform test.check(exists (select 1 from entities where space_id = sp and kind = 'document' and title = ''), 'a document title may be empty');
  perform test.check(not exists (select 1 from information_schema.columns
                                  where table_schema = 'public' and table_name = 'areas' and column_name = 'parent_id'),
                     'areas are flat (no parent_id)');
  perform set_config('t.project_launch', pr::text, false);
end $$;

-- folder depth (at most 20 levels) and cycles
do $$
declare sp uuid := test.id('space_team'); f uuid; prev uuid; top uuid; i int; mid uuid; side uuid;
begin
  for i in 1..20 loop
    insert into folders (space_id, parent_id, title) values (sp, prev, 'Level ' || i) returning id into f;
    if i = 1 then top := f; end if;
    if i = 18 then mid := f; end if;
    prev := f;
  end loop;
  perform test.check((with recursive up as (select id, parent_id, 1 as n from folders where id = prev
                                             union all
                                             select f.id, f.parent_id, up.n + 1 from folders f join up on f.id = up.parent_id)
                      select max(n) from up) = 20,
                     'folders nest 20 levels (the 20th folder is 20 levels from the root)');
  perform test.fails_c(format('insert into folders (space_id, parent_id, title) values (%L, %L, ''Level 21'')', sp, prev),
                       'a 21st folder level is rejected', '23514', 'folder_too_deep');
  -- a folder with one subfolder moved under level 18 would reach level 20: allowed; under 19 (prev's parent): 21
  insert into folders (space_id, title) values (sp, 'Side') returning id into side;
  insert into folders (space_id, parent_id, title) values (sp, side, 'Side child');
  update folders set parent_id = mid where id = side;
  perform test.check((select parent_id from folders where id = side) = mid, 'a moved subtree that stays within 20 levels is allowed');
  perform test.fails_c(format('update folders set parent_id = (select parent_id from folders where id = %L) where id = %L', prev, side),
                       'moving a subtree below level 20 is rejected', '23514', 'folder_too_deep');
  perform test.fails_c(format('update folders set parent_id = %L where id = %L', prev, top),
                       'a folder cannot be moved under its own descendant', '23514', 'cycle');
  perform test.fails_c(format('update folders set parent_id = %L where id = %L', top, top),
                       'a folder cannot be its own parent', '23514', 'cycle');
  perform test.as_admin();
  delete from folders where id in (top, side);   -- cascades to the subfolders
  perform test.as_user('a');
  perform test.check(not exists (select 1 from folders where title like 'Level %' or title like 'Side%'),
                     'deleting a folder deletes its subfolders');
end $$;

-- ---------------------------------------------------------------- links: project_areas, item_links
-- Team: Alice owner, Bob viewer, Carol editor.

do $$
declare sp uuid := test.id('space_team'); pr uuid; ar uuid; ar2 uuid; f uuid; t uuid; other_t uuid; other_ar uuid; l uuid;
begin
  insert into areas (space_id, title) values (sp, 'Linked 2') returning id into ar2;
  insert into projects (space_id, title) values (sp, 'Linked') returning id into pr;
  insert into areas (space_id, title) values (sp, 'Linked') returning id into ar;
  insert into folders (space_id, title) values (sp, 'Linked') returning id into f;
  -- a document: folders link documents only (0008)
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Linked') returning id)
  insert into documents (id, space_id, home) select _e.id, sp, 'resources' from _e returning id into t;
  select id into other_t from tasks where id = test.id('task');                 -- Alice's personal space
  insert into areas (space_id, title) values (test.id('space_a'), 'Personal area') returning id into other_ar;

  insert into project_areas (space_id, project_id, area_id, project_position, area_position)
    values (sp, pr, ar, 'a0', 'a1') returning id into l;
  perform test.fails_c(format('insert into project_areas (space_id, project_id, area_id) values (%L, %L, %L)', sp, pr, ar),
                       'a project and an area are linked at most once (t5_link_check)', '23505', 'already_linked');
  perform test.fails_c(format('insert into project_areas (space_id, project_id, area_id) values (%L, %L, %L)', sp, pr, other_ar),
                       'a project cannot be linked to an area of another space', '23514', 'cross_space');
  perform test.fails_c(format('insert into project_areas (space_id, project_id, area_id, area_position) values (%L, %L, %L, ''a10'')',
                              sp, pr, ar2),
                       'a link position is a fractional-index key', '23514', 'project_areas_area_position_check');
  update project_areas set area_position = 'a2' where id = l;
  perform test.check((select (project_position, area_position) = ('a0', 'a2') from project_areas where id = l),
                     'a project_areas side position changes alone');
  perform test.fails(format('update project_areas set area_id = %L where id = %L', ar, l),
                     'only the positions of a link can be updated', '42501', 'permission denied');

  insert into item_links (space_id, project_id, item_id) values (sp, pr, t);
  insert into item_links (space_id, area_id, item_id) values (sp, ar, t);
  insert into item_links (space_id, folder_id, item_id, position) values (sp, f, t, 'a5');
  perform test.fails_c(format('insert into item_links (space_id, project_id, item_id) values (%L, %L, %L)', sp, pr, t),
                       'an item is linked to a container at most once (t5_link_check)', '23505', 'already_linked');
  perform test.fails_c(format('insert into item_links (space_id, item_id) values (%L, %L)', sp, t),
                       'an item link needs an owner', '23514', 'item_links_one_owner');
  perform test.fails_c(format('insert into item_links (space_id, project_id, area_id, item_id) values (%L, %L, %L, %L)', sp, pr, ar, t),
                       'an item link has exactly one owner', '23514', 'item_links_one_owner');
  perform test.fails(format('insert into item_links (space_id, project_id) values (%L, %L)', sp, pr),
                     'an item link needs a target (item_id not null)', '23502', 'item_id');
  perform test.fails_c(format('insert into item_links (space_id, project_id, item_id) values (%L, %L, %L)', sp, pr, other_t),
                       'an item cannot be linked to a project of another space', '23514', 'cross_space');
  perform test.fails(format('update item_links set item_id = %L where item_id = %L and project_id = %L', other_t, t, pr),
                     'only the position of an item link can be updated', '42501', 'permission denied');
  perform test.fails(format('update projects set space_id = %L where id = %L', test.id('space_a'), pr),
                     'a project cannot move to another space', '23514', 'space_id is immutable');
  perform set_config('t.link_project', pr::text, false);
  perform set_config('t.link_area', ar::text, false);
  perform set_config('t.link_task', t::text, false);
  perform set_config('t.link_pa', l::text, false);
  perform set_config('t.link_folder', f::text, false);
end $$;

-- a non-member (Dave) sees nothing of the team's PARA tables and links and cannot write them
select test.as_user('d');
do $$
declare sp uuid := test.id('space_team');
begin
  perform test.check((select count(*) from projects where space_id = sp) = 0
                     and (select count(*) from areas where space_id = sp) = 0
                     and (select count(*) from folders where space_id = sp) = 0
                     and (select count(*) from project_areas where space_id = sp) = 0
                     and (select count(*) from item_links where space_id = sp) = 0,
                     'a non-member sees no projects, areas, folders or links of the space');
  perform test.fails(format('insert into projects (space_id, title) values (%L, ''x'')', sp),
                     'a non-member cannot insert projects', '42501', 'row-level security policy');
  perform test.fails(format('insert into areas (space_id, title) values (%L, ''x'')', sp),
                     'a non-member cannot insert areas', '42501', 'row-level security policy');
  perform test.fails(format('insert into folders (space_id, title) values (%L, ''x'')', sp),
                     'a non-member cannot insert folders', '42501', 'row-level security policy');
  perform test.fails(format('insert into project_areas (space_id, project_id, area_id) values (%L, %L, %L)',
                            sp, test.id('link_project'), test.id('link_area')),
                     'a non-member cannot insert project_areas (its ends are invisible: not_found)', 'P0002', 'link end not found');
  perform test.fails(format('insert into item_links (space_id, folder_id, item_id) values (%L, %L, %L)',
                            sp, test.id('link_folder'), test.id('task_team')),
                     'a non-member cannot insert item_links (its ends are invisible: not_found)', 'P0002', 'link end not found');
end $$;

select test.as_user('b');
do $$
declare sp uuid := test.id('space_team');
begin
  perform test.check((select count(*) from project_areas where id = test.id('link_pa')) = 1
                     and (select count(*) from item_links where item_id = test.id('link_task')) = 3,
                     'a viewer reads links');
  perform test.fails(format('insert into item_links (space_id, area_id, item_id) values (%L, %L, %L)',
                            sp, test.id('link_area'), test.id('task_team')),
                     'a viewer cannot link', '42501', 'row-level security policy');
  perform test.zero_rows(format('update project_areas set area_position = ''a3'' where id = %L', test.id('link_pa')),
                         'a viewer cannot reorder links');
  perform test.zero_rows(format('delete from item_links where item_id = %L', test.id('link_task')),
                         'a viewer cannot unlink');
end $$;

select test.as_user('c');
do $$
declare n int;
begin
  update item_links set position = 'a1' where item_id = test.id('link_task') and project_id = test.id('link_project');
  get diagnostics n = row_count;
  perform test.check(n = 1, 'an editor reorders an item link');
  delete from item_links where item_id = test.id('link_task') and area_id = test.id('link_area');
  get diagnostics n = row_count;
  perform test.check(n = 1, 'an editor unlinks');
  perform test.check((select home from documents where id = test.id('link_task')) = 'resources',
                     'unlinking never moves the item');
end $$;

select test.as_admin();
do $$
begin
  delete from documents where id = test.id('link_task');
  perform test.check(not exists (select 1 from item_links where item_id = test.id('link_task')),
                     'deleting an item deletes its links');
  delete from areas where id = test.id('link_area');
  perform test.check(not exists (select 1 from project_areas where id = test.id('link_pa')),
                     'deleting an area deletes its project links');
end $$;
select test.as_user('a');

-- ---------------------------------------------------------------- link rules (t5_link_check) and link_log
-- Team: Alice owner, Bob viewer, Carol editor; Dave is not a member.

select test.as_user('c');
do $$
declare sp uuid := test.id('space_team'); pr uuid; pr2 uuid; ar uuid; ar2 uuid; f uuid; g uuid; sub uuid;
        t uuid; t_in uuid; t_inbox uuid; t_sub uuid; t_sub2 uuid; d uuid; l uuid; lpa uuid; n int;
        t_task uuid; t_event uuid;
begin
  insert into projects (space_id, title) values (sp, 'Rules') returning id into pr;
  insert into projects (space_id, title) values (sp, 'Rules 2') returning id into pr2;
  insert into areas (space_id, title) values (sp, 'Rules') returning id into ar;
  insert into areas (space_id, title) values (sp, 'Rules 2') returning id into ar2;
  insert into folders (space_id, title) values (sp, 'Rules F') returning id into f;
  insert into folders (space_id, title) values (sp, 'Rules G') returning id into g;
  insert into folders (space_id, parent_id, title) values (sp, g, 'Rules Sub') returning id into sub;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Root') returning id)
  insert into documents (id, space_id, home) select _e.id, sp, 'resources' from _e returning id into t;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'In F') returning id)
  insert into documents (id, space_id, home, folder_id) select _e.id, sp, 'resources', f from _e returning id into t_in;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Inbox') returning id)
  insert into documents (id, space_id) select _e.id, sp from _e returning id into t_inbox;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'In Sub') returning id)
  insert into documents (id, space_id, home, folder_id) select _e.id, sp, 'resources', sub from _e returning id into t_sub;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'In Sub 2') returning id)
  insert into documents (id, space_id, home, folder_id) select _e.id, sp, 'resources', sub from _e returning id into t_sub2;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Doc') returning id)
  insert into documents (id, space_id, home) select _e.id, sp, 'resources' from _e returning id into d;
  -- folders link documents only (0008): a task or an event (never in Resources) is refused
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'A task') returning id)
  insert into tasks (id, space_id, home) select _e.id, sp, 'tasks' from _e returning id into t_task;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'event', 'An event') returning id)
  insert into events (id, space_id, home, start_at, end_at, start_local, end_local) select _e.id, sp, 'calendar', now(), now(), localtimestamp, localtimestamp from _e returning id into t_event;
  perform test.fails_c(format('insert into item_links (space_id, folder_id, item_id) values (%L, %L, %L)', sp, f, t_task),
                       'a folder cannot link a task', '23514', 'link_folder_target');
  perform test.fails_c(format('insert into item_links (space_id, folder_id, item_id) values (%L, %L, %L)', sp, f, t_event),
                       'a folder cannot link an event', '23514', 'link_folder_target');
  insert into item_links (space_id, project_id, item_id) values (sp, pr, t_task);
  perform test.check(exists (select 1 from item_links where project_id = pr and item_id = t_task),
                     'a project still links a task');
  delete from item_links where project_id = pr and item_id = t_task;

  -- only project-area and project/area/folder-item pairs exist: other pairs name a missing end
  perform test.fails_c(format('insert into project_areas (space_id, project_id, area_id) values (%L, %L, %L)', sp, pr, pr2),
                       'project-project links do not exist', 'P0002', 'not_found');
  perform test.fails_c(format('insert into project_areas (space_id, project_id, area_id) values (%L, %L, %L)', sp, ar, ar2),
                       'area-area links do not exist', 'P0002', 'not_found');
  perform test.fails_c(format('insert into item_links (space_id, folder_id, item_id) values (%L, %L, %L)', sp, f, g),
                       'folder-folder links do not exist', 'P0002', 'not_found');
  perform test.fails_c(format('insert into item_links (space_id, area_id, item_id) values (%L, %L, %L)', sp, ar, ar2),
                       'an area is not an item target', 'P0002', 'not_found');

  -- folder targets: only items in Resources that do not live directly in that folder
  perform test.fails_c(format('insert into item_links (space_id, folder_id, item_id) values (%L, %L, %L)', sp, f, t_inbox),
                       'a folder cannot link an Inbox item', '23514', 'link_folder_target');
  perform test.fails_c(format('insert into item_links (space_id, folder_id, item_id) values (%L, %L, %L)', sp, f, t_in),
                       'a folder cannot link an item that lives in it', '23514', 'link_folder_target');
  insert into item_links (space_id, folder_id, item_id) values (sp, f, t) returning id into l;
  insert into item_links (space_id, folder_id, item_id) values (sp, f, t_sub);
  insert into item_links (space_id, project_id, item_id) values (sp, pr, t_sub);
  perform test.check((select count(*) from item_links where folder_id = f) = 2,
                     'a folder links items of the Resources root and of other folders');

  -- trashed ends (itself, its folder chain) cannot be linked; existing links stay
  update documents set deleted_at = now() where id = t_sub;
  perform test.fails_c(format('insert into item_links (space_id, area_id, item_id) values (%L, %L, %L)', sp, ar, t_sub),
                       'a trashed item cannot be linked', 'P0002', 'not_found');
  perform test.check((select count(*) from item_links where item_id = t_sub) = 2,
                     'links of an item stay when it is trashed');
  update projects set deleted_at = now() where id = pr2;
  perform test.fails_c(format('insert into project_areas (space_id, project_id, area_id) values (%L, %L, %L)', sp, pr2, ar),
                       'a trashed project cannot be linked', 'P0002', 'not_found');
  perform test.fails_c(format('insert into item_links (space_id, project_id, item_id) values (%L, %L, %L)', sp, pr2, d),
                       'a trashed project cannot link an item', 'P0002', 'not_found');
  update folders set deleted_at = now() where id = g;
  perform test.fails_c(format('insert into item_links (space_id, project_id, item_id) values (%L, %L, %L)', sp, pr, t_sub2),
                       'an item under a trashed folder cannot be linked', 'P0002', 'not_found');
  perform test.fails_c(format('insert into item_links (space_id, folder_id, item_id) values (%L, %L, %L)', sp, sub, d),
                       'a folder under a trashed folder cannot link', 'P0002', 'not_found');
  update folders set deleted_at = null where id = g;
  update documents set home = 'inbox', folder_id = null where id = t;
  perform test.check(exists (select 1 from item_links where id = l), 'a folder link stays when its item moves to the Inbox');

  -- link_log: written on insert and delete, not on a position change; created_by is the user
  insert into project_areas (space_id, project_id, area_id) values (sp, pr, ar) returning id into lpa;
  perform test.check((select count(*) = 1 and bool_and(op = 'linked' and owner_type = 'folder' and owner_id = f
                              and target_type = 'document' and target_id = t and created_by = test.id('c') and space_id = sp)
                        from link_log where link_id = l),
                     'linking writes a linked row to link_log (owner, target, link, author)');
  perform test.check((select count(*) = 1 and bool_and(owner_type = 'project' and owner_id = pr
                              and target_type = 'area' and target_id = ar)
                        from link_log where link_id = lpa),
                     'a project_areas link is logged with the project as owner and the area as target');
  select count(*) into n from link_log;
  update item_links set position = 'a7' where id = l;
  update project_areas set area_position = 'a7' where id = lpa;
  perform test.check((select count(*) from link_log) = n, 'a position change is not logged');
  delete from item_links where id = l;
  perform test.check((select count(*) = 1 and bool_and(created_by = test.id('c')) from link_log
                       where link_id = l and op = 'unlinked'),
                     'unlinking writes an unlinked row to link_log');

  -- version restore never touches links
  update projects set title = 'Rules renamed' where id = pr;
  select count(*) into n from link_log;
  perform restore_revision('project', pr, 1);
  perform test.check((select title from projects where id = pr) = 'Rules'
                     and exists (select 1 from project_areas where id = lpa)
                     and (select count(*) from item_links where project_id = pr) = 1
                     and (select count(*) from link_log) = n,
                     'restoring a project version leaves its links and the link log unchanged');
  update entities set title = 'Root renamed' where id = t;
  set constraints t9_entity_revision immediate;
  perform restore_revision('document', t, 1);
  perform test.check((select count(*) from link_log) = n
                     and not exists (select 1 from item_links where id = l),
                     'restoring an item version does not bring back a removed link');

  -- organizer_app never writes link_log
  perform test.fails(format('insert into link_log (space_id, op, owner_type, owner_id, target_type, target_id, link_id) values (%L, ''linked'', ''project'', %L, ''area'', %L, %L)',
                            sp, pr, ar, lpa),
                     'organizer_app cannot insert into link_log', '42501', 'permission denied');
  perform test.fails(format('update link_log set op = ''unlinked'' where link_id = %L', lpa),
                     'organizer_app cannot update link_log', '42501', 'permission denied');
  perform test.fails(format('delete from link_log where link_id = %L', lpa),
                     'organizer_app cannot delete from link_log', '42501', 'permission denied');
  perform set_config('t.log_link', lpa::text, false);
end $$;

-- created_by of a link is forced to app.user_id (also for the table owner)
select test.as_admin();
do $$
declare sp uuid := test.id('space_team'); pr uuid; ar uuid; l uuid;
begin
  insert into projects (space_id, title) values (sp, 'Forced') returning id into pr;
  insert into areas (space_id, title) values (sp, 'Forced') returning id into ar;
  perform set_config('app.user_id', test.id('c')::text, false);
  insert into project_areas (space_id, project_id, area_id, created_by) values (sp, pr, ar, test.id('a')) returning id into l;
  perform test.check((select created_by from project_areas where id = l) = test.id('c'),
                     'a link''s created_by is app.user_id whatever the insert supplies');
  perform set_config('app.user_id', '', false);
end $$;

-- link_log RLS: viewers read it, non-members do not
select test.as_user('b');
do $$
begin
  perform test.check(exists (select 1 from link_log where link_id = test.id('log_link')), 'a viewer reads the link log');
end $$;
select test.as_user('d');
do $$
begin
  perform test.check(not exists (select 1 from link_log where space_id = test.id('space_team')),
                     'a non-member sees no link log of the space');
end $$;
select test.as_user('a');

-- ---------------------------------------------------------------- trash, visibility, homes (E1, E3)
-- Team: Alice owner, Bob viewer, Carol editor.

do $$
declare sp uuid := test.id('space_team'); p uuid; q uuid; d uuid; t uuid; tp uuid; e uuid; pf uuid;
begin
  insert into folders (space_id, title) values (sp, 'Projects') returning id into p;
  insert into folders (space_id, parent_id, title) values (sp, p, 'Project X') returning id into q;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Spec') returning id)
  insert into documents (id, space_id, home, folder_id) select _e.id, sp, 'resources', q from _e returning id into d;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Build X') returning id)
  insert into documents (id, space_id, home, folder_id) select _e.id, sp, 'resources', q from _e returning id into t;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Plan') returning id)
  insert into documents (id, space_id, home, folder_id) select _e.id, sp, 'resources', p from _e returning id into tp;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'event', 'Kickoff') returning id)
  insert into events (id, space_id, home, start_at, end_at, start_local, end_local) select _e.id, sp, 'calendar', now(), now() + interval '1 hour', localtimestamp, localtimestamp from _e returning id into e;
  insert into folders (space_id, title) values (test.id('space_a'), 'Personal folder') returning id into pf;
  perform set_config('t.folder_p', p::text, false);
  perform set_config('t.folder_q', q::text, false);
  perform set_config('t.doc_q', d::text, false);
  perform set_config('t.doc_x', t::text, false);
  perform set_config('t.doc_plan', tp::text, false);
  perform set_config('t.event_q', e::text, false);
  perform set_config('t.doc_plan_arrived', (select home_changed_at::text from documents where id = tp), false);
  perform test.check(folder_state(p) = 'live' and folder_state(q) = 'live', 'folder_state: live tree');
  perform test.check(folder_state(gen_random_uuid()) is null, 'folder_state: unknown folder is NULL');
  perform test.check(item_is_active('document', t) and item_is_active('document', d) and item_is_active('event', e)
                     and item_is_active('task', test.id('task_team')),
                     'item_is_active: items in a live folder and in the Inbox are active');
  perform test.check(not item_is_active('task', gen_random_uuid()), 'item_is_active: unknown item is not active');
  perform test.fails(format('select item_is_active(''folder'', %L)', p), 'item_is_active takes only item types', '22023');

  perform test.fails(format('update folders set parent_id = %L where id = %L', pf, q),
                     'a folder cannot be moved into another space', '23503', 'folders_space_id_parent_id_fkey');
  perform test.fails(format('insert into folders (space_id, parent_id, title) values (%L, %L, ''x'')', sp, pf),
                     'a folder under a parent of another space gets the FK error, not folder_too_deep',
                     '23503', 'folders_space_id_parent_id_fkey');
  perform test.fails(format('update documents set folder_id = %L where id = %L', pf, t),
                     'a document cannot be moved to a folder of another space', '23503', 'documents_space_id_folder_id_fkey');
  perform test.fails_c(format('update documents set home = ''inbox'' where id = %L', t),
                       'an item in a folder cannot go to the Inbox without leaving the folder', '23514', 'documents_home_check');
  perform test.as_admin();
  delete from folders where id = pf;
  perform test.as_user('a');
end $$;

-- home_changed_at follows home (a later transaction, so now() differs)
do $$
declare tp uuid := test.id('doc_plan'); r revisions;
begin
  update entities set title = 'Plan 2' where id = tp;
  set constraints t9_entity_revision immediate;
  perform test.check((select home_changed_at from documents where id = tp) = current_setting('t.doc_plan_arrived')::timestamptz,
                     'home_changed_at does not change while home stays');
  update documents set home = 'inbox', folder_id = null where id = tp;
  perform test.check((select home_changed_at from documents where id = tp) > current_setting('t.doc_plan_arrived')::timestamptz,
                     'moving an item to another home sets home_changed_at');
  select * into r from revisions where entity_id = tp order by version desc limit 1;
  perform test.check(r.changed_fields = array['folder_id', 'home'],
                     'a home change lists home and folder_id, not home_changed_at: ' || r.changed_fields::text);
  update documents set home = 'resources', folder_id = test.id('folder_p') where id = tp;
end $$;

select test.as_user('c');

do $$
declare sp uuid := test.id('space_team'); p uuid := test.id('folder_p'); q uuid := test.id('folder_q'); r revisions;
begin
  update folders set deleted_at = now() where id = p;
  perform test.check((select deleted_by from folders where id = p) = test.id('c'), 'trashing sets deleted_by to the current user');
  select * into r from revisions where entity_id = p order by version desc limit 1;
  perform test.check(r.op = 'delete' and r.changed_fields = array['deleted_at'],
                     'trashing writes a delete revision listing only deleted_at: ' || r.changed_fields::text);
  perform test.check((select deleted_at from folders where id = q) is null, 'subfolders of a trashed folder are not marked');
  perform test.check(folder_state(p) = 'trashed' and folder_state(q) = 'trashed',
                     'a trashed folder and its subfolders are trashed by folder_state');
  perform test.check(not item_is_active('document', test.id('doc_x')) and not item_is_active('document', test.id('doc_plan'))
                     and not item_is_active('document', test.id('doc_q'))
                     and item_is_active('task', test.id('task_team')) and item_is_active('event', test.id('event_q')),
                     'documents under a trashed folder are hidden; the Inbox and the Calendar are not');
  perform test.check((select count(*) from list_trash(sp) where id = p and entity_type = 'folder' and deleted_by = test.id('c')) = 1
                     and (select count(*) from list_trash(sp) where id = q) = 0,
                     'list_trash lists the trashed folder, not its untouched children');
  update folders set deleted_at = null where id = p;
  perform test.check((select deleted_by from folders where id = p) is null, 'restoring clears deleted_by');
  perform test.check((select op from revisions where entity_id = p order by version desc limit 1) = 'restore',
                     'restoring writes a restore revision');
  perform test.check(item_is_active('document', test.id('doc_x')) and item_is_active('document', test.id('doc_plan'))
                     and folder_state(q) = 'live', 'restoring the folder brings its children back');
end $$;

-- restore_revision brings the parent folder or the home back, under the same rules as a move
do $$
declare p uuid := test.id('folder_p'); q uuid := test.id('folder_q'); t uuid := test.id('doc_x'); n int;
begin
  update folders set parent_id = null where id = q;
  n := restore_revision('folder', q, 1);
  perform test.check((select parent_id from folders where id = q) = p
                     and (select op from revisions where entity_id = q and version = n) = 'restore',
                     'restoring a folder version brings back its parent');
  update folders set parent_id = null where id = q;
  update folders set parent_id = q where id = p;
  perform test.fails_c(format('select restore_revision(''folder'', %L, 1)', q),
                       'restoring a folder under its own descendant is a cycle', '23514', 'cycle');
  update folders set parent_id = null where id = p;
  update folders set parent_id = p where id = q;
  perform test.check((select parent_id from folders where id = q) = p and (select parent_id from folders where id = p) is null,
                     'tree back to root > P > Q');
  update documents set home = 'inbox', folder_id = null where id = t;
  n := restore_revision('document', t, 1);
  perform test.check((select home = 'resources' and folder_id = q from documents where id = t),
                     'restoring an item version brings back its home and folder');
  n := restore_revision('project', test.id('project_launch'), 1);
  perform test.check((select status = 'active' and completed_at is null from projects where id = test.id('project_launch')),
                     'restoring a project version brings back its status');
end $$;

-- L2: a client cannot write created_by, updated_by or deleted_by (column-level UPDATE grants)
do $$
declare tbl text; col text;
begin
  foreach tbl in array array['spaces', 'projects', 'areas', 'folders', 'documents', 'tasks', 'events'] loop
    foreach col in array array['created_by', 'updated_by', 'deleted_by'] loop
      perform test.fails(format('update %I set %I = %L where space_id = %L', tbl, col, test.id('a'), test.id('space_team')),
                         format('organizer_app cannot update %s.%s', tbl, col), '42501', 'permission denied');
    end loop;
  end loop;
  perform test.fails(format('update tasks set home_changed_at = now() where space_id = %L', test.id('space_team')),
                     'organizer_app cannot update home_changed_at', '42501', 'permission denied');
end $$;

-- RLS on the content tables: an editor writes, a viewer only reads
do $$
declare sp uuid := test.id('space_team'); x uuid;
begin
  insert into projects (space_id, title) values (sp, 'Carol project');
  insert into areas (space_id, title) values (sp, 'Carol area');
  insert into folders (space_id, title) values (sp, 'Carol folder') returning id into x;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Carol doc') returning id)
  insert into documents (id, space_id, home, folder_id) select _e.id, sp, 'resources', x from _e;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'event', 'Carol event') returning id)
  insert into events (id, space_id, home, start_at, end_at, start_local, end_local) select _e.id, sp, 'calendar', now(), now(), localtimestamp, localtimestamp from _e;
  perform test.check((select count(*) from projects where title = 'Carol project') + (select count(*) from areas where title = 'Carol area')
                     + (select count(*) from folders where id = x) + (select count(*) from documents where folder_id = x)
                     + (select count(*) from entities where kind = 'event' and title = 'Carol event') = 5,
                     'editor can insert projects, areas, folders, documents and events');
end $$;

do $$
declare n1 int; n2 int; n3 int; n4 int; n5 int;
begin
  update areas set title = 'Carol area 2' where title = 'Carol area';
  get diagnostics n1 = row_count;
  update entities set title = 'Carol doc 2' where title = 'Carol doc';
  get diagnostics n2 = row_count;
  set constraints t9_entity_revision immediate;
  update entities set title = 'Build X 2' where id = test.id('task_team');
  get diagnostics n3 = row_count;
  set constraints t9_entity_revision immediate;
  update entities set title = 'Carol event 2' where title = 'Carol event';
  get diagnostics n4 = row_count;
  set constraints t9_entity_revision immediate;
  update projects set title = 'Carol project 2' where title = 'Carol project';
  get diagnostics n5 = row_count;
  perform test.check(n1 = 1 and n2 = 1 and n3 = 1 and n4 = 1 and n5 = 1,
                     'editor can update projects, areas, documents, tasks and events');
  perform test.check((select updated_by from areas where title = 'Carol area 2') = test.id('c')
                     and (select updated_by from tasks where id = test.id('task_team')) = test.id('c'),
                     'the trigger still sets updated_by without a column grant');
  perform test.zero_rows(format('update spaces set deleted_at = now() where id = %L', test.id('space_team')),
                         'editor cannot trash the space');
  perform test.fails(format('delete from projects where title = ''Carol project 2'''), 'editor cannot hard-delete a project',
                     '42501', 'permission denied');
end $$;

select test.as_user('b');

do $$
declare sp uuid := test.id('space_team');
begin
  perform test.fails(format('insert into projects (space_id, title) values (%L, ''v'')', sp),
                     'viewer cannot insert projects', '42501', 'row-level security policy');
  perform test.fails(format('insert into areas (space_id, title) values (%L, ''v'')', sp),
                     'viewer cannot insert areas', '42501', 'row-level security policy');
  perform test.fails(format('insert into folders (space_id, title) values (%L, ''v'')', sp),
                     'viewer cannot insert folders', '42501', 'row-level security policy');
  perform test.fails(format('insert into entities (space_id, kind, title) values (%L, ''document'', ''v'')', sp),
                     'viewer cannot insert documents', '42501', 'row-level security policy');
  perform test.fails(format('insert into entities (space_id, kind, title) values (%L, ''event'', ''v'')', sp),
                     'viewer cannot insert events', '42501', 'row-level security policy');
  perform test.zero_rows(format('update folders set title = ''v'' where id = %L', test.id('folder_p')), 'viewer cannot update folders');
  perform test.zero_rows(format('update projects set title = ''v'' where id = %L', test.id('project_launch')), 'viewer cannot update projects');
  perform test.zero_rows(format('update entities set title = ''v'' where id = %L', test.id('doc_q')), 'viewer cannot update documents');
  perform test.zero_rows(format('update tasks set deleted_at = now() where id = %L', test.id('task_team')), 'viewer cannot trash tasks');
  perform test.zero_rows(format('update entities set title = ''v'' where id = %L', test.id('event_q')), 'viewer cannot update events');
  perform test.check((select count(*) from list_trash(sp)) >= 0, 'a viewer can list the trash (read only)');
  perform test.fails(format('select delete_forever(''document'', %L)', test.id('doc_x')),
                     'a viewer cannot delete forever', '42501', 'only an owner');
  perform test.fails(format('select * from empty_trash(%L)', sp), 'a viewer cannot empty the trash', '42501', 'only an owner');
  perform test.fails(format('select restore_revision(''document'', %L, 1)', test.id('doc_x')),
                     'viewer cannot restore a version', '42501', 'only owner or editor');
end $$;

-- the owner trashes and restores the whole space
select test.as_user('a');

do $$
declare sp uuid := test.id('space_team');
begin
  update spaces set deleted_at = now() where id = sp;
  perform test.check(not item_is_active('document', test.id('doc_x')) and not item_is_active('task', test.id('task_team'))
                     and not item_is_active('document', test.id('doc_q')),
                     'trashing a space hides all its content (also the Inbox)');
  perform create_invite(sp, 'viewer', 'd@x.io', test.h('tok_trashed'));
end $$;

select test.as_user('d');
select test.fails_c('select accept_invite(test.h(''tok_trashed''))', 'accept: an invite to a trashed space', '22023', 'space_deleted');
select test.fails_c('select inspect_invite(test.h(''tok_trashed''))', 'inspect: an invite to a trashed space', '22023', 'space_deleted');
select test.check(coalesce(test.error_detail('select inspect_invite(test.h(''tok_trashed''))'), '') = '',
                  'space_deleted carries no detail (no space name)');

select test.as_user('a');
do $$
declare sp uuid := test.id('space_team');
begin
  update spaces set deleted_at = null where id = sp;
  perform test.check(item_is_active('document', test.id('doc_x')) and item_is_active('task', test.id('task_team')),
                     'restoring the space brings its content back');
  perform revoke_invite(sp, test.invite_id('tok_trashed'));
end $$;

-- ---------------------------------------------------------------- archive (ADR-021, para-model c)
-- Team: Alice owner, Bob viewer, Carol editor.

select test.as_admin();
do $$
declare t text;
begin
  foreach t in array array['projects', 'areas', 'folders', 'documents', 'tasks', 'events'] loop
    perform test.check(exists (select 1 from information_schema.columns
                                where table_schema = 'public' and table_name = t and column_name = 'archived_at')
                       and exists (select 1 from information_schema.columns
                                    where table_schema = 'public' and table_name = t and column_name = 'archived_by'),
                       t || ' has archived_at and archived_by');
    perform test.check(has_column_privilege('organizer_app', 'public.' || t, 'archived_at', 'update')
                       and not has_column_privilege('organizer_app', 'public.' || t, 'archived_by', 'update'),
                       'organizer_app may update ' || t || '.archived_at but not archived_by');
    perform test.check((select count(*) from pg_trigger where tgrelid = ('public.' || t)::regclass
                          and tgname in ('t1_archived', 't2_archive')) = 2,
                       t || ' has the triggers t1_archived and t2_archive');
  end loop;
  perform test.check(not exists (select 1 from information_schema.columns
                                  where table_schema = 'public' and table_name = 'spaces' and column_name like 'archived%'),
                     'spaces have no archive columns');
  perform test.check(not (select p.prosecdef from pg_proc p where p.oid = 'public.archive_guard()'::regprocedure),
                     'the t1_archived function runs with invoker rights');
end $$;

-- data: Carol (editor) builds a small tree
select test.as_user('c');
do $$
declare sp uuid := test.id('space_team'); f uuid; sub uuid; t uuid; t_f uuid; t_sub uuid; d uuid; pr uuid; ar uuid; ev uuid;
begin
  insert into folders (space_id, title) values (sp, 'Arch F') returning id into f;
  insert into folders (space_id, parent_id, title) values (sp, f, 'Arch Sub') returning id into sub;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Arch inbox task') returning id)
  insert into tasks (id, space_id) select _e.id, sp from _e returning id into t;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Arch in F') returning id)
  insert into documents (id, space_id, home, folder_id) select _e.id, sp, 'resources', f from _e returning id into t_f;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Arch in Sub') returning id)
  insert into documents (id, space_id, home, folder_id) select _e.id, sp, 'resources', sub from _e returning id into t_sub;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Arch doc') returning id)
  insert into documents (id, space_id, home) select _e.id, sp, 'resources' from _e returning id into d;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'event', 'Arch event') returning id)
  insert into events (id, space_id, start_at, end_at, start_local, end_local) select _e.id, sp, now(), now(), localtimestamp, localtimestamp from _e returning id into ev;
  insert into projects (space_id, title) values (sp, 'Arch project') returning id into pr;
  insert into areas (space_id, title) values (sp, 'Arch area') returning id into ar;
  perform set_config('t.arch_f', f::text, false);
  perform set_config('t.arch_sub', sub::text, false);
  perform set_config('t.arch_t', t::text, false);
  perform set_config('t.arch_t_f', t_f::text, false);
  perform set_config('t.arch_t_sub', t_sub::text, false);
  perform set_config('t.arch_d', d::text, false);
  perform set_config('t.arch_ev', ev::text, false);
  perform set_config('t.arch_pr', pr::text, false);
  perform set_config('t.arch_ar', ar::text, false);
end $$;

-- archiving sets archived_by, a revision and the live state; read only afterwards
do $$
declare t uuid := test.id('arch_t'); v int;
begin
  v := (select version from tasks where id = t);
  update tasks set archived_at = now() where id = t;
  perform test.check((select archived_by = test.id('c') and version = v + 1 from tasks where id = t),
                     'archiving sets archived_by to the current user and creates a version');
  perform test.check((select changed_fields = '{archived_at}' from revisions where entity_id = t and version = v + 1),
                     'the archive revision lists only archived_at');
  perform test.check(item_state('task', t) = 'archived' and not item_is_active('task', t),
                     'an archived item is archived (item_state) and not active');
  perform test.fails_c(format('update entities set title = ''x'' where id = %L', t),
                       'an archived item cannot be edited', '55000', 'archived');
  perform test.fails_c(format('update tasks set position = ''a5'' where id = %L', t),
                       'an archived item cannot be moved', '55000', 'archived');
  perform test.fails_c(format('update tasks set archived_at = null, priority = 2 where id = %L', t),
                       'unarchiving cannot change other fields than the home', '55000', 'archived');
  perform test.fails_c(format('select restore_revision(''task'', %L, 1)', t),
                       'restoring a version of an archived object is refused', '55000', 'archived');
  perform set_config('app.system_move', 'on', false);
  perform test.fails_c(format('update tasks set home = ''tasks'' where id = %L', t),
                       'a client setting app.system_move gains nothing', '55000', 'archived');
  perform set_config('app.system_move', '', false);
  -- trashing and restoring an archived row is allowed; it stays archived
  update tasks set deleted_at = now() where id = t;
  perform test.check(item_state('task', t) = 'trashed', 'an archived item in the trash is trashed (trash wins)');
  perform test.fails_c(format('update tasks set deleted_at = null, priority = 2 where id = %L', t),
                       'restoring from the trash cannot change other fields than the home', '55000', 'archived');
  update tasks set deleted_at = null where id = t;
  perform test.check((select archived_at is not null and archived_by = test.id('c') from tasks where id = t),
                     'trashing and restoring an archived item keeps it archived');
  perform test.fails_c(format('update tasks set archived_at = archived_at - interval ''1 day'' where id = %L', t),
                       'archived_at cannot be moved to another time while archived', '55000', 'archived');
  -- unarchive clears archived_by
  update tasks set archived_at = null where id = t;
  perform test.check((select archived_by is null from tasks where id = t) and item_is_active('task', t),
                     'unarchiving clears archived_by and makes the item active again');
end $$;

-- the owner of the tables with app.system_move may move an archived row (purge_trash)
select test.as_admin();
do $$
declare t uuid := test.id('arch_t');
begin
  update tasks set archived_at = now() where id = t;
  perform test.fails_c(format('update tasks set home = ''tasks'' where id = %L', t),
                       'even the table owner cannot move an archived row without app.system_move', '55000', 'archived');
  perform set_config('app.system_move', 'on', true);
  update tasks set home = 'tasks' where id = t;
  perform set_config('app.system_move', '', true);
  perform test.check((select home = 'tasks' from tasks where id = t), 'app.system_move is honoured for the table owner');
  perform set_config('app.system_move', 'on', true);
  perform test.fails_c(format('update entities set title = ''x'' where id = %L', t),
                       'app.system_move exempts only the home fields', '55000', 'archived');
  perform set_config('app.system_move', '', true);
end $$;

-- an archived folder archives its subtree through folder_state; trash wins
select test.as_user('c');
do $$
declare f uuid := test.id('arch_f'); sub uuid := test.id('arch_sub');
begin
  update folders set archived_at = now() where id = f;
  perform test.check(folder_state(f) = 'archived' and folder_state(sub) = 'archived',
                     'folder_state: an archived folder and its subfolders are archived');
  perform test.check(item_state('document', test.id('arch_t_f')) = 'archived' and item_state('document', test.id('arch_t_sub')) = 'archived'
                     and not item_is_active('document', test.id('arch_t_sub')),
                     'items under an archived folder are archived and not active');
  perform test.check((select archived_at is null from documents where id = test.id('arch_t_sub')),
                     'archiving a folder marks only the folder');
  perform test.fails_c(format('update entities set title = ''x'' where id = %L', test.id('arch_t_sub')),
                       'an item under an archived folder is read only', '55000', 'archived');
  perform test.fails_c(format('update folders set title = ''x'' where id = %L', sub),
                       'a subfolder of an archived folder is read only', '55000', 'archived');
  perform test.fails_c(format('update folders set parent_id = null where id = %L', sub),
                       'a subfolder of an archived folder cannot be moved out', '55000', 'archived');
  perform test.fails_c(format('insert into documents (space_id, home, folder_id) values (%L, ''resources'', %L)',
                              test.id('space_team'), sub),
                       'no new item in an archived folder', '55000', 'archived');
  perform test.fails_c(format('insert into folders (space_id, parent_id, title) values (%L, %L, ''x'')', test.id('space_team'), f),
                       'no new subfolder in an archived folder', '55000', 'archived');
  perform test.fails_c(format('update documents set home = ''resources'', folder_id = %L where id = %L', sub, test.id('arch_d')),
                       'no item moves into an archived folder', '55000', 'archived');
  perform test.fails_c(format('update folders set parent_id = %L where id = %L', f, test.id('folder_p')),
                       'no folder moves into an archived folder', '55000', 'archived');
  perform set_config('app.system_move', 'on', false);
  perform test.fails_c(format('update documents set home = ''resources'', folder_id = %L where id = %L', sub, test.id('arch_d')),
                       'a client setting app.system_move still cannot move an item into an archived folder', '55000', 'archived');
  perform set_config('app.system_move', '', false);
  update folders set deleted_at = now() where id = sub;
  perform test.check(folder_state(sub) = 'trashed' and item_state('document', test.id('arch_t_sub')) = 'trashed',
                     'folder_state: trashed wins over archived');
  update folders set deleted_at = null where id = sub;
  -- unarchive of an item whose folder is archived: to the Inbox in the same update
  update documents set archived_at = now() where id = test.id('arch_t_f');
  update documents set archived_at = null, home = 'inbox', folder_id = null where id = test.id('arch_t_f');
  perform test.check((select home = 'inbox' and folder_id is null and archived_at is null from documents where id = test.id('arch_t_f'))
                     and item_is_active('document', test.id('arch_t_f')),
                     'unarchiving an item whose folder is archived moves it to the Inbox in the same update');
  update folders set archived_at = null where id = f;
  perform test.check(folder_state(sub) = 'live' and item_is_active('document', test.id('arch_t_sub')),
                     'unarchiving the folder brings its contents back');
end $$;

-- restore { toInbox: true } of an archived-then-trashed item whose folder is in the trash
do $$
declare f uuid; t uuid;
begin
  insert into folders (space_id, title) values (test.id('space_team'), 'Arch to trash') returning id into f;
  with _e as (insert into entities (space_id, kind, title) values (test.id('space_team'), 'document', 'Arch then trash') returning id)
  insert into documents (id, space_id, home, folder_id) select _e.id, test.id('space_team'), 'resources', f from _e returning id into t;
  update documents set archived_at = now() where id = t;
  update documents set deleted_at = now() where id = t;
  update folders set deleted_at = now() where id = f;
  update documents set deleted_at = null, home = 'inbox', folder_id = null, position = 'a9' where id = t;
  perform test.check((select deleted_at is null and archived_at is not null and home = 'inbox' and folder_id is null
                        from documents where id = t),
                     'restore { toInbox: true } of an archived-then-trashed item: in the Inbox, still archived');
end $$;

-- projects and areas
do $$
declare pr uuid := test.id('arch_pr'); ar uuid := test.id('arch_ar');
begin
  update projects set archived_at = now() where id = pr;
  update areas set archived_at = now() where id = ar;
  perform test.check(entity_state('project', pr) = 'archived' and entity_state('area', ar) = 'archived'
                     and entity_state('folder', test.id('arch_f')) = 'live',
                     'entity_state of archived projects and areas');
  perform test.fails_c(format('update projects set title = ''x'' where id = %L', pr), 'an archived project is read only', '55000', 'archived');
  perform test.fails_c(format('update projects set status = ''completed'', completed_at = now() where id = %L', pr),
                       'an archived project cannot be completed', '55000', 'archived');
  perform test.fails_c(format('update areas set position = ''a7'' where id = %L', ar), 'an archived area cannot be reordered', '55000', 'archived');
  perform test.fails_c(format('select restore_revision(''project'', %L, 1)', pr),
                       'restoring a version of an archived project is refused', '55000', 'archived');
end $$;

-- links: no new link to or from an archived end; removing one is allowed
do $$
declare sp uuid := test.id('space_team'); pr uuid := test.id('arch_pr'); ar uuid := test.id('arch_ar');
        pr2 uuid; ar2 uuid; f uuid; t uuid; l uuid;
begin
  insert into projects (space_id, title) values (sp, 'Arch live project') returning id into pr2;
  insert into areas (space_id, title) values (sp, 'Arch live area') returning id into ar2;
  insert into folders (space_id, title) values (sp, 'Arch link folder') returning id into f;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Arch link task') returning id)
  insert into documents (id, space_id, home) select _e.id, sp, 'resources' from _e returning id into t;
  perform test.fails_c(format('insert into item_links (space_id, project_id, item_id) values (%L, %L, %L)', sp, pr, t),
                       'no link from an archived project', '55000', 'archived');
  perform test.fails_c(format('insert into project_areas (space_id, project_id, area_id) values (%L, %L, %L)', sp, pr2, ar),
                       'no link to an archived area', '55000', 'archived');
  insert into item_links (space_id, area_id, item_id) values (sp, ar2, t) returning id into l;
  update documents set archived_at = now() where id = t;
  perform test.fails_c(format('insert into item_links (space_id, project_id, item_id) values (%L, %L, %L)', sp, pr2, t),
                       'no link to an archived item', '55000', 'archived');
  update folders set archived_at = now() where id = f;
  update documents set archived_at = null where id = t;
  perform test.fails_c(format('insert into item_links (space_id, folder_id, item_id) values (%L, %L, %L)', sp, f, t),
                       'no link from an archived folder', '55000', 'archived');
  update documents set home = 'resources', folder_id = (select id from folders where title = 'Arch Sub' and space_id = sp) where id = t;
  update folders set archived_at = now() where id = test.id('arch_f');
  perform test.fails_c(format('insert into item_links (space_id, project_id, item_id) values (%L, %L, %L)', sp, pr2, t),
                       'no link to an item under an archived folder', '55000', 'archived');
  delete from item_links where id = l;
  perform test.check(not exists (select 1 from item_links where id = l), 'a link to an archived end can be removed');
  update folders set archived_at = null where id in (f, test.id('arch_f'));
  update documents set deleted_at = now() where id = t;
  perform test.fails_c(format('insert into item_links (space_id, project_id, item_id) values (%L, %L, %L)', sp, pr2, t),
                       'a trashed end is still not found', 'P0002', 'not_found');
end $$;

select test.as_admin();
do $$
begin
  perform test.check((select prosrc like '%entity_table(v_owner_type)) using v_owner%'
                             and prosrc like '%entity_table(v_target_type)) using v_target%'
                             and (length(prosrc) - length(replace(prosrc, 'for key share', ''))) / length('for key share') = 2
                        from pg_proc where proname = 'link_check'),
                     't5_link_check locks its owner and its target FOR KEY SHARE before reading their states');
end $$;

-- archive_preview and archive_container (c.3)
select test.as_user('c');
do $$
declare sp uuid := test.id('space_team'); pr uuid; other uuid; other_arch uuid; f uuid;
        u_res uuid; u_inbox uuid; s_task uuid; s_arch uuid; f_only uuid; trashed uuid; r record; v int;
begin
  insert into projects (space_id, title) values (sp, 'Dialog') returning id into pr;
  insert into projects (space_id, title, status, completed_at) values (sp, 'Other (completed)', 'completed', now()) returning id into other;
  insert into areas (space_id, title) values (sp, 'Other archived') returning id into other_arch;
  insert into folders (space_id, title) values (sp, 'Dialog F') returning id into f;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Unique res') returning id)
  insert into documents (id, space_id, home, folder_id) select _e.id, sp, 'resources', f from _e returning id into u_res;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Unique inbox') returning id)
  insert into tasks (id, space_id) select _e.id, sp from _e returning id into u_inbox;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Shared') returning id)
  insert into tasks (id, space_id, home) select _e.id, sp, 'tasks' from _e returning id into s_task;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Shared with archived') returning id)
  insert into tasks (id, space_id, home) select _e.id, sp, 'tasks' from _e returning id into s_arch;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Folder link only') returning id)
  insert into documents (id, space_id, home) select _e.id, sp, 'resources' from _e returning id into f_only;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Trashed') returning id)
  insert into tasks (id, space_id) select _e.id, sp from _e returning id into trashed;
  insert into item_links (space_id, project_id, item_id)
    select sp, pr, x from unnest(array[u_res, u_inbox, s_task, s_arch, f_only, trashed]) x;
  insert into item_links (space_id, project_id, item_id) values (sp, other, s_task);
  insert into item_links (space_id, area_id, item_id) values (sp, other_arch, s_arch);
  insert into item_links (space_id, folder_id, item_id) values (sp, f, f_only);
  update areas set archived_at = now() where id = other_arch;
  update tasks set deleted_at = now() where id = trashed;
  select * into r from archive_preview('project', pr);
  perform test.check(r.unique_count = 4 and r.shared_count = 1,
                     'archive_preview: unique and shared counts (completed projects count, archived areas and folder links do not, trashed items are skipped)');
  perform test.fails(format('select * from archive_preview(''folder'', %L)', f), 'archive_preview takes only projects and areas', '22023');
  v := (select version from projects where id = pr);
  perform test.fails_c(format('select * from archive_container(''project'', %L, %s, ''keep'')', pr, v + 1),
                       'archive_container: baseVersion too high', '22023', 'base_version_ahead');
  update projects set title = 'Dialog 2' where id = pr;
  perform test.fails_c(format('select * from archive_container(''project'', %L, %s, ''keep'')', pr, v),
                       'archive_container: stale baseVersion', '22023', 'base_version_stale');
  perform test.fails(format('select * from archive_container(''project'', %L, %s, ''nope'')', pr, v + 1),
                     'archive_container: unknown action', '22023');
  select * into r from archive_container('project', pr, v + 1, 'keep');
  perform test.check(r.affected = 0 and r.shared = 1, 'archive_container keep: nothing changed, one shared');
  perform test.check((select archived_at is not null and archived_by = test.id('c') from projects where id = pr)
                     and (select home = 'resources' and folder_id = f and archived_at is null from documents where id = u_res)
                     and (select home = 'inbox' and archived_at is null from tasks where id = u_inbox)
                     and (select count(*) from item_links where project_id = pr) = 6,
                     'archive_container keep: the project is archived, items stay where they are, links are kept');
  perform test.fails_c(format('select * from archive_container(''project'', %L, %s, ''keep'')', pr, v + 2),
                       'archive_container: already archived', '55000', 'archived');
  perform set_config('t.dialog_pr', pr::text, false);
  perform set_config('t.dialog_u_res', u_res::text, false);
  perform set_config('t.dialog_u_inbox', u_inbox::text, false);
  perform set_config('t.dialog_s_task', s_task::text, false);
end $$;

do $$
declare sp uuid := test.id('space_team'); pr uuid; ar uuid; a uuid; b uuid; s uuid; r record;
begin
  -- archive: the unique items are archived (one revision each), the shared one is not
  insert into areas (space_id, title) values (sp, 'Dialog area') returning id into ar;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'A') returning id)
  insert into tasks (id, space_id, home) select _e.id, sp, 'tasks' from _e returning id into a;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'B') returning id)
  insert into tasks (id, space_id) select _e.id, sp from _e returning id into b;
  insert into item_links (space_id, area_id, item_id) values (sp, ar, a), (sp, ar, b), (sp, ar, test.id('dialog_s_task'));
  select * into r from archive_container('area', ar, 1, 'archive');
  perform test.check(r.affected = 2 and r.shared = 1, 'archive_container archive: two affected, one shared');
  perform test.check((select archived_at is not null from tasks where id = a) and (select archived_at is not null from tasks where id = b)
                     and (select archived_at is null from tasks where id = test.id('dialog_s_task'))
                     and (select changed_fields = '{archived_at}' from revisions where entity_id = a and version = 2),
                     'archive_container archive: unique items archived with a revision each, shared ones not');
  -- inbox: the unique items move to the Inbox (one revision each)
  insert into projects (space_id, title) values (sp, 'Dialog inbox') returning id into pr;
  insert into folders (space_id, title) values (sp, 'Dialog F2') returning id into s;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'C') returning id)
  insert into documents (id, space_id, home, folder_id) select _e.id, sp, 'resources', s from _e returning id into a;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'D') returning id)
  insert into tasks (id, space_id) select _e.id, sp from _e returning id into b;
  insert into item_links (space_id, project_id, item_id) values (sp, pr, a), (sp, pr, b);
  select * into r from archive_container('project', pr, 1, 'inbox');
  perform test.check(r.affected = 1 and r.shared = 0, 'archive_container inbox: one moved (the Inbox item already is there)');
  perform test.check((select home = 'inbox' and folder_id is null and archived_at is null and version = 2 from documents where id = a)
                     and (select version = 1 from tasks where id = b),
                     'archive_container inbox: the unique Resources item is in the Inbox, active');
end $$;

select test.as_user('b');
select test.fails('select * from archive_container(''area'', (select id from areas where title = ''Arch live area''), 1, ''keep'')',
                  'a viewer cannot archive a project or area', '42501');
select test.zero_rows(format('update documents set archived_at = now() where id = %L', test.id('arch_t_f')), 'a viewer cannot archive an item');

-- live updates: ops archived and unarchived
select test.as_admin();
create or replace function public.organizer_send_notify(p_channel text, p_payload text) returns void
language sql set search_path = pg_catalog, public as $$
  insert into test.notices (channel, payload) values (p_channel, p_payload::jsonb)
$$;
delete from test.notices;
select test.as_user('c');
do $$
declare sp uuid := test.id('space_team'); t uuid := test.id('arch_t_f'); f uuid := test.id('arch_sub');
begin
  update documents set archived_at = now() where id = t;
  perform test.one_notice(test.n('document.archived', t, sp, (select version from documents where id = t)), 'archiving sends document.archived');
  update documents set archived_at = null where id = t;
  perform test.one_notice(test.n('document.unarchived', t, sp, (select version from documents where id = t)), 'unarchiving sends document.unarchived');
  update folders set archived_at = now() where id = f;
  perform test.one_notice(test.n('folder.archived', f, sp, (select version from folders where id = f)), 'archiving a folder sends folder.archived');
  update folders set archived_at = null where id = f;
  perform test.one_notice(test.n('folder.unarchived', f, sp, (select version from folders where id = f)), 'unarchiving a folder sends folder.unarchived');
end $$;
select test.as_admin();
create or replace function public.organizer_send_notify(p_channel text, p_payload text) returns void
language sql set search_path = pg_catalog, public, pg_temp as $$
  select pg_catalog.pg_notify(p_channel, p_payload)
$$;

-- collab: at most viewer for an archived document, and no content store
do $$
declare d uuid := test.id('arch_d');
begin
  perform test.check(collab_check_access(test.id('c'), d) = 'editor', 'collab_check_access: editor on a live document');
  update documents set archived_at = now() where id = d;
  perform test.check(collab_check_access(test.id('c'), d) = 'viewer' and collab_check_access(test.id('a'), d) = 'viewer',
                     'collab_check_access: at most viewer on an archived document, owners included');
  perform test.check(collab_check_access(test.id('d'), d) is null, 'collab_check_access: a non-member still gets nothing');
  perform test.fails(format('select collab_store_document(%L, ''\x01''::bytea, ''[]''::jsonb, '''')', d),
                     'collab_store_document refuses an archived document', 'P0002');
  update documents set archived_at = null where id = d;
  update documents set home = 'resources', folder_id = test.id('arch_sub') where id = d;
  update folders set archived_at = now() where id = test.id('arch_f');
  perform test.check(collab_check_access(test.id('c'), d) = 'viewer', 'collab_check_access: viewer under an archived folder');
  perform test.fails(format('select collab_store_document(%L, ''\x01''::bytea, ''[]''::jsonb, '''')', d),
                     'collab_store_document refuses a document under an archived folder', 'P0002');
  update folders set archived_at = null where id = test.id('arch_f');
  perform set_config('app.system_move', 'on', false);
  perform collab_store_document(d, '\x01'::bytea, '[]'::jsonb, '');
  perform test.check(current_setting('app.system_move') = '', 'collab_store_document clears app.system_move on entry');
  perform set_config('app.system_move', '', false);
  update folders set deleted_at = now() where id = test.id('arch_f');
  perform test.check(collab_check_access(test.id('c'), d) is null, 'collab_check_access: nothing under a trashed folder');
  update folders set deleted_at = null where id = test.id('arch_f');
end $$;

-- collab: the final store of edits made before an archive is accepted (content only: no revision, no
-- new version); edits after the archive time are refused (p_edited_at, step-4 leftover)
do $$
declare d uuid := test.id('arch_d'); v int; v2 int; n int; at timestamptz; fm uuid; gone uuid; pd uuid;
begin
  -- a former member and a deleted account (tombstone) of the space, for the contributor filter below
  insert into users (keycloak_sub, email, idp_name) values ('arch-former', 'arch-former@example.com', 'AF') returning id into fm;
  perform test.add_member(test.id('space_team'), fm, 'editor');
  delete from space_members where space_id = test.id('space_team') and user_id = fm;
  insert into users (keycloak_sub, email, idp_name) values ('arch-gone', 'arch-gone@example.com', 'AG') returning id into gone;
  perform test.add_member(test.id('space_team'), gone, 'editor');
  perform test.delete_account(gone);
  perform test.check((select deleted_at is not null from users where id = gone)
                     and exists (select 1 from space_former_members where space_id = test.id('space_team') and user_id = fm),
                     'setup: a former member and a tombstone of the team space');
  update documents set archived_at = now() - interval '1 minute' where id = d;
  select version into v from documents where id = d;
  select count(*) into n from revisions where entity_id = d;
  at := (select archived_at from documents where id = d);
  perform collab_store_document(d, '\x0f'::bytea, '[{"type":"paragraph","content":"last words"}]', 'last words',
                                at - interval '1 second');
  perform test.check((select plain_text = 'last words' and ydoc = '\x0f'::bytea and version = v from documents where id = d)
                     and (select count(*) from revisions where entity_id = d) = n,
                     'collab_store_document accepts edits made before archived_at: content stored, no revision, no new version');
  -- a checkpoint of the archived document writes nothing and keeps the flag (after the unarchive); null
  -- and non-member contributors are dropped before they could be kept
  v2 := collab_create_checkpoint(d, null, array[test.id('c'), fm, gone, gen_random_uuid(), null]);
  perform test.check(v2 = v
                     and (select version = v and has_unversioned_changes and unversioned_contributor_ids = array[test.id('c')]
                            from documents where id = d)
                     and (select count(*) from revisions where entity_id = d) = n,
                     'collab_create_checkpoint of an archived document: no revision, same version, flag and member contributors kept (a former member, a tombstone, an unknown id and null dropped)');
  -- a tombstone is still the member of its own (trashed) personal space: the live-user guard drops it
  with _e as (insert into entities (space_id, kind, title) values ((select id from spaces where created_by = gone and is_personal), 'document', 'Gone doc') returning id)
  insert into documents (id, space_id) select _e.id, (select id from spaces where created_by = gone and is_personal) from _e returning id into pd;
  perform collab_store_document(pd, '\x01'::bytea, '[]'::jsonb, '');
  update documents set archived_at = now() where id = pd;
  perform collab_create_checkpoint(pd, null, array[gone]);
  perform test.check((select has_unversioned_changes and archived_at is not null and unversioned_contributor_ids = '{}'
                        from documents where id = pd),
                     'collab_create_checkpoint drops a deleted account even where it is still a member (its personal space)');
  -- the stored contributors merged into the checkpoint after the unarchive follow the same rule
  update documents set archived_at = null where id = pd;
  update documents set unversioned_contributor_ids = array[gone] where id = pd;
  v2 := collab_create_checkpoint(pd, null, '{}');
  perform test.check((select (select unversioned_contributor_ids = array[gone] from documents where id = pd) is false
                        and contributor_ids = '{}' and 'content' = any (changed_fields)
                        from revisions where entity_type = 'document' and entity_id = pd and version = v2),
                     'collab_create_checkpoint drops a deleted account from the stored unversioned contributors too');
  perform test.fails(format('select collab_create_checkpoint(%L, null, ''{}'', 1)', d),
                     'collab_create_checkpoint refuses a content restore of an archived document', 'P0002');
  perform collab_store_document(d, '\x10'::bytea, '[]'::jsonb, 'exactly', at);
  perform test.check((select plain_text = 'exactly' from documents where id = d), 'an edit at archived_at itself is accepted');
  perform test.fails(format('select collab_store_document(%L, ''\x11''::bytea, ''[]''::jsonb, ''late'', %L::timestamptz)',
                            d, at + interval '1 millisecond'),
                     'collab_store_document refuses edits made after archived_at', 'P0002');
  -- under an archived folder: the earliest archive time counts
  update documents set archived_at = null where id = d;
  update folders set archived_at = now() - interval '2 minutes' where id = test.id('arch_f');
  perform test.fails(format('select collab_store_document(%L, ''\x12''::bytea, ''[]''::jsonb, ''late'', %L::timestamptz)',
                            d, now() - interval '1 minute'),
                     'collab_store_document refuses edits made after a folder above was archived', 'P0002');
  perform collab_store_document(d, '\x13'::bytea, '[]'::jsonb, 'early', now() - interval '3 minutes');
  perform test.check((select plain_text = 'early' from documents where id = d),
                     'collab_store_document accepts edits made before a folder above was archived');
  update folders set archived_at = null where id = test.id('arch_f');
  v2 := collab_create_checkpoint(d, null, '{}');
  perform test.check(v2 > v and (select count(*) from revisions where entity_id = d and version = v2 and 'content' = any (changed_fields)
                                                        and contributor_ids = array[test.id('c')]) = 1
                     and (select not has_unversioned_changes and unversioned_contributor_ids = '{}' from documents where id = d),
                     'after the unarchive the kept changes are checkpointed with the contributors kept while archived');
  perform test.check(not has_function_privilege('organizer_app', 'document_archive_time(timestamptz, uuid)', 'execute'),
                     'the API roles cannot call document_archive_time');
end $$;

-- a member who leaves stays the assignee of an archived task (D5: nothing changes it)
do $$
declare t uuid;
begin
  with _e as (insert into entities (space_id, kind, title) values (test.id('space_team'), 'task', 'Assigned archived') returning id)
  insert into tasks (id, space_id, home) select _e.id, test.id('space_team'), 'tasks' from _e returning id into t;
  perform test.add_member(test.id('space_team'), test.id('d'), 'editor');
  update tasks set assignee_id = test.id('d') where id = t;
  update tasks set archived_at = now() where id = t;
  delete from space_members where space_id = test.id('space_team') and user_id = test.id('d');
  perform test.check((select assignee_id = test.id('d') and archived_at is not null from tasks where id = t),
                     'an assignee who leaves stays on an archived task');
  update tasks set archived_at = null where id = t;
end $$;

-- account deletion of an assignee of an archived task, and of a task in an archived folder: the
-- tombstone stays the assignee, nothing is written to the archived rows
select test.as_admin();
do $$
declare u uuid; sp uuid := test.id('space_team'); t_arch uuid; t_in uuid; f uuid; at1 timestamptz; at2 timestamptz;
begin
  insert into users (keycloak_sub, email, idp_name) values ('assignee-gone', 'gone@example.com', 'Gone')
    returning id into u;
  perform test.add_member(sp, u, 'editor');
  insert into folders (space_id, title) values (sp, 'Arch assignee F') returning id into f;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Arch assigned') returning id)
  insert into tasks (id, space_id, assignee_id) select _e.id, sp, u from _e returning id into t_arch;
  update tasks set archived_at = now() - interval '1 hour' where id = t_arch;
  update folders set archived_at = now() - interval '1 hour' where id = f;
  select archived_at into at1 from tasks where id = t_arch;
  select archived_at into at2 from folders where id = f;
  perform test.delete_account(u);
  perform test.check((select assignee_id = u and archived_at = at1 from tasks where id = t_arch),
                     'deleting the account of the assignee of an archived task keeps the assignee (a tombstone), the task stays archived');
  perform test.check((select archived_at = at2 from folders where id = f),
                     'deleting the account of an assignee keeps an archived folder archived');
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Arch assigned to Carol') returning id)
  insert into tasks (id, space_id, assignee_id) select _e.id, sp, test.id('c') from _e;
  update tasks set archived_at = now() where id in (select id from entities where title = 'Arch assigned to Carol');
end $$;
select test.as_user('c');
do $$
begin
  perform test.fails_c(format('update tasks set assignee_id = null where id in (select id from entities where title = %L)', 'Arch assigned to Carol'),
                       'organizer_app clearing the assignee of an archived task is refused (exemption is the table owner''s only)',
                       '55000', 'archived');
end $$;
select test.as_admin();

-- purge_trash and archive: archived rows that are not effectively trashed are never purged; in a
-- purged folder, separately trashed (more recent) archived items go to the Inbox and such subfolders
-- to the Resources root
do $$
declare sp uuid := test.id('space_team'); f uuid; sub uuid; t_hidden uuid; t_sep uuid; t_sub uuid; t_old uuid; p_old uuid;
begin
  perform set_config('app.user_id', test.id('c')::text, false);
  insert into folders (space_id, title) values (sp, 'Purge F') returning id into f;
  insert into folders (space_id, parent_id, title) values (sp, f, 'Purge Sub') returning id into sub;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Hidden with F') returning id)
  insert into documents (id, space_id, home, folder_id) select _e.id, sp, 'resources', f from _e returning id into t_hidden;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Trashed separately') returning id)
  insert into documents (id, space_id, home, folder_id) select _e.id, sp, 'resources', f from _e returning id into t_sep;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'In Sub') returning id)
  insert into documents (id, space_id, home, folder_id) select _e.id, sp, 'resources', sub from _e returning id into t_sub;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Archived long ago') returning id)
  insert into tasks (id, space_id) select _e.id, sp from _e returning id into t_old;
  insert into projects (space_id, title) values (sp, 'Archived project long ago') returning id into p_old;
  update tasks set archived_at = now() - interval '400 days' where id = t_old;
  update projects set archived_at = now() - interval '400 days' where id = p_old;
  update documents set archived_at = now() where id in (t_hidden, t_sep);
  update folders set archived_at = now() where id = sub;
  update documents set deleted_at = now() - interval '1 day' where id = t_sep;
  update folders set deleted_at = now() - interval '1 day' where id = sub;
  update folders set deleted_at = now() - interval '40 days' where id = f;
  perform set_config('app.user_id', '', false);
  perform purge_trash(interval '30 days');
  perform test.check(current_setting('app.system_move', true) = '', 'purge_trash clears app.system_move after its moves');
  perform test.check(not exists (select 1 from folders where id = f) and not exists (select 1 from documents where id = t_hidden),
                     'purge_trash removes the folder and the archived item hidden with it');
  perform test.check((select home = 'inbox' and folder_id is null and deleted_at is not null and archived_at is not null
                        from documents where id = t_sep),
                     'purge_trash moves an archived, separately trashed item of a purged folder to the Inbox (still trashed and archived)');
  perform test.check((select position from documents where id = t_sep)
                       > (select max(position) from documents where space_id = sp and home = 'inbox' and id <> t_sep),
                     'purge_trash appends a moved item after the last item of the Inbox');
  perform test.check((select position from folders where id = sub)
                       > (select max(position) from folders where space_id = sp and parent_id is null and id <> sub),
                     'purge_trash appends a detached subfolder at the end of the Resources root');
  perform test.check((select parent_id is null and deleted_at is not null and archived_at is not null from folders where id = sub)
                     and (select folder_id = sub from documents where id = t_sub),
                     'purge_trash detaches an archived, separately trashed subfolder to the Resources root with its contents');
  perform test.check(exists (select 1 from tasks where id = t_old) and exists (select 1 from projects where id = p_old),
                     'purge_trash never deletes archived rows that are not trashed, however old');
end $$;
select test.as_admin();

-- ---------------------------------------------------------------- trash: list, delete forever, empty (para-model d)
-- A fresh space: Alice owner, Bob viewer, Carol editor; Dave is not a member.
select test.as_admin();
do $$
declare sp uuid;
begin
  insert into spaces (title, created_by) values ('Trash space', test.id('a')) returning id into sp;
  perform test.add_member(sp, test.id('b'), 'viewer'); perform test.add_member(sp, test.id('c'), 'editor');
  perform set_config('t.space_tr', sp::text, false);
end $$;

select test.as_user('c');
do $$
declare sp uuid := test.id('space_tr'); f uuid; sub uuid; sub2 uuid; t_hidden uuid; t_sep uuid; t_sub uuid; d_in uuid;
        pr uuid; ar uuid; t_link uuid; t_pct uuid;
begin
  insert into folders (space_id, title) values (sp, 'Big folder') returning id into f;
  insert into folders (space_id, parent_id, title) values (sp, f, 'Nested') returning id into sub;
  insert into folders (space_id, parent_id, title) values (sp, f, 'Trashed sub') returning id into sub2;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Hidden 1') returning id)
  insert into documents (id, space_id, home, folder_id) select _e.id, sp, 'resources', f from _e returning id into t_hidden;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Hidden 2') returning id)
  insert into documents (id, space_id, home, folder_id) select _e.id, sp, 'resources', sub from _e returning id into d_in;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Separately trashed') returning id)
  insert into documents (id, space_id, home, folder_id) select _e.id, sp, 'resources', f from _e returning id into t_sep;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'In trashed sub') returning id)
  insert into documents (id, space_id, home, folder_id) select _e.id, sp, 'resources', sub2 from _e returning id into t_sub;
  insert into projects (space_id, title) values (sp, 'Project 100%_\') returning id into pr;
  insert into areas (space_id, title) values (sp, 'Area') returning id into ar;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Linked inbox task') returning id)
  insert into tasks (id, space_id) select _e.id, sp from _e returning id into t_link;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Percent task') returning id)
  insert into tasks (id, space_id) select _e.id, sp from _e returning id into t_pct;
  insert into project_areas (space_id, project_id, area_id) values (sp, pr, ar);
  insert into item_links (space_id, project_id, item_id) values (sp, pr, t_link);
  insert into item_links (space_id, area_id, item_id) values (sp, ar, t_hidden);
  update documents set archived_at = now() where id = t_sep;
  update folders set archived_at = now() where id = sub2;
  update documents set deleted_at = now() - interval '3 minutes' where id = t_sep;
  update folders set deleted_at = now() - interval '2 minutes' where id = sub2;
  update folders set deleted_at = now() - interval '1 minute' where id = f;
  update projects set deleted_at = now() where id = pr;
  update tasks set deleted_at = now() where id = t_pct;
  perform set_config('t.tr_f', f::text, false);
  perform set_config('t.tr_sub', sub::text, false);
  perform set_config('t.tr_sub2', sub2::text, false);
  perform set_config('t.tr_hidden', t_hidden::text, false);
  perform set_config('t.tr_doc', d_in::text, false);
  perform set_config('t.tr_sep', t_sep::text, false);
  perform set_config('t.tr_tsub', t_sub::text, false);
  perform set_config('t.tr_pr', pr::text, false);
  perform set_config('t.tr_ar', ar::text, false);
  perform set_config('t.tr_link', t_link::text, false);
  perform set_config('t.tr_pct', t_pct::text, false);
end $$;

-- list_trash: viewers read it, by section, with purge_at, items_inside and a literal title search
select test.as_user('b');
do $$
declare sp uuid := test.id('space_tr'); r record;
begin
  perform test.check((select count(*) from list_trash(sp)) = 5,
                     'a viewer lists the trash: only rows with their own deleted_at (5)');
  perform test.check(not exists (select 1 from list_trash(sp) where id in (test.id('tr_hidden'), test.id('tr_doc'), test.id('tr_sub'))),
                     'rows hidden by a trashed folder are not listed separately');
  select * into r from list_trash(sp) where id = test.id('tr_f');
  perform test.check(r.section = 'resources' and trash_items_inside(r.id) = 2 and r.purge_at = r.deleted_at + interval '30 days',
                     'a trashed folder: section resources, purge_at = deleted_at + 30 days, items_inside counts its hidden items (not the separately trashed ones)');
  perform test.check(trash_items_inside(test.id('tr_sub2')) = 1,
                     'trash_items_inside: a separately trashed subfolder counts its own');
  perform test.check((select array_agg(id order by id) from list_trash(sp, 'projects')) = array[test.id('tr_pr')]
                     and (select array_agg(id order by id) from list_trash(sp, 'inbox')) = array[test.id('tr_pct')]
                     and (select count(*) from list_trash(sp, 'resources')) = 3
                     and (select count(*) from list_trash(sp, 'areas')) = 0,
                     'list_trash filters by section');
  perform test.fails(format('select * from list_trash(%L, ''nope'')', sp), 'list_trash refuses an unknown section', '22023');
  perform test.check((select array_agg(id) from list_trash(sp, null, '100%_\')) = array[test.id('tr_pr')]
                     and (select count(*) from list_trash(sp, null, '%')) = 1
                     and (select count(*) from list_trash(sp, null, '_')) = 1
                     and (select count(*) from list_trash(sp, null, 'BIG')) = 1,
                     'the title search is literal (%, _ and \ escaped) and case-insensitive');
end $$;

select test.as_user('d');
select test.fails(format('select * from list_trash(%L)', test.id('space_tr')), 'a non-member cannot list the trash', '42501');
select test.fails_c(format('select delete_forever(''project'', %L)', test.id('tr_pr')),
                    'delete_forever: a non-member gets not_found first', 'P0002', 'not_found');
select test.fails_c(format('select * from empty_trash(%L)', test.id('space_tr')),
                    'empty_trash: a non-member gets not_found first', 'P0002', 'not_found');

select test.as_user('c');
select test.fails(format('select delete_forever(''project'', %L)', test.id('tr_pr')),
                  'an editor cannot delete forever', '42501', 'only an owner');
select test.fails(format('select * from empty_trash(%L)', test.id('space_tr')),
                  'an editor cannot empty the trash', '42501', 'only an owner');

-- a client setting app.system_move gains nothing: an archived row stays read only
do $$
begin
  perform set_config('app.system_move', 'on', false);
  perform test.fails_c(format('update documents set home = ''inbox'', folder_id = null where id = %L', test.id('tr_tsub')),
                       'a client setting app.system_move still cannot move an item of an archived folder', '55000', 'archived');
  perform set_config('app.system_move', '', false);
end $$;

select test.as_admin();
do $$
begin
  perform test.check(not has_function_privilege('organizer_app', 'trash_remove_entry(entity_type, uuid)', 'execute')
                     and not has_function_privilege('organizer_auth', 'trash_remove_entry(entity_type, uuid)', 'execute'),
                     'the API roles cannot call the internal removal directly');
  perform test.check(has_function_privilege('organizer_app', 'delete_forever(entity_type, uuid)', 'execute')
                     and has_function_privilege('organizer_app', 'empty_trash(uuid)', 'execute')
                     and has_function_privilege('organizer_app', 'delete_space_forever(uuid, text)', 'execute')
                     and not has_function_privilege('organizer_auth', 'delete_forever(entity_type, uuid)', 'execute')
                     and not has_function_privilege('organizer_auth', 'empty_trash(uuid)', 'execute')
                     and not has_function_privilege('organizer_auth', 'delete_space_forever(uuid, text)', 'execute'),
                     'delete_forever, empty_trash, delete_space_forever: organizer_app only');
  perform test.check((select bool_and(p.prosecdef and p.proconfig::text like '%search_path=%') from pg_proc p
                       where p.pronamespace = 'public'::regnamespace
                         and p.proname in ('delete_forever', 'empty_trash', 'delete_space_forever', 'purge_trash')),
                     'delete_forever, empty_trash, delete_space_forever, purge_trash are security definer with a pinned search_path');
end $$;

-- delete_forever (owner)
select test.as_user('a');
do $$
declare sp uuid := test.id('space_tr');
begin
  perform test.fails_c(format('select delete_forever(''task'', %L)', test.id('tr_link')),
                       'delete_forever of a live row: not_in_trash', '55000', 'not_in_trash');
  perform test.fails_c(format('select delete_forever(''document'', %L)', test.id('tr_hidden')),
                       'delete_forever of a row only hidden by a trashed folder: not_in_trash', '55000', 'not_in_trash');
  perform test.fails_c(format('select delete_forever(''task'', %L)', gen_random_uuid()),
                       'delete_forever of an unknown row: not_found', 'P0002', 'not_found');
  perform test.fails(format('select delete_forever(''space'', %L)', sp), 'delete_forever refuses a space', '22023');

  -- a project: its links (to an area and an item) cascade; its revisions and link log go with it
  perform delete_forever('project', test.id('tr_pr'));
  perform test.check(not exists (select 1 from projects where id = test.id('tr_pr'))
                     and not exists (select 1 from revisions where entity_id = test.id('tr_pr'))
                     and not exists (select 1 from link_log where owner_id = test.id('tr_pr') or target_id = test.id('tr_pr'))
                     and not exists (select 1 from project_areas where project_id = test.id('tr_pr'))
                     and not exists (select 1 from item_links where project_id = test.id('tr_pr')),
                     'delete_forever removes a project with its links, revisions and link log');
  perform test.check(exists (select 1 from areas where id = test.id('tr_ar')) and exists (select 1 from tasks where id = test.id('tr_link'))
                     and exists (select 1 from link_log where owner_id = test.id('tr_ar')),
                     'delete_forever keeps the other ends and their own link log');

  -- a folder holding an archived, separately trashed item and an archived, separately trashed subfolder
  perform delete_forever('folder', test.id('tr_f'));
  perform test.check(current_setting('app.system_move', true) = '', 'delete_forever clears app.system_move after its moves');
  perform test.check(not exists (select 1 from folders where id in (test.id('tr_f'), test.id('tr_sub')))
                     and not exists (select 1 from documents where id = test.id('tr_hidden'))
                     and not exists (select 1 from documents where id = test.id('tr_doc'))
                     and not exists (select 1 from revisions where entity_id in (test.id('tr_f'), test.id('tr_sub'), test.id('tr_hidden'), test.id('tr_doc')))
                     and not exists (select 1 from link_log where target_id = test.id('tr_hidden')),
                     'delete_forever of a folder removes its subtree and the items hidden with it, with their revisions and link log');
  perform test.check((select home = 'inbox' and folder_id is null and deleted_at is not null and archived_at is not null
                        from documents where id = test.id('tr_sep')),
                     'delete_forever moves an archived, separately trashed item of the folder to the Inbox (still trashed and archived)');
  perform test.check((select parent_id is null and deleted_at is not null and archived_at is not null from folders where id = test.id('tr_sub2'))
                     and (select folder_id = test.id('tr_sub2') from documents where id = test.id('tr_tsub')),
                     'delete_forever detaches an archived, separately trashed subfolder to the Resources root with its contents');
  perform test.check(exists (select 1 from revisions where entity_id = test.id('tr_sep')),
                     'a moved item keeps its revisions');
end $$;

-- empty_trash: everything with its own deleted_at; again a folder with archived, separately trashed content
select test.as_user('c');
do $$
declare sp uuid := test.id('space_tr'); f uuid; sub uuid; t_sep uuid; t_in uuid;
begin
  insert into folders (space_id, title) values (sp, 'Folder 2') returning id into f;
  insert into folders (space_id, parent_id, title) values (sp, f, 'Sub 2') returning id into sub;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Sep 2') returning id)
  insert into documents (id, space_id, home, folder_id) select _e.id, sp, 'resources', f from _e returning id into t_sep;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'In sub 2') returning id)
  insert into documents (id, space_id, home, folder_id) select _e.id, sp, 'resources', sub from _e returning id into t_in;
  update documents set archived_at = now() where id = t_sep;
  update folders set archived_at = now() where id = sub;
  update documents set deleted_at = now() where id = t_sep;
  update folders set deleted_at = now() where id = sub;
  update folders set deleted_at = now() where id = f;
  perform set_config('t.tr2_f', f::text, false);
  perform set_config('t.tr2_in', t_in::text, false);
end $$;

select test.as_user('a');
do $$
declare sp uuid := test.id('space_tr'); r record; before int;
begin
  before := (select count(*) from list_trash(sp));
  select * into r from empty_trash(sp);
  perform test.check(r.deleted = before and r.skipped = '[]'::jsonb,
                     format('empty_trash returns the number removed (%s of %s) and no skipped entries', r.deleted, before));
  perform test.check(current_setting('app.system_move', true) = '', 'empty_trash clears app.system_move');
  perform test.check((select count(*) from list_trash(sp)) = 0
                     and not exists (select 1 from folders where space_id = sp)
                     and not exists (select 1 from documents where id in (test.id('tr_sep'), test.id('tr_tsub'), test.id('tr2_in')))
                     and not exists (select 1 from revisions where entity_id in (test.id('tr2_f'), test.id('tr2_in'), test.id('tr_sep'))),
                     'empty_trash removes every entry, folders with archived, separately trashed content too, and their revisions');
  perform test.check(exists (select 1 from tasks where id = test.id('tr_link')) and exists (select 1 from areas where id = test.id('tr_ar')),
                     'empty_trash keeps live rows');
end $$;

-- purge_trash of a folder holding an archived, separately trashed (older, also due) item and subfolder
select test.as_admin();
do $$
declare sp uuid := test.id('space_tr'); f uuid; sub uuid; t_sep uuid; t_in uuid;
begin
  perform set_config('app.user_id', test.id('c')::text, false);
  insert into folders (space_id, title) values (sp, 'Folder 3') returning id into f;
  insert into folders (space_id, parent_id, title) values (sp, f, 'Sub 3') returning id into sub;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Sep 3') returning id)
  insert into documents (id, space_id, home, folder_id) select _e.id, sp, 'resources', f from _e returning id into t_sep;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'In sub 3') returning id)
  insert into documents (id, space_id, home, folder_id) select _e.id, sp, 'resources', sub from _e returning id into t_in;
  update documents set archived_at = now() where id = t_sep;
  update folders set archived_at = now() where id = sub;
  update documents set deleted_at = now() - interval '50 days' where id = t_sep;
  update folders set deleted_at = now() - interval '45 days' where id = sub;
  update folders set deleted_at = now() - interval '40 days' where id = f;
  perform set_config('app.user_id', '', false);
  perform purge_trash(interval '30 days');
  perform test.check(not exists (select 1 from folders where id in (f, sub)) and not exists (select 1 from documents where id in (t_sep, t_in))
                     and not exists (select 1 from revisions where entity_id in (f, sub, t_sep, t_in)),
                     'purge_trash removes a folder and its archived, separately trashed item and subfolder once all are due');
  perform test.check(current_setting('app.system_move', true) = '', 'purge_trash clears app.system_move');
end $$;

-- delete_space_forever
select test.as_user('a');
do $$
declare sp uuid := test.id('space_tr'); n int;
begin
  perform test.fails_c(format('select delete_space_forever(%L, ''Trash space'')', sp),
                       'delete_space_forever of a live space: not_in_trash', '55000', 'not_in_trash');
  perform test.fails_c(format('select delete_space_forever(%L, ''Personal'')', test.id('space_a')),
                       'delete_space_forever of a personal space (never in the trash): not_in_trash', '55000', 'not_in_trash');
  insert into item_links (space_id, area_id, item_id) values (sp, test.id('tr_ar'), test.id('tr_link'));
  update spaces set deleted_at = now() where id = sp;
end $$;
select test.as_user('c');
select test.fails(format('select delete_space_forever(%L, ''Trash space'')', test.id('space_tr')),
                  'an editor cannot delete a space forever', '42501', 'only an owner');
select test.as_user('d');
select test.fails_c(format('select delete_space_forever(%L, ''Trash space'')', test.id('space_tr')),
                    'delete_space_forever: a non-member gets not_found', 'P0002', 'not_found');
select test.as_user('a');
do $$
declare sp uuid := test.id('space_tr');
begin
  perform test.fails_c(format('select delete_space_forever(%L, ''trash space'')', sp),
                       'the confirmation name is compared exactly (case)', '22023', 'name_mismatch');
  perform test.fails_c(format('select delete_space_forever(%L, ''Trash space '')', sp),
                       'the confirmation name is compared exactly (no trimming)', '22023', 'name_mismatch');
  perform test.check((select count(*) from link_log where space_id = sp) > 0, 'the space has a link log before');
  perform delete_space_forever(sp, 'Trash space');
end $$;
select test.as_admin();
do $$
declare sp uuid := test.id('space_tr');
begin
  perform test.check(not exists (select 1 from spaces where id = sp)
                     and not exists (select 1 from revisions where space_id = sp)
                     and not exists (select 1 from link_log where space_id = sp)
                     and not exists (select 1 from space_members where space_id = sp)
                     and not exists (select 1 from tasks where space_id = sp)
                     and not exists (select 1 from areas where space_id = sp),
                     'delete_space_forever removes the space, its content, revisions, link log and memberships');
end $$;
select test.as_admin();

-- ---------------------------------------------------------------- routines (para-model e, TK-09 to TK-11)
-- A fresh space "Routines": Alice owner, Carol editor, Bob viewer; Dave is not a member.

select test.as_admin();
do $$
declare sp uuid;
begin
  insert into spaces (title, created_by) values ('Routines', test.id('a')) returning id into sp;
  perform test.add_member(sp, test.id('c'), 'editor'); perform test.add_member(sp, test.id('b'), 'viewer');
  perform set_config('t.space_rt', sp::text, false);

  perform test.check(enum_range(null::repeat_mode)::text = '{by_schedule,from_completion,ask}',
                     'repeat_mode is by_schedule, from_completion, ask');
  perform test.check((select array_agg(column_name::text order by column_name) from information_schema.columns
                       where table_schema = 'public' and table_name = 'tasks' and column_name like 'repeat%')
                     = '{repeat_count,repeat_mode,repeat_rule,repeat_start}',
                     'tasks have repeat_rule, repeat_start, repeat_mode, repeat_count');
  perform test.check((select count(*) filter (where valid) > 0 and count(*) filter (where not valid) > 0
                        from test.rrule_vectors),
                     'the shared RRULE vectors are loaded (valid and invalid cases)');
  perform test.check((select bool_and(coalesce(is_valid_rrule(rule), false) = valid) from test.rrule_vectors),
                     'is_valid_rrule agrees with every shared RRULE vector (rrule-vectors.json)');
  perform test.check(not is_valid_rrule(null), 'is_valid_rrule(null) is false');
end $$;

select test.as_user('a');
do $$
declare sp uuid := test.id('space_rt'); t uuid; d uuid; c1 uuid; c2 uuid; v int; n int;
begin
  perform test.fails_c(format('with _e as (insert into entities (space_id, kind, title) values (%1$L, ''task'', ''x'') returning id) insert into tasks (id, space_id, repeat_rule) select _e.id, %1$L, ''FREQ=DAILY'' from _e', sp),
                       'a rule needs repeat_start', '23514', 'routine_needs_start');
  perform test.fails_c(format('with _e as (insert into entities (space_id, kind, title) values (%1$L, ''task'', ''x'') returning id) insert into tasks (id, space_id, repeat_rule, repeat_start) select _e.id, %1$L, ''FREQ=HOURLY'', ''2027-01-01'' from _e', sp),
                       'an invalid rule is rejected by the CHECK', '23514', 'tasks_repeat_rule_check');
  -- grants: repeat_count and task_completions are not the app's to write
  perform test.fails(format('insert into tasks (space_id, repeat_count) values (%L, 3)', sp),
                     'organizer_app cannot insert repeat_count', '42501', 'permission denied');

  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Water plants') returning id)
  insert into tasks (id, space_id, due_date, repeat_rule, repeat_start) select _e.id, sp, '2027-01-01', 'FREQ=DAILY', '2027-01-01' from _e returning id into t;
  perform set_config('t.rt_task', t::text, false);
  perform test.check((select repeat_count = 0 and repeat_mode = 'by_schedule' and version = 1 from tasks where id = t),
                     'a new routine has repeat_count 0 and mode by_schedule');
  perform test.fails(format('update tasks set repeat_count = 5 where id = %L', t),
                     'organizer_app cannot update repeat_count', '42501', 'permission denied');
  perform test.fails(format('insert into task_completions (space_id, task_id, before_state, task_version) values (%L, %L, ''{}'', 1)', sp, t),
                     'organizer_app cannot insert task_completions', '42501', 'permission denied');

  -- PATCH done on a routine: use_complete, also with the forged completion marker
  perform test.fails_c(format('update tasks set status = ''done'', completed_at = now() where id = %L', t),
                       'a routine cannot be set done by an update', '23514', 'use_complete');
  perform set_config('app.completing', 'on', false);
  perform test.fails_c(format('update tasks set status = ''done'', completed_at = now() where id = %L', t),
                       'app.completing set by organizer_app has no effect', '23514', 'use_complete');
  perform set_config('app.completing', '', false);
  perform test.fails_c(format('with _e as (insert into entities (space_id, kind, title) values (%1$L, ''task'', ''x'') returning id) insert into tasks (id, space_id, status, completed_at, repeat_rule, repeat_start) select _e.id, %1$L, ''done'', now(), ''FREQ=DAILY'', ''2027-01-01'' from _e', sp),
                       'a routine cannot be inserted done', '23514', 'use_complete');
  update tasks set status = 'done', completed_at = now(), repeat_rule = null where id = t;
  perform test.check((select status = 'done' and repeat_rule is null from tasks where id = t),
                     'done together with stopping the rule is allowed');
  update tasks set repeat_rule = 'FREQ=DAILY' where id = t;
  perform test.check((select status = 'done' and repeat_rule = 'FREQ=DAILY' from tasks where id = t),
                     'setting a rule on a task that is already done is allowed (status unchanged)');
  update tasks set status = 'todo', completed_at = null where id = t;
  select version into v from tasks where id = t;
  perform set_config('t.rt_v0', v::text, false);

  -- complete_task: version checks, not a routine
  perform test.fails_c(format('select complete_task(%L, %s, ''2027-01-02'', false)', t, v - 1),
                       'complete_task with a stale baseVersion', '22023', 'base_version_stale');
  perform test.fails_c(format('select complete_task(%L, %s, ''2027-01-02'', false)', t, v + 1),
                       'complete_task with a baseVersion ahead', '22023', 'base_version_ahead');
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Plain') returning id)
  insert into tasks (id, space_id) select _e.id, sp from _e returning id into d;
  c1 := complete_task(d, 1, null, false);
  perform test.check((select status = 'done' and completed_at is not null and repeat_count = 0
                        from tasks where id = d)
                     and exists (select 1 from task_completions where id = c1 and task_id = d and next_due_date is null),
                     'complete_task on a one-off task sets done and logs a completion');

  c1 := complete_task(t, v, '2027-01-02', false);
  perform test.check((select due_date = '2027-01-02' and status = 'todo' and completed_at is null
                             and repeat_count = 1 and version = v + 1 from tasks where id = t),
                     'complete_task moves the due date, keeps todo and counts the completion');
  perform test.check((select due_date = '2027-01-01' and next_due_date = '2027-01-02' and task_version = v + 1
                             and completed_by = test.id('a') and completed_at = now()
                             and before_state = jsonb_build_object('status', 'todo', 'due_date', '2027-01-01',
                                  'completed_at', null, 'repeat_rule', 'FREQ=DAILY', 'repeat_start', '2027-01-01',
                                  'repeat_count', 0)
                        from task_completions where id = c1),
                     'the completion row holds the dates, the author, the version and the state before');
  perform test.check((select count(*) = 1 and bool_and(changed_fields = '{due_date,repeat_count}')
                        from revisions where entity_id = t and version = v + 1),
                     'one revision per completion (changed due_date, repeat_count)');

  c2 := complete_task(t, v + 1, null, false);
  perform test.check((select due_date is null and status = 'todo' and repeat_rule is not null and repeat_count = 2
                        from tasks where id = t),
                     'a completion to "No date" keeps the routine without a due date');

  -- undo: only the latest and only at its version
  perform test.fails_c(format('select undo_task_completion(%L, %L, %s)', t, c1, v + 2),
                       'undo of a completion that is not the latest', '22023', 'base_version_stale');
  perform test.fails_c(format('select undo_task_completion(%L, %L, %s)', t, c2, v + 1),
                       'undo with a stale baseVersion', '22023', 'base_version_stale');
  perform test.fails_c(format('select undo_task_completion(%L, %L, %s)', t, gen_random_uuid(), v + 2),
                       'undo of an unknown completion', 'P0002', 'not_found');
  perform test.fails_c(format('select undo_task_completion(%L, %L, %s)', d, c2, 1),
                       'undo of a completion of another task', 'P0002', 'not_found');
  perform set_config('t.rev_md5', (select md5(string_agg(x::text, '|' order by x.version))
                                     from revisions x where x.entity_id = t), false);
  n := undo_task_completion(t, c2, v + 2);
  -- the Activity feed marker (0004, ADR-028): only on the undo's own revision; older rows unchanged
  perform test.check((select md5(string_agg(x::text, '|' order by x.version)) from revisions x
                       where x.entity_id = t and x.version < v + 3) = current_setting('t.rev_md5')
                     and (select array_agg(x.version order by x.version) from revisions x
                           where x.entity_id = t and x.undid_version is not null) = array[v + 3]
                     and (select undid_version = v + 2 from revisions where entity_id = t and version = v + 3),
                     'undo_task_completion sets undid_version only on its new revision; older revisions unchanged');
  perform test.fails(format('update revisions set undid_version = 1 where entity_id = %L', t),
                     'organizer_app cannot update revisions.undid_version', '42501');
  perform test.fails(format('insert into undo_marks values (txid_current(), %L, 1)', t),
                     'organizer_app cannot forge an undo mark', '42501');
  perform test.fails('select 1 from undo_marks', 'organizer_app cannot read undo_marks', '42501');
  perform test.check(n = v + 3 and (select due_date = '2027-01-02' and repeat_count = 1 and version = v + 3
                                     from tasks where id = t)
                     and not exists (select 1 from task_completions where id = c2)
                     and exists (select 1 from revisions where entity_id = t and version = v + 3),
                     'undo restores the state before as a new version and deletes the completion row');
  update entities set title = 'Water the plants' where id = t;
  set constraints t9_entity_revision immediate;
  perform test.fails_c(format('select undo_task_completion(%L, %L, %s)', t, c1, v + 4),
                       'undo after another edit of the task (version moved on)', '22023', 'base_version_stale');

  -- the final completion (the API found the rule ended): done, rule cleared, logged, undoable
  c2 := complete_task(t, v + 4, null, true);
  perform test.check((select status = 'done' and completed_at is not null and repeat_rule is null
                             and repeat_count = 2 and due_date = '2027-01-02' from tasks where id = t)
                     and (select next_due_date is null from task_completions where id = c2),
                     'an ending completion sets done, clears the rule and logs next_due_date null');
  perform undo_task_completion(t, c2, v + 5);
  perform test.check((select status = 'todo' and completed_at is null and repeat_rule = 'FREQ=DAILY'
                             and repeat_count = 1 from tasks where id = t),
                     'undoing the final completion brings the routine back');

  -- changing the rule or its start resets repeat_count
  update tasks set repeat_mode = 'ask' where id = t;
  perform test.check((select repeat_count = 1 from tasks where id = t), 'changing the mode keeps repeat_count');
  update tasks set repeat_start = '2027-01-02' where id = t;
  perform test.check((select repeat_count = 0 from tasks where id = t), 'changing repeat_start resets repeat_count');
  select version into v from tasks where id = t;
  perform complete_task(t, v, '2027-01-03', false);
  update tasks set repeat_rule = 'FREQ=WEEKLY' where id = t;
  perform test.check((select repeat_count = 0 from tasks where id = t), 'changing repeat_rule resets repeat_count');

  -- restore_revision restores the rule fields and the due date, never completion rows
  select count(*) into n from task_completions where task_id = t;
  perform restore_revision('task', t, 1);
  perform test.check((select repeat_rule = 'FREQ=DAILY' and repeat_start = '2027-01-01' and repeat_mode = 'by_schedule'
                             and due_date = '2027-01-01' and repeat_count = 0 from tasks where id = t)
                     and (select count(*) from task_completions where task_id = t) = n,
                     'restore_revision restores repeat_rule, repeat_start, repeat_mode, due_date; completions stay');
  perform test.check((select bool_and(f = any (changed_fields)) from revisions, unnest(array['repeat_rule', 'repeat_start', 'repeat_mode', 'due_date']) f
                       where entity_id = t and version = (select version from tasks where id = t)),
                     'the restore revision lists the rule fields it changed (changed_fields_since sees them)');

  -- archived: read only
  update tasks set archived_at = now() where id = t;
  select version into v from tasks where id = t;
  perform test.fails_c(format('select complete_task(%L, %s, ''2027-01-05'', false)', t, v),
                       'complete_task on an archived task', '55000', 'archived');
  update tasks set archived_at = null where id = t;
end $$;

-- viewer reads the log but cannot complete; a non-member sees nothing; organizer_auth cannot call
select test.as_user('b');
do $$
declare t uuid := test.id('rt_task'); v int;
begin
  perform test.check((select count(*) from task_completions where task_id = t) >= 1,
                     'a viewer reads the completions of the space');
  select version into v from tasks where id = t;
  perform test.fails(format('select complete_task(%L, %s, ''2027-01-05'', false)', t, v),
                     'a viewer cannot complete a routine', '42501');
  perform test.fails(format('delete from task_completions where task_id = %L', t),
                     'organizer_app cannot delete completions', '42501', 'permission denied');
  perform test.fails(format('update task_completions set due_date = null where task_id = %L', t),
                     'organizer_app cannot update completions', '42501', 'permission denied');
end $$;
select test.as_user('d');
do $$
declare t uuid := test.id('rt_task');
begin
  perform test.check((select count(*) from task_completions) = 0, 'a non-member reads no completions');
  perform test.fails_c(format('select complete_task(%L, 1, ''2027-01-05'', false)', t),
                       'a non-member completing a task gets not_found', 'P0002', 'not_found');
end $$;
select test.as_user('c');
do $$
declare t uuid := test.id('rt_task'); v int;
begin
  select version into v from tasks where id = t;
  perform complete_task(t, v, '2027-01-02', false);
  perform test.check((select completed_by = test.id('c') from task_completions where task_id = t
                       order by task_version desc limit 1),
                     'an editor completes a routine');
end $$;
select test.as_admin();
select test.check(not has_function_privilege('organizer_auth', 'complete_task(uuid, int, date, boolean)', 'execute')
                  and not has_function_privilege('organizer_auth', 'undo_task_completion(uuid, uuid, int)', 'execute')
                  and has_function_privilege('organizer_app', 'complete_task(uuid, int, date, boolean)', 'execute'),
                  'organizer_app, not organizer_auth, executes complete_task and undo_task_completion');
select test.check((select confdeltype = 'n' from pg_constraint
                    where conrelid = 'task_completions'::regclass and contype = 'f'
                      and confrelid = 'users'::regclass),
                  'a completion keeps its row when its author''s account is deleted (completed_by set null)');

-- delete forever (and the space) take the completions with the task
select test.as_user('a');
do $$
declare t uuid := test.id('rt_task'); sp uuid := test.id('space_rt'); t2 uuid; v int;
begin
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Second') returning id)
  insert into tasks (id, space_id, due_date, repeat_rule, repeat_start) select _e.id, sp, '2027-01-01', 'FREQ=DAILY', '2027-01-01' from _e returning id into t2;
  perform complete_task(t2, 1, '2027-01-02', false);
  update tasks set deleted_at = now() where id = t;
  -- a marker forged before calling another security definer function is cleared there
  perform set_config('app.completing', 'on', false);
  perform delete_forever('task', t);
  perform test.check(current_setting('app.completing') = '',
                     'delete_forever clears a forged app.completing on entry');
  perform set_config('app.completing', '', false);
  perform test.check(not exists (select 1 from task_completions where task_id = t)
                     and exists (select 1 from task_completions where task_id = t2),
                     'delete_forever of a task deletes its completions');
  update tasks set deleted_at = now() where id = t2;
  perform empty_trash(sp);
  perform test.check(not exists (select 1 from task_completions where task_id = t2),
                     'empty_trash deletes the completions of the tasks it removes');
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Third') returning id)
  insert into tasks (id, space_id, due_date, repeat_rule, repeat_start) select _e.id, sp, '2027-01-01', 'FREQ=DAILY', '2027-01-01' from _e returning id into t2;
  perform complete_task(t2, 1, '2027-01-02', false);
  perform set_config('t.rt_old', t2::text, false);
end $$;
select test.as_admin();
do $$
declare sp uuid := test.id('space_rt'); t uuid := test.id('rt_old'); u uuid; t3 uuid;
begin
  update tasks set deleted_at = now() - interval '40 days' where id = t;
  perform purge_trash(interval '35 days');
  perform test.check(not exists (select 1 from task_completions where task_id = t),
                     'purge_trash deletes the completions of the tasks it removes');
  -- account deletion: the completions of a shared space's task stay, completed_by the tombstone
  insert into users (keycloak_sub, email, idp_name) values ('sub-rt', 'rt@x.io', 'Rita') returning id into u;
  perform test.add_member(sp, u, 'editor');
  perform set_config('app.user_id', u::text, true);
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Rita''s') returning id)
  insert into tasks (id, space_id, due_date, repeat_rule, repeat_start) select _e.id, sp, '2027-01-01', 'FREQ=DAILY', '2027-01-01' from _e returning id into t3;
  perform complete_task(t3, 1, '2027-01-02', false);
  perform set_config('app.user_id', '', true);
  perform test.delete_account(u);
  perform test.check((select count(*) = 1 and bool_and(completed_by = u) from task_completions where task_id = t3),
                     'account deletion keeps the completions in a shared space, completed_by the tombstone');
end $$;
select test.as_user('a');
do $$
declare sp uuid := test.id('space_rt');
begin
  update spaces set deleted_at = now() where id = sp;
  perform delete_space_forever(sp, 'Routines');
end $$;
select test.as_admin();
select test.check(not exists (select 1 from task_completions where space_id = test.id('space_rt')),
                  'delete_space_forever deletes the completions of the space');

-- ---------------------------------------------------------------- feed, maintenance

do $$
begin
  perform test.check((select count(*) from revisions where space_id = test.id('space_team')) >= 5,
                     'activity feed reads revisions by (space_id, created_at)');
end $$;

select test.as_admin();

-- trash purge removes records and their versions, keeps everything else
do $$
declare t uuid; young uuid; pr uuid; ar uuid; old_space uuid; old_task uuid;
begin
  select id into t from entities where kind = 'task' and title = 'by Carol';
  update tasks set deleted_at = now() - interval '40 days' where id = t;
  with _e as (insert into entities (space_id, kind, title) values (test.id('space_team'), 'task', 'trashed recently') returning id)
  insert into tasks (id, space_id, deleted_at) select _e.id, test.id('space_team'), now() - interval '10 days' from _e returning id into young;
  -- folder P trashed long ago: purge removes it with its subfolder and every item in them (doc_plan
  -- and doc_x are not trashed themselves)
  -- links between ends that are trashed later: purge must not fail on them or on link_log
  insert into projects (space_id, title) values (test.id('space_team'), 'Old project') returning id into pr;
  insert into areas (space_id, title) values (test.id('space_team'), 'Old area') returning id into ar;
  insert into project_areas (space_id, project_id, area_id) values (test.id('space_team'), pr, ar);
  insert into item_links (space_id, project_id, item_id) values (test.id('space_team'), pr, test.id('doc_plan'));
  update projects set deleted_at = now() - interval '40 days' where id = pr;
  update areas set deleted_at = now() - interval '40 days' where id = ar;
  update folders set deleted_at = now() - interval '40 days' where id = test.id('folder_p');
  -- a trashed space with a folder, an item, a project linked to it, and its link log
  insert into spaces (title, created_by) values ('Old space', test.id('a')) returning id into old_space;
  insert into folders (space_id, title) values (old_space, 'F');
  with _e as (insert into entities (space_id, kind, title) values (old_space, 'document', 'In old space') returning id)
  insert into documents (id, space_id, home, folder_id) select _e.id, old_space, 'resources', (select id from folders where space_id = old_space) from _e returning id into old_task;
  insert into projects (space_id, title) values (old_space, 'Old space project');
  insert into item_links (space_id, project_id, item_id)
    values (old_space, (select id from projects where space_id = old_space), old_task);
  update spaces set deleted_at = now() - interval '40 days' where id = old_space;
  perform purge_trash(interval '30 days');
  perform test.check(not exists (select 1 from project_areas where project_id = pr)
                     and not exists (select 1 from item_links where project_id = pr or space_id = old_space)
                     and not exists (select 1 from link_log where space_id = old_space),
                     'purge_trash removes links with their ends and the link log of a deleted space');
  -- D31: the link log of a purged object goes with it (as owner and as target); removing its links
  -- is not logged as unlinks
  perform test.check(not exists (select 1 from link_log where owner_id in (pr, ar) or target_id in (pr, ar)),
                     'purge_trash removes the link log of purged objects and logs no unlinks');
  perform test.check(not exists (select 1 from link_log where target_id = test.id('doc_plan')),
                     'purge_trash removes the link log of items purged with their folder');
  perform test.check(exists (select 1 from tasks where id = young), 'purge_trash keeps items trashed more recently than the interval');
  perform test.check(not exists (select 1 from folders where id in (test.id('folder_p'), test.id('folder_q')))
                     and not exists (select 1 from documents where id in (test.id('doc_plan'), test.id('doc_x')))
                     and not exists (select 1 from documents where id = test.id('doc_q'))
                     and not exists (select 1 from revisions where entity_id in (test.id('folder_p'), test.id('folder_q'),
                                     test.id('doc_x'), test.id('doc_plan'), test.id('doc_q'))),
                     'purge_trash removes an old trashed folder with its subfolders, items and versions');
  perform test.check(not exists (select 1 from projects where id = pr) and not exists (select 1 from areas where id = ar)
                     and not exists (select 1 from revisions where entity_id in (pr, ar)),
                     'purge_trash removes old trashed projects and areas with their versions');
  perform test.check(not exists (select 1 from spaces where id = old_space) and not exists (select 1 from documents where id = old_task)
                     and not exists (select 1 from revisions where space_id = old_space),
                     'purge_trash removes an old trashed space with its folders, items and revisions');
  perform test.check(exists (select 1 from spaces where id = test.id('space_team')), 'purge_trash keeps the live space');
  perform test.check(not exists (select 1 from tasks where id = t) and not exists (select 1 from revisions where entity_id = t),
                     'purge removes old trashed records together with their versions');
  perform test.check(exists (select 1 from tasks where id = test.id('task')), 'purge keeps live records');
end $$;

-- restore of an item version whose folder was deleted forever: the item goes to the Inbox; a folder
-- that still exists (also in the trash) is kept (the API answers 409 parent_trashed before calling)
do $$
declare sp uuid := test.id('space_team'); f uuid; g uuid; t uuid; n int;
begin
  perform set_config('app.user_id', test.id('a')::text, false);
  insert into folders (space_id, title) values (sp, 'Doomed') returning id into f;
  insert into folders (space_id, title) values (sp, 'Kept') returning id into g;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Survivor') returning id)
  insert into documents (id, space_id) select _e.id, sp from _e returning id into t;
  update documents set home = 'resources', folder_id = f where id = t;        -- v2: in Doomed
  update documents set home = 'resources', folder_id = g where id = t;        -- v3: in Kept
  update documents set home = 'inbox', folder_id = null where id = t;         -- v4: Inbox
  perform set_config('app.user_id', '', false);
  update folders set deleted_at = now() - interval '40 days' where id = f;
  perform purge_trash(interval '30 days');
  perform test.check(not folder_exists(f) and folder_exists(g), 'folder_exists tells a purged folder from a live one');
  perform test.as_user('a');
  update entities set title = 'Survivor 2' where id = t;                     -- v5
  set constraints t9_entity_revision immediate;
  n := restore_revision('document', t, 2);
  perform test.check((select d.home = 'inbox' and d.folder_id is null and e.title = 'Survivor' and d.version = n from documents d join entities e on e.id = d.id where d.id = t)
                     and (select restored_from = 2 from revisions where entity_id = t and version = n),
                     'restoring an item version whose folder was deleted forever restores it into the Inbox');
  perform test.as_admin();
  update folders set deleted_at = now() where id = g;
  perform test.as_user('a');
  n := restore_revision('document', t, 3);
  perform test.check((select home = 'resources' and folder_id = g from documents where id = t),
                     'restore_revision keeps a snapshot folder that still exists in the trash');
  perform test.as_admin();
  update folders set deleted_at = null where id = g;
end $$;

-- a task or event snapshot from Resources (before 0008) restores into its kind's home, without a folder
do $$
declare sp uuid := test.id('space_team'); f uuid; t uuid; e uuid; n int;
begin
  perform set_config('app.user_id', test.id('a')::text, false);
  insert into folders (space_id, title) values (sp, 'Old home') returning id into f;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Old snapshot task') returning id)
  insert into tasks (id, space_id, home) select _e.id, sp, 'tasks' from _e returning id into t;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'event', 'Old snapshot event') returning id)
  insert into events (id, space_id, home, start_at, end_at, start_local, end_local) select _e.id, sp, 'calendar', now(), now(), localtimestamp, localtimestamp from _e returning id into e;
  update tasks set home = 'inbox' where id = t;
  update events set home = 'inbox' where id = e;
  perform set_config('app.user_id', '', false);
  update revisions set snapshot = snapshot || jsonb_build_object('home', 'resources', 'folder_id', f)
   where entity_id in (t, e) and version = 1;
  perform test.as_user('a');
  n := restore_revision('task', t, 1);
  perform test.check((select home = 'tasks' and folder_id is null from tasks where id = t),
                     'restoring a task snapshot from a folder restores it into Tasks');
  n := restore_revision('event', e, 1);
  perform test.check((select home = 'calendar' and folder_id is null from events where id = e),
                     'restoring an event snapshot from a folder restores it into the Calendar');
  perform test.as_admin();
end $$;
select test.as_admin();

-- position_after matches npm fractional-indexing generateKeyBetween(key, null)
do $$
declare pair text[];
begin
  foreach pair slice 1 in array array[['a0','a1'],['a1','a2'],['az','b00'],['aZ','aa'],['a9','aA'],['Zz','a0'],
                                       ['Z0','Z1'],['Yzz','Z0'],['b0z','b10'],['bzz','c000'],['a0V','a1']] loop
    perform test.check(position_after(pair[1]) = pair[2], format('position_after(%s) = %s', pair[1], pair[2]));
  end loop;
  perform test.check(position_after(null) = 'a0' and position_after('a00') = 'a0', 'position_after of nothing or an invalid key is a0');
end $$;

-- a folder version whose parent was deleted forever (or is invisible) is restored to the Resources root
do $$
declare sp uuid := test.id('space_team'); p uuid; f uuid; n int; other uuid;
begin
  perform test.as_admin();
  insert into folders (space_id, title) values (sp, 'Old parent') returning id into p;
  insert into folders (space_id, parent_id, title) values (sp, p, 'Moved out') returning id into f;  -- v1 under P
  update folders set parent_id = null where id = f;                                                  -- v2 root
  update folders set title = 'Moved out 2' where id = f;                                             -- v3
  update folders set deleted_at = now() - interval '40 days' where id = p;
  perform purge_trash(interval '30 days');
  perform test.as_user('a');
  n := restore_revision('folder', f, 1);
  perform test.check((select parent_id is null and title = 'Moved out' and version = n from folders where id = f),
                     'restoring a folder version whose parent was deleted forever restores it to the Resources root');
  perform test.as_admin();
  insert into folders (space_id, title)
    values ((select id from spaces where is_personal and created_by = test.id('b')), 'Not yours') returning id into other;
  perform test.as_user('a');
  perform test.check(not folder_exists(other) and folder_exists(f),
                     'folder_exists applies RLS: a folder of a space the caller cannot see counts as gone');
  perform test.as_admin();
  delete from folders where id = other;
end $$;
select test.as_admin();

-- restoring an active snapshot over a completed project appends it to the Active list
do $$
declare sp uuid := test.id('space_team'); pr uuid; n int; last text;
begin
  perform test.as_user('a');
  insert into projects (space_id, title, position) values (sp, 'Reopen by restore', 'a0') returning id into pr;  -- v1 active
  update projects set status = 'completed', completed_at = now() where id = pr;                                -- v2
  insert into projects (space_id, title, position) values (sp, 'Later', 'Zz') returning id into last;
  select max(position) into last from projects where space_id = sp and status = 'active';
  n := restore_revision('project', pr, 1);
  perform test.check((select status = 'active' and completed_at is null and position = position_after(last) from projects where id = pr),
                     'restoring an active version of a completed project appends it after the last active project');
  n := restore_revision('project', pr, 2);
  perform test.check((select status = 'completed' and position = 'a0' from projects where id = pr),
                     'restoring a completed version keeps the snapshot position');
end $$;
select test.as_admin();

-- folder tree changes take a per-space advisory lock before the cycle and depth checks
do $$
declare sp uuid := test.id('space_team'); a uuid; b uuid; k bigint := hashtextextended('folders:' || test.id('space_team')::text, 0);
begin
  perform test.check(exists (select 1 from pg_trigger where tgrelid = 'folders'::regclass and tgname = 't4_0lock')
                     and 't4_0lock' < 't4_cycles' and 't4_0lock' < 't4_depth',
                     'trigger t4_0lock on folders fires before t4_cycles and t4_depth');
  insert into folders (space_id, title) values (sp, 'Lock A') returning id into a;
  perform test.check(not exists (select 1 from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()
                                   and ((objid::bigint) | (classid::bigint << 32)) = k),
                     'a root folder insert takes no advisory lock');
  insert into folders (space_id, parent_id, title) values (sp, a, 'Lock B') returning id into b;
  perform test.check(exists (select 1 from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()
                               and ((objid::bigint) | (classid::bigint << 32)) = k),
                     'a folder insert with a parent takes the advisory lock of its space');
  delete from folders where id = a;
end $$;
do $$
declare sp uuid := test.id('space_team'); a uuid; b uuid; k bigint := hashtextextended('folders:' || test.id('space_team')::text, 0);
begin
  insert into folders (space_id, title) values (sp, 'Lock C') returning id into a;
  insert into folders (space_id, title) values (sp, 'Lock D') returning id into b;
  update folders set title = 'Lock D2' where id = b;
  perform test.check(not exists (select 1 from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()
                                   and ((objid::bigint) | (classid::bigint << 32)) = k),
                     'a folder update without a parent change takes no advisory lock');
  update folders set parent_id = a where id = b;
  perform test.check(exists (select 1 from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()
                               and ((objid::bigint) | (classid::bigint << 32)) = k),
                     'a parent_id change takes the advisory lock of its space');
  delete from folders where id = a;
end $$;

-- position: only fractional-index keys are stored
do $$
begin
  perform test.check(is_valid_position('a0') and is_valid_position('a0V') and is_valid_position('Zz')
                     and is_valid_position('b10'),
                     'is_valid_position accepts fractional-index keys');
  perform test.check(not is_valid_position('a') and not is_valid_position('a10') and not is_valid_position('a00')
                     and not is_valid_position('0a') and not is_valid_position('b1') and not is_valid_position('a0 ')
                     and not is_valid_position('A' || repeat('0', 26)),
                     'is_valid_position rejects malformed keys');
  perform test.fails(format('update tasks set position = ''a10'' where id = %L', test.id('task')),
                     'a malformed position is rejected by the CHECK', '23514', 'tasks_position_check');
end $$;

-- ---------------------------------------------------------------- co-editing server (organizer_collab, ADR-018)

select test.as_admin();
grant usage on schema test to organizer_collab;
grant execute on all functions in schema test to organizer_collab;

-- undo_marks (0004): no role but the owner can read or write it
do $$
declare v_prev text := current_user; v_role text;
begin
  foreach v_role in array array['organizer_collab', 'organizer_auth'] loop
    execute format('set role %I', v_role);
    perform test.fails(format('insert into undo_marks values (txid_current(), %L, 1)', gen_random_uuid()),
                       v_role || ' cannot insert into undo_marks', '42501');
    perform test.fails('select 1 from undo_marks', v_role || ' cannot read undo_marks', '42501');
  end loop;
  execute format('set role %I', v_prev);
end $$;
grant select, delete on test.notices to organizer_collab;
-- record notifications again for this section (restored at its end)
create or replace function public.organizer_send_notify(p_channel text, p_payload text) returns void
language sql set search_path = pg_catalog, public as $$
  insert into test.notices (channel, payload) values (p_channel, p_payload::jsonb)
$$;

-- organizer_collab has no table privileges and executes only the collab_* functions
do $$
declare t text;
begin
  foreach t in array array['users', 'spaces', 'space_members', 'space_invites', 'projects', 'areas', 'folders',
                           'documents', 'tasks', 'events', 'project_areas', 'item_links', 'link_log', 'revisions'] loop
    perform test.check(not has_table_privilege('organizer_collab', 'public.' || t, 'select')
                       and not has_table_privilege('organizer_collab', 'public.' || t, 'insert')
                       and not has_table_privilege('organizer_collab', 'public.' || t, 'update')
                       and not has_table_privilege('organizer_collab', 'public.' || t, 'delete'),
                       'organizer_collab has no SELECT/INSERT/UPDATE/DELETE on ' || t);
  end loop;
  perform test.check((select bool_and(has_function_privilege('organizer_collab', p.oid, 'execute'))
                        from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'collab\_%')
                     and (select count(*) from pg_proc p
                           where p.pronamespace = 'public'::regnamespace and p.proname like 'collab\_%') = 8,
                     'organizer_collab can execute the eight collab_* functions (0010: collab_seed_document)');
  perform test.check((select bool_and(p.prosecdef and p.proconfig::text like '%search_path=%')
                        from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'collab\_%'),
                     'collab_* functions are security definer with a pinned search_path');
  perform test.check(not has_function_privilege('organizer_app', 'collab_store_document(uuid, bytea, jsonb, text, timestamptz)', 'execute')
                     and not has_function_privilege('organizer_auth', 'collab_check_access(uuid, uuid)', 'execute')
                     and not has_function_privilege('organizer_app', 'collab_create_checkpoint(uuid, uuid, uuid[], int)', 'execute')
                     and not has_function_privilege('organizer_app', 'collab_lock_document_version(uuid)', 'execute')
                     and not has_function_privilege('organizer_app', 'collab_seed_document(uuid, bytea)', 'execute'),
                     'only organizer_collab can execute the collab_* functions');
  perform test.check(not has_function_privilege('organizer_collab', 'purge_trash(interval)', 'execute'),
                     'organizer_collab cannot run purge_trash');
  perform test.check(not exists (select 1 from pg_proc p
                                  where p.pronamespace = 'public'::regnamespace and p.proname not like 'collab\_%'
                                    and has_function_privilege('organizer_collab', p.oid, 'execute')),
                     'organizer_collab can execute no function in public besides collab_*');
  perform test.check(not exists (select 1 from pg_proc p
                                  where p.pronamespace = 'public'::regnamespace
                                    and has_function_privilege('public', p.oid, 'execute')),
                     'PUBLIC can execute no function in public');
end $$;

-- data for this section, owned by Carol (c), with Alice (a) as editor
do $$
declare sp uuid; d uuid; d2 uuid;
begin
  perform set_config('app.user_id', test.id('c')::text, false);
  insert into spaces (title, created_by) values ('Collab space', test.id('c')) returning id into sp;
  perform test.add_member(sp, test.id('a'), 'editor');
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Co-edited') returning id)
  insert into documents (id, space_id) select _e.id, sp from _e returning id into d;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Trashed later') returning id)
  insert into documents (id, space_id) select _e.id, sp from _e returning id into d2;
  perform set_config('app.user_id', '', false);
  perform set_config('t.collab_space', sp::text, false);
  perform set_config('t.collab_doc', d::text, false);
  perform set_config('t.collab_doc2', d2::text, false);
end $$;

set role organizer_collab;

do $$
declare d uuid := test.id('collab_doc'); sp uuid := test.id('collab_space'); v int; at timestamptz; n int;
begin
  perform test.fails('select * from documents', 'organizer_collab cannot read documents directly', '42501');
  perform test.fails(format('update entities set title = ''x'' where id = %L', d),
                     'organizer_collab cannot update documents directly', '42501');
  perform test.fails('select * from revisions', 'organizer_collab cannot read revisions directly', '42501');
  perform test.fails('select purge_trash()', 'organizer_collab cannot execute other functions', '42501');
  -- even with app.user_id set it cannot act as a user through the functions that trust it
  perform set_config('app.user_id', test.id('c')::text, false);
  perform test.fails(format('select * from create_invite(%L, ''editor'', ''z@x.io'', test.h(''collab-forged''))', sp),
                     'organizer_collab with app.user_id set cannot run create_invite', '42501');
  perform test.fails('select accept_invite(test.h(''collab-forged''))',
                     'organizer_collab with app.user_id set cannot run accept_invite', '42501');
  perform test.fails(format('select has_role(%L, ''owner'')', sp),
                     'organizer_collab with app.user_id set cannot run has_role', '42501');
  perform set_config('app.user_id', '', false);

  perform test.check(collab_resolve_user('sub-a') = test.id('a') and collab_resolve_user('sub-unknown') is null,
                     'collab_resolve_user maps a sub to users.id, NULL for an unknown user');
  perform test.check(collab_check_access(test.id('c'), d) = 'owner' and collab_check_access(test.id('a'), d) = 'editor'
                     and collab_check_access(test.id('b'), d) is null
                     and collab_check_access(test.id('a'), gen_random_uuid()) is null,
                     'collab_check_access returns the role in the document''s space, NULL for non-members');
  perform test.check((select ydoc is null and space_id is not null from collab_load_document(d)),
                     'collab_load_document: a never-stored document has ydoc NULL; it returns the space');

  delete from test.notices;
  at := collab_store_document(d, '\x0a0b'::bytea, '[{"type":"paragraph","content":"one"}]', 'one кенгуру');
  perform test.check((select ydoc from collab_load_document(d)) = '\x0a0b'::bytea, 'collab_store_document stores the ydoc');
  perform test.check((select count(*) from test.notices) = 1
                     and (select payload from test.notices) = jsonb_build_object(
                           'type', 'document.content', 'id', d, 'spaceId', sp,
                           'contentUpdatedAt', to_char(at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
                     'collab_store_document notifies document.content (and nothing else)');
  delete from test.notices;
  perform test.fails(format('select collab_store_document(%L, null, ''[]'', '''')', d),
                     'collab_store_document validates its input', '22023');
  perform test.fails(format('select collab_store_document(%L, ''\x01''::bytea, ''[]'', null)', d),
                     'collab_store_document requires plain_text', '22023');
end $$;

reset role;
do $$
declare d uuid := test.id('collab_doc'); r documents;
begin
  select * into r from documents where id = d;
  perform test.check(r.version = 1 and r.has_unversioned_changes and r.content_updated_at is not null
                     and r.content = '[{"type":"paragraph","content":"one"}]'::jsonb,
                     'a store sets content, has_unversioned_changes and content_updated_at, not version');
  perform test.check(r.plain_text = 'one кенгуру', 'collab_store_document sets plain_text');
  perform test.check(exists (select 1 from documents where id = d and plain_text ilike '%КЕНГ%'),
                     'after collab_store_document plain_text matches a substring of the stored text (ILIKE)');
  perform test.check((select count(*) from revisions where entity_id = d) = 1, 'a store creates no revision');
end $$;

-- A edits content (store), B renames through the metadata path, A leaves (checkpoint): a content revision exists
select test.as_user('c');
do $$
declare d uuid := test.id('collab_doc'); r documents;
begin
  update entities set title = 'Co-edited, renamed' where id = d;
  set constraints t9_entity_revision immediate;
  select * into r from documents where id = d;
  perform test.check(r.version = 2 and r.has_unversioned_changes,
                     'a metadata change creates a version and does not touch has_unversioned_changes');
  perform test.check((select content is null from revisions where entity_id = d and version = 2),
                     'the metadata revision stores content NULL');
  perform test.fails(format('update documents set has_unversioned_changes = false where id = %L', d),
                     'the API cannot clear has_unversioned_changes', '42501');
  -- a forged author list is ignored outside a checkpoint
  perform set_config('app.author_ids', test.id('b')::text, false);
  perform set_config('app.revision_source', 'manual', false);
  update entities set title = 'Renamed, forged authors' where id = test.id('collab_doc2');
  set constraints t9_entity_revision immediate;
  perform test.check((select author_ids = array[test.id('c')] and source = 'user' from revisions
                       where entity_id = test.id('collab_doc2') and version = 2),
                     'app.author_ids and app.revision_source set by organizer_app are ignored');
  perform set_config('app.author_ids', '', false);
  perform set_config('app.revision_source', '', false);
  -- all four checkpoint settings forged by organizer_app: a rename is still an ordinary revision
  perform set_config('app.checkpoint', 'on', false);
  perform set_config('app.revision_created_by', test.id('a')::text, false);
  perform set_config('app.author_ids', test.id('a')::text, false);
  perform set_config('app.revision_source', 'manual', false);
  update entities set title = 'Renamed with forged checkpoint settings' where id = test.id('collab_doc2');
  set constraints t9_entity_revision immediate;
  perform test.check((select created_by = test.id('c') and author_ids = array[test.id('c')]
                             and contributor_ids = array[test.id('c')] and source = 'user'
                             and content is null and not ('content' = any (changed_fields))
                        from revisions where entity_id = test.id('collab_doc2') and version = 3),
                     'forged app.checkpoint, revision_created_by, author_ids, revision_source: ordinary revision');
  perform set_config('app.checkpoint', '', false);
  perform set_config('app.revision_created_by', '', false);
  perform set_config('app.author_ids', '', false);
  perform set_config('app.revision_source', '', false);
end $$;

select test.as_admin();
set role organizer_collab;
do $$
declare d uuid := test.id('collab_doc'); v int; rid bigint; rv record;
begin
  v := collab_create_checkpoint(d, null, array[test.id('a')]);
  perform test.check(v = 3, 'checkpoint after a rename creates version 3');
  perform test.check(collab_create_checkpoint(d, null, array[test.id('a')]) = 3,
                     'a second checkpoint without changes returns the current version');
  -- the content at a metadata revision is the content of the latest revision below it that has content
  perform collab_store_document(d, '\x0c'::bytea, '[{"type":"paragraph","content":"two"}]', 'two');
  perform test.check(collab_create_checkpoint(d, test.id('a'), array[test.id('a')]) = 4, 'manual checkpoint creates version 4');
  perform test.fails(format('select collab_create_checkpoint(%L, null, ''{}'', 99)', d),
                     'collab_create_checkpoint: unknown restored_from_version', 'P0002');
  perform test.fails(format('select collab_load_content_at(%L, 0)', d),
                     'collab_load_content_at: version 0', 'P0002');
  perform test.fails(format('select collab_load_content_at(%L, 5)', d),
                     'collab_load_content_at: a version above the current one', 'P0002');
  perform test.fails(format('select collab_load_content_at(%L, 2)', d),
                     'collab_load_content_at: no content at or before the version (never checkpointed)', 'P0002');
  perform test.fails(format('select collab_load_content_at(%L, 1)', gen_random_uuid()),
                     'collab_load_content_at: an unknown document', 'P0002');
  perform test.check(collab_lock_document_version(d) = 4,
                     'collab_lock_document_version gives the current version');
  perform test.fails(format('select collab_lock_document_version(%L)', gen_random_uuid()),
                     'collab_lock_document_version: an unknown document', 'P0002');
  perform test.check(collab_load_content_at(d, 3) = '[{"type":"paragraph","content":"one"}]'::jsonb,
                     'collab_load_content_at of a content version gives its content');
  perform test.fails(format('select collab_create_checkpoint(%L, %L, ''{}'')', d, test.id('b')),
                     'collab_create_checkpoint: created_by must be a member of the space', '22023');
  perform test.fails(format('select collab_create_checkpoint(%L, %L, array[%L]::uuid[], 3)', d, test.id('a'), test.id('a')),
                     'collab_create_checkpoint: a restore without stored changes fails', '55000');
end $$;
reset role;

do $$
declare d uuid := test.id('collab_doc'); r revisions; rid bigint; rv record;
begin
  select * into r from revisions where entity_id = d and version = 3;
  perform test.check(r.content = '[{"type":"paragraph","content":"one"}]'::jsonb and r.created_by is null
                     and r.contributor_ids = array[test.id('a')] and r.source = 'checkpoint'
                     and r.changed_fields = array['content'],
                     'the content revision after A leaves: content, created_by NULL, contributors {A}');
  select * into r from revisions where entity_id = d and version = 4;
  perform test.check(r.created_by = test.id('a') and r.source = 'manual', 'a manual checkpoint records its initiator');
  perform test.check(document_content_at(d, 1) = '[]'::jsonb
                     and document_content_at(d, 2) = '[]'::jsonb
                     and document_content_at(d, 3) = '[{"type":"paragraph","content":"one"}]'::jsonb
                     and document_content_at(d, 4) = '[{"type":"paragraph","content":"two"}]'::jsonb,
                     'document_content_at: the latest revision at or below the version that has content');
  -- a content restore: op restore, restored_from set, created_by the requester
  set role organizer_collab;
  perform collab_store_document(d, '\x0d'::bytea, '[{"type":"paragraph","content":"one"}]', 'one');
  perform collab_create_checkpoint(d, test.id('a'), array[test.id('a')], 3);
  reset role;
  select * into r from revisions where entity_id = d and version = 5;
  perform test.check(r.op = 'restore' and r.restored_from = 3 and r.created_by = test.id('a')
                     and r.content = '[{"type":"paragraph","content":"one"}]'::jsonb,
                     'a content restore checkpoint records op restore, restored_from and the requester');
  -- a metadata-only version (6, a rename) after content "one" (5), then new content "three" (7)
  perform set_config('app.user_id', test.id('c')::text, false);
  update entities set title = 'Renamed again' where id = d;
  set constraints t9_entity_revision immediate;
  perform set_config('app.user_id', '', false);
  set role organizer_collab;
  perform collab_store_document(d, '\x0e'::bytea, '[{"type":"paragraph","content":"three"}]', 'three');
  perform test.check(collab_create_checkpoint(d, null, array[test.id('a')]) = 7, 'checkpoint after the rename creates version 7');
  perform test.check(collab_load_content_at(d, 6) = '[{"type":"paragraph","content":"one"}]'::jsonb,
                     'collab_load_content_at of a metadata-only version gives the content valid at that version');
  reset role;
end $$;

-- collab_lock_document_version: a trashed document is P0002 like a missing one (admin creates it)
do $$
declare d uuid;
begin
  with _e as (insert into entities (space_id, kind, title) values (test.id('collab_space'), 'document', 'Trashed lock') returning id)
  insert into documents (id, space_id, deleted_at) select _e.id, test.id('collab_space'), now() from _e returning id into d;
  execute 'set local role organizer_collab';
  perform test.fails(format('select collab_lock_document_version(%L)', d),
                     'collab_lock_document_version: a trashed document', 'P0002');
  execute 'reset role';
end $$;

-- collab_create_checkpoint drops null and non-member contributors (2026-12-17); b is not a member here
-- (collab space: c owner, a editor); as the superuser, which can read revisions
do $$
declare d uuid := test.id('collab_doc'); v int; r revisions;
begin
  perform collab_store_document(d, '\x0d'::bytea, '[{"type":"paragraph","content":"mixed"}]', 'mixed');
  v := collab_create_checkpoint(d, null, array[test.id('b'), test.id('a'), null, gen_random_uuid()]);
  select * into r from revisions where entity_id = d and version = v;
  perform test.check(r.contributor_ids = array[test.id('a')] and r.author_ids = array[test.id('a')],
                     'collab_create_checkpoint: mixed contributors, only the members are recorded');
  perform collab_store_document(d, '\x0e'::bytea, '[{"type":"paragraph","content":"nobody"}]', 'nobody');
  v := collab_create_checkpoint(d, null, array[test.id('b'), null]::uuid[]);
  select * into r from revisions where entity_id = d and version = v;
  perform test.check(r.version is not null and 'content' = any (r.changed_fields) and r.contributor_ids = '{}'
                     and not (select has_unversioned_changes from documents where id = d),
                     'collab_create_checkpoint: every contributor dropped, the checkpoint is still written with no contributors');
  perform collab_store_document(d, '\x0f'::bytea, '[{"type":"paragraph","content":"one"}]', 'one');
  v := collab_create_checkpoint(d, test.id('a'), array[test.id('a'), test.id('b')], 3);
  select * into r from revisions where entity_id = d and version = v;
  perform test.check(r.op = 'restore' and r.restored_from = 3 and r.contributor_ids = array[test.id('a')],
                     'collab_create_checkpoint: a restore with a non-member contributor is written without them');
end $$;

-- trashed documents, folders and spaces
do $$
declare d2 uuid := test.id('collab_doc2'); sp uuid := test.id('collab_space'); f uuid; g uuid;
begin
  perform set_config('app.user_id', test.id('c')::text, false);
  update documents set deleted_at = now() where id = d2;
  perform set_config('app.user_id', '', false);
  set role organizer_collab;
  perform test.fails(format('select collab_store_document(%L, ''\x01''::bytea, ''[]'', '''')', d2),
                     'collab_store_document fails for a soft-deleted document', 'P0002');
  perform test.fails(format('select collab_load_document(%L)', d2),
                     'collab_load_document fails for a soft-deleted document', 'P0002');
  perform test.check(collab_check_access(test.id('c'), d2) is null, 'collab_check_access: NULL for a soft-deleted document');
  reset role;
  update spaces set deleted_at = now() where id = sp;
  set role organizer_collab;
  perform test.check(collab_check_access(test.id('c'), test.id('collab_doc')) is null,
                     'collab_check_access: NULL when the space is in the trash');
  reset role;
  update spaces set deleted_at = null where id = sp;
  -- a document in a subfolder of a trashed folder
  insert into folders (space_id, title) values (sp, 'Outer') returning id into f;
  insert into folders (space_id, parent_id, title) values (sp, f, 'Inner') returning id into g;
  update documents set home = 'resources', folder_id = g where id = test.id('collab_doc');
  set role organizer_collab;
  perform test.check(collab_check_access(test.id('a'), test.id('collab_doc')) = 'editor',
                     'collab_check_access: the role for a document in a live folder');
  reset role;
  update folders set deleted_at = now() where id = f;
  set role organizer_collab;
  perform test.check(collab_check_access(test.id('a'), test.id('collab_doc')) is null,
                     'collab_check_access: NULL when a folder above the document is in the trash');
  reset role;
  update folders set deleted_at = null where id = f;
  set role organizer_collab;
  perform test.check(collab_check_access(test.id('a'), test.id('collab_doc')) = 'editor',
                     'collab_check_access: the role again after the folder is restored');
  reset role;
end $$;
delete from test.notices;
create or replace function public.organizer_send_notify(p_channel text, p_payload text) returns void
language sql set search_path = pg_catalog, public, pg_temp as $$
  select pg_catalog.pg_notify(p_channel, p_payload)
$$;

-- account deletion: authorship columns of content in other people's spaces keep the tombstone, the content stays
do $$
declare x uuid; t uuid;
begin
  insert into users (keycloak_sub, email, idp_name) values ('sub-x', 'x@x.io', 'Xavier') returning id into x;
  perform set_config('t.x', x::text, false);
  perform test.add_member(test.id('space_team'), x, 'editor');
end $$;

select test.as_user('x');
do $$
declare t uuid; pr uuid; l uuid;
begin
  with _e as (insert into entities (space_id, kind, title) values (test.id('space_team'), 'task', 'by Xavier') returning id)
  insert into tasks (id, space_id) select _e.id, test.id('space_team') from _e returning id into t;
  update entities set title = 'by Xavier 2' where id = t;
  set constraints t9_entity_revision immediate;
  insert into projects (space_id, title) values (test.id('space_team'), 'by Xavier') returning id into pr;
  insert into item_links (space_id, project_id, item_id) values (test.id('space_team'), pr, t) returning id into l;
  perform set_config('t.link_x', l::text, false);
  update tasks set deleted_at = now() where id = t;
  perform set_config('t.task_x', t::text, false);
  perform test.check((select (created_by, updated_by, deleted_by) = (test.id('x'), test.id('x'), test.id('x'))
                        from tasks where id = t),
                     'Xavier created, updated and trashed the task');
end $$;

select test.as_admin();
do $$
declare v int := (select version from tasks where id = test.id('task_x'));
begin
  perform test.delete_account(test.id('x'));
  perform test.check((select created_by = test.id('x') from item_links where id = test.id('link_x'))
                     and (select bool_and(created_by = test.id('x')) from link_log where link_id = test.id('link_x')),
                     'account deletion keeps created_by of their links and link log rows (the tombstone)');
  perform test.check((select (created_by, updated_by, deleted_by) = (test.id('x'), test.id('x'), test.id('x'))
                        from tasks where id = test.id('task_x')),
                     'account deletion keeps created_by, updated_by and deleted_by of their content in other spaces');
  perform test.check((select version from tasks where id = test.id('task_x')) = v,
                     'account deletion does not create a version of content in other spaces');
end $$;

-- account deletion cascades
do $$
declare sp_b uuid := (select id from spaces where is_personal and created_by = test.id('b')); pr uuid; t uuid; l uuid;
begin
  perform test.check(sp_b is not null, 'Bob has a personal space before deletion');
  perform set_config('app.user_id', test.id('b')::text, false);
  insert into projects (space_id, title) values (sp_b, 'Bob P') returning id into pr;
  with _e as (insert into entities (space_id, kind, title) values (sp_b, 'task', 'Bob T') returning id)
  insert into tasks (id, space_id) select _e.id, sp_b from _e returning id into t;
  insert into item_links (space_id, project_id, item_id) values (sp_b, pr, t) returning id into l;
  perform set_config('app.user_id', '', false);
  perform test.check(exists (select 1 from link_log where link_id = l), 'Bob''s link is logged');
  perform test.delete_account(test.id('b'));
  perform test.check((select deleted_at is not null from spaces where id = sp_b)
                     and not exists (select 1 from space_members m join spaces s on s.id = m.space_id
                                      where m.user_id = test.id('b') and not s.is_personal),
                     'account deletion trashes the personal space and removes the shared memberships');
  perform trash_remove_entry('space', sp_b);   -- what purge_trash does 30 days later
  perform test.check(not exists (select 1 from item_links where id = l)
                     and not exists (select 1 from link_log where link_id = l or space_id = sp_b)
                     and not exists (select 1 from spaces where id = sp_b)
                     and not exists (select 1 from space_members where user_id = test.id('b')),
                     'removing the trashed personal space cascades its links, link log and membership without logging an unlink');
end $$;

-- ---------------------------------------------------------------- events: local time, zone, rule (para-model f.2)
select test.as_admin();
do $$
declare sp uuid;
begin
  perform test.check((select array_agg(column_name::text order by column_name) from information_schema.columns
                       where table_schema = 'public' and table_name = 'events'
                         and column_name in ('all_day', 'start_local', 'end_local', 'start_date', 'end_date',
                                             'timezone', 'rrule', 'exceptions', 'start_at', 'end_at',
                                             'recurrence_end_at', 'recurrence'))
                     = '{all_day,end_at,end_date,end_local,exceptions,recurrence_end_at,rrule,start_at,start_date,start_local,timezone}',
                     'events have the local, date, zone, rule, exceptions and derived columns; no recurrence');
  perform test.check((select data_type from information_schema.columns
                       where table_schema = 'public' and table_name = 'events' and column_name = 'start_local')
                     = 'timestamp without time zone'
                     and (select data_type from information_schema.columns
                           where table_schema = 'public' and table_name = 'entities' and column_name = 'description')
                     = 'text',
                     'start_local is a timestamp without zone; description is plain text');
  -- 0006 (dormant guard, capture-classify.md 2.3 layer 2): the predicate also excludes dormant rows
  perform test.check((select indexdef from pg_indexes where indexname = 'events_range_idx')
                     like '%(space_id, start_at, recurrence_end_at) WHERE ((deleted_at IS NULL) AND (archived_at IS NULL) AND (NOT dormant))',
                     'events_range_idx is (space_id, start_at, recurrence_end_at) over active rows');
  -- local date-time UNTIL forms (valid and malformed): the shared RRULE vectors, checked above
  perform test.check(has_column_privilege('organizer_app', 'public.events', 'start_local', 'insert')
                     and has_column_privilege('organizer_app', 'public.events', 'start_date', 'insert')
                     and has_column_privilege('organizer_app', 'public.events', 'rrule', 'insert')
                     and has_column_privilege('organizer_app', 'public.events', 'start_at', 'insert')
                     and has_column_privilege('organizer_app', 'public.events', 'recurrence_end_at', 'insert')
                     and has_column_privilege('organizer_app', 'public.events', 'recurrence_end_at', 'update')
                     and has_column_privilege('organizer_app', 'public.events', 'exceptions', 'update')
                     and has_column_privilege('organizer_app', 'public.events', 'exceptions', 'insert')
                     and not has_column_privilege('organizer_app', 'public.events', 'version', 'insert')
                     and not has_column_privilege('organizer_app', 'public.events', 'updated_at', 'insert')
                     and not has_column_privilege('organizer_app', 'public.events', 'created_by', 'insert')
                     and not has_column_privilege('organizer_app', 'public.events', 'updated_by', 'update')
                     and not has_column_privilege('organizer_app', 'public.events', 'deleted_by', 'update'),
                     'organizer_app writes the event columns, exceptions and the derived instants, not versions or *_by');
  insert into spaces (title, created_by) values ('Events', test.id('a')) returning id into sp;
  perform set_config('t.space_ev', sp::text, false);
end $$;

select test.as_user('a');
do $$
declare
  sp uuid := test.id('space_ev');
  e uuid;
  e2 uuid;
  bad text;
  v int;
  ins constant text := 'with _e as (insert into entities (space_id, kind, title) values (%1$L, ''event'', ''x'') returning id) insert into events (id, space_id, timezone, all_day, start_local, end_local, start_date, end_date, start_at, end_at) select _e.id, %1$L, %2$L, %3$s, %4$L, %5$L, %6$L, %7$L, now(), now() from _e';
begin
  perform test.fails_c(format(ins, sp, 'UTC', 'false', '2027-01-01 09:00', null, null, null),
                       'a timed event needs end_local', '23514', 'events_shape_check');
  perform test.fails_c(format(ins, sp, 'UTC', 'false', '2027-01-01 09:00', '2027-01-01 08:00', null, null),
                       'a timed event ends at or after its start', '23514', 'events_shape_check');
  perform test.fails_c(format(ins, sp, 'UTC', 'false', '2027-01-01 09:00', '2027-01-01 10:00', '2027-01-01', null),
                       'a timed event has no dates', '23514', 'events_shape_check');
  perform test.fails_c(format(ins, sp, 'UTC', 'true', '2027-01-01 09:00', null, '2027-01-01', '2027-01-01'),
                       'an all-day event has no local times', '23514', 'events_shape_check');
  perform test.fails_c(format(ins, sp, 'UTC', 'true', null, null, '2027-01-02', '2027-01-01'),
                       'an all-day event ends on or after its first date', '23514', 'events_shape_check');
  perform test.fails_c(format(ins, sp, 'Mars/Base', 'false', '2027-01-01 09:00', '2027-01-01 10:00', null, null),
                       'an unknown time zone is rejected', '22023', 'unknown_timezone');
  perform test.fails_c(format('with _e as (insert into entities (space_id, kind, title) values (%1$L, ''event'', ''x'') returning id) insert into events (id, space_id, timezone, start_local, end_local) select _e.id, %1$L, ''UTC'', localtimestamp, localtimestamp from _e', sp),
                       'the derived instants must be supplied (computed by the API)', '22023', 'event_fields');

  with _e as (insert into entities (space_id, kind, title) values (sp, 'event', 'Holiday') returning id)
  insert into events (id, space_id, timezone, all_day, start_date, end_date, start_at, end_at, recurrence_end_at) select _e.id, sp, 'Europe/Amsterdam', true, '2027-07-01', '2027-07-03', '2027-07-01 00:00Z', '2027-07-04 00:00Z', '2027-07-04 00:00Z' from _e returning id into e;
  perform test.check((select exceptions = '{}' and rrule is null from events where id = e)
                     and (select description = '' from entities where id = e),
                     'an all-day event is accepted; exceptions default to {}, description to ''''');
  perform test.fails_c(format('update events set rrule = ''FREQ=HOURLY'' where id = %L', e),
                       'events.rrule must follow the grammar', '23514', 'events_rrule_check');
  perform test.fails_c(format('update events set rrule = ''FREQ=DAILY;UNTIL=20271231T000000'' where id = %L', e),
                       'an all-day event''s UNTIL is a date', '23514', 'events_rrule_until_check');
  update events set rrule = 'FREQ=DAILY;UNTIL=20271231' where id = e;
  perform test.fails_c(format('update events set all_day = false, start_date = null, end_date = null, start_local = ''2027-07-01 09:00'', end_local = ''2027-07-01 10:00'' where id = %L', e),
                       'a timed event''s UNTIL is a local date-time', '23514', 'events_rrule_until_check');
  update events set rrule = null where id = e;
  perform test.fails_c(format('with _e as (insert into entities (space_id, kind, title) values (%1$L, ''task'', ''x'') returning id) insert into tasks (id, space_id, repeat_rule, repeat_start) select _e.id, %1$L, ''FREQ=DAILY;UNTIL=20271231T000000'', current_date from _e', sp),
                       'a task''s UNTIL is a date', '23514', 'tasks_rrule_until_check');
  perform test.fails_c(format('update events set timezone = ''Nowhere/Land'' where id = %L', e),
                       'changing to an unknown time zone is rejected', '22023', 'unknown_timezone');
  perform test.fails_c(format('update entities set description = repeat(''x'', 10001) where id = %L', e),
                       'an event description of 10001 characters is rejected', '23514', 'entities_description_check');
  update entities set description = repeat('é', 10000) where id = e;
  set constraints t9_entity_revision immediate;
  perform test.check((select char_length(description) = 10000 from entities where id = e),
                     'an event description of 10000 characters is accepted');
  perform test.fails_c(format('update events set location = repeat(''x'', 201) where id = %L', e),
                       'an event location of 201 characters is rejected', '23514', 'events_location_check');
  update events set location = repeat('é', 200) where id = e;
  perform test.check((select char_length(location) = 200 from events where id = e),
                     'an event location of 200 characters is accepted');
  perform test.check((select r.snapshot ->> 'location' = repeat('é', 200) and 'location' = any (r.changed_fields)
                        and r.version = (select version from events where id = e)
                        from revisions r where r.entity_id = e order by r.version desc limit 1),
                     'a location change makes a new version whose revision has location in its snapshot and changed_fields');
  update events set exceptions = (select jsonb_object_agg(to_char(date '2027-01-01' + i, 'YYYY-MM-DD'),
                                                          jsonb_build_object('cancelled', true))
                                    from generate_series(1, 500) i) where id = e;
  perform test.check((select jsonb_key_count(exceptions) = 500 from events where id = e),
                     'an event may have 500 exceptions');
  perform test.fails_c(format('update events set exceptions = exceptions || ''{"2029-01-01": {"cancelled": true}}'' where id = %L', e),
                       'an event may not have 501 exceptions', '23514', 'events_exceptions_check');
  perform test.fails_c(format('update events set exceptions = ''[]'' where id = %L', e),
                       'exceptions is a JSON object', '23514', 'events_exceptions_check');
  -- f.3: keys per all_day, value shape (e is all-day here)
  update events set exceptions = '{"2027-07-08": {"cancelled": true},
                                   "2027-07-15": {"fields": {"title": "Moved", "description": "d",
                                                             "startDate": "2027-07-16", "endDate": "2027-07-17"}}}'
   where id = e;
  perform test.check((select jsonb_key_count(exceptions) = 2 from events where id = e),
                     'an all-day event accepts date keys, cancelled and date overrides');
  foreach bad in array array[
    '{"2027-07-08T09:00": {"cancelled": true}}',              -- timed key on an all-day event
    '{"2027-02-30": {"cancelled": true}}',                    -- not a real date
    '{"2027-07-08": {"cancelled": false}}',
    '{"2027-07-08": {"cancelled": true, "fields": {"title": "x"}}}',
    '{"2027-07-08": {"fields": {}}}',
    '{"2027-07-08": {"fields": {"location": "x"}}}',
    '{"2027-07-08": {"fields": {"startLocal": "2027-07-08T10:00"}}}',  -- timed field, all-day event
    '{"2027-07-08": {"fields": {"startDate": "2027-07-08T10:00"}}}',
    '{"2027-07-08": {"fields": {"title": " x"}}}',
    '{"2027-07-08": {"fields": {"title": ""}}}',
    '{"2027-07-08": {"fields": {"title": 1}}}',
    '{"2027-07-08": "cancelled"}'] loop
    perform test.fails_c(format('update events set exceptions = %L::jsonb where id = %L', bad, e),
                         'an invalid all-day exception is rejected: ' || bad, '23514', 'events_exceptions_check');
  end loop;
  perform test.fails_c(format('update events set exceptions = jsonb_build_object(''2027-07-08'', jsonb_build_object(''fields'', jsonb_build_object(''description'', repeat(''x'', 10001)))) where id = %L', e),
                       'an override description of 10001 characters is rejected', '23514', 'events_exceptions_check');
  with _e as (insert into entities (space_id, kind, title) values (sp, 'event', 'Weekly') returning id)
  insert into events (id, space_id, timezone, start_local, end_local, start_at, end_at, rrule) select _e.id, sp, 'UTC', '2027-07-05 09:00', '2027-07-05 10:00', '2027-07-05 09:00Z', '2027-07-05 10:00Z', 'FREQ=WEEKLY' from _e returning id into e2;
  perform test.check(is_valid_exception_time('2028-02-29', true) and is_valid_exception_time('2027-12-31T23:59', false)
                     and not is_valid_exception_time('2027-04-31', true),
                     'is_valid_exception_time: leap day and month ends');
  update events set exceptions = '{"2027-07-12T09:00": {"cancelled": true},
     "2027-07-19T09:00": {"fields": {"startLocal": "2027-07-20T09:00", "endLocal": "2027-07-20T11:00"}}}'
   where id = e2;
  perform test.check((select jsonb_key_count(exceptions) = 2 from events where id = e2),
                     'a timed event accepts local keys and local overrides');
  foreach bad in array array[
    '{"2027-07-12": {"cancelled": true}}',                    -- date key on a timed event
    '{"2027-07-12T09:00:00": {"cancelled": true}}',
    '{"2027-07-12T24:00": {"cancelled": true}}',
    '{"2027-07-12T25:00": {"cancelled": true}}',
    '{"2027-02-29T09:00": {"cancelled": true}}',              -- not a leap year
    '{"0000-07-12T09:00": {"cancelled": true}}',
    '{"2027-13-12T09:00": {"cancelled": true}}',
    '{"2027-07-12T09:00": {"fields": {"startDate": "2027-07-12"}}}',
    '{"2027-07-12T09:00": {"fields": {"endLocal": "2027-07-12"}}}'] loop
    perform test.fails_c(format('update events set exceptions = %L::jsonb where id = %L', bad, e2),
                         'an invalid timed exception is rejected: ' || bad, '23514', 'events_exceptions_check');
  end loop;
  perform test.fails_c(format('update events set all_day = true, start_local = null, end_local = null, start_date = ''2027-07-05'', end_date = ''2027-07-05'' where id = %L', e2),
                       'switching to all-day with timed exception keys is rejected', '23514', 'events_exceptions_check');

  -- derived instants: no version of their own, never in changed_fields
  select version into v from events where id = e;
  update events set start_at = start_at - interval '1 hour', end_at = end_at - interval '1 hour',
                    recurrence_end_at = null where id = e;
  perform test.check((select version from events where id = e) = v
                     and not exists (select 1 from revisions where entity_id = e and version > v),
                     'changing only the derived instants creates no version');
  update events set end_date = '2027-07-04', end_at = '2027-07-05 00:00Z' where id = e;
  perform test.check((select changed_fields from revisions where entity_id = e and version = v + 1) = '{end_date}',
                     'changed_fields lists end_date, not the derived end_at');
  -- restore: the local fields come back, the derived ones are left for the API
  perform restore_revision('event', e, v);
  perform test.check((select end_date = '2027-07-03' and end_at = '2027-07-05 00:00Z' and version = v + 2
                        from events where id = e),
                     'restore_revision restores the local fields and leaves the derived instants to the API');
end $$;
select test.as_admin();

-- UPDATE grants: version, created_at and updated_at are trigger-owned (bump_version); an UPDATE as
-- organizer_app naming them is 42501 on all seven entity tables (and *_by, home_changed_at too).
select test.as_user('a');
do $$
declare tbl text; c text;
begin
  foreach tbl in array array['spaces', 'projects', 'areas', 'folders', 'documents', 'tasks', 'events'] loop
    foreach c in array array['version', 'created_at', 'updated_at', 'created_by', 'updated_by', 'deleted_by'] loop
      perform test.fails(format('update %I set %I = %I where false', tbl, c, c),
                         format('organizer_app cannot update %s.%s', tbl, c), '42501', 'permission denied');
    end loop;
  end loop;
  foreach tbl in array array['documents', 'tasks', 'events'] loop
    perform test.fails(format('update %I set home_changed_at = now() where false', tbl),
                       format('organizer_app cannot update %s.home_changed_at', tbl), '42501', 'permission denied');
  end loop;
  perform test.fails('update tasks set repeat_count = 0 where false',
                     'organizer_app cannot update tasks.repeat_count', '42501', 'permission denied');
end $$;
select test.as_admin();
select test.check(not has_column_privilege('organizer_app', 'public.events', 'version', 'update')
                  and has_column_privilege('organizer_app', 'public.events', 'start_at', 'update')
                  and has_column_privilege('organizer_app', 'public.events', 'exceptions', 'update'),
                  'organizer_app updates the derived instants and exceptions, not version');

-- Search (para-model i.6): pg_trgm, trigram GIN indexes, the old tsvector column is gone.
select test.as_admin();
do $$
declare t text;
begin
  perform test.check(exists (select 1 from pg_extension where extname = 'pg_trgm'), 'pg_trgm is installed');
  perform test.check(not exists (select 1 from information_schema.columns
                                  where table_schema = 'public' and table_name = 'documents' and column_name = 'search'),
                     'documents.search (tsvector) is gone');
  perform test.check(not exists (select 1 from pg_attribute a join pg_class c on c.oid = a.attrelid
                                  join pg_namespace n on n.oid = c.relnamespace
                                  where n.nspname = 'public' and a.atttypid = 'tsvector'::regtype and not a.attisdropped),
                     'no tsvector column is left');
  foreach t in array array['projects', 'areas', 'folders', 'entities'] loop
    perform test.check(exists (select 1 from pg_indexes where schemaname = 'public' and tablename = t
                                 and indexname = t || '_title_trgm_idx'
                                 and indexdef like '%USING gin (title gin_trgm_ops)%'),
                       format('%s has a trigram GIN index on title', t));
  end loop;
  perform test.check(exists (select 1 from pg_indexes where schemaname = 'public' and tablename = 'documents'
                               and indexname = 'documents_plain_text_trgm_idx'
                               and indexdef like '%USING gin (plain_text gin_trgm_ops)%'),
                     'documents has a trigram GIN index on plain_text');
end $$;

-- Batch resolve (para-model i.7): resolve_items is security definer, organizer_app only; for ids the
-- caller cannot see it tells only whether a row exists.
select test.check(has_function_privilege('organizer_app', 'public.resolve_items(uuid[])', 'execute')
                  and not has_function_privilege('organizer_auth', 'public.resolve_items(uuid[])', 'execute')
                  and not has_function_privilege('organizer_collab', 'public.resolve_items(uuid[])', 'execute')
                  and not has_function_privilege('public', 'public.resolve_items(uuid[])', 'execute'),
                  'resolve_items: execute for organizer_app only');
select test.check((select prosecdef from pg_proc where oid = 'public.resolve_items(uuid[])'::regprocedure),
                  'resolve_items is security definer');
do $$
declare v_space uuid := (select id from spaces where is_personal and created_by = test.id('a')); v uuid;
begin
  with _e as (insert into entities (space_id, kind, title) values (v_space, 'document', 'Resolve me') returning id)
  insert into documents (id, space_id) select _e.id, v_space from _e returning id into v;
  perform set_config('t.resolve_doc', v::text, false);
  with _e as (insert into entities (space_id, kind, title) values (v_space, 'task', 'Resolve task') returning id)
  insert into tasks (id, space_id) select _e.id, v_space from _e returning id into v;
  perform set_config('t.resolve_task', v::text, false);
end $$;
select test.as_user('a');
do $$
declare
  d uuid := current_setting('t.resolve_doc')::uuid;
  k uuid := current_setting('t.resolve_task')::uuid;
  g uuid := gen_random_uuid();
  r jsonb;
begin
  select jsonb_object_agg(id, state) into r from resolve_items(array[d, g, d, k, null]);
  perform test.check(r = jsonb_build_object(d, 'visible', g, 'purged', k, 'visible'),
                     'resolve_items for a member: visible, an unknown id purged, duplicates once, null ignored');
end $$;
select test.as_user('b');
do $$
declare
  d uuid := current_setting('t.resolve_doc')::uuid;
  g uuid := gen_random_uuid();
  r jsonb;
begin
  select jsonb_agg(to_jsonb(x) order by x.state) into r from resolve_items(array[d, g]) x;
  perform test.check(r = jsonb_build_array(jsonb_build_object('id', d, 'state', 'no_access'),
                                           jsonb_build_object('id', g, 'state', 'purged')),
                     'resolve_items for a non-member: only no_access / purged, no data');
  perform test.check(not exists (select 1 from documents where id = d), 'the non-member does not see the row under RLS');
end $$;
select test.as_admin();

-- Search candidates (ADR-026): security definer, organizer_app only; the caller's live spaces only
-- (from app.user_id), ids only, the route's visibility; two passes, boost, keyset, early stop.
select test.as_admin();
select test.check(has_function_privilege('organizer_app', 'public.search_candidates(text, text, int, uuid, int, timestamptz, uuid, entity_type)', 'execute')
                  and not has_function_privilege('organizer_auth', 'public.search_candidates(text, text, int, uuid, int, timestamptz, uuid, entity_type)', 'execute')
                  and not has_function_privilege('organizer_collab', 'public.search_candidates(text, text, int, uuid, int, timestamptz, uuid, entity_type)', 'execute')
                  and not has_function_privilege('public', 'public.search_candidates(text, text, int, uuid, int, timestamptz, uuid, entity_type)', 'execute'),
                  'search_candidates: execute for organizer_app only');
select test.check((select p.prosecdef and p.proconfig = array['search_path=pg_catalog, public, pg_temp']
                          and p.proowner = (select relowner from pg_class where oid = 'public.documents'::regclass)
                     from pg_proc p where p.oid = 'public.search_candidates(text, text, int, uuid, int, timestamptz, uuid, entity_type)'::regprocedure),
                  'search_candidates is security definer, owned by the table owner, search_path pinned (pg_temp last)');
do $$
declare
  t text[] := array['project', 'area', 'folder', 'document', 'task', 'event'];
  k text;
begin
  foreach k in array t loop
    perform test.check(exists (select 1 from pg_indexes where schemaname = 'public' and tablename = k || 's'
                                 and indexname = k || 's_search_idx'
                                 and indexdef like '%(space_id, updated_at DESC, id)%'),
                       format('%ss has the search_candidates btree (space_id, updated_at desc, id)', k));
  end loop;
end $$;

do $$
declare s1 uuid; s2 uuid; s3 uuid; s4 uuid;
begin
  insert into users (keycloak_sub, email, idp_name) values ('sub-sc1', 'sc1@x.io', 'Sc1') returning id into s1;
  insert into users (keycloak_sub, email, idp_name) values ('sub-sc2', 'sc2@x.io', 'Sc2') returning id into s2;
  insert into users (keycloak_sub, email, idp_name) values ('sub-sc3', 'sc3@x.io', 'Sc3') returning id into s3;
  insert into users (keycloak_sub, email, idp_name) values ('sub-sc4', 'sc4@x.io', 'Sc4') returning id into s4;
  perform set_config('t.sc1', s1::text, false);
  perform set_config('t.sc2', s2::text, false);
  perform set_config('t.sc3', s3::text, false);
  perform set_config('t.sc4', s4::text, false);
  perform set_config('t.sc_mine', (select id from spaces where is_personal and created_by = s1)::text, false);
end $$;

-- sc1 owns "Search team" (sc3 a member, removed below); sc4 owns "Search gone" (trashed below)
select test.as_user('sc1');
do $$
declare team uuid := gen_random_uuid(); ft uuid; ft2 uuid; fo uuid; v uuid;
begin
  insert into spaces (id, title) values (team, 'Search team');
  perform set_config('t.sc_team', team::text, false);
  perform test.add_member(team, test.id('sc3'), 'editor');
  insert into projects (space_id, title, position) values (team, 'Needle plan', 'a0') returning id into v;
  perform set_config('t.sc_p', v::text, false);
  insert into areas (space_id, title, position) values (team, 'needle area', 'a0') returning id into v;
  perform set_config('t.sc_a', v::text, false);
  insert into folders (space_id, title, position) values (team, 'NEEDLE folder', 'a0') returning id into fo;
  perform set_config('t.sc_fo', fo::text, false);
  insert into folders (space_id, title, position) values (team, 'Hidden', 'a1') returning id into ft;
  insert into folders (space_id, parent_id, title, position) values (team, ft, 'needle sub', 'a0') returning id into ft2;
  perform set_config('t.sc_ft2', ft2::text, false);
  with _e as (insert into entities (space_id, kind, title) values (team, 'document', 'Needle doc') returning id)
  insert into documents (id, space_id, position) select _e.id, team, 'a0' from _e returning id into v;
  perform set_config('t.sc_d1', v::text, false);
  with _e as (insert into entities (space_id, kind, title) values (team, 'document', 'Text only') returning id)
  insert into documents (id, space_id, position) select _e.id, team, 'a1' from _e returning id into v;
  perform set_config('t.sc_d2', v::text, false);
  with _e as (insert into entities (space_id, kind, title) values (team, 'document', 'needle trashed') returning id)
  insert into documents (id, space_id, position) select _e.id, team, 'a2' from _e returning id into v;
  perform set_config('t.sc_d3', v::text, false);
  update documents set deleted_at = now() where id = v;
  with _e as (insert into entities (space_id, kind, title) values (team, 'document', 'needle in a trashed folder') returning id)
  insert into documents (id, space_id, home, folder_id, position) select _e.id, team, 'resources', ft2, 'a0' from _e returning id into v;
  perform set_config('t.sc_d4', v::text, false);
  with _e as (insert into entities (space_id, kind, title) values (team, 'document', 'needle archived') returning id)
  insert into documents (id, space_id, home, folder_id, position) select _e.id, team, 'resources', fo, 'a0' from _e returning id into v;
  perform set_config('t.sc_d5', v::text, false);
  update documents set archived_at = now() where id = v;
  update folders set deleted_at = now() where id = ft;
  with _e as (insert into entities (space_id, kind, title) values (team, 'task', 'a needle task') returning id)
  insert into tasks (id, space_id, position) select _e.id, team, 'a0' from _e returning id into v;
  perform set_config('t.sc_t1', v::text, false);
  with _e as (insert into entities (space_id, kind, title) values (team, 'event', 'needle event') returning id)
  insert into events (id, space_id, timezone, start_local, end_local, start_at, end_at, recurrence_end_at, position) select _e.id, team, 'UTC', '2027-01-01T10:00', '2027-01-01T11:00', '2027-01-01 10:00Z', '2027-01-01 11:00Z', '2027-01-01 11:00Z', 'a0' from _e returning id into v;
  perform set_config('t.sc_e1', v::text, false);
  with _e as (insert into entities (space_id, kind, title) values (test.id('sc_mine'), 'document', 'needle mine') returning id)
  insert into documents (id, space_id, position) select _e.id, test.id('sc_mine'), 'a0' from _e returning id into v;
  perform set_config('t.sc_mine_doc', v::text, false);
end $$;
select test.as_user('sc4');
do $$
declare gone uuid := gen_random_uuid(); v uuid;
begin
  insert into spaces (id, title) values (gone, 'Search gone');
  with _e as (insert into entities (space_id, kind, title) values (gone, 'document', 'needle gone') returning id)
  insert into documents (id, space_id, position) select _e.id, gone, 'a0' from _e returning id into v;
  perform set_config('t.sc_gone_doc', v::text, false);
  update spaces set deleted_at = now() where id = gone;
end $$;
select test.as_admin();
-- the text pass reads the stored text (written by collab); sc3 leaves the team
update documents set plain_text = 'it has a NEEDLE inside' where id in (test.id('sc_d2'), test.id('sc_d1'));
update documents set plain_text = 'needle' where id in (test.id('sc_d3'), test.id('sc_gone_doc'));
-- a marker in the text of every document of sc1's spaces (team, personal, the trashed one), never in a
-- title: the text-pass checks below search for it; sc_d2 also holds a literal '%nxy'
update documents set plain_text = plain_text || ' textmark'
 where space_id in (test.id('sc_team'), test.id('sc_mine'),
                    (select space_id from documents where id = test.id('sc_gone_doc')));
update documents set plain_text = plain_text || ' 50%nxy' where id = test.id('sc_d2');
-- documents whose text holds the accepted text-pass samples (titles match none of them), with the
-- marker word, so the non-member text-leak checks below cover them too
do $$
declare t text; i int := 0; v uuid;
begin
  foreach t in array array['x abc y', 'n 123 n', 'über ünï', 'भाषा हिंदी', 'zaxbcdz'] loop
    i := i + 1;
    with _e as (insert into entities (space_id, kind, title) values (test.id('sc_team'), 'document', 'run sample') returning id)
    insert into documents (id, space_id, position, plain_text, created_by) select _e.id, test.id('sc_team'), 'b' || i || 'V', t || ' textmark', test.id('sc1') from _e returning id into v;
    perform set_config('t.sc_run' || i, v::text, false);
  end loop;
end $$;
delete from space_members where space_id = test.id('sc_team') and user_id = test.id('sc3');

select test.as_user('sc1');
do $$
declare
  want uuid[] := array[test.id('sc_p'), test.id('sc_a'), test.id('sc_fo'), test.id('sc_d1'), test.id('sc_d5'),
                       test.id('sc_t1'), test.id('sc_e1'), test.id('sc_mine_doc')];
  got uuid[];
  r record;
  seen uuid[] := '{}';
  n int;
  ar int; aat timestamptz; aid uuid; aty entity_type;
  f text;
  pass text;
begin
  select array_agg(id order by id) into got from search_candidates('%needle%', 'title', 101);
  perform test.check(got = (select array_agg(x order by x) from unnest(want) x),
                     'title pass: six kinds, archived included; trashed, under a trashed folder, in a trashed space excluded');
  select array_agg(id) into got from search_candidates('%needle%', 'text', 101);
  perform test.check(got = array[test.id('sc_d2')],
                     'text pass: documents whose text matches and title does not; trash excluded');
  perform test.check((select bool_and(type = case when id = test.id('sc_p') then 'project'::entity_type
                                                   when id = test.id('sc_a') then 'area'
                                                   when id = test.id('sc_fo') then 'folder'
                                                   when id = test.id('sc_t1') then 'task'
                                                   when id = test.id('sc_e1') then 'event'
                                                   else 'document' end)
                        from search_candidates('%needle%', 'title', 101)),
                     'search_candidates reports each kind');
  -- order: rank, updated_at desc, id, type; the boost space first
  perform test.check((select array_agg(c.id order by c.o) = array_agg(c.id order by c.updated_at desc, c.id)
                        from search_candidates('%needle%', 'title', 101) with ordinality c(type, id, updated_at, rank, o)),
                     'candidates newest first');
  perform test.check((select array_agg(c.rank order by c.o) = array[0, 0, 0, 0, 0, 0, 0, 1]
                             and (array_agg(c.id order by c.o))[8] = test.id('sc_mine_doc')
                        from search_candidates('%needle%', 'title', 101, test.id('sc_team')) with ordinality c(type, id, updated_at, rank, o)),
                     'the boost space comes first in the pass, then the rest');
  perform test.check((select count(*) from search_candidates('%needle%', 'title', 3)) = 3, 'at most p_limit rows');
  -- both plan forms (forced with app.search_form) give the same rows in the same order, both passes,
  -- with keyset paging 2 at a time and the boost
  foreach f in array array['per_space', 'all'] loop
    perform set_config('app.search_form', f, true);
    foreach pass in array array['title', 'text'] loop
      r := null; seen := '{}'; ar := null; aat := null; aid := null; aty := null;
      for i in 1..20 loop
        n := 0;
        for r in select * from search_candidates('%needle%', pass, 2, test.id('sc_team'), ar, aat, aid, aty) loop
          n := n + 1;
          seen := seen || r.id;
          ar := r.rank; aat := r.updated_at; aid := r.id;
          aty := case when pass = 'title' then r.type end;
        end loop;
        exit when n < 2;
      end loop;
      perform set_config('app.search_form', '', true);
      perform test.check(seen = (select array_agg(c.id order by c.o)
                                   from search_candidates('%needle%', pass, 101, test.id('sc_team'))
                                        with ordinality c(type, id, updated_at, rank, o))
                         and cardinality(seen) > 0,
                         format('form %s, pass %s: same rows and order as the cost-chosen form, keyset paging', f, pass));
      perform set_config('app.search_form', f, true);
    end loop;
  end loop;
  perform set_config('app.search_form', '', true);
  seen := '{}'; ar := null; aat := null; aid := null; aty := null;
  -- keyset paging, 2 at a time, with the boost: every candidate once, in order
  for i in 1..20 loop
    n := 0;
    for r in select * from search_candidates('%needle%', 'title', 2, test.id('sc_team'), ar, aat, aid, aty) loop
      n := n + 1;
      seen := seen || r.id;
      ar := r.rank; aat := r.updated_at; aid := r.id; aty := r.type;
    end loop;
    exit when n < 2;
  end loop;
  perform test.check(seen = (select array_agg(c.id order by c.o)
                               from search_candidates('%needle%', 'title', 101, test.id('sc_team'))
                                    with ordinality c(type, id, updated_at, rank, o)),
                     'keyset paging (rank, updated_at, id, type) returns every candidate once, in order');
  -- the text pass has its own keyset (no type)
  select c.* into r from search_candidates('%needle%', 'text', 1) c;
  perform test.check(not exists (select 1 from search_candidates('%needle%', 'text', 1, null, r.rank, r.updated_at, r.id)),
                     'the text pass pages on (rank, updated_at, id)');
  -- input checks
  perform test.fails($q$select * from search_candidates('%needle%', 'body', 10)$q$, 'an unknown pass is refused', '22023');
  perform test.fails($q$select * from search_candidates('%needle%', null, 10)$q$, 'a null pass is refused', '22023');
  perform test.fails($q$select * from search_candidates('%needle%', 'title', 0)$q$, 'limit 0 is refused', '22023');
  perform test.fails($q$select * from search_candidates('%needle%', 'title', 102)$q$, 'limit 102 is refused', '22023');
  perform test.fails($q$select * from search_candidates('', 'title', 10)$q$, 'an empty pattern is refused', '22023');
  perform test.fails($q$select * from search_candidates(null, 'title', 10)$q$, 'a null pattern is refused', '22023');
  perform test.fails($q$select * from search_candidates('%needle%', 'title', 10, null, 1, now(), null, 'task')$q$,
                     'a partial cursor is refused', '22023');
  perform test.fails($q$select * from search_candidates('%needle%', 'title', 10, null, 2, now(), gen_random_uuid(), 'task')$q$,
                     'a cursor rank other than 0 or 1 is refused', '22023');
  perform test.fails($q$select * from search_candidates('%needle%', 'title', 10, null, 1, now(), gen_random_uuid())$q$,
                     'a title cursor without the type is refused', '22023');
  perform test.fails($q$select * from search_candidates('%needle%', 'text', 10, null, 1, now(), gen_random_uuid(), 'document')$q$,
                     'a text cursor with a type is refused', '22023');
  perform test.fails($q$select * from search_candidates('%needle%', 'title', 10, null, 1, now(), gen_random_uuid(), 'space')$q$,
                     'a cursor type that is not searched is refused', '22023');
  -- the text pass needs a run of 3 letters or digits (unescaped; %, _ and other characters break it)
  foreach f in array array['%ne%', '% ab%', '%a b%', '%!!!%', '%a-b-c%', '%\%n%', '%n_e%', '%ne\_e%',
                           '%😀😀😀%', '%a\%b\_c%'] loop
    perform test.fails_c(format('select * from search_candidates(%L, %L, 10)', f, 'text'),
                         format('the text pass refuses %s (no run of 3 letters or digits)', f),
                         '22023', 'search_text_too_short');
  end loop;
  for f, n in select * from (values ('%abc%', 1), ('%123%', 2), ('%x abc y%', 1), ('%ünï%', 3),
                                    ('%हिंदी%', 4), ('%\a\b\c%', 1), ('%a_bcd%', 5)) x loop
    perform test.check((select array_agg(id) from search_candidates(f, 'text', 101)) = array[test.id('sc_run' || n)],
                       format('the text pass takes %s (a run of 3 letters or digits) and finds its document', f));
  end loop;
  perform test.check((select count(*) from search_candidates('%ne%', 'title', 101)) > 0,
                     'the title pass takes a 2-character pattern');
  perform test.check((select array_agg(id) from search_candidates('%\%nxy%', 'text', 101)) = array[test.id('sc_d2')],
                     'the text pass finds a literal %nxy (the escape unescaped, the run nxy)');
  perform test.check((select count(*) from search_candidates('%textmark%', 'text', 101)) > 1,
                     'the text marker finds documents for a member');
  perform test.check((select array_agg(id) from search_candidates('%edl%', 'text', 101)) = array[test.id('sc_d2')],
                     'the text pass takes a 3-character pattern');
end $$;

-- The text-pass rule assumes [[:alnum:]] under the database's ctype is what pg_trgm treats as word
-- characters (both iswalnum of a UTF-8 libc ctype) and that non-ASCII letters are letters there: a
-- server with another ctype (e.g. C) fails here (ADR-026, 2026-12-16).
do $$
declare c text;
begin
  perform test.check(show_trgm('ünï') <> '{}' and 'ünï' ~ '[[:alnum:]]{3}',
                     'non-ASCII letters are word characters for pg_trgm and [[:alnum:]] (ctype)');
  -- the API's class [\p{Alphabetic}\p{Nd}] agrees on all of these (alnum: letters, ⅻ, ª, digits of
  -- any script, Indic/Thai/Arabic vowel signs; not: ², ①, ½, U+0301, U+0308, nukta, virama, _)
  foreach c in array array['a', 'Z', '7', 'ü', 'ß', 'ж', '中', '٣', '๓', '०', 'ⅻ', 'ʰ', 'ª', '々', 'ー',
                           U&'\093F', U&'\0940', U&'\0902', U&'\0E31', U&'\064E', U&'\0652',
                           '_', '-', '%', ' ', '!', '😀', '²', '①', '½', U&'\0301', U&'\0308',
                           U&'\093C', U&'\094D', U&'\3099', '‿'] loop
    perform test.check((c || c || c ~ '[[:alnum:]]{3}') = (show_trgm(c || c || c) <> '{}'),
                       format('[[:alnum:]] agrees with pg_trgm on %s', c));
  end loop;
end $$;

-- Nobody else gets candidates of these spaces: not a non-member (any pattern, cursor or boost), not a
-- removed member, not a member of a trashed space, not a session without (or with an unknown) app.user_id.
do $$
declare
  u text;
  who text;
  pass text;
begin
  foreach u in array array['sc2', 'sc3', 'sc4', '', gen_random_uuid()::text] loop
    perform test.as_admin();
    perform set_config('app.user_id', case when u like 'sc_' then test.id(u)::text else u end, false);
    set role organizer_app;
    who := case when u = '' then 'no app.user_id' when u like 'sc_' then u else 'an unknown user id' end;
    -- the text pass needs a run of 3 letters or digits: 'textmark' is in every text of sc1's spaces
    foreach pass in array array['title', 'text'] loop
      perform test.check(not exists (select 1 from search_candidates(case when pass = 'title' then '%' else '%textmark%' end, pass, 101)),
                         format('%s: no candidates for %%, pass %s', who, pass));
      perform test.check(not exists (select 1 from search_candidates(case when pass = 'title' then '%' else '%textmark%' end, pass, 101, test.id('sc_team'))),
                         format('%s: no candidates with another space as the boost, pass %s', who, pass));
      perform test.check(not exists (select 1 from search_candidates(case when pass = 'title' then '%' else '%textmark%' end, pass, 101, test.id('sc_team'), 0, 'infinity',
                                                                     '00000000-0000-0000-0000-000000000000',
                                                                     case when pass = 'title' then 'project'::entity_type end)),
                         format('%s: no candidates with a crafted cursor, pass %s', who, pass));
      perform test.check(not exists (select 1 from search_candidates('%needle%'' or true --', pass, 101)
                                     union all select 1 from search_candidates(case when pass = 'title' then '%\%%' else '%\%nxy%' end, pass, 101)
                                     union all select 1 from search_candidates('%needle%', pass, 101)),
                         format('%s: no candidates for crafted patterns, pass %s', who, pass));
    end loop;
  end loop;
  perform test.as_user('sc1');
  perform test.check(not exists (select 1 from search_candidates('%', 'title', 101) c where c.id = test.id('sc_gone_doc'))
                     and not exists (select 1 from search_candidates('%textmark%', 'text', 101) c where c.id = test.id('sc_gone_doc')),
                     'rows of a trashed space are never candidates');
  foreach pass in array array['title', 'text'] loop
    perform test.check(not exists (select 1 from search_candidates(case when pass = 'title' then '%' else '%textmark%' end, pass, 101) c
                                    where not exists (select 1 from documents x where x.id = c.id
                                                      union all select 1 from projects x where x.id = c.id
                                                      union all select 1 from areas x where x.id = c.id
                                                      union all select 1 from folders x where x.id = c.id
                                                      union all select 1 from tasks x where x.id = c.id
                                                      union all select 1 from events x where x.id = c.id)),
                       format('every candidate of a member is a row RLS shows them, pass %s', pass));
  end loop;
end $$;

-- a foreign space with matching rows as the boost space: none of its ids, nothing ranked 0
select test.as_user('sc2');
do $$
declare sp uuid := (select id from spaces where is_personal and created_by = test.id('sc2')); v uuid;
begin
  perform set_config('t.sc2_space', sp::text, false);
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'needle foreign') returning id)
  insert into documents (id, space_id, position) select _e.id, sp, 'a0' from _e returning id into v;
  perform set_config('t.sc2_title', v::text, false);
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'foreign body') returning id)
  insert into documents (id, space_id, position) select _e.id, sp, 'a1' from _e returning id into v;
  perform set_config('t.sc2_text', v::text, false);
end $$;
select test.as_admin();
update documents set plain_text = 'a needle here' where id = test.id('sc2_text');
select test.as_user('sc1');
do $$
declare pass text;
begin
  foreach pass in array array['title', 'text'] loop
    perform test.check(not exists (select 1 from search_candidates('%needle%', pass, 101, test.id('sc2_space')) c
                                    where c.id in (test.id('sc2_title'), test.id('sc2_text')) or c.rank = 0)
                       and exists (select 1 from search_candidates('%needle%', pass, 101, test.id('sc2_space'))),
                       format('a foreign boost space with matching rows yields none of its ids, pass %s', pass));
  end loop;
end $$;

-- search_path attacks: temp tables and a temp app_user_id() of the caller are never used, and the
-- caller's search_path does not reach into the function (pinned, names qualified).
-- (TEMP is revoked from PUBLIC: granted to organizer_app for this block only.)
select test.as_admin();
do $$ begin execute format('grant temp on database %I to organizer_app', current_database()); end $$;
select test.as_user('sc2');
do $$
begin
  create temp table space_members (space_id uuid, user_id uuid, role space_role);
  insert into pg_temp.space_members values (test.id('sc_team'), test.id('sc2'), 'owner');
  create temp table spaces (id uuid, deleted_at timestamptz);
  insert into pg_temp.spaces values (test.id('sc_team'), null);
  create temp table documents (id uuid, space_id uuid, title text, plain_text text, updated_at timestamptz,
                               deleted_at timestamptz, folder_id uuid);
  create function pg_temp.app_user_id() returns uuid language sql as 'select current_setting(''t.sc1'')::uuid';
  perform set_config('search_path', 'pg_temp, public, pg_catalog', true);
  -- sc2's own two documents only, nothing of the team
  perform test.check(not exists (select 1 from public.search_candidates('%', 'title', 101) c
                                  where c.id not in (test.id('sc2_title'), test.id('sc2_text')))
                     and not exists (select 1 from public.search_candidates('%textmark%', 'text', 101) c
                                      where c.id not in (test.id('sc2_title'), test.id('sc2_text'))),
                     'search_candidates ignores the caller''s temp tables, temp functions and search_path');
  perform set_config('search_path', 'public', true);
  drop table pg_temp.space_members, pg_temp.spaces, pg_temp.documents;
  drop function pg_temp.app_user_id();
  perform test.fails('create function public.app_user_id_x() returns uuid language sql as ''select null::uuid''',
                     'organizer_app cannot create functions in public', '42501');
end $$;
select test.as_admin();
do $$ begin execute format('revoke temp on database %I from organizer_app', current_database()); end $$;

-- ---------------------------------------------------------------- account deletion (ADR-025, para-model i.8)

-- names and preferences: the shown name, the own row only, column grants
do $$
declare u1 uuid; u2 uuid; u3 uuid;
begin
  insert into users (keycloak_sub, email, idp_name, email_verified) values ('sub-acc1', 'Acc.One@x.io', 'Acc One', true) returning id into u1;
  insert into users (keycloak_sub, email, idp_name, email_verified) values ('sub-acc2', 'acc2@x.io', 'Acc Two', true) returning id into u2;
  insert into users (keycloak_sub, email, idp_name, email_verified) values ('sub-acc3', 'acc3@x.io', 'Acc Three', true) returning id into u3;
  perform set_config('t.acc1', u1::text, false);
  perform set_config('t.acc2', u2::text, false);
  perform set_config('t.acc3', u3::text, false);
  perform test.check((select shown_name from users where id = u1) = 'Acc One', 'the shown name is the idp name by default');
  perform test.fails_c(format('update users set display_name = %L where id = %L', ' x', u1),
                       'display_name must be trimmed', '23514', 'users_display_name_check');
  perform test.fails_c(format('update users set display_name = %L where id = %L', repeat('x', 101), u1),
                       'display_name is at most 100 characters', '23514', 'users_display_name_check');
  perform test.fails_c(format('update users set settings = %L where id = %L', '[]', u1),
                       'settings is a json object', '23514', 'users_settings_check');
  perform test.fails_c(format('update users set email = null where id = %L', u1),
                       'a live user keeps an email', '23514', 'users_live_identity');
  perform test.fails_c(format('update users set deleted_at = now() where id = %L', u1),
                       'a tombstone holds nothing that identifies the person', '23514', 'users_tombstone_anonymous');
  -- avatar_url (the token's picture, 2026-12-17): an https URL, at most 2048 characters
  update users set avatar_url = 'https://img.example/a.png' where id = u1;
  perform test.check((select avatar_url from users where id = u1) = 'https://img.example/a.png',
                     'avatar_url takes an https URL');
  perform test.fails_c(format('update users set avatar_url = %L where id = %L', 'http://img.example/a.png', u1),
                       'avatar_url must be https', '23514', 'users_avatar_url_check');
  perform test.fails_c(format('update users set avatar_url = %L where id = %L', 'https://img.example/a b', u1),
                       'avatar_url has no whitespace', '23514', 'users_avatar_url_check');
  perform test.fails_c(format('update users set avatar_url = %L where id = %L', E'https://x.io/\u0085', u1),
                       'avatar_url has no C1 control character (printable ASCII only)', '23514', 'users_avatar_url_check');
  perform test.fails_c(format('update users set avatar_url = %L where id = %L', 'https://x.io/café', u1),
                       'avatar_url is ASCII only', '23514', 'users_avatar_url_check');
  perform test.fails_c(format('update users set avatar_url = %L where id = %L', 'https://x.io/' || repeat('a', 2036), u1),
                       'avatar_url is at most 2048 characters', '23514', 'users_avatar_url_check');
  perform test.fails_c(format('update users set deleted_at = now(), keycloak_sub = null, email = null, idp_name = null,'
                              ' email_verified = false where id = %L', u1),
                       'a tombstone keeps no avatar', '23514', 'users_tombstone_anonymous');
end $$;
select test.as_user('acc1');
do $$
declare n int;
begin
  update users set display_name = 'Custom One', settings = '{"theme":"dark"}' where id = test.id('acc1');
  perform test.check((select shown_name from users where id = test.id('acc1')) = 'Custom One',
                     'a user sets their own display name; the shown name follows it');
  update users set display_name = 'Hacked' where id = test.id('acc2');
  get diagnostics n = row_count;
  perform test.check(n = 0, 'a user cannot change another user''s row');
  perform test.fails(format('update users set email = %L where id = %L', 'z@x.io', test.id('acc1')),
                     'organizer_app cannot change the email', '42501', 'permission denied');
  perform test.fails(format('update users set idp_name = %L where id = %L', 'z', test.id('acc1')),
                     'organizer_app cannot change idp_name', '42501', 'permission denied');
  perform test.fails(format('update users set avatar_url = %L where id = %L', 'z', test.id('acc1')),
                     'organizer_app cannot change avatar_url', '42501', 'permission denied');
  perform test.fails(format('update users set deleted_at = now() where id = %L', test.id('acc1')),
                     'organizer_app cannot set deleted_at', '42501', 'permission denied');
  perform test.fails(format('delete from users where id = %L', test.id('acc1')),
                     'organizer_app cannot delete users', '42501', 'permission denied');
  perform test.fails('select * from deleted_accounts', 'organizer_app cannot read deleted_accounts', '42501', 'permission denied');
  perform test.fails('select account_deleted(''x'')', 'organizer_app cannot execute account_deleted', '42501', 'permission denied');
end $$;

-- the scene: acc1 owns a live shared space (with acc2), owns a trashed shared space alone (with acc3 as
-- editor), is an editor of acc2's space (an accepted invite, an assigned task, an unversioned edit)
select test.as_admin();
do $$
declare s_live uuid; s_trash uuid; s_other uuid; t uuid; d uuid; sp1 uuid;
begin
  insert into spaces (title, created_by) values ('Acc live', test.id('acc1')) returning id into s_live;
  perform test.add_member(s_live, test.id('acc2'), 'editor');
  insert into spaces (title, created_by) values ('Acc trashed', test.id('acc1')) returning id into s_trash;
  perform test.add_member(s_trash, test.id('acc3'), 'editor');
  update spaces set deleted_at = now() where id = s_trash;
  insert into spaces (title, created_by) values ('Acc other', test.id('acc2')) returning id into s_other;
  perform set_config('t.acc_live', s_live::text, false);
  perform set_config('t.acc_trash', s_trash::text, false);
  perform set_config('t.acc_other', s_other::text, false);
  select id into sp1 from spaces where is_personal and created_by = test.id('acc1');
  perform set_config('t.acc_personal', sp1::text, false);
end $$;
select test.as_user('acc2');
select create_invite(test.id('acc_other'), 'editor', 'acc.one@X.io', test.h('acc-invite'));
select test.as_user('acc1');
select accept_invite(test.h('acc-invite'));
-- acc3 invites acc1 into a space acc1 later leaves (the accepted invite of a left space), and sends a
-- second invite to acc1's email that stays pending
select test.as_admin();
do $$
declare s uuid;
begin
  insert into spaces (title, created_by) values ('Acc left', test.id('acc3')) returning id into s;
  perform set_config('t.acc_left', s::text, false);
end $$;
select test.as_user('acc3');
select create_invite(test.id('acc_left'), 'viewer', 'acc.one@x.io', test.h('acc-invite-left'));
select test.as_user('acc1');
select accept_invite(test.h('acc-invite-left'));
delete from space_members where space_id = test.id('acc_left') and user_id = test.id('acc1');
select test.as_user('acc3');
select create_invite(test.id('acc_left'), 'editor', 'ACC.ONE@x.io', test.h('acc-invite-pending'));
select test.as_admin();
select test.fails_c(format('update space_invites set email = null where token_hash = %L', test.h('acc-invite-pending')),
                    'a pending invite keeps its email (space_invites_email_present)', '23514', 'space_invites_email_present');
do $$
declare t uuid; d uuid;
begin
  with _e as (insert into entities (space_id, kind, title) values (test.id('acc_other'), 'task', 'For acc1') returning id)
  insert into tasks (id, space_id, assignee_id) select _e.id, test.id('acc_other'), test.id('acc1') from _e returning id into t;
  with _e as (insert into entities (space_id, kind, title) values (test.id('acc_other'), 'document', 'Acc doc') returning id)
  insert into documents (id, space_id) select _e.id, test.id('acc_other') from _e returning id into d;
  update documents set unversioned_contributor_ids = array[test.id('acc1'), test.id('acc2')] where id = d;
  perform set_config('t.acc_task', t::text, false);
  perform set_config('t.acc_doc', d::text, false);
end $$;

select test.as_user('acc1');
do $$
begin
  perform test.check((select array_agg(name) from account_deletion_blockers()) = '{Acc live}',
                     'account_deletion_blockers lists the live shared spaces I alone own (not trashed, not personal)');
  perform test.fails_c('select delete_account()', 'delete_account refuses while the only owner of a live shared space',
                       '55000', 'sole_owner');
  perform test.check(test.error_detail('select delete_account()')::jsonb
                       = jsonb_build_array(jsonb_build_object('id', test.id('acc_live'), 'name', 'Acc live')),
                     'sole_owner names the blocking spaces in DETAIL');
  perform test.check((select deleted_at is null from spaces where id = test.id('acc_personal'))
                     and (select deleted_at is null from users where id = test.id('acc1')),
                     'a refused deletion changes nothing');
  -- the personal-space guard: a client cannot use app.account_deletion
  perform set_config('app.account_deletion', 'on', true);
  perform test.fails_c(format('update spaces set deleted_at = now() where id = %L', test.id('acc_personal')),
                       'a client setting app.account_deletion still cannot trash a personal space', '23514', 'personal_space');
  perform set_config('app.account_deletion', '', true);
end $$;
-- acc1 makes acc2 a co-owner: no longer blocked
select test.as_user('acc1');
update space_members set role = 'owner' where space_id = test.id('acc_live') and user_id = test.id('acc2');
select test.check(not exists (select 1 from account_deletion_blockers()), 'with a co-owner the space does not block');

-- live notifications of the deletion (recorded like the live-update section)
reset role;
create or replace function public.organizer_send_notify(p_channel text, p_payload text) returns void
language sql set search_path = pg_catalog, public as $$
  insert into test.notices (channel, payload) values (p_channel, p_payload::jsonb)
$$;
delete from test.notices;
select test.delete_account(test.id('acc1'));
select test.check(exists (select 1 from test.notices where payload ->> 'type' = 'member.deleted'
                            and payload ->> 'id' = test.id('acc1')::text and payload ->> 'spaceId' = test.id('acc_live')::text)
                  and exists (select 1 from test.notices where payload ->> 'type' = 'member.deleted'
                                and payload ->> 'id' = test.id('acc1')::text and payload ->> 'spaceId' = test.id('acc_other')::text)
                  and exists (select 1 from test.notices where payload ->> 'type' = 'space.deleted'
                                and payload ->> 'id' = test.id('acc_personal')::text)
                  and exists (select 1 from test.notices where payload ->> 'type' = 'space.deleted'
                                and payload ->> 'id' = test.id('acc_trash')::text),
                  'account deletion notifies member.deleted per left space and space.deleted for the personal and deleted spaces');
delete from test.notices;
create or replace function public.organizer_send_notify(p_channel text, p_payload text) returns void
language sql set search_path = pg_catalog, public, pg_temp as $$
  select pg_catalog.pg_notify(p_channel, p_payload)
$$;

select test.as_admin();
do $$
declare u users;
begin
  select * into u from users where id = test.id('acc1');
  perform test.check(u.keycloak_sub is null and u.email is null and u.idp_name is null and u.display_name is null
                     and u.avatar_url is null and u.settings = '{}' and not u.email_verified and u.deleted_at is not null
                     and u.shown_name = 'Deleted user',
                     'the user row is an anonymised tombstone shown as Deleted user');
  perform test.check((select count(*) from deleted_accounts where keycloak_sub = 'sub-acc1') = 1
                     and (select deleted_on from deleted_accounts where keycloak_sub = 'sub-acc1') = current_date,
                     'the sub is recorded in deleted_accounts (sub and date only)');
  perform test.check(not exists (select 1 from spaces where id = test.id('acc_trash'))
                     and not exists (select 1 from revisions where space_id = test.id('acc_trash')),
                     'a trashed shared space the user alone owned is deleted for good');
  perform test.check((select deleted_at is not null and deleted_by = test.id('acc1') from spaces where id = test.id('acc_personal')),
                     'the personal space is in the trash');
  perform test.check(not exists (select 1 from space_members where user_id = test.id('acc1')
                                   and space_id in (test.id('acc_live'), test.id('acc_other'))),
                     'the user left every shared space');
  perform test.check((select count(*) from space_former_members where user_id = test.id('acc1')
                        and space_id in (test.id('acc_live'), test.id('acc_other'))) = 2,
                     'leaving records former member rows');
  perform test.check(exists (select 1 from spaces where id = test.id('acc_live') and deleted_at is null),
                     'a co-owned shared space stays');
  perform test.check((select assignee_id from tasks where id = test.id('acc_task')) = test.id('acc1'),
                     'a task assigned to the user keeps the tombstone as assignee');
  perform test.check((select unversioned_contributor_ids from documents where id = test.id('acc_doc')) = array[test.id('acc2')]
                     and (select version from documents where id = test.id('acc_doc')) = 1,
                     'the user is removed from unversioned_contributor_ids without a new version');
  perform test.check((select count(*) from space_invites where accepted_by = test.id('acc1')) = 2
                     and (select bool_and(email is null and accepted_at is not null) from space_invites
                           where accepted_by = test.id('acc1')),
                     'invites the user accepted stay as history, without the email (also in a space it had left)');
  perform test.check((select email from space_invites where token_hash = test.h('acc-invite-pending')) = 'ACC.ONE@x.io'
                     and (select accepted_at is null and revoked_at is null from space_invites
                           where token_hash = test.h('acc-invite-pending')),
                     'a pending invite another user sent to that email is not touched');
  perform test.check(not exists (select 1 from space_invites where email = 'acc.one@x.io' and accepted_at is not null),
                     'no accepted invite keeps the deleted user''s email');
  perform test.check(not exists (select 1 from users where email = 'acc.one@x.io' or idp_name = 'Acc One'
                                    or display_name = 'Custom One'),
                     'no users row keeps the email or the names');
end $$;

-- other members read the tombstone as Deleted user (former member)
select test.as_user('acc2');
select test.check((select shown_name from users where id = test.id('acc1')) = 'Deleted user'
                  and (select email from users where id = test.id('acc1')) is null,
                  'members read a deleted user as Deleted user, without email');
select test.check(not exists (select 1 from spaces where id = test.id('acc_personal')),
                  'nobody else sees the trashed personal space');
select test.check((select email is null and status = 'used' and accepted_by = test.id('acc1')
                     from list_invites(test.id('acc_other')) where accepted_by = test.id('acc1')),
                  'list_invites lists an invite whose acceptor was deleted: used, no email');
select test.fails_c(format('select * from inspect_invite(%L)', test.h('acc-invite')),
                    'inspect_invite of an invite whose email was cleared: invite_used', '22023', 'invite_used');

-- a deleted account cannot delete again, and sign-in with its sub creates nothing
select test.as_user('acc1');
select test.fails_c('select delete_account()', 'a tombstone cannot delete again (account_deleted)', '42501', 'account_deleted');
do $$
declare n int;
begin
  update users set display_name = 'Back', settings = '{"theme":"dark"}' where id = test.id('acc1');
  get diagnostics n = row_count;
  perform test.check(n = 0, 'a tombstone cannot change its row (users_update: deleted_at is null)');
  perform test.fails('insert into spaces (title, created_by) values (''Ghost'', app_user_id())',
                     'a tombstone cannot create a space (spaces_insert)', '42501', 'row-level security policy');
end $$;
-- t8_owner re-reads the creator: even past RLS (the table owner) no space gets a deleted owner
select test.as_admin();
select test.fails_c(format('insert into spaces (title, created_by) values (''Ghost'', %L)', test.id('acc1')),
                    't8_owner refuses a space whose creator is a deleted account', '42501', 'account_deleted');
select test.check((select bool_and(p.prosecdef and p.proconfig @> array['search_path=pg_catalog, public, pg_temp'])
                     from pg_proc p where p.oid in ('public.space_add_owner()'::regprocedure,
                                                    'public.lock_membership(uuid, uuid)'::regprocedure)),
                  't8_owner (space_add_owner) and lock_membership are security definer with a pinned search_path');
select test.check(has_function_privilege('organizer_app', 'lock_membership(uuid, uuid)', 'execute')
                  and not has_function_privilege('organizer_auth', 'lock_membership(uuid, uuid)', 'execute')
                  and not has_function_privilege('organizer_collab', 'lock_membership(uuid, uuid)', 'execute')
                  and not has_function_privilege('public', 'lock_membership(uuid, uuid)', 'execute'),
                  'EXECUTE lock_membership: organizer_app only');
select test.check(exists (select 1 from pg_indexes where indexname = 'space_invites_accepted_by_idx'),
                  'space_invites_accepted_by_idx exists (delete_account finds accepted invites)');
select test.as_admin();
select set_config('t.users_before', (select count(*) from users)::text, false);
select set_config('t.personal_before', (select count(*) from spaces where is_personal)::text, false);
grant usage on schema test to organizer_auth;
grant execute on all functions in schema test to organizer_auth;
set role organizer_auth;
do $$
declare n int;
begin
  perform test.check(account_deleted('sub-acc1') and not account_deleted('sub-acc2') and not account_deleted('nobody'),
                     'account_deleted is true only for a deleted sub');
  perform test.check(not exists (select 1 from users where id = test.id('acc1')),
                     'organizer_auth does not see tombstones');
  perform test.fails_c('insert into users (keycloak_sub, email, idp_name) values (''sub-acc1'', ''new@x.io'', ''New'')',
                       'a user cannot be created again for a deleted sub (trigger t0_deleted)', '42501', 'account_deleted');
  perform test.fails('select * from deleted_accounts', 'organizer_auth cannot read deleted_accounts', '42501', 'permission denied');
  perform test.fails(format('delete from users where id = %L', test.id('acc2')),
                     'organizer_auth cannot delete users (no hard delete)', '42501', 'permission denied');
  perform test.fails(format('update users set keycloak_sub = %L where id = %L', 'sub-acc1', test.id('acc2')),
                     'organizer_auth cannot change a sub', '42501', 'permission denied');
  update users set email = 'x@x.io' where id = test.id('acc1');
  get diagnostics n = row_count;
  perform test.check(n = 0, 'organizer_auth cannot revive a tombstone');
  perform test.fails('select delete_account()', 'organizer_auth cannot execute delete_account', '42501', 'permission denied');
end $$;
reset role;
select test.check((select count(*) from users) = current_setting('t.users_before')::bigint
                  and (select count(*) from spaces where is_personal) = current_setting('t.personal_before')::bigint,
                  'nothing is created for the deleted sub (users and personal spaces counted before and after)');
select test.check(not has_function_privilege('organizer_app', 'account_deleted(text)', 'execute')
                  and has_function_privilege('organizer_auth', 'account_deleted(text)', 'execute')
                  and not has_function_privilege('organizer_collab', 'account_deleted(text)', 'execute')
                  and has_function_privilege('organizer_app', 'delete_account()', 'execute')
                  and not has_function_privilege('organizer_auth', 'delete_account()', 'execute')
                  and not has_function_privilege('organizer_collab', 'delete_account()', 'execute')
                  and not has_function_privilege('organizer_app', 'users_refuse_deleted()', 'execute')
                  and not has_function_privilege('organizer_auth', 'users_refuse_deleted()', 'execute'),
                  'EXECUTE: delete_account organizer_app only, account_deleted organizer_auth only, the trigger nobody');
select test.check((select bool_and(p.prosecdef and p.proconfig @> array['search_path=pg_catalog, public, pg_temp'])
                     from pg_proc p where p.oid in ('public.delete_account()'::regprocedure,
                                                    'public.account_deleted(text)'::regprocedure,
                                                    'public.users_refuse_deleted()'::regprocedure)),
                  'delete_account, account_deleted and the users trigger are security definer with a pinned search_path');
select test.check((select relrowsecurity from pg_class where oid = 'public.deleted_accounts'::regclass)
                  and not exists (select 1 from pg_policies where tablename = 'deleted_accounts')
                  and not has_table_privilege('organizer_app', 'deleted_accounts', 'select')
                  and not has_table_privilege('organizer_auth', 'deleted_accounts', 'select')
                  and not has_table_privilege('organizer_collab', 'deleted_accounts', 'select'),
                  'deleted_accounts: RLS on, no policies, no grants');
select test.check(not exists (select 1 from pg_proc where proname = 'delete_user_spaces')
                  and not exists (select 1 from pg_trigger where tgrelid = 'public.users'::regclass and tgname = 't1_spaces'),
                  'the hard user delete (delete_user_spaces) is gone');
select test.check(collab_resolve_user('sub-acc1') is null, 'collab resolves no user for a deleted sub');

-- purge_trash removes the personal space of a deleted account after the interval
do $$
begin
  perform purge_trash(interval '0 seconds');
  perform test.check(not exists (select 1 from spaces where id = test.id('acc_personal'))
                     and exists (select 1 from users where id = test.id('acc1')),
                     'purge_trash removes a deleted account''s personal space; the tombstone stays');
end $$;

-- review item 16 (fixed by 0002_hardening): write_revision no longer trusts the GUCs app.revision_op
-- and app.restored_from (any role sets them with set_config); a restore is recorded only for a row
-- marked in restore_marks by restore_revision (mark_restore, which checks its caller) or by
-- collab_create_checkpoint.
do $$
declare sp uuid; t uuid; r record; n int;
begin
  perform test.as_admin();
  insert into spaces (title, created_by) values ('Item 16', test.id('a')) returning id into sp;
  perform test.as_user('a');
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Plain') returning id)
  insert into tasks (id, space_id) select _e.id, sp from _e returning id into t;
  -- a plain title edit, with the GUCs set by the caller (organizer_app, editor/owner)
  perform set_config('app.revision_op', 'restore', false);
  perform set_config('app.restored_from', '999', false);
  update entities set title = 'Edited' where id = t;
  set constraints t9_entity_revision immediate;
  perform set_config('app.revision_op', 'delete', false);
  perform set_config('app.restored_from', '', false);
  update entities set title = 'Edited again' where id = t;
  set constraints t9_entity_revision immediate;
  perform set_config('app.revision_op', 'restore', false);
  perform set_config('app.restored_from', '7', false);
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Forged create') returning id)
  insert into tasks (id, space_id) select _e.id, sp from _e;
  -- the GUCs still set: a real restore records itself, a later edit in the same transaction does not
  n := restore_revision('task', t, 1);
  update entities set title = 'After restore' where id = t;
  set constraints t9_entity_revision immediate;
  perform set_config('app.revision_op', '', false);
  perform set_config('app.restored_from', '', false);
  perform test.fails(format('select mark_restore(''task'', %L, 1)', t),
                     'organizer_app cannot call mark_restore directly', '42501', 'only by restore_revision');
  perform test.fails(format($f$do $b$ declare p_type entity_type := 'task'; p_entity uuid := %L; p_version int := 1;
                              begin perform mark_restore(p_type, p_entity, p_version); end $b$ $f$, t),
                     'mark_restore refuses a caller that imitates restore_revision''s statement', '42501', 'only by restore_revision');
  perform test.fails(format($f$select 1 from restore_marks$f$),
                     'organizer_app cannot read restore_marks', '42501');
  perform test.as_admin();
  select op, restored_from, changed_fields into r from revisions
   where entity_type = 'task' and entity_id = t and version = 2;
  perform test.check(r.op = 'update' and r.restored_from is null and r.changed_fields = '{title}',
                     'review item 16: app.revision_op/app.restored_from set by organizer_app do not make an edit a restore');
  perform test.check((select op from revisions where entity_type = 'task' and entity_id = t and version = 3) = 'update',
                     'review item 16: app.revision_op = delete set by organizer_app does not make an edit a delete');
  perform test.check((select v.op = 'create' and v.restored_from is null from revisions v join entities e on e.id = v.entity_id
                       where e.space_id = sp and e.kind = 'task' and e.title = 'Forged create' and v.version = 1),
                     'review item 16: on insert op stays create and restored_from stays null');
  perform test.check(n = 4 and (select op = 'restore' and restored_from = 1 from revisions
                                 where entity_type = 'task' and entity_id = t and version = 4),
                     'review item 16: restore_revision still records op restore and restored_from');
  perform test.check((select op = 'update' and restored_from is null from revisions
                       where entity_type = 'task' and entity_id = t and version = 5),
                     'review item 16: an edit after a restore in the same transaction is a plain update');
  perform test.check(not exists (select 1 from restore_marks),
                     'review item 16: no restore mark is left behind');
end $$;

-- mark_restore in a non-superuser session (as the API's login): restore_revision only as a top-level
-- statement; every wrapped call and the forged frames are 42501. tests.sql itself runs as a superuser
-- session, where frames after restore_revision are allowed (see mark_restore).
select test.as_admin();
create role organizer_test_api_login login;
grant organizer_app to organizer_test_api_login;
grant usage on schema test to organizer_test_api_login;
select set_config('t.task16', (select e.id::text from entities e join spaces s on s.id = e.space_id
                                where s.title = 'Item 16' and e.kind = 'task' and e.title = 'After restore'), false);
set session authorization organizer_test_api_login;
select set_config('app.user_id', current_setting('t.a'), false);
set role organizer_app;
-- the legitimate path: a top-level select (the API's form)
select restore_revision('task', current_setting('t.task16')::uuid, 2);
select test.check((select op = 'restore' and restored_from = 2 from revisions
                    where entity_id = current_setting('t.task16')::uuid
                    order by version desc limit 1),
                  'a top-level restore_revision in a non-superuser session records the restore');
do $$
declare t uuid := current_setting('t.task16')::uuid;
begin
  perform test.fails(format('select restore_revision(''task'', %L, 1)', t),
                     'restore_revision wrapped in EXECUTE is refused in a non-superuser session', '42501',
                     'only by restore_revision as a top-level statement');
  -- a quoted identifier with newlines that imitates the restore_revision frame
  perform test.fails(format($f$do $b$ declare p_type entity_type := 'task'; p_entity uuid := %L; p_version int := 999;
    begin perform mark_restore(p_type, p_entity, p_version)"
PL/pgSQL function restore_revision(entity_type,uuid,integer) line 1 at PERFORM
"; update entities set title = 'x' where id = p_entity; end $b$ $f$, t),
                     'a newline identifier imitating the restore_revision frame is refused', '42501',
                     'only by restore_revision as a top-level statement');
  -- the same with a trailing extra frame imitated too
  perform test.fails(format($f$do $b$ declare p_type entity_type := 'task'; p_entity uuid := %L; p_version int := 999;
    begin perform mark_restore(p_type, p_entity, p_version)"
PL/pgSQL function restore_revision(entity_type,uuid,integer) line 1 at PERFORM
PL/pgSQL function inline_code_block line 1 at PERFORM
"; end $b$ $f$, t),
                     'an imitated restore_revision frame followed by another frame is refused', '42501',
                     'only by restore_revision as a top-level statement');
end $$;
reset role;
reset session authorization;
select test.as_admin();
select test.check(not exists (select 1 from revisions where entity_id = current_setting('t.task16')::uuid
                                and restored_from = 999)
                  and not exists (select 1 from restore_marks),
                  'no forged restore of version 999, no restore mark left behind');
drop owned by organizer_test_api_login;
drop role organizer_test_api_login;

-- ---------------------------------------------------------------- creating a space (spaces_select)

do $$
declare sp uuid := gen_random_uuid();
begin
  perform test.as_user('a');
  perform test.fails('insert into spaces (title) values (''Returning'') returning id',
                     'INSERT ... RETURNING of a space is refused (no membership during the statement)', '42501');
  insert into spaces (id, title) values (sp, 'Own id');
  perform test.check((select title from spaces where id = sp) = 'Own id',
                     'a space inserted with an own id is readable by its creator in the next statement');
  -- still the same transaction (created_at = now()): the creator hands the space over and leaves
  perform test.as_admin();
  perform test.add_member(sp, test.id('b'), 'owner');
  perform test.as_user('a');
  delete from space_members where space_id = sp and user_id = test.id('a');
  perform test.check(not exists (select 1 from spaces where id = sp),
                     'a creator without a membership does not see the space, even in the transaction that created it');
  perform test.as_admin();
end $$;

-- ---------------------------------------------------------------- tasks.completed_by, projects/areas.activity_at

do $$
declare sp uuid; t uuid; t2 uuid; pr uuid; ar uuid; ar2 uuid; lk uuid; pa uuid; u uuid;
        v int; n int; act timestamptz; upd timestamptz; revs bigint;
begin
  perform test.as_admin();
  insert into spaces (title, created_by) values ('Activity', test.id('a')) returning id into sp;
  perform test.add_member(sp, test.id('b'), 'editor');
  -- completed_by
  perform test.as_user('a');
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Done by') returning id)
  insert into tasks (id, space_id) select _e.id, sp from _e returning id into t;
  perform test.check((select completed_by is null from tasks where id = t), 'a new task that is not done has no completed_by');
  perform test.fails(format('update tasks set completed_by = %L where id = %L', test.id('a'), t),
                     'organizer_app cannot write tasks.completed_by', '42501', 'permission denied');
  perform test.fails(format('insert into tasks (space_id, completed_by) values (%L, %L)', sp, test.id('a')),
                     'organizer_app cannot insert tasks.completed_by', '42501', 'permission denied');
  perform test.as_user('b');
  update tasks set status = 'done', completed_at = now() where id = t;
  perform test.check((select completed_by = test.id('b') from tasks where id = t),
                     'setting a task done records completed_by = app.user_id');
  perform test.as_user('a');
  update entities set title = 'Done by B' where id = t;
  set constraints t9_entity_revision immediate;
  perform test.check((select completed_by = test.id('b') from tasks where id = t),
                     'another edit of a done task keeps completed_by');
  update tasks set status = 'todo', completed_at = null where id = t;
  perform test.check((select completed_by is null from tasks where id = t), 'leaving done clears completed_by');
  perform test.check((select changed_fields from revisions where entity_id = t order by version desc limit 1)
                       = '{completed_at,status}', 'completed_by is not in changed_fields');
  -- restore of the done version (status todo -> done) records the restoring user
  n := restore_revision('task', t, 2);
  perform test.check((select status = 'done' and completed_by = test.id('a') from tasks where id = t),
                     'a restore_revision that makes the task done sets completed_by to the restoring user');
  perform test.check((select (snapshot ->> 'completed_by')::uuid = test.id('a') from revisions where entity_id = t and version = n),
                     'the revision snapshot carries completed_by');
  -- restore of another done version while done: completed_at from the snapshot, completed_by follows
  perform test.as_user('b');
  update tasks set completed_at = clock_timestamp() where id = t;
  perform test.check((select completed_by = test.id('b') from tasks where id = t),
                     'a new completed_at while the task stays done records the current user');
  perform test.as_user('a');
  n := restore_revision('task', t, 2);
  perform test.check((select status = 'done' and completed_by = test.id('a')
                        and completed_at = (select (snapshot ->> 'completed_at')::timestamptz from revisions
                                             where entity_id = t and version = 2) from tasks where id = t),
                     'a restore that keeps the task done but changes completed_at records the restoring user');
  n := restore_revision('task', t, 4);
  perform test.check((select status = 'todo' and completed_by is null from tasks where id = t),
                     'a restore_revision to a version that is not done clears completed_by');
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Born done') returning id)
  insert into tasks (id, space_id, status, completed_at) select _e.id, sp, 'done', now() from _e returning id into t2;
  perform test.check((select completed_by = test.id('a') from tasks where id = t2), 'a task inserted done records completed_by');
  -- complete_task, final completion
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Routine end') returning id)
  insert into tasks (id, space_id, due_date, repeat_rule, repeat_start) select _e.id, sp, '2027-01-01', 'FREQ=DAILY', '2027-01-01' from _e returning id, version into t2, v;
  perform complete_task(t2, v, null, true);
  perform test.check((select status = 'done' and completed_by = test.id('a') from tasks where id = t2),
                     'complete_task ending a routine sets completed_by');
  perform undo_task_completion(t2, (select id from task_completions where task_id = t2),
                               (select version from tasks where id = t2));
  perform test.check((select status = 'todo' and completed_by is null and repeat_rule is not null from tasks where id = t2),
                     'undoing the final routine completion clears completed_by');
  -- FK on delete set null (a superuser deleting a user row)
  perform test.as_admin();
  insert into users (keycloak_sub, email, idp_name) values ('sub-cb', 'cb@x.io', 'Completer') returning id into u;
  perform test.add_member(sp, u, 'editor');
  perform set_config('app.user_id', u::text, false);
  set role organizer_app;
  update tasks set status = 'done', completed_at = now() where id = t;
  perform test.as_admin();
  perform test.check((select completed_by = u from tasks where id = t), 'completed_by set for the temporary user');
  select version into v from tasks where id = t;
  delete from space_members where user_id = u and space_id = sp;
  delete from space_former_members where user_id = u;
  delete from spaces where is_personal and created_by = u;
  delete from users where id = u;
  perform test.check((select completed_by is null and status = 'done' and version = v from tasks where id = t),
                     'deleting the user sets completed_by null without a new version');

  -- activity_at
  perform test.as_user('a');
  insert into projects (space_id, title) values (sp, 'P act') returning id into pr;
  insert into areas (space_id, title) values (sp, 'A act') returning id into ar;
  insert into areas (space_id, title) values (sp, 'A act 2') returning id into ar2;
  perform test.fails(format('update projects set activity_at = now() where id = %L', pr),
                     'organizer_app cannot write projects.activity_at', '42501', 'permission denied');
  perform test.fails(format('update areas set activity_at = now() where id = %L', ar),
                     'organizer_app cannot write areas.activity_at', '42501', 'permission denied');
  perform test.fails(format('insert into areas (space_id, title, activity_at) values (%L, ''x'', now())', sp),
                     'organizer_app cannot insert areas.activity_at', '42501', 'permission denied');
  perform test.as_admin();
  perform test.reset_activity('projects', array[pr]);
  perform test.reset_activity('areas', array[ar, ar2]);
  perform test.as_user('a');
  update projects set title = 'P act renamed' where id = pr;
  perform test.check((select activity_at > '2001-01-01' from projects where id = pr), 'a project field change moves activity_at');
  perform test.as_admin();
  perform test.reset_activity('projects', array[pr]);
  perform test.as_user('a');
  update projects set archived_at = now() where id = pr;
  perform test.check((select activity_at > '2001-01-01' from projects where id = pr), 'archiving a project moves activity_at');
  update projects set archived_at = null where id = pr;
  update areas set deleted_at = now() where id = ar2;
  perform test.check((select activity_at > '2001-01-01' from areas where id = ar2), 'trashing an area moves activity_at');
  -- item link add on a project, then a linked task change, then remove
  perform test.as_admin();
  perform test.reset_activity('projects', array[pr]);
  perform test.as_user('a');
  select version, updated_at into v, upd from projects where id = pr;
  select count(*) into revs from revisions where entity_id = pr;
  insert into item_links (space_id, project_id, item_id) values (sp, pr, t) returning id into lk;
  perform test.check((select activity_at > '2001-01-01' from projects where id = pr), 'adding an item link moves the project''s activity_at');
  perform test.check((select version = v and updated_at = upd from projects where id = pr)
                     and (select count(*) from revisions where entity_id = pr) = revs,
                     'a link add does not bump the project version, updated_at or write a revision');
  perform test.as_admin();
  perform test.reset_activity('projects', array[pr]);
  perform test.as_user('a');
  update entities set title = 'Linked change' where id = t;
  set constraints t9_entity_revision immediate;
  perform test.check((select activity_at = '2000-01-01' from projects where id = pr),
                     'a change of a linked task does not move activity_at');
  delete from item_links where id = lk;
  perform test.check((select activity_at > '2001-01-01' and version = v from projects where id = pr),
                     'removing an item link moves the project''s activity_at, version unchanged');
  -- item link on an area
  perform test.as_admin();
  perform test.reset_activity('areas', array[ar]);
  perform test.as_user('a');
  select version into v from areas where id = ar;
  insert into item_links (space_id, area_id, item_id) values (sp, ar, t) returning id into lk;
  perform test.check((select activity_at > '2001-01-01' and version = v from areas where id = ar),
                     'adding an item link moves the area''s activity_at, version unchanged');
  perform test.as_admin();
  perform test.reset_activity('areas', array[ar]);
  perform test.as_user('a');
  delete from item_links where id = lk;
  perform test.check((select activity_at > '2001-01-01' from areas where id = ar), 'removing an item link moves the area''s activity_at');
  -- project_areas: both ends
  perform test.as_admin();
  perform test.reset_activity('projects', array[pr]);
  perform test.reset_activity('areas', array[ar]);
  perform test.as_user('a');
  insert into project_areas (space_id, project_id, area_id) values (sp, pr, ar) returning id into pa;
  perform test.check((select activity_at > '2001-01-01' from projects where id = pr)
                     and (select activity_at > '2001-01-01' from areas where id = ar),
                     'adding a project-area link moves activity_at of both ends');
  perform test.as_admin();
  perform test.reset_activity('projects', array[pr]);
  perform test.reset_activity('areas', array[ar]);
  perform test.as_user('a');
  delete from project_areas where id = pa;
  perform test.check((select activity_at > '2001-01-01' from projects where id = pr)
                     and (select activity_at > '2001-01-01' from areas where id = ar),
                     'removing a project-area link moves activity_at of both ends');
  perform test.check(not exists (select 1 from revisions where entity_id in (pr, ar) and 'activity_at' = any (changed_fields)),
                     'activity_at never appears in changed_fields');
  perform test.as_admin();
end $$;

-- ---------------------------------------------------------------- entity registry and dormant rows (0006)
-- capture-classify.md 2.1–2.3 (PR 3). No kind change exists yet (PR 8), so a dormant row is made here
-- by the superuser with session_replication_role = replica: ordinary triggers (t0_entity, bump, revision,
-- notify, t9_one_live) and the foreign-key checks do not fire for those two inserts only, so t0_entity
-- stays strict for every other insert. The rows satisfy the invariant: the registry kind's row is live,
-- the other kind's row of the id is dormant (home inbox, no folder, not archived, not trashed).
do $$
declare sp uuid; p uuid; a uuid; f uuid; d1 uuid; t2 uuid; v int; n int; st text; r record;
begin
  perform test.as_admin();
  insert into spaces (title, created_by) values ('Registry', test.id('a')) returning id into sp;
  perform test.as_user('a');
  insert into projects (space_id, title) values (sp, 'Reg project') returning id into p;
  insert into areas (space_id, title) values (sp, 'Reg area') returning id into a;
  insert into folders (space_id, title) values (sp, 'Reg folder') returning id into f;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'Reg live doc') returning id)
  insert into documents (id, space_id) select _e.id, sp from _e returning id into d1;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Reg live task') returning id)
  insert into tasks (id, space_id, repeat_rule, repeat_start, due_date) select _e.id, sp, 'FREQ=DAILY', current_date, current_date from _e returning id into t2;
  -- t0_entity: one registry row per insert, kind from the table, version 1, readable by members
  perform test.check((select array_agg(kind::text || ':' || version order by kind) from entities
                       where id in (p, a, f, d1, t2) and space_id = sp)
                     = array['document:1', 'task:1', 'project:1', 'area:1', 'folder:1'],
                     't0_entity registers every new id with its kind and version 1 (members read entities)');
  -- RLS on entities: members only
  perform test.as_user('b');
  perform test.check((select count(*) from entities where space_id = sp) = 0
                     and (select count(*) from entities where id in (p, a, f, d1, t2)) = 0,
                     'a non-member reads no registry row of the space (RLS)');
  perform test.as_admin();
  perform test.add_member(sp, test.id('c'), 'viewer');
  perform test.as_user('c');
  perform test.check((select count(*) from entities where id in (p, a, f, d1, t2)) = 5, 'a viewer reads the registry rows');
  perform test.as_admin();
  delete from space_members where space_id = sp and user_id = test.id('c');
  perform test.as_user('c');
  perform test.check((select count(*) from entities where space_id = sp) = 0, 'a removed member reads no registry row');
  -- entity_bump_version under an app.user_id that may not edit the space (the table owner bypasses RLS)
  perform test.as_admin();
  perform set_config('app.user_id', test.id('b')::text, true);
  perform test.fails(format('update tasks set priority = 2 where id = %L', t2),
                     'entity_bump_version refuses a bump for a user who is not an editor of the space', '42501');
  perform set_config('app.user_id', '', true);
  perform test.as_user('a');
  perform test.fails_c(format('insert into tasks (id, space_id) values (%L, %L)', p, sp),
                       't0_entity refuses an insert with an id already in the registry (other kind)', '42501', 'entity_exists');
  perform test.fails_c(format('insert into documents (id, space_id) values (%L, %L)', d1, sp),
                       't0_entity refuses an insert with an id already in the registry (same kind)', '42501', 'entity_exists');
  perform test.fails_c(format('insert into events (id, space_id, start_local, end_local, timezone, start_at, end_at)
                               values (%L, %L, ''2026-01-01T10:00'', ''2026-01-01T11:00'', ''UTC'',
                                       ''2026-01-01T10:00Z'', ''2026-01-01T11:00Z'')', d1, sp),
                       't0_entity refuses an events insert with an id already in the registry', '42501', 'entity_exists');
  -- organizer_app never writes the registry, the dormant flag or the counter
  perform test.fails(format('update entities set version = 9 where id = %L', d1),
                     'organizer_app cannot update entities', '42501', 'permission denied');
  perform test.fails(format('insert into entities (space_id, kind, title, version) values (%L, ''task'', ''X'', 9)', sp),
                     'organizer_app cannot insert entities.version', '42501', 'permission denied');
  perform test.fails(format('delete from entities where id = %L', d1),
                     'organizer_app cannot delete from entities', '42501', 'permission denied');
  perform test.fails(format('update tasks set dormant = true where id = %L', t2),
                     'organizer_app cannot update dormant', '42501', 'permission denied');
  perform test.fails(format('insert into tasks (space_id, dormant) values (%L, true)', sp),
                     'organizer_app cannot insert dormant', '42501', 'permission denied');
  perform test.fails(format('select entity_bump_version(%L)', d1),
                     'entity_bump_version refuses a direct call (only bump_version, a trigger)', '42501');

  -- ADR-035: the registry row is the counter, the kind row a copy
  update entities set title = 'Reg live task 2' where id = t2;
  set constraints t9_entity_revision immediate;
  perform test.check((select t.version = 2 and e.version = 2 from tasks t join entities e using (id) where t.id = t2),
                     'an update bumps entities.version and copies it to the row');
  update tasks set due_date = due_date where id = t2;
  perform test.check((select t.version = 2 and e.version = 2 from tasks t join entities e using (id) where t.id = t2),
                     'an update without a change bumps neither');
  v := restore_revision('task', t2, 1);
  perform test.check(v = 3 and (select t.version = 3 and e.version = 3 from tasks t join entities e using (id) where t.id = t2),
                     'restore_revision returns the new version; registry and row equal');

  -- the dormant rows: a task row of the document's id, a document row of the task's id
  perform test.as_admin();
  perform set_config('session_replication_role', 'replica', true);
  insert into tasks (id, space_id, dormant, repeat_rule, repeat_start, due_date) values (d1, sp, true, 'FREQ=DAILY', current_date, current_date);
  insert into documents (id, space_id, plain_text, dormant) values (t2, sp, 'zqdormant text', true);
  perform set_config('session_replication_role', 'origin', true);
  perform test.fails_c(format('with _e as (insert into entities (space_id, kind, title) values (%1$L, ''task'', ''x'') returning id) insert into tasks (id, space_id, dormant, home, folder_id) select _e.id, %1$L, true, ''resources'', %2$L from _e', sp, f),
                       'a dormant row has no home of its own (CHECK tasks_dormant_check)', '23514', 'tasks_dormant_check');

  -- layer 1, RLS
  perform test.as_user('a');
  perform test.check((select count(*) from tasks where id = d1) = 0 and (select count(*) from documents where id = t2) = 0,
                     'a dormant row is invisible to organizer_app');
  perform test.check((select count(*) from documents where id = d1) = 1 and (select count(*) from tasks where id = t2) = 1,
                     'the live row of the id stays visible');
  perform test.zero_rows(format('update tasks set priority = 1 where id = %L', d1),
                         'an update of a dormant task changes nothing');
  perform test.zero_rows(format('update documents set position = ''a1'' where id = %L', t2),
                         'an update of a dormant document changes nothing');
  perform test.check(item_state('task', d1) is null and item_state('document', d1) = 'live'
                     and entity_state('document', t2) is null,
                     'item_state and entity_state see only the live row');

  -- layer 3, the functions
  perform test.check((select count(*) from search_candidates('%Zqdormant%', 'title', 101)) = 0
                     and (select count(*) from search_candidates('%zqdormant text%', 'text', 101)) = 0,
                     'search_candidates finds no title or text of a dormant row');
  perform test.check((select array_agg(type::text) from search_candidates('%Reg live%', 'title', 101)) @> array['document', 'task']
                     and (select count(*) from search_candidates('%Reg live%', 'title', 101)) = 2,
                     'search_candidates finds the live rows once');
  perform test.check((select array_agg(state order by id) from resolve_items(array[d1, t2])) = array['visible', 'visible'],
                     'resolve_items still answers one visible row per id (regression check)');
  perform test.fails_c(format('select complete_task(%L, 1, current_date + 1, false)', d1),
                       'complete_task on a dormant task: not found', 'P0002', 'not_found');
  perform test.fails_c(format('select undo_task_completion(%L, gen_random_uuid(), 1)', d1),
                       'undo_task_completion on a dormant task: not found', 'P0002', 'not_found');
  -- 0007: a link is to the id; its kind is the live one (the document), never the dormant task row
  insert into item_links (space_id, project_id, item_id) values (sp, p, d1);
  perform test.check((select target_type = 'document' from link_log
                       where owner_id = p and target_id = d1 and op = 'linked'),
                     't5_link_check / t9_log: a link to an id with a dormant task row targets its live kind');
  delete from item_links where project_id = p and item_id = d1;
  perform test.check((select count(*) = 1 and bool_and(target_type = 'document') from link_log
                       where owner_id = p and target_id = d1 and op = 'unlinked'),
                     't9_log: unlinking an id with a dormant task row logs unlinked with its live kind (document)');
  perform test.fails_c(format('select delete_forever(''task'', %L)', d1),
                       'delete_forever of a dormant row: not found', 'P0002', 'not_found');
  perform test.as_admin();
  -- 0013: every live item (including a task with a dormant documents row) has collab access and can load/store
  perform test.check(collab_check_access(test.id('a'), t2) = 'owner' and collab_check_access(test.id('a'), d1) = 'owner',
                     'collab_check_access: owner access on a live task (dormant document) and live document (0013)');
  perform test.check((select l.space_id = sp from collab_load_document(t2) l),
                     'collab_load_document: a live task with a dormant document loads (0013)');
  perform test.check(collab_lock_document_version(t2) = (select version from entities where id = t2),
                     'collab_lock_document_version: a live task answers its entity version (0013)');
  perform test.fails(format('select collab_load_content_at(%L, 1)', t2), 'collab_load_content_at: no content revision', 'P0002');
  perform collab_store_document(t2, '\x00'::bytea, '[]'::jsonb, '');
  perform test.check((select ydoc = '\x00'::bytea and dormant from documents where id = t2),
                     'collab_store_document: stores into the dormant document row of a live task (0013)');
  perform test.check(collab_create_checkpoint(t2, null, '{}') = (select version from entities where id = t2),
                     'collab_create_checkpoint: clears unversioned flag on a live task and answers its version (0013)');

  -- the invariant (t9_one_live, at commit) and the kinds (t1_entity_kind, t2_entity_kind)
  perform test.fails_c(format('update tasks set dormant = false where id = %L', d1),
                       't9_one_live: two live rows of one id fail at commit', '23514', 'entity_one_live');
  perform test.fails_c(format('update documents set dormant = true where id = %L', d1),
                       't9_one_live: no live row of the registry kind fails at commit', '23514', 'entity_one_live');
  perform test.fails_c(format('update entities set kind = ''area'' where id = %L', p),
                       'the kind of a project is immutable', '55000', 'entity_kind_immutable');
  perform test.fails_c(format('update entities set kind = ''project'' where id = %L', a),
                       'the kind of an area is immutable', '55000', 'entity_kind_immutable');
  perform test.fails_c(format('update entities set kind = ''document'' where id = %L', f),
                       'the kind of a folder is immutable', '55000', 'entity_kind_immutable');
  perform test.fails_c(format('update entities set kind = ''project'' where id = %L', d1),
                       'a switchable kind never becomes a project', '55000', 'entity_kind_immutable');
  perform test.fails_c(format('update entities set kind = ''task'' where id = %L', d1),
                       'no kind change before change_item_kind (t2_entity_kind refuses)', '55000', 'entity_kind_change');

  -- list_trash and delete forever: the registry row and every kind row go
  perform test.as_user('a');
  update documents set deleted_at = now() where id = d1;
  perform test.check((select count(*) from list_trash(sp) l where l.id = d1) = 1
                     and (select entity_type from list_trash(sp) l where l.id = d1) = 'document',
                     'list_trash still lists a trashed id once, as its live kind (regression check; a dormant row is never trashed)');
  perform delete_forever('document', d1);
  perform test.as_admin();
  perform test.check(not exists (select 1 from entities where id = d1) and not exists (select 1 from documents where id = d1)
                     and not exists (select 1 from tasks where id = d1) and not exists (select 1 from revisions where entity_id = d1),
                     'delete_forever removes the registry row, the live and the dormant row and the revisions');
  perform test.as_user('a');
  update tasks set deleted_at = now() where id = t2;
  perform test.as_admin();
  update tasks set deleted_at = now() - interval '20000 days' where id = t2;
  perform purge_trash(interval '19999 days');
  perform test.check(not exists (select 1 from entities where id = t2) and not exists (select 1 from tasks where id = t2)
                     and not exists (select 1 from documents where id = t2),
                     'purge_trash removes the registry row and every kind row');
  -- a hard delete of a kind row (table owner) takes its registry row along (t9_entity_gone)
  delete from projects where id = p;
  perform test.check(not exists (select 1 from entities where id = p), 'a deleted kind row leaves no registry row');
  delete from spaces where id = sp;
  perform test.check(not exists (select 1 from entities where space_id = sp), 'deleting a space removes its registry rows');
end $$;

-- The guard lint (capture-classify.md 2.3): every security definer function whose source names an item
-- table (documents, tasks, events, inbox_entries) also names `dormant` or `entities` (it reads items
-- with RLS bypassed, so it must filter explicitly). `/* */` and `--` comments are stripped first, so a comment
-- cannot satisfy it. Allow-list, with the reason per function:
-- - delete_account: clears the user from documents.unversioned_contributor_ids on every row of the id,
--   dormant ones included on purpose (no user id is kept anywhere).
-- - collab_lock_document_version (0010): reads the version of a dormant document too, on purpose (its
--   checkpoint then writes nothing: collab_create_checkpoint filters dormant rows).
create function test.guard_lint_misses() returns text[] language sql as $$
  select coalesce(array_agg(p.proname::text order by p.proname), '{}')
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef
     and regexp_replace(regexp_replace(p.prosrc, '/\*.*?\*/', '', 'g'), '--[^\n]*', '', 'g')
         ~ '\m(documents|tasks|events|inbox_entries)\M'
     and regexp_replace(regexp_replace(p.prosrc, '/\*.*?\*/', '', 'g'), '--[^\n]*', '', 'g')
         !~ '\m(dormant|entities)\M'
     and p.proname <> all (array['delete_account', 'collab_lock_document_version']::name[])   -- the allow-list (see above)
$$;
do $$
declare v_probe text[];
begin
  perform test.check(test.guard_lint_misses() = '{}',
                     'every security definer function that reads documents, tasks, events or inbox entries filters dormant rows');
  -- the lint catches a definer function without the filter (created and rolled back)
  begin
    create function public.zz_guard_probe() returns bigint language sql security definer
      as 'select count(*) from public.tasks';
    v_probe := test.guard_lint_misses();
    raise exception 'probe rolled back';
  exception when raise_exception then null;
  end;
  perform test.check(v_probe = array['zz_guard_probe'], 'the guard lint reports a definer function that reads tasks unfiltered');
  -- a mention inside a block comment (also over several lines) does not satisfy it
  begin
    create function public.zz_guard_probe2() returns bigint language sql security definer
      as 'select count(*) /* dormant */ from public.tasks /* not
          entities */';
    v_probe := test.guard_lint_misses();
    raise exception 'probe rolled back';
  exception when raise_exception then null;
  end;
  perform test.check(v_probe = array['zz_guard_probe2'], 'the guard lint ignores dormant inside a /* */ comment');
end $$;

-- System marks (0008): a system change keeps the last editor, writes a system revision without
-- authors and keeps a supplied deleted_by / archived_by; only the table owner marks a row.
select test.as_user('a');
do $$
declare t uuid;
begin
  with _e as (insert into entities (space_id, kind, title) values (test.id('space_team'), 'task', 'System mark') returning id)
  insert into tasks (id, space_id, home) select _e.id, test.id('space_team'), 'tasks' from _e returning id into t;
  perform set_config('t.sys_task', t::text, false);
  perform test.fails(format('select mark_system_change(''task'', %L)', t),
                     'organizer_app cannot call mark_system_change', '42501', 'permission denied');
  perform test.fails('select * from system_marks', 'organizer_app cannot read system_marks', '42501', 'permission denied');
  perform test.check(not has_function_privilege('organizer_auth', 'mark_system_change(entity_type, uuid)', 'execute'),
                     'organizer_auth cannot call mark_system_change');
end $$;
select test.as_admin();
do $$
declare t uuid := test.id('sys_task'); v int; r revisions;
begin
  v := (select version from tasks where id = t);
  perform set_config('app.user_id', test.id('c')::text, true);
  perform mark_system_change('task', t);
  update tasks set home = 'inbox', deleted_at = now(), deleted_by = test.id('b'),
                   archived_at = now(), archived_by = null where id = t;
  delete from system_marks where txid = txid_current();
  perform set_config('app.user_id', '', true);
  select * into r from revisions where entity_id = t and version = v + 1;
  perform test.check((select updated_by = test.id('a') and deleted_by = test.id('b') and archived_by is null
                        from tasks where id = t),
                     'a marked system change keeps updated_by and the supplied deleted_by / archived_by');
  perform test.check(r.source = 'system' and r.author_ids = '{}' and r.contributor_ids = '{}'
                     and r.created_by is null and 'home' = any (r.changed_fields),
                     'a marked system change writes a system revision with no authors and no creator');
  update tasks set deleted_at = null, archived_at = null where id = t;
  perform set_config('app.user_id', test.id('c')::text, true);
  update entities set title = 'System mark 2' where id = t;
  set constraints t9_entity_revision immediate;
  perform set_config('app.user_id', '', true);
  perform test.check((select updated_by = test.id('c') from tasks where id = t)
                     and (select source = 'user' from revisions where entity_id = t order by version desc limit 1),
                     'an unmarked change is the user''s again');
end $$;

-- Trash sections (0008): a task in Tasks is listed under tasks, an event in the Calendar under calendar
select test.as_user('a');
do $$
declare t uuid; e uuid;
begin
  with _e as (insert into entities (space_id, kind, title) values (test.id('space_team'), 'task', 'Section task') returning id)
  insert into tasks (id, space_id, home) select _e.id, test.id('space_team'), 'tasks' from _e returning id into t;
  with _e as (insert into entities (space_id, kind, title) values (test.id('space_team'), 'event', 'Section event') returning id)
  insert into events (id, space_id, home, start_at, end_at, start_local, end_local) select _e.id, test.id('space_team'), 'calendar', now(), now(), localtimestamp, localtimestamp from _e returning id into e;
  update tasks set deleted_at = now() where id = t;
  update events set deleted_at = now() where id = e;
  perform test.check((select array_agg(id) from list_trash(test.id('space_team'), 'tasks') where id in (t, e)) = array[t]
                     and (select array_agg(id) from list_trash(test.id('space_team'), 'calendar') where id in (t, e)) = array[e]
                     and not exists (select 1 from list_trash(test.id('space_team'), 'resources') where id in (t, e))
                     and (select count(*) from list_trash(test.id('space_team')) where id in (t, e)) = 2,
                     'list_trash: a task in Tasks is in section tasks, an event in the Calendar in calendar, neither in resources');
  update tasks set deleted_at = null where id = t;
  update events set deleted_at = null where id = e;
end $$;
-- ---------------------------------------------------------------- inbox entries (0009)
-- capture-classify.md 4, 11, 12 (PR 7): the table, its CHECKs, RLS, triggers (registry, versions,
-- revisions, notifications, archive, trash), the dormant guard, search, resolve, trash, delete forever,
-- restore of a version, and the link rules (projects and areas link inbox entries, folders do not).
reset role;
create table test.inbox_notices (n serial, payload jsonb);
create or replace function public.organizer_send_notify(p_channel text, p_payload text) returns void
language sql set search_path = pg_catalog, public as $$
  insert into test.inbox_notices (payload) values (p_payload::jsonb)
$$;
grant select, insert, delete on test.inbox_notices to organizer_app;
grant usage on sequence test.inbox_notices_n_seq to organizer_app;
grant execute on function public.organizer_send_notify(text, text) to organizer_app;
do $$
declare sp uuid; other uuid; p uuid; a uuid; f uuid; d uuid; ie uuid; ie2 uuid; v int; r revisions;
begin
  perform test.as_admin();
  insert into spaces (title, created_by) values ('Inbox entries', test.id('a')) returning id into sp;
  insert into spaces (title, created_by) values ('Inbox other', test.id('a')) returning id into other;
  perform test.add_member(sp, test.id('b'), 'viewer');
  perform test.as_user('a');
  insert into projects (space_id, title) values (sp, 'IE project') returning id into p;
  insert into areas (space_id, title) values (sp, 'IE area') returning id into a;
  insert into folders (space_id, title) values (sp, 'IE folder') returning id into f;
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'IE doc') returning id)
  insert into documents (id, space_id, home) select _e.id, sp, 'resources' from _e returning id into d;
  delete from test.inbox_notices;

  -- create: defaults, registry, version 1, a create revision, inbox.created
  with _e as (insert into entities (space_id, kind, description) values (sp, 'inbox', 'Zqinbox line one' || chr(10) || 'line two') returning id)
  insert into inbox_entries (id, space_id) select _e.id, sp from _e returning id into ie;
  perform test.check((select e.title = '' and i.home = 'inbox' and i.folder_id is null and i.version = 1 and not i.dormant
                             and i.created_by = test.id('a') and i.updated_by = test.id('a')
                        from inbox_entries i join entities e using (id) where i.id = ie),
                     'an inbox entry: empty title allowed, home inbox, no folder, version 1, created by the user');
  perform test.check((select kind = 'inbox' and version = 1 from entities where id = ie),
                     't0_entity registers an inbox entry with kind inbox');
  perform test.check((select entity_type = 'inbox' and op = 'create' from revisions where entity_id = ie and version = 1),
                     'creating an inbox entry writes a create revision of type inbox');
  perform test.check((select array_agg(payload ->> 'type') from test.inbox_notices) = array['inbox.created'],
                     'creating an inbox entry notifies inbox.created');
  delete from test.inbox_notices;

  -- CHECKs
  perform test.fails(format('insert into entities (space_id, kind, title) values (%L, ''inbox'', '' padded '')', sp),
                     'the title is trimmed (CHECK)', '23514', 'entities_title_check');
  perform test.fails(format('insert into entities (space_id, kind, title) values (%L, ''inbox'', repeat(''x'', 201))', sp),
                     'the title has at most 200 characters (CHECK)', '23514', 'entities_title_check');
  perform test.fails(format('insert into entities (space_id, kind, description) values (%L, ''inbox'', repeat(''x'', 10001))', sp),
                     'the text has at most 10 000 characters (CHECK)', '23514', 'entities_description_check');
  with _e as (insert into entities (space_id, kind, title, description) values (sp, 'inbox', repeat('t', 200), repeat('x', 10000)) returning id)
  insert into inbox_entries (id, space_id) select _e.id, sp from _e returning id into ie2;
  perform test.check(ie2 is not null, 'a title of 200 and a text of 10 000 characters are allowed');
  -- organizer_app cannot write home, folder_id or dormant at all (column grants)
  perform test.fails(format('insert into inbox_entries (space_id, home) values (%L, ''resources'')', sp),
                     'organizer_app cannot insert home', '42501', 'permission denied');
  perform test.fails(format('update inbox_entries set folder_id = %L where id = %L', f, ie),
                     'organizer_app cannot update folder_id', '42501', 'permission denied');
  perform test.fails(format('update inbox_entries set dormant = true where id = %L', ie),
                     'organizer_app cannot update dormant', '42501', 'permission denied');
  perform test.fails(format('delete from inbox_entries where id = %L', ie),
                     'organizer_app cannot delete an inbox entry', '42501', 'permission denied');
  perform test.as_admin();
  perform test.fails_c(format('update inbox_entries set home = ''resources'' where id = %L', ie),
                       'the home is always the Inbox (CHECK inbox_entries_home_check)', '23514', 'inbox_entries_home_check');
  perform test.fails_c(format('update inbox_entries set folder_id = %L where id = %L', f, ie),
                       'an inbox entry never has a folder (CHECK inbox_entries_home_check)', '23514', 'inbox_entries_home_check');
  perform test.fails_c(format('insert into inbox_entries (space_id, dormant, deleted_at) values (%L, true, now())', sp),
                       'a dormant inbox entry is not trashed (CHECK inbox_entries_dormant_check)', '23514', 'inbox_entries_dormant_check');

  -- RLS: members read, a viewer cannot write, a non-member sees nothing
  perform test.as_user('b');
  perform test.check((select count(*) from inbox_entries where id = ie) = 1, 'a viewer reads an inbox entry');
  perform test.zero_rows(format('update entities set title = ''Viewer'' where id = %L', ie),
                         'a viewer cannot update an inbox entry');
  perform test.fails(format('insert into entities (space_id, kind, title) values (%L, ''inbox'', ''Viewer'')', sp),
                     'a viewer cannot create an inbox entry', '42501');
  perform test.as_user('c');
  perform test.check((select count(*) from inbox_entries where space_id = sp) = 0,
                     'a non-member sees no inbox entry of the space');
  perform test.zero_rows(format('update entities set title = ''Stranger'' where id = %L', ie),
                         'a non-member cannot update an inbox entry');

  -- edits: a version, a revision with the changed fields, inbox.updated
  perform test.as_user('a');
  delete from test.inbox_notices;
  update entities set title = 'Zqinbox title', description = 'Edited text' where id = ie;
  set constraints t9_entity_revision immediate;
  perform test.check((select version = 2 from inbox_entries where id = ie)
                     and (select version = 2 from entities where id = ie),
                     'an edit bumps the registry counter and copies it to the inbox entry');
  select * into r from revisions where entity_id = ie and version = 2;
  perform test.check(r.entity_type = 'inbox' and r.changed_fields = array['title', 'description'] and r.author_ids = array[test.id('a')],
                     'an edit writes a revision with changed_fields title, description');
  perform test.check((select array_agg(payload ->> 'type') from test.inbox_notices) = array['inbox.updated'],
                     'an edit notifies inbox.updated');
  delete from test.inbox_notices;

  -- restore of a version: title and text come back, a new version with op restore
  v := restore_revision('inbox', ie, 1);
  perform test.check(v = 3 and (select title = '' and description like 'Zqinbox line one%' and version = 3 from entities where id = ie)
                     and (select op = 'restore' and restored_from = 1 from revisions where entity_id = ie and version = 3),
                     'restore_revision of an inbox entry restores title and text as a new version (op restore)');
  update entities set title = 'Zqinbox title' where id = ie;
  set constraints t9_entity_revision immediate;

  -- search: title pass and text pass (after documents)
  perform test.check((select array_agg(type::text) from search_candidates('%Zqinbox title%', 'title', 101)) = array['inbox'],
                     'search_candidates: the title pass finds an inbox entry');
  update entities set title = 'Plain', description = 'Zqinboxtext body' where id = ie;
  set constraints t9_entity_revision immediate;
  perform test.check((select array_agg(type::text || ':' || id) from search_candidates('%zqinboxtext%', 'text', 101))
                       = array['inbox:' || ie],
                     'search_candidates: the text pass finds an inbox entry by its text');
  perform test.check((select count(*) from search_candidates('%Plain%', 'text', 101) where id = ie) = 0,
                     'search_candidates: the text pass skips an entry whose title matches');
  perform test.check((select array_agg(state) from resolve_items(array[ie])) = array['visible']
                     and item_state('inbox', ie) = 'live' and item_is_active('inbox', ie) and entity_state('inbox', ie) = 'live',
                     'resolve_items, item_state, item_is_active and entity_state know inbox entries');

  -- links: projects and areas accept an inbox entry; folders do not (link_folder_target)
  insert into item_links (space_id, project_id, item_id) values (sp, p, ie);
  insert into item_links (space_id, area_id, item_id) values (sp, a, ie);
  perform test.check((select count(*) from link_log where target_id = ie and op = 'linked' and target_type = 'inbox') = 2,
                     't5_link_check: projects and areas link an inbox entry; link_log.target_type is inbox');
  perform test.fails_c(format('insert into item_links (space_id, folder_id, item_id) values (%L, %L, %L)', sp, f, ie),
                       't5_link_check: a folder does not link an inbox entry', '23514', 'link_folder_target');
  perform test.fails_c(format('insert into item_links (space_id, project_id, item_id) values (%L, %L, %L)', sp, p, ie),
                       't5_link_check: an inbox entry is linked once per project', '23505', 'already_linked');
  delete from item_links where area_id = a and item_id = ie;
  perform test.check((select count(*) from link_log where target_id = ie and op = 'unlinked' and target_type = 'inbox') = 1,
                     't9_log: unlinking an inbox entry logs unlinked with target_type inbox');
  perform test.check((select count(*) from archive_candidates(p) where item_id = ie and item_type = 'inbox') = 1,
                     'archive_candidates lists a linked inbox entry');

  -- archive: read only, inbox.archived / unarchived
  delete from test.inbox_notices;
  update inbox_entries set archived_at = now() where id = ie;
  perform test.check((select archived_by = test.id('a') from inbox_entries where id = ie) and entity_state('inbox', ie) = 'archived',
                     'archiving an inbox entry sets archived_by');
  perform test.fails_c(format('update entities set description = ''No'' where id = %L', ie),
                       'an archived inbox entry is read only', '55000', 'archived');
  perform test.fails_c(format('insert into item_links (space_id, area_id, item_id) values (%L, %L, %L)', sp, a, ie),
                       'no new link to an archived inbox entry', '55000', 'archived');
  update inbox_entries set archived_at = null where id = ie;
  perform test.check((select array_agg(payload ->> 'type' order by n) from test.inbox_notices) = array['inbox.archived', 'inbox.unarchived'],
                     'archive and unarchive notify inbox.archived and inbox.unarchived');
  -- archive_container archives a unique linked inbox entry with the project
  perform archive_container('project', p, (select version from projects where id = p), 'archive');
  perform test.check((select archived_at is not null from inbox_entries where id = ie),
                     'archive_container archives a linked inbox entry (linkedItems archive)');
  update projects set archived_at = null where id = p;
  update inbox_entries set archived_at = null where id = ie;

  -- trash: list_trash section inbox, restore, delete forever, inbox.deleted / restored
  delete from test.inbox_notices;
  update inbox_entries set deleted_at = now() where id = ie;
  perform test.check((select deleted_by = test.id('a') from inbox_entries where id = ie)
                     and (select section from list_trash(sp) where id = ie) = 'inbox'
                     and (select entity_type from list_trash(sp, 'inbox') where id = ie) = 'inbox'
                     and item_state('inbox', ie) = 'trashed'
                     and (select count(*) from search_candidates('%zqinboxtext%', 'text', 101)) = 0,
                     'a trashed inbox entry is in section inbox of list_trash and not in search');
  update inbox_entries set deleted_at = null where id = ie;
  perform test.check((select array_agg(payload ->> 'type' order by n) from test.inbox_notices) = array['inbox.deleted', 'inbox.restored'],
                     'trash and restore notify inbox.deleted and inbox.restored');
  update inbox_entries set deleted_at = now() where id = ie2;
  v := (select deleted from empty_trash(sp));
  perform test.check(v = 1, 'empty_trash removes one entry (' || v || ')');
  perform test.check(not exists (select 1 from inbox_entries where id = ie2), 'empty_trash removes a trashed inbox entry');
  update inbox_entries set deleted_at = now() where id = ie;
  perform test.fails_c(format('select delete_forever(''inbox'', %L)', ie2), 'delete_forever of a gone inbox entry: not found', 'P0002', 'not_found');
  perform delete_forever('inbox', ie);
  perform test.as_admin();
  perform test.check(not exists (select 1 from inbox_entries where id = ie) and not exists (select 1 from entities where id = ie)
                     and not exists (select 1 from revisions where entity_id = ie)
                     and not exists (select 1 from link_log where target_id = ie)
                     and not exists (select 1 from item_links where item_id = ie),
                     'delete_forever removes the inbox entry, its registry row, revisions, links and link log');

  -- purge_trash removes an old trashed inbox entry
  perform test.as_user('a');
  with _e as (insert into entities (space_id, kind, title) values (sp, 'inbox', 'Old') returning id)
  insert into inbox_entries (id, space_id) select _e.id, sp from _e returning id into ie2;
  update inbox_entries set deleted_at = now() where id = ie2;
  perform test.as_admin();
  update inbox_entries set deleted_at = now() - interval '20000 days' where id = ie2;
  perform purge_trash(interval '19999 days');
  perform test.check(not exists (select 1 from inbox_entries where id = ie2) and not exists (select 1 from entities where id = ie2),
                     'purge_trash removes an old trashed inbox entry and its registry row');

  -- cross space: a link from a project of another space is refused
  perform test.as_user('a');
  with _e as (insert into entities (space_id, kind, title) values (other, 'inbox', 'Other') returning id)
  insert into inbox_entries (id, space_id) select _e.id, other from _e returning id into ie2;
  perform test.fails_c(format('insert into item_links (space_id, project_id, item_id) values (%L, %L, %L)', sp, p, ie2),
                       'a link to an inbox entry of another space is refused', '23514', 'cross_space');

  -- the dormant guard: a dormant inbox row of a live task's id is invisible and inert
  perform test.as_admin();
  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'IE live task') returning id)
  insert into tasks (id, space_id, created_by) select _e.id, sp, test.id('a') from _e returning id into ie;
  perform set_config('session_replication_role', 'replica', true);
  insert into inbox_entries (id, space_id, dormant) values (ie, sp, true);
  perform set_config('session_replication_role', 'origin', true);
  perform test.as_user('a');
  perform test.check((select count(*) from inbox_entries where id = ie) = 0, 'a dormant inbox entry is invisible to organizer_app');
  perform test.zero_rows(format('update inbox_entries set position = ''a1'' where id = %L', ie),
                         'an update of a dormant inbox entry changes nothing');
  perform test.check(item_state('inbox', ie) is null and item_state('task', ie) = 'live',
                     'item_state sees only the live row, not the dormant inbox entry');
  perform test.check((select count(*) from search_candidates('%Zqdormantinbox%', 'title', 101)) = 0
                     and (select count(*) from search_candidates('%zqdormantinbox text%', 'text', 101)) = 0,
                     'search_candidates finds no title or text of a dormant inbox entry');
  perform test.check((select array_agg(state) from resolve_items(array[ie])) = array['visible'],
                     'resolve_items answers one row for an id with a dormant inbox entry');
  perform test.fails_c(format('select delete_forever(''inbox'', %L)', ie),
                       'delete_forever of a dormant inbox entry: not found', 'P0002', 'not_found');
  perform test.as_admin();
  perform test.fails_c(format('update tasks set dormant = true where id = %L', ie),
                       't9_one_live: no live row of the registry kind fails at commit (inbox_entries counted)', '23514', 'entity_one_live');
  perform test.fails_c(format('update inbox_entries set dormant = false where id = %L', ie),
                       't9_one_live: a live inbox entry beside the live task fails at commit', '23514', 'entity_one_live');
  delete from spaces where id in (sp, other);
  perform test.check(not exists (select 1 from inbox_entries where space_id in (sp, other)),
                     'deleting a space removes its inbox entries');
end $$;

reset role;
create or replace function public.organizer_send_notify(p_channel text, p_payload text) returns void
language sql set search_path = pg_catalog, public, pg_temp as $$
  select pg_catalog.pg_notify(p_channel, p_payload)
$$;
select test.as_admin();

-- ---------------------------------------------------------------- type change (0010)
-- capture-classify.md 2.2, 2.3, 7, 9, 12 (PR 8, PR 9): change_item_kind, the kind-change marker (one
-- revision, one notification, kind_marks empty after commit), switch back with no fields, archived and
-- trashed refused, a cross-kind restore, delete forever notifies the live kind only, link_check reads the
-- kind under a share lock, and the collab cut-off and seed.
reset role;
create table test.kc_notices (n serial, payload jsonb);
create or replace function public.organizer_send_notify(p_channel text, p_payload text) returns void
language sql set search_path = pg_catalog, public as $$
  insert into test.kc_notices (payload) values (p_payload::jsonb)
$$;
grant select, insert, delete on test.kc_notices to organizer_app;
grant usage on sequence test.kc_notices_n_seq to organizer_app;
grant execute on function public.organizer_send_notify(text, text) to organizer_app;
create function test.kc_notices_are(p_expected jsonb[], p_msg text) returns void language plpgsql as $$
declare v_got jsonb[];
begin
  select coalesce(array_agg(payload order by n), '{}') into v_got from test.kc_notices;
  delete from test.kc_notices;
  perform test.check(v_got = p_expected, p_msg || ' (got ' || array_to_string(v_got, ' ') || ')');
end $$;
grant execute on all functions in schema test to organizer_app;

do $$
declare sp uuid; p uuid; f uuid; t uuid; d uuid; ie uuid; v int; v2 int; n int; r revisions;
begin
  perform test.as_admin();
  insert into spaces (title, created_by) values ('Kind change', test.id('a')) returning id into sp;
  perform set_config('t.kc_space', sp::text, false);
  perform test.add_member(sp, test.id('b'), 'viewer');
  perform test.add_member(sp, test.id('c'), 'editor');
  perform test.as_user('a');
  insert into projects (space_id, title) values (sp, 'KC project') returning id into p;
  insert into folders (space_id, title) values (sp, 'KC folder') returning id into f;
  with _e as (insert into entities (space_id, kind, title, description) values (sp, 'task', 'KC task', E'line one\nline two') returning id)
  insert into tasks (id, space_id, home, due_date, assignee_id) select _e.id, sp, 'tasks', '2026-03-01', test.id('a') from _e returning id into t;
  perform set_config('t.kc_task', t::text, false);
  insert into item_links (space_id, project_id, item_id) values (sp, p, t);
  delete from test.kc_notices;

  -- refusals before anything changes
  perform test.fails_c(format('select change_item_kind(%L, ''project'', 1, ''{}'')', t),
                       'change_item_kind: only an item kind (22023 invalid_kind)', '22023', 'invalid_kind');
  perform test.fails_c(format('select change_item_kind(%L, ''task'', 1, ''{}'')', p),
                       'change_item_kind: a project id is not an item (22023 not_an_item)', '22023', 'not_an_item');
  perform test.fails_c(format('select change_item_kind(gen_random_uuid(), ''task'', 1, ''{}'')'),
                       'change_item_kind: an unknown id is not found', 'P0002', 'not_found');
  perform test.fails_c(format('select change_item_kind(%L, ''document'', 2, ''{}'')', t),
                       'change_item_kind: baseVersion above the version', '22023', 'base_version_ahead');
  update entities set title = 'KC task' || '' where id = t;   -- no change, no version
  v := (select version from entities where id = t);
  perform test.check(change_item_kind(t, 'task', v, '{}') = v
                     and (select count(*) from revisions where entity_id = t) = v,
                     'change_item_kind to the same kind changes nothing (no revision)');
  perform test.as_user('b');
  perform test.fails(format('select change_item_kind(%L, ''document'', %s, ''{}'')', t, v),
                     'change_item_kind: a viewer is refused', '42501');
  perform test.as_user('c');
  update tasks set priority = 1 where id = t;
  perform test.fails_c(format('select change_item_kind(%L, ''document'', %s, ''{}'')', t, v),
                       'change_item_kind: a stale baseVersion is refused', '22023', 'base_version_stale');
  v := v + 1;
  delete from test.kc_notices;

  -- task (in Tasks) → document: the first document row of the id, inserted with the given values
  v2 := change_item_kind(t, 'document', v,
          '{"title": "KC task", "content": [{"type": "paragraph", "content": "line one"}], "plain_text": "line one", "due_date": "2027-01-01"}');
  perform test.check(v2 = v + 1 and (select kind = 'document' and version = v + 1 and kind_changed_at is not null
                                       from entities where id = t),
                     'change_item_kind returns the new version; entities.kind, version + 1, kind_changed_at');
  perform test.as_admin();
  perform test.check((select dormant and home = 'inbox' and folder_id is null and version = v and due_date = '2026-03-01'
                        from tasks where id = t),
                     'the old kind''s row sleeps in the Inbox with its fields and its last version');
  perform test.check((select not d.dormant and d.home = 'inbox' and d.version = v + 1 and e.title = 'KC task'
                             and d.plain_text = 'line one' and d.ydoc is null and d.created_by = test.id('a')
                             and d.updated_by = test.id('c')
                        from documents d join entities e on e.id = d.id where d.id = t),
                     'the new kind''s row is live in the Inbox with the values (ydoc null), the creator kept');
  select * into r from revisions where entity_id = t and version = v + 1;
  perform test.check((select count(*) from revisions where entity_id = t and version > v) = 1
                     and r.entity_type = 'document' and r.op = 'update' and r.restored_from is null
                     and 'kind' = any (r.changed_fields) and 'home' = any (r.changed_fields)
                     and not ('due_date' = any (r.changed_fields))
                     and r.author_ids = array[test.id('c')],
                     'one revision of the new kind with kind and home in changed_fields (unknown columns ignored)');
  perform test.kc_notices_are(array[jsonb_build_object('type', 'entity.kind_changed', 'id', t, 'spaceId', sp,
                                                       'kind', 'document', 'version', v + 1)],
                              'one notification: entity.kind_changed (no task.updated, no document.created)');
  perform test.check(exists (select 1 from item_links where project_id = p and item_id = t),
                     'links are untouched by a type change');
end $$;

-- after commit: the marks are gone and the invariant (t9_one_live) holds
select test.as_admin();
do $$
declare t uuid := test.id('kc_task');
begin
  perform test.check((select count(*) from kind_marks) = 0 and (select count(*) from restore_marks) = 0,
                     'kind_marks and restore_marks are empty after commit');
  perform test.check((select count(*) from documents where id = t and not dormant) = 1
                     and (select count(*) from tasks where id = t and not dormant) = 0,
                     't9_one_live: one live row after a change, of the registry kind');
end $$;

select test.as_user('a');
do $$
declare sp uuid := test.id('kc_space'); t uuid := test.id('kc_task'); v int; r revisions;
begin
  perform test.fails('select * from kind_marks', 'organizer_app cannot read kind_marks', '42501', 'permission denied');
  perform test.fails(format('insert into kind_marks (txid, entity_id, from_kind, from_home) values (txid_current(), %L, ''task'', ''inbox'')', t),
                     'organizer_app cannot write kind_marks', '42501', 'permission denied');
  perform test.fails(format('update entities set kind = ''task'' where id = %L', t),
                     'organizer_app cannot change a kind without change_item_kind', '42501', 'permission denied');
  perform test.check((select count(*) from tasks where id = t) = 0, 'the sleeping task is invisible to organizer_app');
  perform test.check(item_dormant_values(t, 'task') ->> 'due_date' = '2026-03-01'
                     and item_dormant_values(t, 'event') is null,
                     'item_dormant_values: the dormant row''s kind fields, null without one');

  -- switch back with no fields: the task wakes with its dormant values
  v := (select version from entities where id = t);
  delete from test.kc_notices;
  perform change_item_kind(t, 'task', v, '{}');
  perform test.check((select not k.dormant and k.home = 'inbox' and k.due_date = '2026-03-01' and e.description = E'line one\nline two'
                             and k.assignee_id = test.id('a') and k.version = v + 1 from tasks k join entities e on e.id = k.id where k.id = t),
                     'switch back with no fields: the task wakes in the Inbox with its dormant values, version + 1');
  select * into r from revisions where entity_id = t and version = v + 1;
  perform test.check((select count(*) from revisions where entity_id = t and version > v) = 1
                     and r.entity_type = 'task' and r.changed_fields = array['kind']::text[],
                     'switch back with no fields: one task revision, changed_fields {kind}');
  perform test.kc_notices_are(array[jsonb_build_object('type', 'entity.kind_changed', 'id', t, 'spaceId', sp,
                                                       'kind', 'task', 'version', v + 1)],
                              'switch back: one entity.kind_changed only');

  -- a woken row with given values: they override the dormant ones
  perform change_item_kind(t, 'document', v + 1, '{"title": "KC doc again"}');
  perform test.check((select e.title = 'KC doc again' and d.plain_text = 'line one' from documents d join entities e on e.id = d.id where d.id = t),
                     'a woken row takes the given values over its dormant ones');

  -- a cross-kind restore (capture-classify.md 7): the task snapshot of version v + 1, op restore
  v := (select version from entities where id = t);
  delete from test.kc_notices;
  perform change_item_kind(t, 'task', v, '{}', v - 1);
  select * into r from revisions where entity_id = t and version = v + 1;
  perform test.check(r.op = 'restore' and r.restored_from = v - 1 and r.entity_type = 'task' and 'kind' = any (r.changed_fields)
                     and (select count(*) from revisions where entity_id = t and version > v) = 1,
                     'a cross-kind restore writes one revision, op restore, restored_from, kind in changed_fields');
  perform test.kc_notices_are(array[jsonb_build_object('type', 'entity.kind_changed', 'id', t, 'spaceId', sp,
                                                       'kind', 'task', 'version', v + 1)],
                              'a cross-kind restore: one entity.kind_changed');
  perform test.fails_c(format('select change_item_kind(%L, ''document'', %s, ''{}'', 1)', t, v + 1),
                       'a cross-kind restore of a version of another kind: not found', 'P0002', 'revision_not_found');

  -- archived and trashed items keep their kind
  update tasks set archived_at = now() where id = t;
  v := (select version from entities where id = t);
  perform test.fails_c(format('select change_item_kind(%L, ''document'', %s, ''{}'')', t, v),
                       'change_item_kind: an archived item is refused (55000 archived)', '55000', 'archived');
  update tasks set archived_at = null where id = t;
  update tasks set deleted_at = now() where id = t;
  v := (select version from entities where id = t);
  perform test.fails_c(format('select change_item_kind(%L, ''document'', %s, ''{}'')', t, v),
                       'change_item_kind: a trashed item is not found', 'P0002', 'not_found');

  -- delete forever: one deleted message, for the live kind only (the dormant document row is silent)
  delete from test.kc_notices;
  perform delete_forever('task', t);
  perform test.check((select count(*) from test.kc_notices where payload ->> 'type' = 'task.deleted') = 1
                     and (select count(*) from test.kc_notices where payload ->> 'type' like 'document.%') = 0,
                     'delete forever sends one deleted message, for the live kind only');
  delete from test.kc_notices;
end $$;

-- inbox entry → event (first time), the link rules after a change, collab cut-off and seed
select test.as_user('a');
do $$
declare sp uuid := test.id('kc_space'); ie uuid; d uuid; p uuid; f uuid; v int; cut timestamptz; at timestamptz;
begin
  select id into p from projects where space_id = sp and title = 'KC project';
  select id into f from folders where space_id = sp and title = 'KC folder';
  with _e as (insert into entities (space_id, kind, title, description) values (sp, 'inbox', '', 'Lunch') returning id)
  insert into inbox_entries (id, space_id) select _e.id, sp from _e returning id into ie;
  perform change_item_kind(ie, 'event', 1,
    '{"title": "Lunch", "description": "Lunch", "all_day": true, "start_date": "2026-05-01", "end_date": "2026-05-01",
      "timezone": "UTC", "start_at": "2026-05-01T00:00:00Z", "end_at": "2026-05-02T00:00:00Z", "recurrence_end_at": "2026-05-02T00:00:00Z"}');
  perform test.check((select all_day and start_date = '2026-05-01' and home = 'inbox' and version = 2 from events where id = ie),
                     'an inbox entry becomes an event in the Inbox (first time: inserted)');
  insert into item_links (space_id, project_id, item_id) values (sp, p, ie);
  perform test.check((select target_type = 'event' from link_log where owner_id = p and target_id = ie and op = 'linked'),
                     'link_check reads the item''s current kind (entity_kind_share)');
  perform test.fails_c(format('insert into item_links (space_id, folder_id, item_id) values (%L, %L, %L)', sp, f, ie),
                       'a folder still links only documents in Resources after a type change', '23514', 'link_folder_target');
  delete from item_links where project_id = p and item_id = ie;
  perform test.check(not exists (select 1 from item_links where project_id = p and item_id = ie),
                     'a link is deleted by id whatever the target''s kind');

  -- collab: a document turned into a task; a store of edits made before the change is written, after refused
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'KC collab') returning id)
  insert into documents (id, space_id, home) select _e.id, sp, 'resources' from _e returning id into d;
  perform set_config('t.kc_doc', d::text, false);
  perform change_item_kind(d, 'task', 1, '{"title": "KC collab"}');
end $$;

select test.as_admin();
do $$
declare d uuid := test.id('kc_doc'); cut timestamptz; ie uuid;
begin
  -- 0013: a document that became a task remains co-editable and preserves its document content
  cut := (select created_at from revisions where entity_id = d and entity_type = 'task');
  perform test.check(collab_check_access(test.id('a'), d) = 'owner', 'collab_check_access: owner access on a document that became a task (0013)');
  perform test.check((select l.space_id = test.id('kc_space') from collab_load_document(d) l),
                     'collab_load_document: loads a document that became a task (0013)');
  perform collab_store_document(d, '\x01'::bytea, '[{"type": "paragraph"}]'::jsonb, 'before', cut - interval '1 second');
  perform test.check((select plain_text = 'before' and dormant and has_unversioned_changes from documents where id = d),
                     'collab_store_document: edits written to the dormant row of a live task');
  perform collab_store_document(d, '\x02'::bytea, '[{"type": "paragraph"}]'::jsonb, 'after', cut + interval '1 second');
  perform test.check((select plain_text = 'after' and ydoc = '\x02'::bytea and dormant from documents where id = d),
                     'collab_store_document: edits after the type change are also written while the task is live (0013)');
  perform test.check(collab_create_checkpoint(d, null, array[test.id('a')]) = (select version from entities where id = d),
                     'collab_create_checkpoint: answers entity version for a live task (0013)');
  perform test.check((select not has_unversioned_changes from documents where id = d),
                     'collab_create_checkpoint: clears has_unversioned_changes on a live task (0013)');
  -- seed: a document created by a type change has content and no ydoc
  perform set_config('app.user_id', test.id('a')::text, true);
  with _e as (insert into entities (space_id, kind, title, description) values (test.id('kc_space'), 'inbox', 'Seed', 'x') returning id)
  insert into inbox_entries (id, space_id) select _e.id, test.id('kc_space') from _e returning id into ie;
  perform change_item_kind(ie, 'document', 1, '{"title": "Seed", "content": [{"type": "paragraph", "content": "x"}], "plain_text": "x"}');
  perform set_config('app.user_id', '', true);
  perform test.check((select l.ydoc is null and l.content = '[{"type": "paragraph", "content": "x"}]'::jsonb
                        from collab_load_document(ie) l),
                     'collab_load_document: a document never stored by collab returns its content (seed)');
  -- collab_seed_document: ydoc only, once; no version, no unversioned flag, content kept
  perform test.check(collab_seed_document(ie, '\x0a'::bytea), 'collab_seed_document writes the first ydoc');
  perform test.check((select ydoc = '\x0a'::bytea and not has_unversioned_changes and version = 2
                             and plain_text = 'x' from documents where id = ie),
                     'collab_seed_document: no version, no unversioned changes, content untouched');
  perform test.check(not collab_seed_document(ie, '\x0b'::bytea)
                     and (select ydoc = '\x0a'::bytea from documents where id = ie),
                     'collab_seed_document: a second seed writes nothing');
  perform test.check(collab_create_checkpoint(ie, null, array[test.id('a')]) = 2,
                     'a checkpoint after a seed alone makes no version');
  perform test.check(not collab_seed_document(d, '\x01'::bytea),
                     'collab_seed_document: a live task whose dormant document already has ydoc writes nothing (0013)');
  -- a forged app.seeding does not reach a store: the content change still sets the flag
  perform set_config('app.seeding', 'on', true);
  perform collab_store_document(ie, '\x01'::bytea, '[]'::jsonb, '');
  perform test.check((select has_unversioned_changes from documents where id = ie),
                     'collab_store_document resets app.seeding: a store sets has_unversioned_changes');
  perform test.check((select l.ydoc is not null and l.content is null from collab_load_document(ie) l),
                     'collab_load_document: once stored, no content (the Yjs state is the source)');
end $$;

-- the cut-off is the change that made the document dormant, not a later one (document -> task -> event)
do $$
declare d uuid; sp uuid := test.id('kc_space'); cut timestamptz;
begin
  perform set_config('app.user_id', test.id('a')::text, true);
  with _e as (insert into entities (space_id, kind, title) values (sp, 'document', 'KC chain') returning id)
  insert into documents (id, space_id, home) select _e.id, sp, 'resources' from _e returning id into d;
  perform set_config('t.kc_chain', d::text, false);
  perform change_item_kind(d, 'task', 1, '{"title": "KC chain"}');
end $$;
select pg_sleep(0.05);
do $$
declare d uuid := test.id('kc_chain'); cut timestamptz;
begin
  perform set_config('app.user_id', test.id('a')::text, true);
  perform change_item_kind(d, 'event', 2, '{"title": "KC chain", "all_day": true, "start_date": "2026-05-01",
      "end_date": "2026-05-01", "timezone": "UTC", "start_at": "2026-05-01T00:00:00Z", "end_at": "2026-05-02T00:00:00Z",
      "recurrence_end_at": "2026-05-02T00:00:00Z"}');
  perform set_config('app.user_id', '', true);
  cut := (select created_at from revisions where entity_id = d and entity_type = 'task');
  perform test.check(cut < (select kind_changed_at from entities where id = d), 'the second type change is later');
  perform collab_store_document(d, '\x02'::bytea, '[]'::jsonb, 'mid', cut + interval '10 milliseconds');
  perform test.check((select plain_text = 'mid' and ydoc = '\x02'::bytea from documents where id = d),
                     'collab_store_document: edits stay writable across document -> task -> event (0013)');
  perform collab_store_document(d, '\x01'::bytea, '[]'::jsonb, 'early', cut - interval '1 millisecond');
  perform test.check((select plain_text = 'early' from documents where id = d),
                     'collab_store_document: an edit made before the document went dormant is still written');
end $$;

reset role;
create or replace function public.organizer_send_notify(p_channel text, p_payload text) returns void
language sql set search_path = pg_catalog, public, pg_temp as $$
  select pg_catalog.pg_notify(p_channel, p_payload)
$$;
select test.as_admin();

-- Registry consistency over everything the tests above did (creates, edits, restores, completions,
-- checkpoints, moves, trash, purge): every row of the six tables has its registry row of its kind, every
-- registry row its kind's live row, and the live row's version equals entities.version (ADR-035).
do $$
begin
  perform test.check(not exists (
      select 1 from (select id, 'project'::entity_kind k, version from projects
                     union all select id, 'area', version from areas
                     union all select id, 'folder', version from folders
                     union all select id, 'document', version from documents where not dormant
                     union all select id, 'task', version from tasks where not dormant
                     union all select id, 'event', version from events where not dormant
                     union all select id, 'inbox', version from inbox_entries where not dormant) x
      left join entities e on e.id = x.id
     where e.id is null or e.kind <> x.k or e.version <> x.version),
    'every live row has its registry row, of its kind, with the same version');
  perform test.check(not exists (
      select 1 from entities e
       where not exists (select 1 from projects x where x.id = e.id) and not exists (select 1 from areas x where x.id = e.id)
         and not exists (select 1 from folders x where x.id = e.id) and not exists (select 1 from documents x where x.id = e.id)
         and not exists (select 1 from tasks x where x.id = e.id) and not exists (select 1 from events x where x.id = e.id)
         and not exists (select 1 from inbox_entries x where x.id = e.id)),
    'no registry row without a kind row');
  perform test.check((select count(*) from pg_trigger where tgname in ('t3_bump_update', 't9_revision_update', 't9_notify_update')
                        and tgrelid in ('documents'::regclass, 'tasks'::regclass, 'events'::regclass, 'inbox_entries'::regclass)
                        and pg_get_triggerdef(oid) like '%WHEN ((NOT new.dormant))%') = 12,
                     'the update firings of bump, revision and notify skip dormant rows (WHEN (not new.dormant))');
end $$;

select 'ALL TESTS PASSED' as result;


-- ---------------------------------------------------------------- 0012: shared title & description in entities

select test.as_user('a');

do $$
declare
  sp uuid := test.id('space_a');
  id1 uuid;
  v int;
  r revisions;
  v_plan text;
begin
  -- Create an inbox entry with title and description on entities
  with _e as (insert into entities (space_id, kind, title, description)
              values (sp, 'inbox', 'Shared Title', 'Shared Desc Zqshared0012') returning id)
  insert into inbox_entries (id, space_id) select _e.id, sp from _e returning id into id1;

  perform test.check((select title = 'Shared Title' and description = 'Shared Desc Zqshared0012' from entities where id = id1),
                     '0012: inbox entry stores title and description in entities');

  -- Switching kind (inbox -> task -> event -> document -> inbox) keeps title and description unchanged
  v := change_item_kind(id1, 'task', 1, '{}'::jsonb);
  perform test.check(v = 2 and (select kind = 'task' and title = 'Shared Title' and description = 'Shared Desc Zqshared0012' from entities where id = id1),
                     '0012: inbox -> task keeps title and description');

  v := change_item_kind(id1, 'event', 2, jsonb_build_object(
    'all_day', true, 'start_date', '2026-12-30', 'end_date', '2026-12-30',
    'timezone', 'UTC', 'start_at', '2026-12-30T00:00:00Z', 'end_at', '2026-12-31T00:00:00Z',
    'recurrence_end_at', '2026-12-31T00:00:00Z'));
  perform test.check(v = 3 and (select kind = 'event' and title = 'Shared Title' and description = 'Shared Desc Zqshared0012' from entities where id = id1),
                     '0012: task -> event keeps title and description');

  v := change_item_kind(id1, 'document', 3, '{}'::jsonb);
  perform test.check(v = 4 and (select kind = 'document' and title = 'Shared Title' and description = 'Shared Desc Zqshared0012' from entities where id = id1),
                     '0012: event -> document keeps title and description');

  -- Updating entities.description on a document creates a revision with changed_fields = ['description']
  update entities set description = 'Updated Doc Desc Zqshared0012' where id = id1;
  set constraints t9_entity_revision immediate;
  select * into r from revisions where entity_id = id1 and version = 5;
  perform test.check(r.op = 'update' and r.changed_fields = array['description']
                     and (r.snapshot ->> 'title') = 'Shared Title'
                     and (r.snapshot ->> 'description') = 'Updated Doc Desc Zqshared0012',
                     '0012: updating entities.description writes revision with snapshot title & description');

  -- Archived item is read-only for entities.title and entities.description (t1_archived)
  update documents set archived_at = now() where id = id1;
  perform test.fails_c(format('update entities set title = ''Blocked'' where id = %L', id1),
                       '0012: archived item blocks entities.title update', '55000', 'archived');
  perform test.fails_c(format('update entities set description = ''Blocked'' where id = %L', id1),
                       '0012: archived item blocks entities.description update', '55000', 'archived');
  update documents set archived_at = null where id = id1;

  -- Search candidates: finds item by entities.title (title pass) and entities.description (text pass)
  perform test.check(exists (select 1 from search_candidates('%Shared Title%', 'title', 10) where id = id1),
                     '0012: search_candidates title pass finds item via entities.title');
  perform test.check(exists (select 1 from search_candidates('%Zqshared0012%', 'text', 10) where id = id1),
                     '0012: search_candidates text pass finds item via entities.description');
  perform test.check(not exists (select 1 from search_candidates('%Shared Title%', 'text', 10) where id = id1),
                     '0012: search_candidates text pass excludes items matched by title');

  -- Column-level grants on entities: organizer_app cannot update version or kind directly
  perform test.fails(format('update entities set version = 99 where id = %L', id1),
                     '0012: organizer_app cannot update entities.version', '42501', 'permission denied');
  perform test.fails(format('update entities set kind = ''task'' where id = %L', id1),
                     '0012: organizer_app cannot update entities.kind', '42501', 'permission denied');

  -- Restore an old-shape pre-0012 inbox snapshot (has 'text' instead of 'description')
  v := change_item_kind(id1, 'inbox', (select version from entities where id = id1), '{}'::jsonb);
  perform test.as_admin();
  insert into revisions (space_id, entity_type, entity_id, version, op, snapshot, changed_fields, author_ids, contributor_ids, created_by, source)
  values (sp, 'inbox', id1, 99, 'update',
          jsonb_build_object('id', id1, 'space_id', sp, 'title', 'Old Title', 'text', 'Old Inbox Text', 'position', 'a0'),
          array['text'], array[test.id('a')], array[test.id('a')], test.id('a'), 'user');
  perform test.as_user('a');
  v := restore_revision('inbox', id1, 99);
  perform test.check((select title = 'Old Title' and description = 'Old Inbox Text' from entities where id = id1),
                     '0012: restore_revision maps old-shape inbox snapshot text -> description');
end $$;

-- ================================================================ 0014 task_time_logs
do $$
declare
  sp uuid := test.id('space_a');
  t1 uuid;
  t2 uuid;
  e1 uuid;
  l1 uuid;
  l_row task_time_logs%rowtype;
begin
  perform test.as_user('a');

  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Task 1') returning id)
  insert into tasks (id, space_id, home) select _e.id, sp, 'tasks' from _e returning id into t1;

  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'Task 2') returning id)
  insert into tasks (id, space_id, home) select _e.id, sp, 'tasks' from _e returning id into t2;

  with _e as (insert into entities (space_id, kind, title) values (sp, 'event', 'Event 1') returning id)
  insert into events (id, space_id, home, all_day, start_local, end_local, timezone, start_at, end_at, recurrence_end_at)
  select _e.id, sp, 'calendar', false, '2026-12-30 09:00:00', '2026-12-30 10:00:00', 'UTC',
         '2026-12-30T09:00:00Z', '2026-12-30T10:00:00Z', '2026-12-30T10:00:00Z'
  from _e returning id into e1;

  -- Insert a time log linked to e1; trigger sets created_by and updated_by
  insert into task_time_logs (space_id, task_id, started_at, ended_at, duration_seconds, event_id, note)
  values (sp, t1, '2026-12-30T09:00:00Z', '2026-12-30T10:00:00Z', 3600, e1, 'Deep work')
  returning id into l1;

  select * into l_row from task_time_logs where id = l1;
  perform test.check(l_row.created_by = test.id('a') and l_row.updated_by = test.id('a') and l_row.duration_seconds = 3600,
                     '0014: insert sets created_by and updated_by via trigger');

  -- 1-to-1 unique event_id constraint
  perform test.fails(
    format('insert into task_time_logs (space_id, task_id, started_at, ended_at, duration_seconds, event_id) values (%L, %L, %L, %L, 1800, %L)',
           sp, t2, '2026-12-30T09:00:00Z', '2026-12-30T09:30:00Z', e1),
    '0014: duplicate event_id rejected by unique index', '23505', 'task_time_logs_event_unique_idx');

  -- Interval check (ended_at > started_at)
  perform test.fails(
    format('insert into task_time_logs (space_id, task_id, started_at, ended_at, duration_seconds) values (%L, %L, %L, %L, 60)',
           sp, t1, '2026-12-30T10:00:00Z', '2026-12-30T10:00:00Z'),
    '0014: ended_at <= started_at rejected', '23514', 'task_time_logs_interval_check');

  -- Duration check (duration_seconds > 0)
  perform test.fails(
    format('insert into task_time_logs (space_id, task_id, started_at, ended_at, duration_seconds) values (%L, %L, %L, %L, 0)',
           sp, t1, '2026-12-30T10:00:00Z', '2026-12-30T10:30:00Z'),
    '0014: duration_seconds <= 0 rejected', '23514', 'task_time_logs_duration_check');

  -- Outsider (c) cannot read
  perform test.as_user('c');
  perform test.check(not exists (select 1 from task_time_logs where id = l1),
                     '0014: outsider cannot read task_time_logs');

  -- Owner/editor (a) can update and delete
  perform test.as_user('a');
  update task_time_logs set note = 'Updated note' where id = l1;
  perform test.check((select note = 'Updated note' from task_time_logs where id = l1),
                     '0014: owner can update task_time_logs');
  delete from task_time_logs where id = l1;
  perform test.check(not exists (select 1 from task_time_logs where id = l1),
                     '0014: owner can delete task_time_logs');
end $$;

-- ================================================================ 0015 task_completions_and_time_logs
do $$
declare
  sp uuid := test.id('space_a');
  sp_c uuid;
  t1 uuid;
  t2 uuid;
  tc uuid;
  l1 uuid;
  l2 uuid;
  c1 uuid;
  c2 uuid;
  v int;
begin
  perform test.as_user('a');

  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'One-off A') returning id)
  insert into tasks (id, space_id, home, due_date) select _e.id, sp, 'tasks', '2027-02-01' from _e returning id into t1;

  with _e as (insert into entities (space_id, kind, title) values (sp, 'task', 'One-off B') returning id)
  insert into tasks (id, space_id, home) select _e.id, sp, 'tasks' from _e returning id into t2;

  -- Log time before completing t1
  insert into task_time_logs (space_id, task_id, started_at, ended_at, duration_seconds, note)
  values (sp, t1, '2027-02-01T09:00:00Z', '2027-02-01T09:30:00Z', 1800, 'Work 1')
  returning id into l1;

  -- Complete t1 via complete_task: creates completion and auto-links l1
  c1 := complete_task(t1, 1, null, false);
  perform test.check((select status = 'done' and completed_at is not null and repeat_count = 0 from tasks where id = t1),
                     '0015: complete_task marks one-off task done without changing repeat_count');
  perform test.check((select completion_id = c1 from task_time_logs where id = l1),
                     '0015: complete_task auto-links unlinked time logs');

  -- Undo completion of one-off task: restores before_state, deletes completion, unlinks time log
  select version into v from tasks where id = t1;
  perform undo_task_completion(t1, c1, v);
  perform test.check((select status = 'todo' and completed_at is null from tasks where id = t1),
                     '0015: undo_task_completion restores one-off task to todo');
  perform test.check(not exists (select 1 from task_completions where id = c1),
                     '0015: undo_task_completion deletes the completion row');
  perform test.check((select completion_id is null from task_time_logs where id = l1),
                     '0015: undo_task_completion unlinks time logs via on delete set null');

  -- Complete t1 via UPDATE tasks SET status = 'done' (trigger t9_task_one_off_completion)
  update tasks set status = 'done', completed_at = now() where id = t1;
  select id into c1 from task_completions where task_id = t1 order by completed_at desc, id desc limit 1;
  perform test.check(c1 is not null,
                     '0015: UPDATE status=done creates a task_completions row for one-off task');
  perform test.check((select completion_id = c1 from task_time_logs where id = l1),
                     '0015: UPDATE status=done auto-links unlinked time logs');

  -- Reopen and re-complete: previous completion stays, new completion created and links new time log
  update tasks set status = 'todo', completed_at = null where id = t1;
  insert into task_time_logs (space_id, task_id, started_at, ended_at, duration_seconds, note)
  values (sp, t1, '2027-02-02T10:00:00Z', '2027-02-02T10:45:00Z', 2700, 'Work 2')
  returning id into l2;
  select version into v from tasks where id = t1;
  c2 := complete_task(t1, v, null, false);
  perform test.check((select count(*) = 2 from task_completions where task_id = t1),
                     '0015: reopening and re-completing keeps history and adds a new completion');
  perform test.check((select completion_id = c1 from task_time_logs where id = l1)
                     and (select completion_id = c2 from task_time_logs where id = l2),
                     '0015: re-completion links only unlinked time logs');

  -- Reject cross-task completion_id via composite FK
  perform test.fails_c(
    format('insert into task_time_logs (space_id, task_id, started_at, ended_at, duration_seconds, completion_id) values (%L, %L, %L, %L, 600, %L)',
           sp, t2, '2027-02-02T11:00:00Z', '2027-02-02T11:10:00Z', c2),
    '0015: cross-task completion_id rejected by composite FK', '23503', 'task_time_logs_completion_fkey');

  -- Reject cross-space completion_id via composite FK
  perform test.as_user('c');
  select id into sp_c from spaces where is_personal;
  with _e as (insert into entities (space_id, kind, title) values (sp_c, 'task', 'Other space task') returning id)
  insert into tasks (id, space_id, home) select _e.id, sp_c, 'tasks' from _e returning id into tc;
  perform test.fails_c(
    format('insert into task_time_logs (space_id, task_id, started_at, ended_at, duration_seconds, completion_id) values (%L, %L, %L, %L, 600, %L)',
           sp_c, tc, '2027-02-02T11:00:00Z', '2027-02-02T11:10:00Z', c2),
    '0015: cross-space completion_id rejected by composite FK', '23503', 'task_time_logs_completion_fkey');
end $$;
