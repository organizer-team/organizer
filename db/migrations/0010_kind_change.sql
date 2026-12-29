-- 0010 (2026-12-28): the type change (capture-classify.md 2.2, 5.2, 7, 9, 12; ADR-030, ADR-033, ADR-035,
-- ADR-036; PR 8 and PR 9). change_item_kind (security definer) marks the id in kind_marks and updates
-- entities.kind; t2_entity_kind puts the old kind's row to sleep and wakes or inserts the new kind's row
-- with the given values, in the Inbox. While the id is marked, bump_version always bumps (the version
-- line continues, ADR-035), write_revision writes one revision of the new kind with `kind` (and `home`)
-- in changed_fields, and the per-kind notification is suppressed: the only message is
-- `entity.kind_changed`. A dormant row never notifies (insert, delete). link_check reads the item's kind
-- with a share lock (entity_kind_share). Collab: a dormant document accepts a final store of edits made
-- before the type change (kind_changed_at), keeps checkpoint contributors, and collab_load_document also
-- returns the content of a document never stored by collab (ydoc null), so collab seeds the Yjs state.
-- Only new and replaced objects: rolling back the application leaves the schema usable (no data change).

-- ---------------------------------------------------------------- kind marks
-- Kind marks (0010, capture-classify.md 2.2): an id whose kind change_item_kind is changing in this
-- transaction, with the kind and home it leaves and the values of the new kind's row (DB column names).
-- No role but the owner has any privilege on it; change_item_kind removes its row before it returns.
create table kind_marks (
  txid      bigint not null,
  entity_id uuid not null,
  from_kind entity_kind not null,
  from_home item_home not null,
  vals      jsonb not null default '{}',
  primary key (txid, entity_id)
);

-- True if p_entity's kind is being changed in this transaction (the invoker triggers bump_version and
-- notify_change read the owner-only table through it).
create function kind_marked(p_entity uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  select exists (select 1 from kind_marks where txid = txid_current() and entity_id = p_entity)
$$;
revoke execute on function kind_marked(uuid) from public;
grant execute on function kind_marked(uuid) to organizer_app, organizer_auth;

-- The columns change_item_kind writes on the new kind's row (the kind fields; never the place, the
-- state, the version or the authors). Documents: title and the text (content, plain_text; ydoc stays
-- null, collab seeds it from content on the first load).
create function kind_change_columns(p_type entity_type) returns text[]
language sql immutable set search_path = pg_catalog, public, pg_temp as $$
  select case p_type
    when 'inbox' then array['title', 'text']
    when 'document' then array['title', 'content', 'plain_text']
    when 'task' then array['title', 'description', 'status', 'completed_at', 'priority', 'assignee_id',
                           'due_date', 'repeat_rule', 'repeat_start', 'repeat_mode']
    when 'event' then array['title', 'description', 'all_day', 'start_local', 'end_local', 'start_date',
                            'end_date', 'timezone', 'rrule', 'exceptions', 'start_at', 'end_at',
                            'recurrence_end_at', 'location']
    else '{}'::text[]
  end
$$;
revoke execute on function kind_change_columns(entity_type) from public;
grant execute on function kind_change_columns(entity_type) to organizer_app, organizer_auth;

-- The registry kind of p_id, locked FOR SHARE (link_check: a concurrent change_item_kind, which locks the
-- row FOR UPDATE, is waited for and then seen). NULL when the id is not registered or not in a space the
-- caller (app.user_id) is a member of. Security definer: organizer_app has only SELECT on entities.
create function entity_kind_share(p_id uuid) returns entity_kind
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_kind entity_kind;
  v_space uuid;
