-- 0013: Every switchable entity (document, task, event, inbox) can have and co-edit a block document.
-- Non-document entities store their block document in a dormant `documents` row, created lazily on
-- first collab store or seed, and preserved across all entity type conversions.

create or replace function entity_register() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_e public.entities;
begin
  select * into v_e from public.entities e where e.id = new.id;
  if v_e.id is not null then
    -- the new kind's row of a type change (0010): the registry row already has this kind
    if public.kind_marked(new.id) and v_e.kind = tg_argv[0]::public.entity_kind then
      return new;
    end if;
    -- a new item whose entities row (with title/description) was inserted first (0012)
    if v_e.kind = tg_argv[0]::public.entity_kind
       and v_e.space_id = new.space_id
       and v_e.version = 1
       and v_e.kind in ('inbox', 'document', 'task', 'event')
       and not exists (select 1 from public.documents x where x.id = new.id)
       and not exists (select 1 from public.tasks x where x.id = new.id)
       and not exists (select 1 from public.events x where x.id = new.id)
       and not exists (select 1 from public.inbox_entries x where x.id = new.id) then
      return new;
    end if;
    -- a dormant documents row created for another live item kind (0013)
    if tg_argv[0] = 'document'
       and new.dormant
       and v_e.space_id = new.space_id
       and v_e.kind in ('inbox', 'task', 'event') then
      return new;
    end if;
    raise exception 'this id is already an entity' using errcode = '42501', constraint = 'entity_exists';
  end if;
  insert into public.entities (id, space_id, kind) values (new.id, new.space_id, tg_argv[0]::public.entity_kind);
  return new;
end $$;

create or replace function collab_check_access(p_user uuid, p_doc uuid) returns space_role
language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_state text;
  v_role space_role;
begin
  if p_user is null or p_doc is null then return null; end if;
  select m.role, item_state(e.kind::text::entity_type, e.id) into v_role, v_state
    from entities e
    join space_members m on m.space_id = e.space_id and m.user_id = p_user
   where e.id = p_doc and e.kind in ('document', 'task', 'event', 'inbox');
  if v_state = 'live' then return v_role; end if;
  if v_state = 'archived' then return 'viewer'; end if;
  return null;
end $$;

create or replace function collab_load_document(p_doc uuid) returns table (ydoc bytea, space_id uuid, content jsonb)
language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_e entities;
  v_state text;
  v_doc documents;
begin
  select * into v_e from entities e
   where e.id = p_doc and e.kind in ('document', 'task', 'event', 'inbox');
  if v_e.id is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  v_state := item_state(v_e.kind::text::entity_type, v_e.id);
  if v_state is null or v_state not in ('live', 'archived') then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  select * into v_doc from documents d where d.id = p_doc;
  if v_doc.id is not null then
    return query select v_doc.ydoc, v_e.space_id, case when v_doc.ydoc is null then v_doc.content end;
  else
    return query select null::bytea, v_e.space_id, '[]'::jsonb;
  end if;
end $$;

create or replace function collab_store_document(p_doc uuid, p_ydoc bytea, p_content jsonb, p_plain_text text,
                                                 p_edited_at timestamptz default null)
