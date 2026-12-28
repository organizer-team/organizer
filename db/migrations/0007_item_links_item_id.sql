-- 0007 (2026-12-28): item_links.item_id (capture-classify.md 11, 14 PR 4; ADR-029). A link's item is
-- the id (registry row in `entities`), not one of three per-kind columns, so a link survives a type
-- change. First the functions that derived the target from document_id / task_id / event_id read
-- item_id and take the kind from `entities` (link_log.target_type stays the kind at the time of the
-- change); then item_id is added (composite FK to entities, on delete cascade) and filled, the pair
-- index is rebuilt on it, item_links_item_idx replaces the target indexes (0003), and the three
-- columns go. No behaviour change. Rollback after this migration: only the pre-migration dump.

-- ---------------------------------------------------------------- functions (read item_id)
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
    -- the item's live kind (0007; the registry, RLS: members); not an item kind: no such link end
    select e.kind::text::entity_type into v_target_type from entities e where e.id = v_target;
    if v_target_type is null or v_target_type not in ('document', 'task', 'event') then
      raise exception 'link end not found' using errcode = 'P0002', constraint = 'not_found';
    end if;
  end if;
  if v_owner is null or v_target is null then
    return new;   -- NOT NULL rejects it
  end if;
  -- only the live row of an item (0006): the owner is a project, area or folder (no dormant rows)
  v_live := case when v_target_type in ('document', 'task', 'event') then ' and not dormant' else '' end;
  execute format('select 1 from %I where id = $1 for key share', v_owner_type::text || 's') using v_owner;
  execute format('select 1 from %I where id = $1' || v_live || ' for key share', v_target_type::text || 's') using v_target;
  for v_end in select * from (values (1, v_owner_type, v_owner), (2, v_target_type, v_target)) e (n, t, id)
                order by n loop
    v_state := entity_state(v_end.t, v_end.id);
    if v_state is null or v_state = 'trashed' then
      raise exception 'link end not found' using errcode = 'P0002', constraint = 'not_found';
    end if;
    if v_state = 'archived' then
      raise exception 'a link end is archived' using errcode = '55000', constraint = 'archived';
    end if;
    execute format('select space_id from %I where id = $1%s', v_end.t::text || 's',
                   case when v_end.n = 2 then v_live else '' end) into v_space using v_end.id;
    if v_space <> new.space_id then
      raise exception 'link ends must be in the link''s space' using errcode = '23514', constraint = 'cross_space';
    end if;
  end loop;
  if v_owner_type = 'folder' then
    execute format('select home, folder_id from %I where id = $1%s', v_target_type::text || 's', v_live)
      into v_home, v_folder using v_target;
    if v_home is distinct from 'resources' or v_folder is not distinct from v_owner then
      raise exception 'a folder links only items in Resources outside that folder'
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

create or replace function link_write_log() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_row jsonb;
  v_owner_type entity_type;
  v_owner uuid;
  v_target_type entity_type;
  v_target uuid;
  v_space uuid;
  v_exists boolean;
begin
  v_row := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_space := (v_row ->> 'space_id')::uuid;
  if tg_table_name = 'project_areas' then
    v_owner_type := 'project';
    v_owner := (v_row ->> 'project_id')::uuid;
    v_target_type := 'area';
    v_target := (v_row ->> 'area_id')::uuid;
  else
    v_owner_type := case when v_row ->> 'project_id' is not null then 'project'
                         when v_row ->> 'area_id' is not null then 'area' else 'folder' end;
    v_owner := coalesce(v_row ->> 'project_id', v_row ->> 'area_id', v_row ->> 'folder_id')::uuid;
    v_target := (v_row ->> 'item_id')::uuid;
    -- the kind at the time of the change (0007): the item's registry row
    select e.kind::text::entity_type into v_target_type from entities e where e.id = v_target;
  end if;
  if tg_op = 'DELETE' then
    if not exists (select 1 from spaces where id = v_space) or v_target_type is null then
      return null;
    end if;
    -- the target's live row (0006; a dormant row is not the item); owners have no dormant rows
    execute format('select exists (select 1 from %I where id = $1) and exists (select 1 from %I where id = $2%s)',
                   v_owner_type::text || 's', v_target_type::text || 's',
                   case when v_target_type in ('document', 'task', 'event') then ' and not dormant' else '' end)
      into v_exists using v_owner, v_target;
    if not v_exists then
      return null;
    end if;
  end if;
  insert into link_log (space_id, op, owner_type, owner_id, target_type, target_id, link_id, created_by)
  values (v_space, case when tg_op = 'DELETE' then 'unlinked' else 'linked' end,
          v_owner_type, v_owner, v_target_type, v_target, (v_row ->> 'id')::uuid, app_user_id());
  if v_owner_type = 'project' then
    update projects set activity_at = now()
     where id = (select id from projects where id = v_owner for no key update skip locked);
  elsif v_owner_type = 'area' then
    update areas set activity_at = now()
     where id = (select id from areas where id = v_owner for no key update skip locked);
  end if;
  if v_target_type = 'area' then
    update areas set activity_at = now()
     where id = (select id from areas where id = v_target for no key update skip locked);
  end if;
  return null;
end $$;