begin
  -- membership first (no lock on a row of another space), then the share lock and the kind. A role
  -- session (organizer_app) needs app.user_id; only the owner or a superuser session (no SET ROLE:
  -- maintenance, purge, tests) reads the kind without it.
  select e.space_id into v_space from entities e where e.id = p_id;
  if v_space is null then
    return null;
  end if;
  if app_user_id() is null then
    if current_setting('role') <> 'none' then
      return null;
    end if;
  elsif not has_role(v_space, 'viewer') then
    return null;
  end if;
  select e.kind into v_kind from entities e where e.id = p_id for share;
  return v_kind;
end $$;
revoke execute on function entity_kind_share(uuid) from public;
grant execute on function entity_kind_share(uuid) to organizer_app;

-- ---------------------------------------------------------------- replaced functions
-- (the same text as db/schema.sql)

-- dormant (0010) is no field: a row going to sleep or waking never counts as a change of its own
create or replace function meta_changed_fields(p_old jsonb, p_new jsonb) returns text[]
language sql immutable as $$
  with
    o as (select p_old - array['version','updated_at','updated_by','ydoc','content',
                               'plain_text','has_unversioned_changes','content_updated_at',
                               'deleted_by','archived_by','created_by','space_id','home_changed_at',
                               'unversioned_contributor_ids','start_at','end_at',
                               'recurrence_end_at','completed_by','activity_at','dormant'] as j),
    n as (select p_new - array['version','updated_at','updated_by','ydoc','content',
                               'plain_text','has_unversioned_changes','content_updated_at',
                               'deleted_by','archived_by','created_by','space_id','home_changed_at',
                               'unversioned_contributor_ids','start_at','end_at',
                               'recurrence_end_at','completed_by','activity_at','dormant'] as j)
  select coalesce(array_agg(key order by key), '{}')
  from n, jsonb_each(n.j)
  where value is distinct from (select j from o) -> key
$$;

create or replace function entity_register() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  if exists (select 1 from public.entities e where e.id = new.id) then
    -- the new kind's row of a type change (0010): the registry row already has this kind
    if public.kind_marked(new.id)
       and exists (select 1 from public.entities e where e.id = new.id and e.kind = tg_argv[0]::public.entity_kind) then
      return new;
    end if;
    raise exception 'this id is already an entity' using errcode = '42501', constraint = 'entity_exists';
  end if;
  insert into public.entities (id, space_id, kind) values (new.id, new.space_id, tg_argv[0]::public.entity_kind);
  return new;
end $$;

create or replace function entity_kind_change() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_mark public.kind_marks;
  v_old_tbl text;
  v_new_tbl text;
  v_type public.entity_type := new.kind::text::public.entity_type;
  v_cols text[];
  v_set text;
  v_version int;
  v_exists boolean;