returns timestamptz
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_e entities;
  v_doc documents;
  v_archived timestamptz;
  v_deleted timestamptz;
  v_space_deleted timestamptz;
  v_created_by uuid;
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
  select * into v_e from entities e
   where e.id = p_doc and e.kind in ('document', 'task', 'event', 'inbox');
  if v_e.id is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  select s.deleted_at into v_space_deleted from spaces s where s.id = v_e.space_id;
  if v_space_deleted is not null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;

  if v_e.kind = 'document' then
    select * into v_doc from documents where id = p_doc and deleted_at is null and not dormant for no key update;
    if v_doc.id is null then
      raise exception 'document not found' using errcode = 'P0002';
    end if;
    v_archived := document_archive_time(v_doc.archived_at, v_doc.folder_id);
    if v_archived is not null and coalesce(p_edited_at, clock_timestamp()) > v_archived then
      raise exception 'document not found' using errcode = 'P0002';
    end if;
    update documents
       set ydoc = p_ydoc, content = p_content, plain_text = p_plain_text, has_unversioned_changes = true,
           content_updated_at = clock_timestamp()
     where id = p_doc
    returning content_updated_at into v_at;
  else
    execute format('select deleted_at, archived_at, created_by from public.%I where id = $1 and not dormant for no key update',
                   entity_table(v_e.kind::text::entity_type))
      into v_deleted, v_archived, v_created_by using p_doc;
    if not found or v_deleted is not null then
      raise exception 'document not found' using errcode = 'P0002';
    end if;
    if v_archived is not null and coalesce(p_edited_at, clock_timestamp()) > v_archived then
      raise exception 'document not found' using errcode = 'P0002';
    end if;
    select * into v_doc from documents where id = p_doc for no key update;
    if v_doc.id is null then
      insert into documents (id, space_id, dormant, created_by, ydoc, content, plain_text,
                             has_unversioned_changes, content_updated_at)
      values (p_doc, v_e.space_id, true, v_created_by, p_ydoc, p_content, p_plain_text,
              true, clock_timestamp())
      returning content_updated_at into v_at;
    else
      update documents
         set ydoc = p_ydoc, content = p_content, plain_text = p_plain_text, has_unversioned_changes = true,
             content_updated_at = clock_timestamp()
       where id = p_doc
      returning content_updated_at into v_at;
    end if;
  end if;

  perform public.organizer_send_notify('organizer_changes', json_build_object(
    'type',             'document.content',
    'id',               p_doc,
    'spaceId',          v_e.space_id,
    'contentUpdatedAt', to_char(v_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))::text);
  return v_at;
end $$;

create or replace function collab_create_checkpoint(p_doc uuid, p_created_by uuid, p_contributor_ids uuid[],
                                                    p_restored_from_version int default null)
returns int
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_e entities;
  v_deleted timestamptz;
  v_archived timestamptz;
  v_doc documents;
  v_contributors uuid[];
begin
  perform set_config('app.system_move', '', true);
  perform set_config('app.completing', '', true);   -- only complete_task / undo_task_completion set it
  perform set_config('app.seeding', '', true);      -- only collab_seed_document sets it
  select * into v_e from entities e
   where e.id = p_doc and e.kind in ('document', 'task', 'event', 'inbox') for update;
  if v_e.id is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  if p_restored_from_version is not null and not exists (
       select 1 from revisions where entity_type = 'document' and entity_id = p_doc
                                 and version = p_restored_from_version) then
    raise exception 'revision not found' using errcode = 'P0002';
  end if;
  if p_created_by is not null and not exists (
       select 1 from space_members where space_id = v_e.space_id and user_id = p_created_by) then
    raise exception 'created_by is not a member of the document''s space' using errcode = '22023';
  end if;
  -- only current members (a deleted account is a member of nothing: delete_account leaves every shared
  -- space and its personal space is trashed, so the live-user check is a guard)
  p_contributor_ids := coalesce((select array_agg(distinct c order by c)
                                   from unnest(p_contributor_ids) c
                                  where c is not null
                                    and exists (select 1 from space_members m join users u on u.id = m.user_id
                                                 where m.space_id = v_e.space_id and m.user_id = c
                                                   and u.deleted_at is null)), '{}');

  select * into v_doc from documents where id = p_doc for update;

  if v_e.kind <> 'document' then
    execute format('select deleted_at, archived_at from public.%I where id = $1 and not dormant for update',
                   entity_table(v_e.kind::text::entity_type))
      into v_deleted, v_archived using p_doc;
    if not found or v_deleted is not null then
      raise exception 'document not found' using errcode = 'P0002';
    end if;
    if v_archived is not null then
      if p_restored_from_version is not null then
        raise exception 'document is archived' using errcode = 'P0002';
      end if;
      if v_doc.id is not null and v_doc.has_unversioned_changes and cardinality(p_contributor_ids) > 0 then
        update documents
           set unversioned_contributor_ids = (select array_agg(distinct c order by c)
                                                from unnest(v_doc.unversioned_contributor_ids || p_contributor_ids) c)
         where id = p_doc;
      end if;
      return v_e.version;
    end if;
    if v_doc.id is null or not v_doc.has_unversioned_changes then
      if p_restored_from_version is not null then
        raise exception 'nothing to checkpoint for a restore' using errcode = '55000';
      end if;
      return v_e.version;
    end if;
    update documents set has_unversioned_changes = false, unversioned_contributor_ids = '{}' where id = p_doc;
    return v_e.version;
  end if;

  if v_doc.id is null or v_doc.deleted_at is not null or v_doc.dormant then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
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
  update documents set updated_at = updated_at, unversioned_contributor_ids = '{}' where id = p_doc and not dormant;
  perform set_config('app.checkpoint', '', true);
  perform set_config('app.author_ids', '', true);
  perform set_config('app.revision_created_by', '', true);
  perform set_config('app.revision_source', '', true);
  delete from restore_marks where txid = txid_current();
  return (select version from documents where id = p_doc and not dormant);