create or replace function archive_container(p_type entity_type, p_id uuid, p_base_version int,
                                  p_action text default 'keep')
returns table (affected int, shared int)
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_table text;
  v_space uuid;
  v_version int;
  v_archived timestamptz;
  r record;
  n int;
  v_affected int := 0;
  v_shared int := 0;
begin
  if p_type is null or p_type not in ('project', 'area') then
    raise exception 'archive_container: % is not a project or area', p_type using errcode = '22023';
  end if;
  if p_action is null or p_action not in ('keep', 'archive', 'inbox') then
    raise exception 'archive_container: unknown action %', p_action using errcode = '22023';
  end if;
  v_table := p_type::text || 's';
  execute format('select space_id from %I where id = $1', v_table) into v_space using p_id;
  if v_space is null then
    raise exception 'not found' using errcode = 'P0002', constraint = 'not_found';
  end if;
  if not has_role(v_space, 'editor') then
    raise exception 'only owner or editor can archive' using errcode = '42501';
  end if;
  execute format('select version, archived_at from %I where id = $1 for update', v_table)
    into v_version, v_archived using p_id;
  if entity_state(p_type, p_id) is null or entity_state(p_type, p_id) = 'trashed' then
    raise exception 'not found' using errcode = 'P0002', constraint = 'not_found';
  end if;
  if p_base_version is null or p_base_version > v_version then
    raise exception 'baseVersion is above the current version' using errcode = '22023',
      constraint = 'base_version_ahead';
  end if;
  if p_base_version < v_version then
    raise exception 'changed since baseVersion' using errcode = '22023', constraint = 'base_version_stale';
  end if;
  if v_archived is not null then
    raise exception 'already archived' using errcode = '55000', constraint = 'archived';
  end if;

  for r in select x.t, x.id
             from (select e.kind::text || 's' as t, l.item_id as id
                     from item_links l join entities e on e.id = l.item_id
                    where coalesce(l.project_id, l.area_id) = p_id) x
            order by x.id loop
    execute format('select 1 from %I where id = $1 and not dormant for update', r.t) using r.id;
  end loop;

  for r in select c.item_type, c.item_id, c.is_shared from archive_candidates(p_id) c order by c.item_id loop
    if r.is_shared then
      v_shared := v_shared + 1;
    elsif p_action = 'archive' then
      execute format('update %I set archived_at = now() where id = $1 and not dormant', r.item_type::text || 's')
        using r.item_id;
      get diagnostics n = row_count;
      v_affected := v_affected + n;
    elsif p_action = 'inbox' then
      execute format(
        'update %1$I x set home = ''inbox'', folder_id = null,
                position = position_after((select max(y.position) filter (where is_valid_position(y.position))
                                             from %1$I y where y.space_id = x.space_id and y.home = ''inbox''
                                              and not y.dormant))
          where x.id = $1 and x.home <> ''inbox'' and not x.dormant', r.item_type::text || 's')
        using r.item_id;
      get diagnostics n = row_count;
      v_affected := v_affected + n;
    end if;
  end loop;

  execute format('update %I set archived_at = now() where id = $1', v_table) using p_id;
  return query select v_affected, v_shared;
end $$;

-- ---------------------------------------------------------------- the column
alter table item_links add column item_id uuid;
update item_links set item_id = coalesce(document_id, task_id, event_id);
alter table item_links alter column item_id set not null;
alter table item_links add constraint item_links_item_fkey
  foreign key (space_id, item_id) references entities (space_id, id) on delete cascade;

-- archive_candidates is a SQL function (its body is checked when created), so it follows the column
create or replace function archive_candidates(p_owner uuid)
returns table (item_type entity_type, item_id uuid, is_shared boolean)
language sql stable set search_path = pg_catalog, public, pg_temp as $$
  with linked as (
    select e.kind::text::entity_type as item_type, l.item_id
      from public.item_links l
      join public.entities e on e.id = l.item_id
     where coalesce(l.project_id, l.area_id) = p_owner
  ),
  active as (
    select k.* from linked k where public.item_is_active(k.item_type, k.item_id)
  ),
  shared as (
    select distinct k.item_id
      from active k
      join public.item_links o on o.item_id = k.item_id
                              and coalesce(o.project_id, o.area_id) is not null
                              and coalesce(o.project_id, o.area_id) <> p_owner
      left join public.projects p on p.id = o.project_id
      left join public.areas a    on a.id = o.area_id
     where coalesce(p.deleted_at, a.deleted_at) is null
       and coalesce(p.archived_at, a.archived_at) is null
  )
  select k.item_type, k.item_id, k.item_id in (select item_id from shared) from active k
$$;


drop index item_links_pair_idx;
create unique index item_links_pair_idx on item_links (coalesce(project_id, area_id, folder_id), item_id);
create index item_links_item_idx on item_links (item_id);

drop index item_links_target_idx;
drop index item_links_document_idx;
drop index item_links_task_idx;
drop index item_links_event_idx;
alter table item_links drop constraint item_links_one_target;
-- drops their foreign keys and organizer_app's column INSERT grants too
alter table item_links drop column document_id, drop column task_id, drop column event_id;

grant insert (item_id) on item_links to organizer_app;