begin
  if new.kind is not distinct from old.kind then
    return null;
  end if;
  select * into v_mark from public.kind_marks m where m.txid = txid_current() and m.entity_id = new.id;
  if v_mark.entity_id is null then
    raise exception 'a kind changes only through change_item_kind' using errcode = '55000',
      constraint = 'entity_kind_change';
  end if;
  v_old_tbl := public.entity_table(old.kind::text::public.entity_type);
  v_new_tbl := public.entity_table(v_type);
  -- the old kind's row goes to sleep in the Inbox (no version, revision or notification: WHEN (not new.dormant))
  execute format('update public.%I set dormant = true, home = ''inbox'', folder_id = null
                   where id = $1 and not dormant', v_old_tbl) using new.id;
  -- the given values of the new kind's columns
  select coalesce(array_agg(c order by c), '{}') into v_cols
    from unnest(public.kind_change_columns(v_type)) c
   where v_mark.vals ? c;
  execute format('select exists (select 1 from public.%I where id = $1)', v_new_tbl) into v_exists using new.id;
  if v_exists then
    -- woken: its dormant values, overridden by the given ones (a document's text is never rewritten
    -- on a wake: collab owns it; only an insert sets content and plain_text)
    select coalesce(string_agg(format(', %I = r.%I', c, c), ''), '') into v_set from unnest(v_cols) c
     where not (v_type = 'document' and c in ('content', 'plain_text'));
    execute format('update public.%I t set dormant = false, home = ''inbox'', folder_id = null %s
                      from jsonb_populate_record(null::public.%I, $2) r
                     where t.id = $1 and t.dormant', v_new_tbl, v_set, v_new_tbl)
      using new.id, v_mark.vals;
  else
    -- first time: inserted with the given values (created_by: the item's creator, from the old row)
    execute format('insert into public.%I (id, space_id, created_by%s)
                    select $1, $2, (select o.created_by from public.%I o where o.id = $1)%s
                      from jsonb_populate_record(null::public.%I, $3) r',
                   v_new_tbl,
                   (select coalesce(string_agg(format(', %I', c), ''), '') from unnest(v_cols) c),
                   v_old_tbl,
                   (select coalesce(string_agg(format(', r.%I', c), ''), '') from unnest(v_cols) c),
                   v_new_tbl)
      using new.id, new.space_id, v_mark.vals;
  end if;
  select e.version into v_version from public.entities e where e.id = new.id;
  perform public.organizer_send_notify('organizer_changes', json_build_object(
    'type',    'entity.kind_changed',
    'id',      new.id,
    'spaceId', new.space_id,
    'kind',    new.kind,
    'version', v_version)::text);
  return null;
end $$;

create or replace function bump_version() returns trigger
language plpgsql as $$
declare
  v_old jsonb;
  v_new jsonb;
  v_bump boolean;
begin
  if tg_op = 'INSERT' then
    -- the new kind's row of a type change (0010, kind_marks): the version line continues (ADR-035)
    -- and the creator is the item's (supplied by change_item_kind)
    if tg_table_name in ('documents', 'tasks', 'events', 'inbox_entries') and kind_marked(new.id) then
      new.version := entity_bump_version(new.id);
      new.created_at := now();
      new.updated_at := now();
      new.updated_by := coalesce(app_user_id(), new.created_by);
      return new;
    end if;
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
  -- the woken row of a type change (0010) always makes a version, also with no field changed
  if not v_bump and tg_table_name in ('documents', 'tasks', 'events', 'inbox_entries') then
    v_bump := kind_marked(new.id);
  end if;

  if v_bump then
    -- ADR-035 (0006): the registry row is the counter; it is locked and bumped, the kind row keeps a
    -- copy (the same number). Spaces are not in the registry.
    if tg_table_name = 'spaces' then
      new.version := old.version + 1;
    else
      new.version := entity_bump_version(new.id);
    end if;
    new.updated_at := now();
    -- a system change (0008, system_marks) is nobody's edit: the last editor stays
    if tg_table_name <> 'spaces' and system_marked(new.id) then
      new.updated_by := old.updated_by;
    else
      new.updated_by := coalesce(app_user_id(), old.updated_by);
    end if;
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
  v_mark kind_marks;
  -- A genuine checkpoint: this function is security definer, so is_checkpoint() alone would be true
  -- for any caller that sets app.checkpoint. Only document_content_guard (invoker's rights, where
  -- is_checkpoint() cannot be forged) clears the flag in a checkpoint, so that transition proves it.
  v_cp boolean := false;
begin
  -- a dormant row makes no revision (0006, capture-classify.md 2.2; the update triggers also carry
  -- WHEN (not new.dormant))
  if coalesce((v_new ->> 'dormant')::boolean, false) then return null; end if;
  -- a type change (0010): the new kind's row, inserted or woken, while change_item_kind marks the id
  if v_type in ('document', 'task', 'event', 'inbox') then
    select * into v_mark from kind_marks m where m.txid = txid_current() and m.entity_id = new.id;
  end if;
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
  if v_mark.entity_id is not null then
    if tg_op = 'INSERT' then
      -- the fields the type change wrote (carry-over and the request's fields)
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

  -- a restore only for a row marked by restore_revision, change_item_kind or collab_create_checkpoint
  -- (restore_marks)
  if tg_op = 'UPDATE' or v_mark.entity_id is not null then
    select m.version into v_restored from restore_marks m
     where m.txid = txid_current() and m.entity_type = v_type and m.entity_id = new.id;
  end if;

  -- the undo of a routine completion: only for a task row marked by undo_task_completion (undo_marks)
  if tg_op = 'UPDATE' and v_type = 'task' then
    select m.undid_version into v_undid from undo_marks m
     where m.txid = txid_current() and m.task_id = new.id;
  end if;

  v_op := case
    when v_restored is not null then 'restore'
    when v_mark.entity_id is not null then 'update'
    when tg_op = 'INSERT' then 'create'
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

  -- a system change (0008): only for a row marked by mark_system_change (system_marks, the table
  -- owner only) in this transaction; authored by nobody, source system
  if tg_op = 'UPDATE' and system_marked(new.id) then
    v_source := 'system';
    v_authors := '{}';
    v_contributors := '{}';
    v_created_by := null;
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

-- a row waking or going to sleep (0010) arrives in the Inbox now (Inbox order, newest first)
create or replace function item_set_home_changed_at() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' or new.home is distinct from old.home
     or (to_jsonb(new) ->> 'dormant') is distinct from (to_jsonb(old) ->> 'dormant') then
    new.home_changed_at := now();
  else
    new.home_changed_at := old.home_changed_at;
  end if;
  return new;
end $$;

create or replace function notify_change() returns trigger
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_row jsonb;
  v_kind text := tg_argv[0];
  v_op text;
begin
  if tg_op = 'DELETE' then
    v_row := to_jsonb(old);
    v_op := 'deleted';
  else
    v_row := to_jsonb(new);
  end if;
  -- a dormant row never notifies (0010: also its insert and its delete, e.g. by delete forever); the new
  -- kind's row of a type change neither (only entity.kind_changed, from t2_entity_kind)
  if coalesce((v_row ->> 'dormant')::boolean, false) then
    return null;
  end if;
  if tg_op <> 'DELETE' and v_kind in ('document', 'task', 'event', 'inbox')
     and public.kind_marked(new.id) then
    return null;
  end if;
  if tg_op <> 'DELETE' then
    if tg_op = 'INSERT' then
      v_op := 'created';
    elsif cardinality(public.meta_changed_fields(to_jsonb(old), v_row)) = 0
          and (v_row -> 'version') is not distinct from (to_jsonb(old) -> 'version') then
      return null;
    elsif old.deleted_at is null and new.deleted_at is not null then
      v_op := 'deleted';
    elsif old.deleted_at is not null and new.deleted_at is null then
      v_op := 'restored';
    elsif (to_jsonb(old) ->> 'archived_at') is null and (v_row ->> 'archived_at') is not null then
      v_op := 'archived';
    elsif (to_jsonb(old) ->> 'archived_at') is not null and (v_row ->> 'archived_at') is null then
      v_op := 'unarchived';
    else
      v_op := 'updated';
    end if;
  end if;
  perform public.organizer_send_notify('organizer_changes', json_build_object(
    'type',    v_kind || '.' || v_op,
    'id',      v_row -> 'id',
    'spaceId', v_row -> 'space_id',
    'version', v_row -> 'version')::text);
  return null;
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
    if num_nonnulls(v_row ->> 'project_id', v_row ->> 'area_id', v_row ->> 'folder_id') <> 1 then
      return new;   -- the CHECK item_links_one_owner rejects it
    end if;
    v_owner_type := case when v_row ->> 'project_id' is not null then 'project'
                         when v_row ->> 'area_id' is not null then 'area' else 'folder' end;
    v_owner := coalesce(v_row ->> 'project_id', v_row ->> 'area_id', v_row ->> 'folder_id')::uuid;
    v_target := (v_row ->> 'item_id')::uuid;
    if v_target is null then
      return new;   -- NOT NULL rejects it
    end if;
    -- the item's live kind (0007; the registry), read with a share lock (0010, entity_kind_share): a
    -- concurrent type change is waited for and then seen; not an item kind: no such link end
    v_target_type := entity_kind_share(v_target)::text::entity_type;
    if v_target_type is null or v_target_type not in ('document', 'task', 'event', 'inbox') then
      raise exception 'link end not found' using errcode = 'P0002', constraint = 'not_found';
    end if;
  end if;
  if v_owner is null or v_target is null then
    return new;   -- NOT NULL rejects it
  end if;
  -- only the live row of an item (0006): the owner is a project, area or folder (no dormant rows)
  v_live := case when v_target_type in ('document', 'task', 'event', 'inbox') then ' and not dormant' else '' end;
  execute format('select 1 from %I where id = $1 for key share', entity_table(v_owner_type)) using v_owner;
  execute format('select 1 from %I where id = $1' || v_live || ' for key share', entity_table(v_target_type)) using v_target;
  for v_end in select * from (values (1, v_owner_type, v_owner), (2, v_target_type, v_target)) e (n, t, id)
                order by n loop
    v_state := entity_state(v_end.t, v_end.id);
    if v_state is null or v_state = 'trashed' then
      raise exception 'link end not found' using errcode = 'P0002', constraint = 'not_found';
    end if;
    if v_state = 'archived' then
      raise exception 'a link end is archived' using errcode = '55000', constraint = 'archived';
    end if;
    execute format('select space_id from %I where id = $1%s', entity_table(v_end.t),
                   case when v_end.n = 2 then v_live else '' end) into v_space using v_end.id;
    if v_space <> new.space_id then
      raise exception 'link ends must be in the link''s space' using errcode = '23514', constraint = 'cross_space';
    end if;
  end loop;
  if v_owner_type = 'folder' then
    execute format('select home, folder_id from %I where id = $1%s', entity_table(v_target_type), v_live)
      into v_home, v_folder using v_target;
    if v_target_type <> 'document' or v_home is distinct from 'resources'
       or v_folder is not distinct from v_owner then
      raise exception 'a folder links only documents in Resources outside that folder'
        using errcode = '23514', constraint = 'link_folder_target';
    end if;
  end if;
  if tg_table_name = 'project_areas' then
    v_dup := exists (select 1 from project_areas where project_id = v_owner and area_id = v_target);
  else
    v_dup := exists (select 1 from item_links
                      where coalesce(project_id, area_id, folder_id) = v_owner
                        and item_id = v_target);
  end if;
  if v_dup then
    raise exception 'already linked' using errcode = '23505', constraint = 'already_linked';
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------- change_item_kind
-- The type change of an item (capture-classify.md 2.2, 5.2, 5.4, 7; ADR-030, ADR-033, ADR-035). The API
-- locks the live row, checks baseVersion, computes the values of the new kind's row (carry-over the
-- first time, the request's fields; DB column names, only kind_change_columns are used) and calls this
-- in the same transaction. Checks, in this order: p_kind an item kind (22023 invalid_kind); the id
-- registered and the caller a member (P0002 not_found); an item kind (22023 not_an_item); not trashed
-- (P0002 not_found); editor or owner (42501); not archived, itself or by its folder chain (55000
-- archived); p_base_version not above (22023 base_version_ahead) nor below (22023 base_version_stale)
-- entities.version. The same kind: nothing changes. Then: kind_marks (and, for p_restore_version, a
-- restore_marks row; the values are then the snapshot's of that version of p_kind, P0002
-- revision_not_found otherwise), entities.kind = p_kind and kind_changed_at = now() (t2_entity_kind:
-- the old row sleeps, the new one is woken or inserted in the Inbox; one revision, version + 1, one
-- entity.kind_changed), and the marks are removed. Links are untouched. Returns the new version.
create function change_item_kind(p_id uuid, p_kind entity_type, p_base_version int, p_values jsonb,
                                 p_restore_version int default null)
returns int
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_e entities;
  v_from entity_type;
  v_state text;
  v_home item_home;
  v_vals jsonb := coalesce(p_values, '{}'::jsonb);
begin
  -- markers a caller may have forged are never honoured here
  perform set_config('app.system_move', '', true);
  perform set_config('app.completing', '', true);
  perform set_config('app.checkpoint', '', true);
  if p_kind is null or p_kind not in ('inbox', 'document', 'task', 'event') then
    raise exception 'not an item kind' using errcode = '22023', constraint = 'invalid_kind';
  end if;
  if jsonb_typeof(v_vals) <> 'object' then
    raise exception 'values must be an object' using errcode = '22023', constraint = 'invalid_kind';
  end if;
  select * into v_e from entities where id = p_id for update;
  if v_e.id is null or not has_role(v_e.space_id, 'viewer') then
    raise exception 'not found' using errcode = 'P0002', constraint = 'not_found';
  end if;
  if v_e.kind not in ('inbox', 'document', 'task', 'event') then
    raise exception 'not an item' using errcode = '22023', constraint = 'not_an_item';
  end if;
  v_from := v_e.kind::text::entity_type;
  v_state := item_state(v_from, p_id);
  if v_state is null or v_state not in ('live', 'archived') then
    raise exception 'not found' using errcode = 'P0002', constraint = 'not_found';
  end if;
  if not has_role(v_e.space_id, 'editor') then
    raise exception 'only an editor or owner changes the type' using errcode = '42501';
  end if;
  if v_state = 'archived' then
    raise exception 'archived objects are read only' using errcode = '55000', constraint = 'archived';
  end if;
  if p_base_version is null or p_base_version > v_e.version then
    raise exception 'baseVersion is ahead' using errcode = '22023', constraint = 'base_version_ahead';
  end if;
  if p_base_version < v_e.version then
    raise exception 'changed since baseVersion' using errcode = '22023', constraint = 'base_version_stale';
  end if;
  if v_from = p_kind then
    return v_e.version;
  end if;
  execute format('select home from %I where id = $1 and not dormant', entity_table(v_from))
    into v_home using p_id;
  if p_restore_version is not null then
    select r.snapshot into v_vals from revisions r
     where r.entity_id = p_id and r.entity_type = p_kind and r.version = p_restore_version;
    if v_vals is null then
      raise exception 'revision not found' using errcode = 'P0002', constraint = 'revision_not_found';
    end if;
    insert into restore_marks (txid, entity_type, entity_id, version)
    values (txid_current(), p_kind, p_id, p_restore_version)
    on conflict (txid, entity_type, entity_id) do update set version = excluded.version;
  end if;
  insert into kind_marks (txid, entity_id, from_kind, from_home, vals)
  values (txid_current(), p_id, v_e.kind, v_home, v_vals);
  update entities set kind = p_kind::text::entity_kind, kind_changed_at = now() where id = p_id;
  delete from kind_marks where txid = txid_current() and entity_id = p_id;
  delete from restore_marks where txid = txid_current() and entity_id = p_id;
  return (select e.version from entities e where e.id = p_id);
end $$;
revoke execute on function change_item_kind(uuid, entity_type, int, jsonb, int) from public;
grant execute on function change_item_kind(uuid, entity_type, int, jsonb, int) to organizer_app;

-- The values of the dormant row of p_kind of item p_id (DB column names, kind_change_columns only), or
-- NULL when there is none: the API merges a type change's fields over them (an event's derived instants
-- are computed from the merged values). Same checks as change_item_kind up to the role (P0002, 42501).
create function item_dormant_values(p_id uuid, p_kind entity_type) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_e entities;
  v_row jsonb;
begin
  select * into v_e from entities where id = p_id;
  if v_e.id is null or not has_role(v_e.space_id, 'viewer') then
    raise exception 'not found' using errcode = 'P0002', constraint = 'not_found';
  end if;
  if not has_role(v_e.space_id, 'editor') then
    raise exception 'only an editor or owner changes the type' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('inbox', 'document', 'task', 'event') then
    return null;
  end if;
  execute format('select to_jsonb(x) from %I x where x.id = $1 and x.dormant', entity_table(p_kind))
    into v_row using p_id;
  if v_row is null then
    return null;
  end if;
  return (select jsonb_object_agg(k, v_row -> k) from unnest(kind_change_columns(p_kind)) k);
end $$;
revoke execute on function item_dormant_values(uuid, entity_type) from public;
grant execute on function item_dormant_values(uuid, entity_type) to organizer_app;

-- ---------------------------------------------------------------- collab (PR 9)

-- (0010) A document never stored by collab (ydoc NULL, e.g. created by a type change) also returns its
-- content, so collab seeds the Yjs state from it; content is NULL when ydoc is set.
drop function collab_load_document(uuid);
create function collab_load_document(p_doc uuid) returns table (ydoc bytea, space_id uuid, content jsonb)
language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_doc documents;
begin
  select * into v_doc from documents d where d.id = p_doc and d.deleted_at is null and not d.dormant;
  if v_doc.id is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  return query select v_doc.ydoc, v_doc.space_id, case when v_doc.ydoc is null then v_doc.content end;
end $$;
revoke execute on function collab_load_document(uuid) from public;
grant execute on function collab_load_document(uuid) to organizer_collab;

create or replace function collab_store_document(p_doc uuid, p_ydoc bytea, p_content jsonb, p_plain_text text,
                                                 p_edited_at timestamptz default null)
returns timestamptz
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_doc documents;
  v_archived timestamptz;
  v_cut timestamptz;
  v_at timestamptz;
begin
  -- a store is never a checkpoint nor a system move, whatever the session set
  perform set_config('app.checkpoint', '', true);
  perform set_config('app.system_move', '', true);
  perform set_config('app.completing', '', true);   -- only complete_task / undo_task_completion set it
  perform set_config('app.seeding', '', true);      -- only collab_seed_document sets it
  if p_ydoc is null or p_content is null or jsonb_typeof(p_content) <> 'array' or p_plain_text is null then
    raise exception 'ydoc, a content array and plain_text are required' using errcode = '22023';
  end if;
  select * into v_doc from documents where id = p_doc and deleted_at is null for no key update;
  if v_doc.id is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  if v_doc.dormant then
    -- another kind now (0010): only edits made before the type change that made it dormant: the
    -- first revision of another kind after the document's last revision (not a later type change)
    select min(r.created_at) into v_cut from revisions r
     where r.entity_id = p_doc and r.entity_type <> 'document'
       and r.version > (select coalesce(max(d.version), 0) from revisions d
                         where d.entity_id = p_doc and d.entity_type = 'document');
    if v_cut is null or coalesce(p_edited_at, clock_timestamp()) > v_cut then
      raise exception 'document not found' using errcode = 'P0002';
    end if;
  else
    v_archived := document_archive_time(v_doc.archived_at, v_doc.folder_id);
    if v_archived is not null and coalesce(p_edited_at, clock_timestamp()) > v_archived then
      raise exception 'document not found' using errcode = 'P0002';
    end if;
  end if;
  update documents
     set ydoc = p_ydoc, content = p_content, plain_text = p_plain_text, has_unversioned_changes = true,
         content_updated_at = clock_timestamp()
   where id = p_doc
  returning content_updated_at into v_at;
  if not v_doc.dormant then
    perform public.organizer_send_notify('organizer_changes', json_build_object(
      'type',             'document.content',
      'id',               p_doc,
      'spaceId',          v_doc.space_id,
      'contentUpdatedAt', to_char(v_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))::text);
  end if;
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
  perform set_config('app.seeding', '', true);      -- only collab_seed_document sets it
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
  -- An effectively archived document, or a dormant one (another kind now, 0010), is read only: nothing
  -- to checkpoint (no revision, no new version); has_unversioned_changes stays set, so the checkpoint
  -- happens after the unarchive or the wake, and the contributors are kept in
  -- unversioned_contributor_ids for it (not metadata: no version, no notification). A content restore
  -- of one is refused (P0002).
  if v_doc.dormant or document_archive_time(v_doc.archived_at, v_doc.folder_id) is not null then
    if p_restored_from_version is not null then
      raise exception 'document is archived or another kind' using errcode = 'P0002';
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
  update documents set updated_at = updated_at, unversioned_contributor_ids = '{}' where id = p_doc and not dormant;
  perform set_config('app.checkpoint', '', true);
  perform set_config('app.author_ids', '', true);
  perform set_config('app.revision_created_by', '', true);
  perform set_config('app.revision_source', '', true);
  delete from restore_marks where txid = txid_current();
  return (select version from documents where id = p_doc and not dormant);
end $$;

-- (0010) A dormant document (another kind now) answers its version too: its checkpoint then writes
-- nothing (collab_create_checkpoint keeps the contributors).
create or replace function collab_lock_document_version(p_doc uuid) returns int
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_version int;
begin
  -- a dormant row is read too (0010): its checkpoint writes nothing
  select d.version into v_version from documents d
   where d.id = p_doc and d.deleted_at is null for no key update;
  if v_version is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  return v_version;
end $$;

-- (0010) The seed marker (the is_checkpoint pattern): honoured only for the table owner, i.e. inside
-- the security definer collab_seed_document; document_content_guard then keeps the unversioned flag.
create function is_seeding() returns boolean
language sql stable set search_path = pg_catalog, public, pg_temp as $$
  select coalesce(current_setting('app.seeding', true), '') = 'on'
     and current_user = (select pg_catalog.pg_get_userbyid(relowner) from pg_catalog.pg_class
                          where oid = 'public.documents'::regclass)
$$;
revoke execute on function is_seeding() from public;
grant execute on function is_seeding() to organizer_app, organizer_auth;

create or replace function document_content_guard() returns trigger
language plpgsql as $$
begin
  if is_checkpoint() then
    new.has_unversioned_changes := false;
  elsif is_seeding() then
    new.has_unversioned_changes := old.has_unversioned_changes;
  elsif content_changed(to_jsonb(old), to_jsonb(new)) then
    new.has_unversioned_changes := true;
  else
    new.has_unversioned_changes := old.has_unversioned_changes;
  end if;
  return new;
end $$;

-- (0010) The first Yjs state of a document collab never stored (ydoc NULL: created by a type change),
-- built from its content: written only while ydoc is still NULL (row locked), so a second load does
-- not reseed. ydoc only: content, plain_text and has_unversioned_changes stay (is_seeding), no version,
-- no revision, no notification; an archived document is seeded too (once); a dormant or trashed one is
-- not (P0002). Returns true when it wrote the seed, false when a ydoc was already there.
create function collab_seed_document(p_doc uuid, p_ydoc bytea) returns boolean
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_doc documents;
begin
  perform set_config('app.checkpoint', '', true);
  perform set_config('app.system_move', '', true);
  perform set_config('app.completing', '', true);
  if p_ydoc is null then
    raise exception 'ydoc is required' using errcode = '22023';
  end if;
  select * into v_doc from documents d
   where d.id = p_doc and d.deleted_at is null and not d.dormant for no key update;
  if v_doc.id is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  if v_doc.ydoc is not null then
    return false;
  end if;
  perform set_config('app.seeding', 'on', true);
  update documents set ydoc = p_ydoc where id = p_doc and ydoc is null and not dormant;
  perform set_config('app.seeding', '', true);
  return true;
end $$;
revoke execute on function collab_seed_document(uuid, bytea) from public;
grant execute on function collab_seed_document(uuid, bytea) to organizer_collab;
