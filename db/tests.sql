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
  insert into users (keycloak_sub, email, display_name) values ('sub-a', 'a@x.io', 'Alice') returning id into a;
  -- Bob stays unverified until the invite section checks that accept_invite refuses him
  update users set email_verified = true where id = a;
  insert into users (keycloak_sub, email, display_name) values ('sub-b', 'b@x.io', 'Bob')   returning id into b;
  insert into users (keycloak_sub, email, display_name) values ('sub-c', 'c@x.io', 'Carol') returning id into c;
  update users set email_verified = true where id = c;
  insert into users (keycloak_sub, email, display_name) values ('sub-d', 'd@x.io', 'Dave')  returning id into d;
  perform set_config('t.a', a::text, false);
  perform set_config('t.b', b::text, false);
  perform set_config('t.c', c::text, false);
  perform set_config('t.d', d::text, false);

  perform test.fails('insert into users (email, display_name) values (''e@x.io'', ''Eve'')',
                     'keycloak_sub is required', '23502', 'keycloak_sub');
  perform test.fails('insert into users (keycloak_sub, email, display_name) values (''sub-a'', ''e@x.io'', ''Eve'')',
                     'keycloak_sub is unique', '23505', 'users_keycloak_sub_key');

  perform test.check((select count(*) from areas where is_personal) = 4, 'each user gets a personal space');
  perform test.check((select count(*) from space_members where role = 'owner') = 4, 'creator is owner of the personal space');
  perform test.check((select bool_and(a.is_personal and m.user_id = a.created_by and m.role = 'owner')
                        from space_members m join areas a on a.id = m.space_id) and (select count(*) from space_members) = 4,
                     'the sign-up trigger creates is_personal spaces whose only member is the creator as owner');
  perform test.check(not (select email_verified from users where id = b), 'email_verified defaults to false');
  perform test.check((select count(*) from revisions where entity_type = 'area' and op = 'create') = 4,
                     'creating a space writes revision 1');
  -- email is not unique: two Keycloak accounts may share one (removed again so later counts hold)
  insert into users (keycloak_sub, email, display_name) values ('sub-e', 'a@x.io', 'Alice 2');
  perform test.check((select count(*) from users where email = 'a@x.io') = 2,
                     'two users with different keycloak_sub may share an email');
  delete from users where keycloak_sub = 'sub-e';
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
  update documents set updated_at = updated_at where id = d;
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
  perform test.check(not (r.snapshot ? 'ydoc') and not (r.snapshot ? 'search') and not (r.snapshot ? 'content')
                     and not (r.snapshot ? 'plain_text'),
                     'snapshot excludes ydoc, search, content and plain_text');
  perform test.check(not (select has_unversioned_changes from documents where id = d), 'checkpoint clears the dirty flag');

  v := collab_create_checkpoint(d, test.id('a'), array[test.id('a')]);
  perform test.check(v = 2 and (select count(*) from revisions where entity_id = d) = 2,
                     'collab_create_checkpoint creates nothing when has_unversioned_changes is false');
  perform test.as_user('a');

  update documents set title = 'Renamed notes' where id = d;
  perform test.check((select version from documents where id = d) = 3, 'metadata change on a document creates a version');
  select * into r from revisions where entity_id = d and version = 3;
  perform test.check(r.content is null and r.created_by = test.id('a') and r.contributor_ids = array[test.id('a')],
                     'a metadata revision stores content NULL, created_by and contributor_ids = {created_by}');
  perform test.check((select search @@ to_tsquery('russian', 'renamed') from documents where id = d), 'full-text search works');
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
  perform test.check((select title from tasks where id = t) = 'Write schema' and (select status from tasks where id = t) = 'todo'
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
  perform test.check(n = 7 and (select deleted_at is null and title = 'Write the schema' and status = 'done'
                                  from tasks where id = t),
                     'restore never changes deleted_at (trash is separate)');
  perform test.check(not exists (select 1 from revisions where entity_id = t and version = 7 and 'deleted_at' = any (changed_fields)),
                     'a restore revision does not list deleted_at');
  n := restore_revision('task', t, 7);
  perform test.check(n = 7 and (select count(*) from revisions where entity_id = t) = 7,
                     'restoring a version equal to the current state creates no version');
  perform test.fails(format('select restore_revision(''task'', %L, 99)', t), 'restoring an unknown version fails', 'P0002');
  perform test.fails(format('select restore_revision(''area'', %L, 1)', test.id('space_a')),
                     'a space cannot be restored through restore_revision', 'P0002');
end $$;

do $$
declare d uuid := test.id('doc'); n int; v int := (select version from documents where id = test.id('doc'));
begin
  update documents set labels = '{x}', is_pinned = true where id = d;
  n := restore_revision('document', d, 2);
  perform test.check(n = v + 2 and (select title from documents where id = d) = 'Notes',
                     'document restore brings back the title of the version');
  perform test.check((select plain_text from documents where id = d) = 'hello world'
                     and (select ydoc from documents where id = d) = '\x010203'::bytea
                     and (select content from documents where id = d) = '[{"type":"paragraph","text":"hello world"}]'::jsonb,
                     'document restore leaves content, plain_text and ydoc untouched');
  perform test.check((select labels = '{x}' and is_pinned from documents where id = d),
                     'document restore touches only title, area and position');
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
  perform test.fails(format('insert into tasks (space_id, area_id, title) values (%L, %L, %L)',
                            test.id('space_a'), test.id('space_a'), 'intruder'),
                     'Bob cannot insert into Alice''s space', '42501', 'row-level security policy');
  perform test.fails('select keycloak_sub from users', 'app role cannot read keycloak_sub', '42501', 'permission denied');
  perform test.check((select count(*) from users) = 1, 'Bob sees only himself in users');
end $$;

-- ---------------------------------------------------------------- personal space is single-user

select test.as_user('a');

do $$
declare sp uuid := test.id('space_a');
begin
  perform test.fails('insert into areas (title, is_personal, created_by) values (''Fake'', true, app_user_id())',
                     'a client cannot create a personal space', '42501', 'row-level security policy');
  perform test.fails(format('update areas set is_personal = false where id = %L', sp),
                     'is_personal cannot be changed', '23514', 'is_personal is immutable');
  perform test.fails(format('insert into space_members (space_id, user_id, role) values (%L, %L, ''viewer'')', sp, test.id('b')),
                     'the owner cannot add a member to a personal space', '23514', 'personal space cannot have other members');
  perform test.fails(format('insert into space_members (space_id, user_id, role) values (%L, %L, ''owner'')', sp, test.id('b')),
                     'the owner cannot add a second owner to a personal space', '23514', 'personal space cannot have other members');
  perform test.fails_c(format('select create_invite(%L, ''viewer'', ''b@x.io'', test.h(''p1''))', sp),
                     'create_invite on a personal space is rejected', '23514', 'personal_space');
  perform test.fails(format('insert into space_invites (space_id, email, role, token_hash, expires_at) values (%L, ''b@x.io'', ''viewer'', test.h(''p2''), now() + interval ''1 day'')', sp),
                     'a direct invite insert on a personal space is rejected', '23514', 'personal space cannot have invites');
  perform test.fails_c(format('delete from space_members where space_id = %L and user_id = %L', sp, test.id('a')),
                     'personal-space member errors carry constraint personal_space', '23514', 'personal_space');
  perform test.fails_c(format('delete from areas where id = %L', sp),
                     'personal-space delete error carries constraint personal_space', '23514', 'personal_space');
  perform test.fails(format('delete from space_members where space_id = %L and user_id = %L', sp, test.id('a')),
                     'the creator cannot leave the personal space', '23514', 'personal space owner cannot be removed');
  perform test.fails(format('update space_members set role = ''editor'' where space_id = %L and user_id = %L', sp, test.id('a')),
                     'the creator''s role in the personal space cannot be changed', '23514', 'personal space membership cannot be changed');
  -- the old session switch app.allow_personal_delete grants nothing
  perform set_config('app.allow_personal_delete', 'on', true);
  perform test.fails(format('delete from areas where id = %L', sp),
                     'the app role cannot delete a personal space, even with app.allow_personal_delete on', '23514', 'personal space cannot be deleted');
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

select set_config('t.space_b', (select id::text from areas where is_personal and created_by = test.id('b')), false);
select test.check((select p.proowner from pg_catalog.pg_proc p where p.oid = 'public.delete_user_spaces()'::regprocedure)
                  = (select c.relowner from pg_catalog.pg_class c where c.oid = 'public.areas'::regclass),
                  'delete_user_spaces is owned by the owner of areas (area_protect_personal relies on it)');
select test.as_user('a');

do $$
declare sp uuid := test.id('space_a');
begin
  create temp table pg_class (oid oid, relowner oid);
  insert into pg_temp.pg_class values ('public.areas'::regclass, (select oid from pg_catalog.pg_roles where rolname = current_user));
  create temp table space_members (space_id uuid, user_id uuid, role space_role);
  insert into pg_temp.space_members values (test.id('space_b'), test.id('a'), 'owner');
  create temp table areas (id uuid, is_personal boolean, created_by uuid);
  insert into pg_temp.areas values (sp, false, test.id('a'));

  perform test.fails(format('delete from public.areas where id = %L', sp),
                     'a temp pg_class with a forged owner does not allow deleting a personal space', '23514', 'personal space cannot be deleted');
  perform test.check((select count(*) from public.areas where id = test.id('space_b')) = 0,
                     'a temp space_members with a forged membership does not reveal a foreign space');
  perform test.fails(format('insert into public.space_members (space_id, user_id, role) values (%L, %L, ''viewer'')', sp, test.id('b')),
                     'a temp areas row marking the space as not personal does not allow adding a member', '23514', 'personal space cannot have other members');
  drop table pg_temp.pg_class, pg_temp.space_members, pg_temp.areas;
end $$;

-- ---------------------------------------------------------------- invites and roles

select test.as_user('a');

do $$
declare team uuid; t uuid; r record;
begin
  -- Alice creates a second, shared space through a plain INSERT ... RETURNING
  insert into areas (title) values ('Team') returning id into team;
  perform set_config('t.space_team', team::text, false);
  perform test.check((select space_id from areas where id = team) = team
                     and (select role from space_members where space_id = team and user_id = test.id('a')) = 'owner',
                     'a new top-level area becomes a space with its creator as owner');
  insert into tasks (space_id, area_id, title) values (team, team, 'Team task') returning id into t;
  perform set_config('t.task_team', t::text, false);

  select * into r from create_invite(team, 'viewer', 'b@x.io', test.h('tok_b'));
  perform create_invite(team, 'editor', 'c@x.io', test.h('tok_c'));
  perform test.check((select token_hash from space_invites where id = r.id) = test.h('tok_b'),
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
                     'an invite needs an email', '23502', 'email');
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
  perform test.fails_c('select accept_invite(test.h(''tok_c''))', 'invite for another email is invalid', '22023', 'invite_invalid');
  perform test.fails_c('select accept_invite(test.h(''nope''))', 'an unknown token is invalid', '22023', 'invite_invalid');
  perform accept_invite(test.h('tok_b'));
  perform test.check((select role from space_members where user_id = test.id('b') and space_id = test.id('space_team')) = 'viewer',
                     'a verified Bob joined as viewer');
  perform test.check((select count(*) from tasks) = 1, 'viewer can read tasks');
  perform test.fails(format('insert into tasks (space_id, area_id, title) values (%L, %L, %L)',
                            test.id('space_team'), test.id('space_team'), 'viewer write'),
                     'viewer cannot insert', '42501', 'row-level security policy');
end $$;

do $$
declare n int;
begin
  update tasks set title = 'hacked' where id = test.id('task_team');
  get diagnostics n = row_count;
  perform test.check(n = 0, 'viewer cannot update (0 rows)');
  perform test.fails_c('select accept_invite(test.h(''tok_b''))', 'invite cannot be used twice', '22023', 'invite_invalid');
  perform test.fails(format('select create_invite(%L, ''viewer'', ''z@x.io'', test.h(''v1''))', test.id('space_team')),
                     'viewer cannot create invites', '42501', 'only owner can invite');
end $$;

select test.as_user('c');

do $$
declare t2 uuid;
begin
  perform accept_invite(test.h('tok_c'));
  insert into tasks (space_id, area_id, title) values (test.id('space_team'), test.id('space_team'), 'by Carol') returning id into t2;
  perform test.check((select created_by from tasks where id = t2) = test.id('c'), 'editor can create; author recorded');
  perform set_config('t.task_c', t2::text, false);
  perform test.zero_rows(format('delete from tasks where id = %L', t2), 'editor cannot hard-delete');
  perform test.fails(format('insert into space_members (space_id, user_id, role) values (%L, %L, ''viewer'')',
                            test.id('space_team'), test.id('d')), 'editor cannot manage members', '42501', 'row-level security policy');
end $$;

-- ---------------------------------------------------------------- integrity constraints

select test.as_user('a');

do $$
declare other_space uuid := test.id('space_team'); x uuid;
begin

  perform test.fails(format('insert into tasks (space_id, area_id, title) values (%L, %L, %L)',
                            test.id('space_a'), other_space, 'wrong area'),
                     'task cannot point to an area of another space', '23503', 'tasks_space_id_area_id_fkey');
  perform test.fails(format('update tasks set space_id = %L where id = %L', other_space, test.id('task')),
                     'space_id is immutable', '23514', 'space_id is immutable');
  perform test.fails(format('insert into tasks (space_id, area_id, title, assignee_id) values (%L, %L, %L, %L)',
                            test.id('space_a'), test.id('space_a'), 'bad assignee', test.id('d')),
                     'assignee must be a member of the space', '23503', 'tasks_space_id_assignee_id_fkey');

  insert into areas (parent_id, title) values (other_space, 'Backend') returning id into x;
  perform test.check((select space_id from areas where id = x) = other_space, 'nested area inherits space_id from the parent');
  perform set_config('t.area_backend', x::text, false);
  perform test.fails(format('update areas set parent_id = %L where id = %L', x, other_space),
                     'a space cannot become nested', '23514', 'a space cannot become a nested area');
  perform test.fails(format('update areas set deleted_at = now() where id = %L', test.id('space_a')),
                     'personal space cannot be trashed', '23514', 'personal space cannot be archived or deleted');
end $$;

do $$
declare t1 uuid; t2 uuid; t3 uuid; sp uuid := test.id('space_team');
begin
  insert into tasks (space_id, area_id, title) values (sp, sp, 'parent') returning id into t1;
  insert into tasks (space_id, area_id, title, parent_task_id) values (sp, sp, 'child', t1) returning id into t2;
  insert into tasks (space_id, area_id, title, parent_task_id) values (sp, sp, 'grandchild', t2) returning id into t3;
  perform test.fails(format('update tasks set parent_task_id = %L where id = %L', t3, t1), 'task tree cannot contain a cycle', '23514', 'cycle in tasks tree');
  perform test.check((select count(*) from tasks where parent_task_id is not null) = 2, 'subtasks are ordinary tasks');
end $$;

do $$
begin
  perform test.fails(format('insert into events (space_id, area_id, title, start_at, end_at) values (%L, %L, ''bad'', now(), now() - interval ''1 hour'')',
                            test.id('space_a'), test.id('space_a')), 'event end cannot be before start', '23514', 'events_check');
  perform test.fails(format('insert into tasks (space_id, area_id, title, status) values (%L, %L, ''x'', ''done'')',
                            test.id('space_a'), test.id('space_a')), 'done task requires completed_at', '23514', 'tasks_check');
end $$;

-- memberships and invites cannot be moved into a personal space
do $$
begin
  perform test.fails(format('update space_members set space_id = %L where space_id = %L and user_id = %L',
                            test.id('space_a'), test.id('space_team'), test.id('b')),
                     'a team membership cannot be moved into a personal space', '23514', 'personal space cannot have other members');
  perform test.fails(format('update space_invites set space_id = %L where space_id = %L', test.id('space_a'), test.id('space_team')),
                     'an invite cannot be moved into a personal space', '23514', 'personal space cannot have invites');
end $$;

-- assignee is nulled when the member leaves the space
do $$
declare t uuid;
begin
  insert into space_members (space_id, user_id, role) values (test.id('space_team'), test.id('d'), 'editor');
  insert into tasks (space_id, area_id, title, assignee_id)
    values (test.id('space_team'), test.id('space_team'), 'assigned', test.id('d')) returning id into t;
  delete from space_members where space_id = test.id('space_team') and user_id = test.id('d');
  perform test.check((select assignee_id from tasks where id = t) is null, 'assignee is cleared when the member is removed');
end $$;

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
  insert into space_members (space_id, user_id, role) values (sp, test.id('c'), 'editor');
  perform test.fails_c(format('delete from space_members where space_id = %L and user_id = %L', sp, test.id('a')),
                       'the sole owner cannot leave', '23514', 'last_owner');
end $$;

-- ---------------------------------------------------------------- invite acceptance (D3)

select test.as_admin();
update users set email_verified = true where id = test.id('d');
select test.as_user('a');
do $$
declare sp uuid := test.id('space_team');
begin
  perform create_invite(sp, 'viewer', 'd@x.io', test.h('tok_exp'));
  perform create_invite(sp, 'viewer', 'c@x.io', test.h('tok_exp_c'));
  perform create_invite(sp, 'viewer', 'd@x.io', test.h('tok_rev'));
  perform create_invite(sp, 'viewer', 'c@x.io', test.h('tok_mem'));
  perform create_invite(sp, 'viewer', 'z@x.io', test.h('tok_pending'));
  perform test.check(revoke_invite(sp, (select id from space_invites where token_hash = test.h('tok_rev'))),
                     'the owner revokes an invite');
  perform test.check(not revoke_invite(sp, gen_random_uuid()), 'revoking an unknown invite returns false');
  perform test.check((select count(*) from list_invites(sp)) = 4
                     and (select count(*) from list_invites(sp) where email = 'z@x.io') = 1,
                     'list_invites returns the pending invites of the space');
end $$;

select test.as_admin();
update space_invites set expires_at = now() - interval '1 minute' where token_hash in (test.h('tok_exp'), test.h('tok_exp_c'));
select test.as_user('a');
select test.check((select count(*) from list_invites(test.id('space_team'))) = 2, 'expired invites are not listed');

select test.as_user('d');
do $$
begin
  perform test.fails_c('select accept_invite(test.h(''tok_exp''))', 'an expired invite is rejected', '22023', 'invite_expired');
  perform test.fails_c('select accept_invite(test.h(''tok_exp_c''))',
                       'an expired invite for another email is invalid (email is checked first)', '22023', 'invite_invalid');
  perform test.fails_c('select accept_invite(test.h(''tok_rev''))', 'a revoked invite is invalid', '22023', 'invite_invalid');
end $$;

select test.as_user('c');
do $$
begin
  perform test.fails_c('select accept_invite(test.h(''tok_mem''))', 'an existing member cannot accept', '23505', 'already_member');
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
    perform test.check((select count(*) from space_invites) = 0, who || ': sees no invites');
    perform test.fails(format('insert into space_invites (space_id, email, role, token_hash, expires_at) values (%L, ''y@x.io'', ''viewer'', test.h(''y2''), now() + interval ''1 day'')',
                              test.id('space_team')), who || ': cannot insert invites', '42501', 'row-level security policy');
    perform test.zero_rows(format('delete from space_invites where space_id = %L', test.id('space_team')), who || ': cannot delete invites');
    perform test.fails(format('select list_invites(%L)', test.id('space_team')), who || ': list_invites is forbidden', '42501', 'only owner');
    perform test.fails(format('select revoke_invite(%L, gen_random_uuid())', test.id('space_team')),
                       who || ': revoke_invite is forbidden', '42501', 'only owner');
    perform test.zero_rows(format('update areas set title = ''Renamed'' where id = %L', test.id('space_team')),
                           who || ': cannot rename the space');
    perform test.zero_rows(format('delete from areas where id = %L', test.id('space_team')), who || ': cannot delete the space');
  end loop;
end $$;

select test.as_user('c');
do $$
declare n int;
begin
  update areas set title = 'Backend 2' where id = test.id('area_backend');
  get diagnostics n = row_count;
  perform test.check(n = 1, 'an editor can still update a nested area');
end $$;

select test.as_user('a');
do $$
declare n int;
begin
  update areas set title = 'Team' where id = test.id('space_team');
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
declare sp uuid := test.id('space_team'); ar uuid; d uuid; t uuid; e uuid; lv uuid; inv uuid; inv2 uuid;
begin
  delete from test.notices;

  -- area
  insert into areas (parent_id, title) values (sp, 'Notify') returning id into ar;
  perform test.check((select array_agg(k order by k) from test.notices, jsonb_object_keys(payload) k)
                       = array['id', 'spaceId', 'type', 'version'],
                     'a notice payload has exactly the keys type, id, spaceId, version');
  perform test.one_notice(test.n('area.created', ar, sp, 1), 'area insert notifies area.created');
  update areas set title = 'Notify 2' where id = ar;
  perform test.one_notice(test.n('area.updated', ar, sp, 2), 'area update notifies area.updated');
  update areas set deleted_at = now() where id = ar;
  perform test.one_notice(test.n('area.deleted', ar, sp, 3), 'trashing an area notifies area.deleted');
  update areas set deleted_at = null where id = ar;
  perform test.one_notice(test.n('area.restored', ar, sp, 4), 'restoring an area notifies area.restored');

  -- document
  insert into documents (space_id, area_id, title) values (sp, ar, 'Doc') returning id into d;
  perform test.one_notice(test.n('document.created', d, sp, 1), 'document insert notifies document.created');
  update documents set title = 'Doc 2' where id = d;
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
  insert into tasks (space_id, area_id, title) values (sp, ar, 'Task') returning id into t;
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
  insert into events (space_id, area_id, title, start_at, end_at)
    values (sp, ar, 'Event', now(), now() + interval '1 hour') returning id into e;
  perform test.one_notice(test.n('event.created', e, sp, 1), 'event insert notifies event.created');
  update events set location = 'Room 1' where id = e;
  perform test.one_notice(test.n('event.updated', e, sp, 2), 'event update notifies event.updated');

  -- hard deletes (purge; Alice owns the space) notify <kind>.deleted with the last version
  delete from events where id = e;
  perform test.one_notice(test.n('event.deleted', e, sp, 2), 'event hard delete notifies event.deleted');
  delete from tasks where id = t;
  perform test.one_notice(test.n('task.deleted', t, sp, 4), 'task hard delete notifies task.deleted');
  delete from documents where id = d;
  perform test.one_notice(test.n('document.deleted', d, sp, 3), 'document hard delete notifies document.deleted');
  delete from areas where id = ar;
  perform test.one_notice(test.n('area.deleted', ar, sp, 4), 'area hard delete (purge) notifies area.deleted');

  -- hard-deleting an area that still holds a task notifies both rows
  insert into areas (parent_id, title) values (sp, 'Notify 3') returning id into ar;
  insert into tasks (space_id, area_id, title) values (sp, ar, 'Task 2') returning id into t;
  delete from test.notices;
  delete from areas where id = ar;
  perform test.notices_are(array[test.n('task.deleted', t, sp, 1), test.n('area.deleted', ar, sp, 1)],
                           'deleting an area with a task notifies the task and the area');

  -- spaces (top-level areas) and their owner membership
  insert into areas (title) values ('Live') returning id into lv;
  perform test.notices_are(array[test.n('space.created', lv, lv, 1), test.n('member.created', test.id('a'), lv, null)],
                           'creating a space notifies space.created and member.created for the owner');
  update areas set title = 'Live 2' where id = lv;
  perform test.one_notice(test.n('space.updated', lv, lv, 2), 'renaming a space notifies space.updated');

  -- members (owner adds, changes the role, removes)
  insert into space_members (space_id, user_id, role) values (lv, test.id('d'), 'viewer');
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
  perform test.one_notice(test.n('invite.deleted', inv2, lv, null), 'revoking an invite notifies invite.deleted');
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
  update areas set deleted_at = now() where id = lv;
  perform test.one_notice(test.n('space.deleted', lv, lv, 3), 'trashing a space notifies space.deleted');
  update areas set deleted_at = null where id = lv;
  perform test.one_notice(test.n('space.restored', lv, lv, 4), 'restoring a space notifies space.restored');
  delete from areas where id = lv;
  perform test.check(exists (select 1 from test.notices where payload = test.n('space.deleted', lv, lv, 4))
                     and exists (select 1 from test.notices where payload = test.n('member.deleted', test.id('c'), lv, null)),
                     'hard-deleting a space notifies space.deleted (and its cascaded members)');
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
        ar uuid; d uuid; t uuid; e uuid; s2 uuid;
begin
  insert into areas (parent_id, title, created_by) values (sp, 'L4', b) returning id into ar;
  insert into documents (space_id, area_id, title, created_by) values (sp, ar, 'L4', b) returning id into d;
  insert into tasks (space_id, area_id, title, created_by) values (sp, ar, 'L4', b) returning id into t;
  insert into events (space_id, area_id, title, start_at, end_at, created_by)
    values (sp, ar, 'L4', now(), now() + interval '1 hour', b) returning id into e;
  insert into areas (title, created_by) values ('L4 space', b) returning id into s2;
  perform test.check((select (created_by, updated_by) = (a, a) from areas where id = ar)
                     and (select (created_by, updated_by) = (a, a) from documents where id = d)
                     and (select (created_by, updated_by) = (a, a) from tasks where id = t)
                     and (select (created_by, updated_by) = (a, a) from events where id = e),
                     'L4: an insert supplying another created_by records the current user as creator and updater');
  perform test.check((select created_by from areas where id = s2) = a
                     and exists (select 1 from space_members where space_id = s2 and user_id = a and role = 'owner')
                     and not exists (select 1 from space_members where space_id = s2 and user_id = b),
                     'L4: a new space supplying another created_by is owned by the current user');
  delete from areas where id in (ar, s2);
end $$;

-- ---------------------------------------------------------------- trash, visibility, moves (E1, E3)
-- Team: Alice owner, Bob viewer, Carol editor.

do $$
declare sp uuid := test.id('space_team'); p uuid; q uuid; d uuid; t uuid; tp uuid; e uuid;
begin
  insert into areas (parent_id, title) values (sp, 'Projects') returning id into p;
  insert into areas (parent_id, title) values (p, 'Project X') returning id into q;
  insert into documents (space_id, area_id, title) values (sp, q, 'Spec') returning id into d;
  insert into tasks (space_id, area_id, title) values (sp, q, 'Build X') returning id into t;
  insert into tasks (space_id, area_id, title) values (sp, p, 'Plan') returning id into tp;
  insert into events (space_id, area_id, title, start_at, end_at)
    values (sp, q, 'Kickoff', now(), now() + interval '1 hour') returning id into e;
  perform set_config('t.area_p', p::text, false);
  perform set_config('t.area_q', q::text, false);
  perform set_config('t.doc_q', d::text, false);
  perform set_config('t.task_q', t::text, false);
  perform set_config('t.task_p', tp::text, false);
  perform set_config('t.event_q', e::text, false);
  perform test.check(area_is_live(sp) and area_is_live(p) and area_is_live(q), 'area_is_live: live tree');
  perform test.check(not area_is_live(gen_random_uuid()), 'area_is_live: unknown area is not live');

  perform test.fails_c(format('update areas set parent_id = %L where id = %L', q, p),
                       'an area cannot be moved under its own descendant', '23514', 'cycle');
  perform test.fails_c(format('update areas set parent_id = %L where id = %L', p, p),
                       'an area cannot be its own parent', '23514', 'cycle');
  perform test.fails_c(format('update areas set parent_id = %L where id = %L', test.id('space_a'), q),
                       'an area cannot be moved into another space', '23514', 'cross_space');
  perform test.fails(format('update tasks set area_id = %L where id = %L', test.id('space_a'), t),
                     'a task cannot be moved to an area of another space', '23503', 'tasks_space_id_area_id_fkey');
end $$;

select test.as_user('c');

do $$
declare sp uuid := test.id('space_team'); p uuid := test.id('area_p'); q uuid := test.id('area_q'); r revisions;
begin
  update areas set deleted_at = now() where id = p;
  perform test.check((select deleted_by from areas where id = p) = test.id('c'), 'trashing sets deleted_by to the current user');
  select * into r from revisions where entity_id = p order by version desc limit 1;
  perform test.check(r.op = 'delete' and r.changed_fields = array['deleted_at'],
                     'trashing writes a delete revision listing only deleted_at: ' || r.changed_fields::text);
  perform test.check((select deleted_at from areas where id = q) is null, 'children of a trashed area are not marked');
  perform test.check(not area_is_live(p) and not area_is_live(q) and area_is_live(sp),
                     'a trashed area and its sub-areas are not live; the space is');
  perform test.check((select count(*) from tasks where space_id = sp and area_is_live(area_id)
                        and id in (test.id('task_q'), test.id('task_p'))) = 0
                     and (select count(*) from documents where id = test.id('doc_q') and area_is_live(area_id)) = 0
                     and (select count(*) from events where id = test.id('event_q') and area_is_live(area_id)) = 0
                     and (select count(*) from areas where id = q and area_is_live(id)) = 0,
                     'tasks, documents, events and sub-areas under a trashed area are hidden');
  perform test.check((select count(*) from list_trash(sp) where id = p and entity_type = 'area' and deleted_by = test.id('c')) = 1
                     and (select count(*) from list_trash(sp) where id = q) = 0,
                     'list_trash lists the trashed area, not its untouched children');
  update areas set deleted_at = null where id = p;
  perform test.check((select deleted_by from areas where id = p) is null, 'restoring clears deleted_by');
  perform test.check((select op from revisions where entity_id = p order by version desc limit 1) = 'restore',
                     'restoring writes a restore revision');
  perform test.check((select count(*) from tasks where id in (test.id('task_q'), test.id('task_p')) and area_is_live(area_id)) = 2
                     and area_is_live(q), 'restoring the area brings its children back');
end $$;

-- restore_revision brings the parent back, under the same rules as a move
do $$
declare sp uuid := test.id('space_team'); p uuid := test.id('area_p'); q uuid := test.id('area_q'); n int;
begin
  update areas set parent_id = sp where id = q;
  n := restore_revision('area', q, 1);
  perform test.check((select parent_id from areas where id = q) = p
                     and (select op from revisions where entity_id = q and version = n) = 'restore',
                     'restoring an area version brings back its parent');
  update areas set parent_id = sp where id = q;
  update areas set parent_id = q where id = p;
  perform test.fails_c(format('select restore_revision(''area'', %L, 1)', q),
                       'restoring an area under its own descendant is a cycle', '23514', 'cycle');
  update areas set parent_id = sp where id = p;
  update areas set parent_id = p where id = q;
  perform test.check((select parent_id from areas where id = q) = p and (select parent_id from areas where id = p) = sp,
                     'tree back to space > P > Q');
end $$;

-- L2: a client cannot write created_by, updated_by or deleted_by (column-level UPDATE grants)
do $$
declare tbl text; col text;
begin
  foreach tbl in array array['areas', 'documents', 'tasks', 'events'] loop
    foreach col in array array['created_by', 'updated_by', 'deleted_by'] loop
      perform test.fails(format('update %I set %I = %L where space_id = %L', tbl, col, test.id('a'), test.id('space_team')),
                         format('organizer_app cannot update %s.%s', tbl, col), '42501', 'permission denied');
    end loop;
  end loop;
end $$;

-- RLS on the four entities: an editor writes, a viewer only reads
do $$
declare sp uuid := test.id('space_team'); x uuid;
begin
  insert into areas (parent_id, title) values (sp, 'Carol area') returning id into x;
  insert into documents (space_id, area_id, title) values (sp, x, 'Carol doc');
  insert into events (space_id, area_id, title, start_at, end_at) values (sp, x, 'Carol event', now(), now());
  perform test.check((select count(*) from areas where id = x) + (select count(*) from documents where area_id = x)
                     + (select count(*) from events where area_id = x) = 3, 'editor can insert areas, documents and events');
end $$;

do $$
declare n1 int; n2 int; n3 int; n4 int;
begin
  update areas set title = 'Carol area 2' where title = 'Carol area';
  get diagnostics n1 = row_count;
  update documents set title = 'Carol doc 2' where title = 'Carol doc';
  get diagnostics n2 = row_count;
  update tasks set title = 'Build X 2' where id = test.id('task_q');
  get diagnostics n3 = row_count;
  update events set title = 'Carol event 2' where title = 'Carol event';
  get diagnostics n4 = row_count;
  perform test.check(n1 = 1 and n2 = 1 and n3 = 1 and n4 = 1, 'editor can update areas, documents, tasks and events');
  perform test.check((select updated_by from areas where title = 'Carol area 2') = test.id('c')
                     and (select updated_by from tasks where id = test.id('task_q')) = test.id('c'),
                     'the trigger still sets updated_by without a column grant');
  perform test.zero_rows(format('update areas set deleted_at = now() where id = %L', test.id('space_team')),
                         'editor cannot trash the space');
end $$;

select test.as_user('b');

do $$
declare sp uuid := test.id('space_team');
begin
  perform test.fails(format('insert into areas (parent_id, title) values (%L, ''v'')', sp),
                     'viewer cannot insert areas', '42501', 'row-level security policy');
  perform test.fails(format('insert into documents (space_id, area_id, title) values (%L, %L, ''v'')', sp, sp),
                     'viewer cannot insert documents', '42501', 'row-level security policy');
  perform test.fails(format('insert into events (space_id, area_id, title, start_at, end_at) values (%L, %L, ''v'', now(), now())', sp, sp),
                     'viewer cannot insert events', '42501', 'row-level security policy');
  perform test.zero_rows(format('update areas set title = ''v'' where id = %L', test.id('area_p')), 'viewer cannot update areas');
  perform test.zero_rows(format('update documents set title = ''v'' where id = %L', test.id('doc_q')), 'viewer cannot update documents');
  perform test.zero_rows(format('update tasks set deleted_at = now() where id = %L', test.id('task_q')), 'viewer cannot trash tasks');
  perform test.zero_rows(format('update events set title = ''v'' where id = %L', test.id('event_q')), 'viewer cannot update events');
  perform test.fails(format('select * from list_trash(%L)', sp), 'viewer cannot list the trash', '42501', 'only owner or editor');
  perform test.fails(format('select restore_revision(''task'', %L, 1)', test.id('task_q')),
                     'viewer cannot restore a version', '42501', 'only owner or editor');
end $$;

-- the owner trashes and restores the whole space
select test.as_user('a');

do $$
declare sp uuid := test.id('space_team');
begin
  update areas set deleted_at = now() where id = sp;
  perform test.check(not area_is_live(sp) and not area_is_live(test.id('area_q'))
                     and (select count(*) from tasks where space_id = sp and area_is_live(area_id)) = 0,
                     'trashing a space hides all its content');
  perform create_invite(sp, 'viewer', 'd@x.io', test.h('tok_trashed'));
end $$;

select test.as_user('d');
select test.fails_c('select accept_invite(test.h(''tok_trashed''))', 'an invite to a trashed space is invalid', '22023', 'invite_invalid');

select test.as_user('a');
do $$
declare sp uuid := test.id('space_team');
begin
  update areas set deleted_at = null where id = sp;
  perform test.check(area_is_live(sp) and area_is_live(test.id('area_q')), 'restoring the space brings its content back');
  delete from space_invites where token_hash = test.h('tok_trashed');
end $$;

-- ---------------------------------------------------------------- feed, maintenance

do $$
begin
  perform test.check((select count(*) from revisions where space_id = test.id('space_team')) >= 5,
                     'activity feed reads revisions by (space_id, created_at)');
end $$;

select test.as_admin();

-- trash purge removes records and their versions, keeps everything else
do $$
declare t uuid; young uuid;
begin
  select id into t from tasks where title = 'by Carol';
  update tasks set deleted_at = now() - interval '40 days' where id = t;
  insert into tasks (space_id, area_id, title, deleted_at)
    values (test.id('space_team'), test.id('space_team'), 'trashed recently', now() - interval '10 days')
    returning id into young;
  -- area P trashed long ago: purge removes it with everything under it
  update areas set deleted_at = now() - interval '40 days' where id = test.id('area_p');
  perform purge_trash(interval '30 days');
  perform test.check(exists (select 1 from tasks where id = young), 'purge_trash keeps items trashed more recently than the interval');
  perform test.check(not exists (select 1 from areas where id in (test.id('area_p'), test.id('area_q')))
                     and not exists (select 1 from tasks where id in (test.id('task_p'), test.id('task_q')))
                     and not exists (select 1 from documents where id = test.id('doc_q'))
                     and not exists (select 1 from revisions where entity_id in (test.id('area_p'), test.id('area_q'),
                                     test.id('task_q'), test.id('task_p'), test.id('doc_q'), test.id('event_q'))),
                     'purge_trash removes an old trashed area with its sub-areas, content and versions');
  perform test.check(exists (select 1 from areas where id = test.id('space_team')), 'purge_trash keeps the live space');
  perform test.check(not exists (select 1 from tasks where id = t) and not exists (select 1 from revisions where entity_id = t),
                     'purge removes old trashed records together with their versions');
  perform test.check(exists (select 1 from tasks where id = test.id('task')), 'purge keeps live records');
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
  foreach t in array array['users', 'areas', 'space_members', 'space_invites', 'documents', 'tasks', 'events',
                           'revisions'] loop
    perform test.check(not has_table_privilege('organizer_collab', 'public.' || t, 'select')
                       and not has_table_privilege('organizer_collab', 'public.' || t, 'insert')
                       and not has_table_privilege('organizer_collab', 'public.' || t, 'update')
                       and not has_table_privilege('organizer_collab', 'public.' || t, 'delete'),
                       'organizer_collab has no SELECT/INSERT/UPDATE/DELETE on ' || t);
  end loop;
  perform test.check((select bool_and(has_function_privilege('organizer_collab', p.oid, 'execute'))
                        from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'collab\_%')
                     and (select count(*) from pg_proc p
                           where p.pronamespace = 'public'::regnamespace and p.proname like 'collab\_%') = 6,
                     'organizer_collab can execute the six collab_* functions');
  perform test.check((select bool_and(p.prosecdef and p.proconfig::text like '%search_path=%')
                        from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'collab\_%'),
                     'collab_* functions are security definer with a pinned search_path');
  perform test.check(not has_function_privilege('organizer_app', 'collab_store_document(uuid, bytea, jsonb, text)', 'execute')
                     and not has_function_privilege('organizer_auth', 'collab_check_access(uuid, uuid)', 'execute')
                     and not has_function_privilege('organizer_app', 'collab_create_checkpoint(uuid, uuid, uuid[], int)', 'execute'),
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
  insert into areas (title, created_by) values ('Collab space', test.id('c')) returning id into sp;
  insert into space_members (space_id, user_id, role) values (sp, test.id('a'), 'editor');
  insert into documents (space_id, area_id, title) values (sp, sp, 'Co-edited') returning id into d;
  insert into documents (space_id, area_id, title) values (sp, sp, 'Trashed later') returning id into d2;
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
  perform test.fails(format('update documents set title = ''x'' where id = %L', d),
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
  perform test.check(collab_load_document(d) is null, 'collab_load_document: a never-stored document has ydoc NULL');

  delete from test.notices;
  at := collab_store_document(d, '\x0a0b'::bytea, '[{"type":"paragraph","content":"one"}]', 'one кенгуру');
  perform test.check(collab_load_document(d) = '\x0a0b'::bytea, 'collab_store_document stores the ydoc');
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
  perform test.check(exists (select 1 from documents
                              where id = d and search @@ websearch_to_tsquery('russian', 'кенгуру')),
                     'after collab_store_document the search column matches a word of the stored text');
  perform test.check((select count(*) from revisions where entity_id = d) = 1, 'a store creates no revision');
end $$;

-- A edits content (store), B renames through the metadata path, A leaves (checkpoint): a content revision exists
select test.as_user('c');
do $$
declare d uuid := test.id('collab_doc'); r documents;
begin
  update documents set title = 'Co-edited, renamed' where id = d;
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
  update documents set title = 'Renamed, forged authors' where id = test.id('collab_doc2');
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
  update documents set title = 'Renamed with forged checkpoint settings' where id = test.id('collab_doc2');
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
  perform test.check(collab_load_content_at(d, 3) = '[{"type":"paragraph","content":"one"}]'::jsonb,
                     'collab_load_content_at of a content version gives its content');
  perform test.fails(format('select collab_create_checkpoint(%L, %L, ''{}'')', d, test.id('b')),
                     'collab_create_checkpoint: created_by must be a member of the space', '22023');
  perform test.fails(format('select collab_create_checkpoint(%L, null, array[%L, %L]::uuid[])', d, test.id('a'), test.id('b')),
                     'collab_create_checkpoint: every contributor must be a member of the space', '22023');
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
  update documents set title = 'Renamed again' where id = d;
  perform set_config('app.user_id', '', false);
  set role organizer_collab;
  perform collab_store_document(d, '\x0e'::bytea, '[{"type":"paragraph","content":"three"}]', 'three');
  perform test.check(collab_create_checkpoint(d, null, array[test.id('a')]) = 7, 'checkpoint after the rename creates version 7');
  perform test.check(collab_load_content_at(d, 6) = '[{"type":"paragraph","content":"one"}]'::jsonb,
                     'collab_load_content_at of a metadata-only version gives the content valid at that version');
  reset role;
end $$;

-- trashed documents and spaces
do $$
declare d2 uuid := test.id('collab_doc2'); sp uuid := test.id('collab_space');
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
  update areas set deleted_at = now() where id = sp;
  set role organizer_collab;
  perform test.check(collab_check_access(test.id('c'), test.id('collab_doc')) is null,
                     'collab_check_access: NULL when the space is in the trash');
  reset role;
  update areas set deleted_at = null where id = sp;
end $$;
delete from test.notices;
create or replace function public.organizer_send_notify(p_channel text, p_payload text) returns void
language sql set search_path = pg_catalog, public, pg_temp as $$
  select pg_catalog.pg_notify(p_channel, p_payload)
$$;

-- account deletion: authorship columns of content in other people's spaces are cleared, the content stays
do $$
declare x uuid; t uuid;
begin
  insert into users (keycloak_sub, email, display_name) values ('sub-x', 'x@x.io', 'Xavier') returning id into x;
  perform set_config('t.x', x::text, false);
  insert into space_members (space_id, user_id, role) values (test.id('space_team'), x, 'editor');
end $$;

select test.as_user('x');
do $$
declare t uuid;
begin
  insert into tasks (space_id, area_id, title) values (test.id('space_team'), test.id('space_team'), 'by Xavier')
    returning id into t;
  update tasks set title = 'by Xavier 2' where id = t;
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
  delete from users where id = test.id('x');
  perform test.check((select created_by is null and updated_by is null and deleted_by is null
                        from tasks where id = test.id('task_x')),
                     'deleting a user clears created_by, updated_by and deleted_by of their content in other spaces');
  perform test.check((select version from tasks where id = test.id('task_x')) = v,
                     'clearing authorship on account deletion does not create a version');
end $$;

-- account deletion cascades
do $$
declare sp_b uuid := (select id from areas where is_personal and created_by = test.id('b'));
begin
  perform test.check(sp_b is not null, 'Bob has a personal space before deletion');
  delete from users where id = test.id('b');
  perform test.check(not exists (select 1 from space_members where user_id = test.id('b'))
                     and not exists (select 1 from areas where id = sp_b),
                     'deleting a user removes memberships and their personal space');
end $$;

-- account deletion by organizer_auth (the API's user-resolution role) runs delete_user_spaces as definer
grant usage on schema test to organizer_auth;
grant execute on all functions in schema test to organizer_auth;
select set_config('t.space_d', (select id from areas where is_personal and created_by = test.id('d'))::text, false);
set role organizer_auth;
do $$
begin
  delete from users where id = test.id('d');
end $$;
reset role;
select test.check(not exists (select 1 from areas where id = test.id('space_d')),
                  'organizer_auth deleting a user removes their personal space');

select 'ALL TESTS PASSED' as result;
