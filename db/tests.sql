-- Organizer: PostgreSQL 16 schema tests (Stage 1 clean-slate redesign).
-- Run via `pnpm db:test` (sh db/run.sh). Fails on any raised exception.

\set ON_ERROR_STOP 1

do $$
declare
  v_alice uuid;
  v_bob uuid;
  v_carol uuid;
  v_space uuid;
  v_other_space uuid;
  v_cal_default uuid;
  v_cal_extra uuid;
  v_st_open uuid;
  v_st_prog uuid;
  v_st_done uuid;
  v_st_skip uuid;
  v_st_open2 uuid;
  v_ent1 uuid;
  v_ent2 uuid;
  v_ent_ev uuid;
  v_inst1 uuid;
  v_inst2 uuid;
  v_parent uuid;
  v_child uuid;
  v_cur uuid;
  v_link uuid;
  v_ver int;
  v_cnt int;
  v_dur int;
  v_role space_role;
  v_yjs bytea;
  v_txt text;
  v_sp uuid;
  v_tok bytea := decode(repeat('ab', 32), 'hex');
  v_inv_id uuid;
  v_err text;
begin
  -- ---------------------------------------------------------------- 1. Users, personal spaces, auto-seeding
  set local role organizer_auth;
  insert into users (keycloak_sub, email, email_verified, idp_name)
  values ('sub-alice', 'alice@example.com', true, 'Alice')
  returning id into v_alice;

  insert into users (keycloak_sub, email, email_verified, idp_name)
  values ('sub-bob', 'bob@example.com', true, 'Bob')
  returning id into v_bob;

  insert into users (keycloak_sub, email, email_verified, idp_name)
  values ('sub-carol', 'carol@example.com', true, 'Carol')
  returning id into v_carol;
  reset role;

  -- Verify personal space, default calendar, and 4 default task statuses were auto-seeded
  select count(*) into v_cnt from spaces where created_by = v_alice and is_personal;
  if v_cnt <> 1 then raise exception 'expected 1 personal space for Alice, got %', v_cnt; end if;

  select id into v_other_space from spaces where created_by = v_alice and is_personal;
  select count(*) into v_cnt from calendars where space_id = v_other_space and is_default and deleted_at is null;
  if v_cnt <> 1 then raise exception 'expected 1 default calendar in personal space, got %', v_cnt; end if;

  select count(*) into v_cnt from task_statuses where space_id = v_other_space;
  if v_cnt <> 4 then raise exception 'expected 4 seeded task_statuses, got %', v_cnt; end if;

  -- ---------------------------------------------------------------- 2. Shared space & invites
  set local role organizer_app;
  perform set_config('app.user_id', v_alice::text, true);

  v_space := gen_random_uuid();
  insert into spaces (id, title, is_personal, created_by)
  values (v_space, 'Team Space', false, v_alice);

  -- Invite Bob as editor
  select id into v_inv_id from create_invite(v_space, 'editor', 'bob@example.com', v_tok);
  if v_inv_id is null then raise exception 'create_invite failed'; end if;

  perform set_config('app.user_id', v_bob::text, true);
  if accept_invite(v_tok) <> v_space then raise exception 'accept_invite returned wrong space'; end if;

  -- Carol is not a member: cannot see v_space
  perform set_config('app.user_id', v_carol::text, true);
  select count(*) into v_cnt from spaces where id = v_space;
  if v_cnt <> 0 then raise exception 'RLS failed: Carol saw Team Space'; end if;

  -- ---------------------------------------------------------------- 3. Calendars & calendar_user_settings
  perform set_config('app.user_id', v_alice::text, true);
  select id into v_cal_default from calendars where space_id = v_space and is_default;
  if v_cal_default is null then raise exception 'default calendar not seeded for shared space'; end if;

  -- Cannot create a second live default calendar in the same space
  begin
    insert into calendars (space_id, name, is_default) values (v_space, 'Second Default', true);
    raise exception 'expected unique violation for second default calendar';
  exception when unique_violation then
    null;
  end;

  insert into calendars (space_id, name, color, timezone, is_default, position)
  values (v_space, 'Work', '#ef4444', 'America/New_York', false, 'a1')
  returning id into v_cal_extra;

  -- No DELETE on calendars for organizer_app
  begin
    delete from calendars where id = v_cal_extra;
    raise exception 'expected insufficient_privilege on calendars DELETE';
  exception when insufficient_privilege then
    null;
  end;

  -- Per-user calendar settings
  insert into calendar_user_settings (calendar_id, user_id, is_visible, color_override)
  values (v_cal_default, v_alice, false, '#10b981');

  -- Bob cannot see Alice's calendar_user_settings, and cannot insert for Alice
  perform set_config('app.user_id', v_bob::text, true);
  select count(*) into v_cnt from calendar_user_settings where calendar_id = v_cal_default;
  if v_cnt <> 0 then raise exception 'RLS failed: Bob saw Alice calendar_user_settings'; end if;

  begin
    insert into calendar_user_settings (calendar_id, user_id, is_visible)
    values (v_cal_default, v_alice, true);
    raise exception 'RLS failed: Bob inserted calendar_user_settings for Alice';
  exception when insufficient_privilege then
    null;
  end;

  -- ---------------------------------------------------------------- 4. Registry: column grants, hierarchy (cycles & depth > 20)
  perform set_config('app.user_id', v_alice::text, true);

  -- Column-level grant check: cannot set version or content_yjs as organizer_app
  begin
    insert into registry (space_id, title, version) values (v_space, 'Bad', 99);
    raise exception 'expected insufficient_privilege on registry.version INSERT';
  exception when insufficient_privilege then
    null;
  end;

  begin
    insert into registry (space_id, title, content_yjs) values (v_space, 'Bad', '\x01'::bytea);
    raise exception 'expected insufficient_privilege on registry.content_yjs INSERT';
  exception when insufficient_privilege then
    null;
  end;

  insert into registry (space_id, para_role, title, is_task, default_assignee_ids)
  values (v_space, 'project', 'Root Project', true, array[v_alice, v_bob, v_carol])
  returning id into v_ent1;

  insert into registry (space_id, parent_id, para_role, title)
  values (v_space, v_ent1, 'resource', 'Child Note')
  returning id into v_ent2;

  -- Cycle protection: cannot set v_ent1.parent_id = v_ent2
  begin
    update registry set parent_id = v_ent2 where id = v_ent1;
    raise exception 'expected cycle violation';
  exception when check_violation then
    get stacked diagnostics v_err = constraint_name;
    if v_err <> 'cycle' then raise exception 'expected cycle constraint, got %', v_err; end if;
  end;

  -- Depth protection: build chain of 20 levels (valid), 21st must fail
  insert into registry (space_id, title) values (v_space, 'Level 1') returning id into v_cur;
  for i in 2..20 loop
    insert into registry (space_id, parent_id, title) values (v_space, v_cur, 'Level ' || i)
    returning id into v_cur;
  end loop;

  begin
    insert into registry (space_id, parent_id, title) values (v_space, v_cur, 'Level 21');
    raise exception 'expected hierarchy_too_deep violation at level 21';
  exception when check_violation then
    get stacked diagnostics v_err = constraint_name;
    if v_err <> 'hierarchy_too_deep' then raise exception 'expected hierarchy_too_deep, got %', v_err; end if;
  end;

  -- No DELETE on registry for organizer_app
  begin
    delete from registry where id = v_ent2;
    raise exception 'expected insufficient_privilege on registry DELETE';
  exception when insufficient_privilege then
    null;
  end;

  -- ---------------------------------------------------------------- 5. Task statuses, instances, assignees, execution logs
  select id into v_st_open from task_statuses where space_id = v_space and category = 'open' and is_default;
  select id into v_st_prog from task_statuses where space_id = v_space and category = 'in_progress';
  select id into v_st_done from task_statuses where space_id = v_space and category = 'done';
  select id into v_st_skip from task_statuses where space_id = v_space and category = 'skipped';

  -- Cannot delete the last status in a category
  begin
    delete from task_statuses where id = v_st_skip;
    raise exception 'expected last_status_in_category violation';
  exception when check_violation then
    get stacked diagnostics v_err = constraint_name;
    if v_err <> 'last_status_in_category' then raise exception 'expected last_status_in_category, got %', v_err; end if;
  end;

  -- Can add a second open status and delete it
  insert into task_statuses (space_id, name, category, position, is_default)
  values (v_space, 'Backlog', 'open', 'a4', false)
  returning id into v_st_open2;
  delete from task_statuses where id = v_st_open2;

  -- Create task instance
  insert into task_instances (space_id, entity_id, status_id, occurrence_index, due_date)
  values (v_space, v_ent1, v_st_open, 0, current_date)
  returning id into v_inst1;

  -- Execution log auto-populated on insert
  select count(*) into v_cnt from task_execution_logs where instance_id = v_inst1 and from_status_id is null and to_status_id = v_st_open;
  if v_cnt <> 1 then raise exception 'expected 1 initial task_execution_logs row, got %', v_cnt; end if;

  -- organizer_app cannot insert into task_execution_logs
  begin
    insert into task_execution_logs (space_id, entity_id, instance_id, to_status_id)
    values (v_space, v_ent1, v_inst1, v_st_done);
    raise exception 'expected insufficient_privilege on task_execution_logs INSERT';
  exception when insufficient_privilege then
    null;
  end;

  -- Assignees: member succeeds, non-member (Carol) fails with not_a_member
  insert into task_instance_assignees (space_id, instance_id, user_id)
  values (v_space, v_inst1, v_bob);

  begin
    insert into task_instance_assignees (space_id, instance_id, user_id)
    values (v_space, v_inst1, v_carol);
    raise exception 'expected not_a_member violation for Carol';
  exception when invalid_parameter_value then
    get stacked diagnostics v_err = constraint_name;
    if v_err <> 'not_a_member' then raise exception 'expected not_a_member, got %', v_err; end if;
  end;

  -- Status transition sets/clears completed_at & completed_by
  update task_instances set status_id = v_st_prog where id = v_inst1;
  if exists (select 1 from task_instances where id = v_inst1 and (completed_at is not null or completed_by is not null)) then
    raise exception 'in_progress should not set completed_at/completed_by';
  end if;

  -- complete_task_instance with spawn_next = true
  v_inst2 := complete_task_instance(v_inst1, v_st_done, current_date + 7, true);
  if v_inst2 is null then raise exception 'expected spawned next instance id'; end if;

  if not exists (select 1 from task_instances where id = v_inst1 and status_id = v_st_done and completed_at is not null and completed_by = v_alice) then
    raise exception 'v_inst1 not marked completed properly';
  end if;

  -- Spawned instance should have Alice and Bob (members) but NOT Carol (non-member)
  select count(*) into v_cnt from task_instance_assignees where instance_id = v_inst2;
  if v_cnt <> 2 then raise exception 'expected 2 assignees copied to v_inst2, got %', v_cnt; end if;
  if exists (select 1 from task_instance_assignees where instance_id = v_inst2 and user_id = v_carol) then
    raise exception 'non-member Carol should not be copied to v_inst2';
  end if;

  -- Undo completion of v_inst1: reverts to v_st_prog and clears completed_at/completed_by
  perform undo_task_instance_completion(v_inst1);
  if not exists (select 1 from task_instances where id = v_inst1 and status_id = v_st_prog and completed_at is null and completed_by is null) then
    raise exception 'undo_task_instance_completion did not revert v_inst1 to v_st_prog';
  end if;

  -- Former member remains on already-assigned instance after leaving
  perform set_config('app.user_id', v_bob::text, true);
  delete from space_members where space_id = v_space and user_id = v_bob;
  perform set_config('app.user_id', v_alice::text, true);
  select count(*) into v_cnt from task_instance_assignees where instance_id = v_inst1 and user_id = v_bob;
  if v_cnt <> 1 then raise exception 'former member Bob should remain assigned to v_inst1'; end if;

  -- ---------------------------------------------------------------- 6. Task time logs & 1-to-1 event_entity_id
  insert into registry (space_id, title, calendar_id, all_day, start_local, end_local, timezone, start_at, end_at)
  values (v_space, 'Focus Block', v_cal_default, false,
          '2027-01-10 09:00:00', '2027-01-10 10:30:00', 'UTC',
          '2027-01-10 09:00:00+00', '2027-01-10 10:30:00+00')
  returning id into v_ent_ev;

  insert into task_time_logs (space_id, entity_id, instance_id, event_entity_id, user_id, started_at, ended_at, note)
  values (v_space, v_ent1, v_inst1, v_ent_ev, v_alice,
          '2027-01-10 09:00:00+00', '2027-01-10 10:30:00+00', 'Deep work')
  returning duration_seconds into v_dur;
  if v_dur <> 5400 then raise exception 'expected duration_seconds 5400, got %', v_dur; end if;

  -- 1-to-1 event_entity_id uniqueness
  begin
    insert into task_time_logs (space_id, entity_id, event_entity_id, user_id, started_at, ended_at)
    values (v_space, v_ent1, v_ent_ev, v_alice, '2027-01-10 11:00:00+00', '2027-01-10 11:30:00+00');
    raise exception 'expected unique_violation on duplicate event_entity_id';
  exception when unique_violation then
    null;
  end;

  -- ended_at > started_at check
  begin
    insert into task_time_logs (space_id, entity_id, user_id, started_at, ended_at)
    values (v_space, v_ent1, v_alice, '2027-01-10 12:00:00+00', '2027-01-10 12:00:00+00');
    raise exception 'expected check_violation when ended_at <= started_at';
  exception when check_violation then
    null;
  end;

  -- ---------------------------------------------------------------- 7. Entity links & link_log
  insert into entity_links (space_id, source_id, target_id, position)
  values (v_space, v_ent1, v_ent2, 'a0')
  returning id into v_link;

  select count(*) into v_cnt from link_log where link_id = v_link and op = 'linked';
  if v_cnt <> 1 then raise exception 'expected 1 linked row in link_log'; end if;

  -- Self-link rejected
  begin
    insert into entity_links (space_id, source_id, target_id) values (v_space, v_ent1, v_ent1);
    raise exception 'expected check_violation on self-link';
  exception when check_violation then
    null;
  end;

  delete from entity_links where id = v_link;
  select count(*) into v_cnt from link_log where link_id = v_link and op = 'unlinked';
  if v_cnt <> 1 then raise exception 'expected 1 unlinked row in link_log'; end if;

  -- ---------------------------------------------------------------- 8. Archive & Trash
  update registry set archived_at = now() where id = v_ent1;

  -- Archived row cannot be edited
  begin
    update registry set title = 'Edited While Archived' where id = v_ent1;
    raise exception 'expected archived error on archived row edit';
  exception when object_not_in_prerequisite_state then
    null;
  end;

  -- Descendant of archived row cannot be edited
  begin
    update registry set title = 'Child Edited While Parent Archived' where id = v_ent2;
    raise exception 'expected archived error on descendant of archived row';
  exception when object_not_in_prerequisite_state then
    null;
  end;

  -- Unarchive works
  update registry set archived_at = null where id = v_ent1;
  update registry set title = 'Root Project Updated' where id = v_ent1;

  -- Trash & delete_forever
  update registry set deleted_at = now() where id = v_ent_ev;
  select count(*) into v_cnt from list_trash(v_space);
  if v_cnt < 1 then raise exception 'expected v_ent_ev in list_trash'; end if;
  perform delete_forever('registry', v_ent_ev);
  if exists (select 1 from registry where id = v_ent_ev) then
    raise exception 'delete_forever did not remove v_ent_ev';
  end if;

  -- ---------------------------------------------------------------- 9. Collab functions on registry
  reset role;
  set local role organizer_collab;

  if collab_resolve_user('sub-alice') <> v_alice then
    raise exception 'collab_resolve_user failed';
  end if;

  v_role := collab_check_access(v_alice, v_ent1);
  if v_role <> 'owner' then raise exception 'expected owner from collab_check_access, got %', v_role; end if;

  if not collab_seed_document(v_ent1, '\x0102'::bytea) then
    raise exception 'expected collab_seed_document to return true';
  end if;

  perform collab_store_document(v_ent1, '\x010203'::bytea, 'Hello world from collab');
  select content_yjs, space_id, content_text into v_yjs, v_sp, v_txt from collab_load_document(v_ent1);
  if v_yjs <> '\x010203'::bytea or v_txt <> 'Hello world from collab' then
    raise exception 'collab_load_document returned unexpected content';
  end if;

  v_ver := collab_lock_document_version(v_ent1);
  if collab_create_checkpoint(v_ent1, v_alice, array[v_alice]) <> v_ver + 1 then
    raise exception 'collab_create_checkpoint did not bump version';
  end if;

  if collab_load_content_at(v_ent1, v_ver + 1) <> to_jsonb('Hello world from collab'::text) then
    raise exception 'collab_load_content_at returned unexpected content';
  end if;

  reset role;
  -- Verify has_doc generated column is true
  if not (select has_doc from registry where id = v_ent1) then
    raise exception 'expected has_doc = true on v_ent1';
  end if;

  -- ---------------------------------------------------------------- 10. Account deletion
  set local role organizer_app;
  perform set_config('app.user_id', v_alice::text, true);

  -- Alice is sole owner of live shared space v_space -> delete_account must fail with sole_owner
  begin
    perform delete_account();
    raise exception 'expected sole_owner error on delete_account';
  exception when object_not_in_prerequisite_state then
    get stacked diagnostics v_err = constraint_name;
    if v_err <> 'sole_owner' then raise exception 'expected sole_owner, got %', v_err; end if;
  end;

  -- Carol has only her personal space -> delete_account succeeds
  perform set_config('app.user_id', v_carol::text, true);
  perform delete_account();

  reset role;
  set local role organizer_auth;
  if not account_deleted('sub-carol') then
    raise exception 'expected account_deleted(sub-carol) to be true';
  end if;
  reset role;

  raise notice 'ALL STAGE 1 DATABASE TESTS PASSED';
end $$;