end $$;

create or replace function collab_lock_document_version(p_doc uuid) returns int
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_e entities;
  v_state text;
begin
  select * into v_e from entities e
   where e.id = p_doc and e.kind in ('document', 'task', 'event', 'inbox') for no key update;
  if v_e.id is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  v_state := item_state(v_e.kind::text::entity_type, v_e.id);
  if v_state is null or v_state not in ('live', 'archived') then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  return v_e.version;
end $$;

create or replace function collab_seed_document(p_doc uuid, p_ydoc bytea) returns boolean
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_e entities;
  v_state text;
  v_doc documents;
begin
  perform set_config('app.checkpoint', '', true);
  perform set_config('app.system_move', '', true);
  perform set_config('app.completing', '', true);
  if p_ydoc is null then
    raise exception 'ydoc is required' using errcode = '22023';
  end if;
  select * into v_e from entities e
   where e.id = p_doc and e.kind in ('document', 'task', 'event', 'inbox');
  if v_e.id is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  v_state := item_state(v_e.kind::text::entity_type, v_e.id);
  if v_state is null or v_state not in ('live', 'archived') then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  select * into v_doc from documents d where d.id = p_doc for no key update;
  if v_doc.id is null then
    insert into documents (id, space_id, dormant, ydoc)
    values (p_doc, v_e.space_id, true, p_ydoc);
    return true;
  end if;
  if v_doc.ydoc is not null then
    return false;
  end if;
  perform set_config('app.seeding', 'on', true);
  update documents set ydoc = p_ydoc where id = p_doc and ydoc is null;
  perform set_config('app.seeding', '', true);
  return true;
end $$;

create or replace function collab_load_content_at(p_doc uuid, p_version int) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_e entities;
  v_state text;
begin
  select * into v_e from entities e
   where e.id = p_doc and e.kind in ('document', 'task', 'event', 'inbox');
  if v_e.id is null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  v_state := item_state(v_e.kind::text::entity_type, v_e.id);
  if v_state is null or v_state not in ('live', 'archived') then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  if p_version is null or p_version < 1 or p_version > v_e.version then
    raise exception 'version not found' using errcode = 'P0002';
  end if;
  if not exists (select 1 from revisions r
                  where r.entity_type = 'document' and r.entity_id = p_doc
                    and r.version <= p_version and r.content is not null) then
    raise exception 'no content at or before this version' using errcode = 'P0002';
  end if;
  return document_content_at(p_doc, p_version);
end $$;
