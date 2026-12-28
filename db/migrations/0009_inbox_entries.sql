-- 0009 (2026-12-28): inbox entries (capture-classify.md 4, 11, 12; ADR-036, ADR-038; PR 7). The kind
-- `inbox`: a captured note in the Inbox (title may be empty, plain text <= 10 000), with the registry,
-- the dormant flag, RLS, the item triggers and search indexes of the other items; every function that
-- reads items (capture-classify.md 2.3 item 3) learns the new table; projects and areas may link an
-- inbox entry (t5_link_check; folders still link only documents in Resources). Additive: nothing
-- existing changes its data.

-- Inbox entries (0009, capture-classify.md 4; the kind `inbox`): a captured note before it is
-- classified. Home always the Inbox, never a folder; the title may be empty (shown as the first line
-- of the text, else "Untitled"); text is plain text (ADR-038: at most 10 000 code points), edited with
-- a baseVersion like a task. Same common columns, registry, dormant flag and triggers as the other items.
create table inbox_entries (
  id              uuid primary key default gen_random_uuid(),
  space_id        uuid not null references spaces (id) on delete cascade,
  home            item_home not null default 'inbox',
  folder_id       uuid,
  home_changed_at timestamptz not null default now(),
  title           text not null default '' check (title = btrim(title) and char_length(title) <= 200),
  text            text not null default '' check (char_length(text) <= 10000),  -- plain text
  position        text not null default 'a0' collate "C" check (is_valid_position(position)),
  version         int not null default 1,
  created_by      uuid references users (id) on delete set null,
  updated_by      uuid references users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz,
  deleted_by      uuid references users (id) on delete set null,  -- set by trigger t2_trash
  archived_at     timestamptz,                     -- archive (ADR-021), no expiry
  archived_by     uuid references users (id) on delete set null,  -- set by trigger t2_archive
  -- a sleeping row of another kind of the id (capture-classify.md 2.2); trigger-maintained
  dormant         boolean not null default false,
  constraint inbox_entries_home_check check (home = 'inbox' and folder_id is null),
  constraint inbox_entries_entity_fkey foreign key (space_id, id) references entities (space_id, id) on delete cascade,
  constraint inbox_entries_dormant_check check (not dormant or (home = 'inbox' and folder_id is null
                                         and archived_at is null and deleted_at is null))
);
create index inbox_entries_inbox_idx on inbox_entries (space_id, home_changed_at desc, id)
  where not dormant and deleted_at is null and archived_at is null;
-- global search (para-model i.6, capture-classify.md 11): title pass and text pass
create index inbox_entries_title_trgm_idx on inbox_entries using gin (title gin_trgm_ops)
  where not dormant and deleted_at is null;
create index inbox_entries_text_trgm_idx on inbox_entries using gin (text gin_trgm_ops)
  where not dormant and deleted_at is null;
-- search_candidates: newest first per space, stops early (ADR-026)
create index inbox_entries_search_idx on inbox_entries (space_id, updated_at desc, id)
  where not dormant and deleted_at is null;

-- The table of a content kind (0009): the plural of the type, inbox_entries for inbox.
create function entity_table(p_type entity_type) returns text
language sql immutable set search_path = pg_catalog, public, pg_temp as $$
  select case p_type when 'inbox' then 'inbox_entries' else p_type::text || 's' end
$$;
revoke execute on function entity_table(entity_type) from public;
grant execute on function entity_table(entity_type) to organizer_app, organizer_auth;

-- ---------------------------------------------------------------- the functions that read items
create or replace function entity_unregister() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
begin
  delete from public.entities e
   where e.id = old.id
     and not exists (select 1 from public.documents x where x.id = old.id)
     and not exists (select 1 from public.tasks x where x.id = old.id)
     and not exists (select 1 from public.events x where x.id = old.id)
     and not exists (select 1 from public.inbox_entries x where x.id = old.id);
  return null;
end $$;

create or replace function entity_check_one_live() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_id uuid := case when tg_op = 'DELETE' then old.id else new.id end;
  v_kind public.entity_kind;
begin
  select e.kind into v_kind from public.entities e where e.id = v_id;
  if v_kind is null or v_kind in ('project', 'area', 'folder') then
    return null;
  end if;
  if exists (select 1 from public.documents x where x.id = v_id and not x.dormant) <> (v_kind = 'document')
     or exists (select 1 from public.tasks x where x.id = v_id and not x.dormant) <> (v_kind = 'task')
     or exists (select 1 from public.events x where x.id = v_id and not x.dormant) <> (v_kind = 'event')
     or exists (select 1 from public.inbox_entries x where x.id = v_id and not x.dormant) <> (v_kind = 'inbox') then
    raise exception 'an entity needs exactly one live row, of its kind' using errcode = '23514',
      constraint = 'entity_one_live';
  end if;
  return null;
end $$;

create or replace function item_state(p_type entity_type, p_id uuid) returns text
language plpgsql stable set search_path = pg_catalog, public, pg_temp as $$
declare
  v_space uuid;
  v_folder uuid;
  v_deleted timestamptz;
  v_archived timestamptz;
  v_fstate text;
begin
  if p_type = 'document' then
    select space_id, folder_id, deleted_at, archived_at into v_space, v_folder, v_deleted, v_archived
      from public.documents where id = p_id and not dormant;
  elsif p_type = 'task' then
    select space_id, folder_id, deleted_at, archived_at into v_space, v_folder, v_deleted, v_archived
      from public.tasks where id = p_id and not dormant;
  elsif p_type = 'event' then
    select space_id, folder_id, deleted_at, archived_at into v_space, v_folder, v_deleted, v_archived
      from public.events where id = p_id and not dormant;
  elsif p_type = 'inbox' then
    select space_id, folder_id, deleted_at, archived_at into v_space, v_folder, v_deleted, v_archived
      from public.inbox_entries where id = p_id and not dormant;
  else
    raise exception 'item_state: % is not an item type', p_type using errcode = '22023';
  end if;
  if v_space is null then return null; end if;
  if v_deleted is not null
     or not exists (select 1 from public.spaces s where s.id = v_space and s.deleted_at is null) then
    return 'trashed';
  end if;
  if v_folder is not null then
    v_fstate := public.folder_state(v_folder);
    if v_fstate is distinct from 'live' and v_fstate is distinct from 'archived' then
      return 'trashed';
    end if;
  end if;
  if v_archived is not null or v_fstate = 'archived' then return 'archived'; end if;
  return 'live';
end $$;

create or replace function item_is_active(p_type entity_type, p_id uuid) returns boolean
language plpgsql stable set search_path = pg_catalog, public, pg_temp as $$
begin
  if p_type not in ('document', 'task', 'event', 'inbox') then
    raise exception 'item_is_active: % is not an item type', p_type using errcode = '22023';
  end if;
  return coalesce(public.item_state(p_type, p_id) = 'live', false);
end $$;

create or replace function entity_state(p_type entity_type, p_id uuid) returns text
language plpgsql stable set search_path = pg_catalog, public, pg_temp as $$
declare
  v_space uuid;
  v_deleted timestamptz;
  v_archived timestamptz;
  v_state text;
begin
  if p_type in ('document', 'task', 'event', 'inbox') then
    return public.item_state(p_type, p_id);
  elsif p_type = 'folder' then
    select space_id, public.folder_state(id) into v_space, v_state from public.folders where id = p_id;
  elsif p_type = 'project' then
    select space_id, deleted_at, archived_at into v_space, v_deleted, v_archived from public.projects where id = p_id;
  elsif p_type = 'area' then
    select space_id, deleted_at, archived_at into v_space, v_deleted, v_archived from public.areas where id = p_id;
  else
    return null;
  end if;
  if v_space is null then return null; end if;
  if not exists (select 1 from public.spaces s where s.id = v_space and s.deleted_at is null) then
    return 'trashed';
  end if;
  if p_type = 'folder' then return v_state; end if;
  return case when v_deleted is not null then 'trashed'
              when v_archived is not null then 'archived' else 'live' end;
end $$;

create or replace function resolve_items(p_ids uuid[]) returns table (id uuid, state text)
language sql stable security definer set search_path = pg_catalog, public, pg_temp as $$
  with ids as (select distinct x as id from unnest(p_ids) as x where x is not null),
  found as (
    select r.id, r.space_id from public.projects r where r.id in (select id from ids)
    union all select r.id, r.space_id from public.areas r where r.id in (select id from ids)
    union all select r.id, r.space_id from public.folders r where r.id in (select id from ids)
    union all select r.id, r.space_id from public.documents r where r.id in (select id from ids) and not r.dormant
    union all select r.id, r.space_id from public.tasks r where r.id in (select id from ids) and not r.dormant
    union all select r.id, r.space_id from public.events r where r.id in (select id from ids) and not r.dormant
    union all select r.id, r.space_id from public.inbox_entries r where r.id in (select id from ids) and not r.dormant
  )
  select ids.id,
         case when exists (select 1 from found r join public.space_members m on m.space_id = r.space_id
                            where r.id = ids.id and m.user_id = public.app_user_id()) then 'visible'
              when exists (select 1 from found r where r.id = ids.id) then 'no_access'
              else 'purged' end
    from ids
$$;

create or replace function search_candidates(p_pattern text, p_pass text, p_limit int,
                                  p_boost_space uuid default null, p_after_rank int default null,
                                  p_after_at timestamptz default null, p_after_id uuid default null,
                                  p_after_type entity_type default null)
returns table (type entity_type, id uuid, updated_at timestamptz, rank int)
-- volatile only because it runs EXPLAIN (not allowed in a stable function); it writes nothing
language plpgsql volatile security definer set search_path = pg_catalog, public, pg_temp as $$
#variable_conflict use_column
declare
  v_user uuid := public.app_user_id();
  v_spaces uuid[];
  v_hidden uuid[];
  v_cursor boolean := p_after_rank is not null;
  v_branch text;
  v_kind text;
  v_where text;
  v_per_space text;
  v_all text;
  v_plan json;
  v_cost float8;
  -- tests only: app.search_form = 'per_space' | 'all' forces one form (both give the same rows; it
  -- changes only the plan, never which spaces or rows qualify)
  v_form text := current_setting('app.search_form', true);
  v_sql text := '';
begin
  if p_pass is null or p_pass not in ('title', 'text') then
    raise exception 'search_candidates: unknown pass %', p_pass using errcode = '22023';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 101 then
    raise exception 'search_candidates: limit must be 1–101' using errcode = '22023';
  end if;
  if p_pattern is null or p_pattern = '' or char_length(p_pattern) > 1000 then
    raise exception 'search_candidates: bad pattern' using errcode = '22023';
  end if;
  -- the text pass needs a run of 3 letters or digits (2026-12-16): without one the pattern has no
  -- trigram and would read every document. Unescaped (`\x` is x); `%`, `_` (wildcards or literal)
  -- are not alnum, so they break a run. [[:alnum:]] under the database's ctype is what pg_trgm
  -- treats as word characters (iswalnum); the API's hasTextRun agrees. The API never asks.
  if p_pass = 'text' and regexp_replace(p_pattern, '\\(.)', '\1', 'g') !~ '[[:alnum:]]{3}' then
    raise exception 'search_candidates: the text pass needs 3 letters or digits in a row'
      using errcode = '22023', constraint = 'search_text_too_short';
  end if;
  if (p_after_at is not null) <> v_cursor or (p_after_id is not null) <> v_cursor
     or (p_after_type is not null) <> (v_cursor and p_pass = 'title')
     or (v_cursor and p_after_rank not in (0, 1))
     or p_after_type not in ('project', 'area', 'folder', 'document', 'task', 'event', 'inbox') then
    raise exception 'search_candidates: bad cursor' using errcode = '22023';
  end if;
  if v_user is null then return; end if;

  select array_agg(s.id) into v_spaces
    from public.space_members m join public.spaces s on s.id = m.space_id
   where m.user_id = v_user and s.deleted_at is null;
  if v_spaces is null then return; end if;

  -- folders in the trash themselves or under a trashed folder (their items are hidden with them)
  with recursive ff (id, trashed) as (
    select f.id, f.deleted_at is not null from public.folders f
     where f.space_id = any(v_spaces) and f.parent_id is null
    union all
    select f.id, ff.trashed or f.deleted_at is not null
      from public.folders f join ff on f.parent_id = ff.id
     where f.space_id = any(v_spaces)
  )
  select coalesce(array_agg(ff.id) filter (where ff.trashed), '{}') into v_hidden from ff;

  -- one branch per kind: $1 pattern, $2 spaces, $3 hidden folders, $4 limit, $5 boost space,
  -- $6..$9 cursor. Each kind takes the cheaper of two forms by the planner's estimate for this
  -- pattern: per space a LIMIT over <table>_search_idx (early stop for common patterns), or one
  -- query over all the caller's spaces (one trigram bitmap scan and a top-N sort for rare ones).
  foreach v_branch in array case when p_pass = 'title'
      then array['project:projects', 'area:areas', 'folder:folders', 'document:documents',
                 'task:tasks', 'event:events', 'inbox:inbox_entries']
      else array['document:documents', 'inbox:inbox_entries'] end loop
    v_kind := split_part(v_branch, ':', 1);
    v_where := format('%s and %s',
      case v_kind
        when 'folder' then 'not (t.id = any($3))'
        when 'project' then 't.deleted_at is null'
        when 'area' then 't.deleted_at is null'
        else 'not t.dormant and t.deleted_at is null and (t.folder_id is null or not (t.folder_id = any($3)))' end,
      case when p_pass = 'title' then 't.title ilike $1'
           when v_kind = 'inbox' then 't.text ilike $1 and not (t.title ilike $1)'
           else 't.plain_text ilike $1 and not (t.title ilike $1)' end);
    v_per_space := format(
      'select c.type, c.id, c.updated_at, sp.rank
         from (select x as space_id, case when x = $5 then 0 else 1 end as rank
                 from unnest($2) as x) sp
         cross join lateral (
           select %1$L::public.entity_type as type, t.id, t.updated_at from public.%2$I t
            where t.space_id = sp.space_id and %3$s
              and t.updated_at <= case when sp.rank = $6 then $7 else ''infinity''::timestamptz end
              and (sp.rank is distinct from $6 or t.updated_at < $7
                   or (t.updated_at = $7
                       and (t.id > $8 or (t.id = $8 and %1$L::public.entity_type > $9))))
            order by t.updated_at desc, t.id limit $4) c
        where $6 is null or sp.rank >= $6
        order by sp.rank, c.updated_at desc, c.id limit $4',
      v_kind, split_part(v_branch, ':', 2), v_where);
    v_all := format(
      'select x.type, x.id, x.updated_at, x.rank
         from (select %1$L::public.entity_type as type, t.id, t.updated_at,
                      case when t.space_id = $5 then 0 else 1 end as rank
                 from public.%2$I t where t.space_id = any($2) and %3$s) x
        where $6 is null or x.rank > $6
           or (x.rank = $6 and (x.updated_at < $7
               or (x.updated_at = $7 and (x.id > $8 or (x.id = $8 and x.type > $9)))))
        order by x.rank, x.updated_at desc, x.id limit $4',
      v_kind, split_part(v_branch, ':', 2), v_where);
    if v_form = 'all' then
      v_sql := v_sql || case when v_sql = '' then '' else ' union all ' end || '(' || v_all || ')';
      continue;
    elsif v_form = 'per_space' then
      v_sql := v_sql || case when v_sql = '' then '' else ' union all ' end
        || '(' || v_per_space || ')';
      continue;
    end if;
    execute 'explain (format json) ' || v_per_space into v_plan
      using p_pattern, v_spaces, v_hidden, p_limit, p_boost_space, p_after_rank, p_after_at,
            p_after_id, p_after_type;
    v_cost := (v_plan -> 0 -> 'Plan' ->> 'Total Cost')::float8;
    execute 'explain (format json) ' || v_all into v_plan
      using p_pattern, v_spaces, v_hidden, p_limit, p_boost_space, p_after_rank, p_after_at,
            p_after_id, p_after_type;
    v_sql := v_sql || case when v_sql = '' then '' else ' union all ' end || '('
      || case when (v_plan -> 0 -> 'Plan' ->> 'Total Cost')::float8 < v_cost then v_all
              else v_per_space end || ')';
  end loop;

  return query execute format(
    'select c.type, c.id, c.updated_at, c.rank from (%s) c
      order by c.rank, c.updated_at desc, c.id, c.type
      limit $4', v_sql)
    using p_pattern, v_spaces, v_hidden, p_limit, p_boost_space, p_after_rank, p_after_at,
          p_after_id, p_after_type;
end $$;

create or replace function list_trash(p_space uuid, p_section text default null, p_q text default null)
returns table (entity_type entity_type, id uuid, title text, deleted_at timestamptz, deleted_by uuid,
               section text, purge_at timestamptz)
language plpgsql stable set search_path = pg_catalog, public, pg_temp as $$
#variable_conflict use_column
declare
  v_like text;
begin
  if not has_role(p_space, 'viewer') then
    raise exception 'only members can list the trash' using errcode = '42501';
  end if;
  if p_section is not null and p_section not in ('inbox', 'projects', 'areas', 'resources', 'tasks', 'calendar') then
    raise exception 'list_trash: unknown section %', p_section using errcode = '22023';
  end if;
  if p_q is not null then
    v_like := '%' || replace(replace(replace(p_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;
  return query
    with entries as (
      select 'project'::entity_type as t, x.id, x.title, x.deleted_at, x.deleted_by, 'projects' as sec
        from projects x where x.space_id = p_space and x.deleted_at is not null
      union all
      select 'area'::entity_type, x.id, x.title, x.deleted_at, x.deleted_by, 'areas'
        from areas x where x.space_id = p_space and x.deleted_at is not null
      union all
      select 'folder'::entity_type, x.id, x.title, x.deleted_at, x.deleted_by, 'resources'
        from folders x where x.space_id = p_space and x.deleted_at is not null
      union all
      select 'document'::entity_type, x.id, x.title, x.deleted_at, x.deleted_by, trash_section(x.home)
        from documents x where x.space_id = p_space and x.deleted_at is not null and not x.dormant
      union all
      select 'task'::entity_type, x.id, x.title, x.deleted_at, x.deleted_by, trash_section(x.home)
        from tasks x where x.space_id = p_space and x.deleted_at is not null and not x.dormant
      union all
      select 'event'::entity_type, x.id, x.title, x.deleted_at, x.deleted_by, trash_section(x.home)
        from events x where x.space_id = p_space and x.deleted_at is not null and not x.dormant
      union all
      select 'inbox'::entity_type, x.id, x.title, x.deleted_at, x.deleted_by, trash_section(x.home)
        from inbox_entries x where x.space_id = p_space and x.deleted_at is not null and not x.dormant
    )
    select e.t, e.id, e.title, e.deleted_at, e.deleted_by, e.sec, e.deleted_at + interval '30 days'
      from entries e
     where (p_section is null or e.sec = p_section)
       and (v_like is null or e.title ilike v_like);
end $$;

create or replace function delete_forever(p_type entity_type, p_id uuid) returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_space uuid;
  v_deleted timestamptz;
  n int;
begin
  perform set_config('app.system_move', '', true);
  perform set_config('app.completing', '', true);   -- only complete_task / undo_task_completion set it
  if p_type is null or p_type = 'space' then
    raise exception 'delete_forever: % is not a content type', p_type using errcode = '22023';
  end if;
  -- the live row of the id only: the registry's kind is p_type (0006; a dormant row is never an entry)
  execute format('select x.space_id from %I x join entities e on e.id = x.id and e.kind = $2 where x.id = $1',
                 entity_table(p_type)) into v_space using p_id, p_type::text::entity_kind;
  perform trash_require_owner(v_space);
  execute format('select x.deleted_at from %I x join entities e on e.id = x.id and e.kind = $2 where x.id = $1 for update of x',
                 entity_table(p_type))
    into v_deleted using p_id, p_type::text::entity_kind;
  get diagnostics n = row_count;
  if n = 0 then
    raise exception 'not found' using errcode = 'P0002', constraint = 'not_found';
  end if;
  if v_deleted is null then
    raise exception 'not in the trash' using errcode = '55000', constraint = 'not_in_trash';
  end if;
  perform trash_remove_entry(p_type, p_id);
end $$;

create or replace function empty_trash(p_space uuid) returns table (deleted int, skipped jsonb)
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_r record;
  v_deleted timestamptz;
  v_title text;
  v_count int := 0;
  v_skipped jsonb := '[]';
  n int;
begin
  perform set_config('app.system_move', '', true);
  perform set_config('app.completing', '', true);   -- only complete_task / undo_task_completion set it
  perform trash_require_owner(p_space);
  for v_r in
    select 'project'::entity_type as t, x.id from projects x where x.space_id = p_space and x.deleted_at is not null
    union all select 'area', x.id from areas x where x.space_id = p_space and x.deleted_at is not null
    union all select 'folder', x.id from folders x where x.space_id = p_space and x.deleted_at is not null
    union all select 'document', x.id from documents x where x.space_id = p_space and x.deleted_at is not null and not x.dormant
    union all select 'task', x.id from tasks x where x.space_id = p_space and x.deleted_at is not null and not x.dormant
    union all select 'event', x.id from events x where x.space_id = p_space and x.deleted_at is not null and not x.dormant
    union all select 'inbox', x.id from inbox_entries x where x.space_id = p_space and x.deleted_at is not null and not x.dormant
    order by 1, 2
  loop
    execute format('select x.deleted_at, x.title from %I x join entities e on e.id = x.id and e.kind = $2
                     where x.id = $1 for update of x', entity_table(v_r.t))
      into v_deleted, v_title using v_r.id, v_r.t::text::entity_kind;
    get diagnostics n = row_count;
    if n = 0 then
      continue;
    end if;
    if v_deleted is null then
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('type', v_r.t, 'id', v_r.id, 'title', v_title));
      continue;
    end if;
    if trash_remove_entry(v_r.t, v_r.id) then
      v_count := v_count + 1;
    end if;
  end loop;
  return query select v_count, v_skipped;
end $$;

create or replace function purge_trash(p_older_than interval default interval '30 days') returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_cutoff timestamptz := now() - p_older_than;
  v_table text;
  v_type entity_type;
  v_r record;
  v_deleted timestamptz;
  n int;
begin
  perform set_config('app.system_move', '', true);
  perform set_config('app.completing', '', true);   -- only complete_task / undo_task_completion set it
  foreach v_table in array array['spaces', 'projects', 'areas', 'folders', 'documents', 'tasks', 'events',
                                 'inbox_entries'] loop
    v_type := case v_table when 'inbox_entries' then 'inbox' else rtrim(v_table, 's') end::entity_type;
    -- a dormant row is never trashed (CHECK <table>_dormant_check); the live row's kind is the table's
    -- (0006): spaces are not in the registry
    for v_r in execute format('select id from %I where deleted_at < $1 order by id', v_table)
                 using v_cutoff loop
      if v_table = 'spaces' then
        execute 'select deleted_at from spaces where id = $1 for update' into v_deleted using v_r.id;
      else
        execute format('select x.deleted_at from %I x join entities e on e.id = x.id and e.kind = $2
                         where x.id = $1 for update of x', v_table)
          into v_deleted using v_r.id, v_type::text::entity_kind;
      end if;
      get diagnostics n = row_count;
      if n = 0 or v_deleted is null or v_deleted >= v_cutoff then
        continue;
      end if;
      perform trash_remove_entry(v_type, v_r.id);
    end loop;
  end loop;
end $$;

create or replace function restore_revision(p_type entity_type, p_entity uuid, p_version int) returns int
language plpgsql set search_path = pg_catalog, public, pg_temp as $$
declare
  v_rev revisions;
  v_new int;
  v_gone boolean;
  n int;
begin
  select * into v_rev from revisions
   where entity_type = p_type and entity_id = p_entity and version = p_version;
  if v_rev.id is null or p_type = 'space' then
    raise exception 'revision not found' using errcode = 'P0002';
  end if;
  if not has_role(v_rev.space_id, 'editor') then
    raise exception 'only owner or editor can restore a version' using errcode = '42501';
  end if;
  -- an archived object is read only (c.2), also when the snapshot equals the current state
  if entity_state(p_type, p_entity) = 'archived' then
    raise exception 'archived objects are read only' using errcode = '55000', constraint = 'archived';
  end if;

  -- a document whose snapshot folder was deleted forever goes to the Inbox (tasks and events have
  -- no folder since 0008)
  v_gone := (p_type = 'document'
             and (v_rev.snapshot ->> 'folder_id') is not null
             and not folder_exists((v_rev.snapshot ->> 'folder_id')::uuid))
         or (p_type = 'folder'
             and (v_rev.snapshot ->> 'parent_id') is not null
             and not folder_exists((v_rev.snapshot ->> 'parent_id')::uuid));

  perform mark_restore(p_type, p_entity, p_version);

  if p_type = 'project' then
    update projects x set title = r.title, description = r.description, deadline = r.deadline,
           status = r.status, completed_at = r.completed_at,
           -- an active snapshot over a completed project: appended to the Active list, as reopen
           position = case when r.status = 'active' and x.status = 'completed'
                           then position_after((select max(p.position) filter (where is_valid_position(p.position))
                                                  from projects p
                                                 where p.space_id = x.space_id and p.status = 'active'))
                           else r.position end
      from jsonb_populate_record(null::projects, v_rev.snapshot) r
     where x.id = p_entity;
  elsif p_type = 'area' then
    update areas x set title = r.title, description = r.description, position = r.position
      from jsonb_populate_record(null::areas, v_rev.snapshot) r
     where x.id = p_entity;
  elsif p_type = 'folder' then
    update folders x set title = r.title,
           parent_id = case when v_gone then null else r.parent_id end, position = r.position
      from jsonb_populate_record(null::folders, v_rev.snapshot) r
     where x.id = p_entity;
  elsif p_type = 'document' then
    update documents d set title = r.title, home = case when v_gone then 'inbox' else r.home end,
           folder_id = case when v_gone then null else r.folder_id end, position = r.position
      from jsonb_populate_record(null::documents, v_rev.snapshot) r
     where d.id = p_entity and not d.dormant;
  elsif p_type = 'task' then
    update tasks t set title = r.title, description = r.description, status = r.status,
           priority = r.priority,
           assignee_id = case when r.assignee_id is not distinct from t.assignee_id
                                or member_key_share(t.space_id, r.assignee_id)
                              then r.assignee_id end,
           due_date = r.due_date, completed_at = r.completed_at, labels = r.labels,
           repeat_rule = r.repeat_rule, repeat_start = r.repeat_start,
           repeat_mode = coalesce(r.repeat_mode, t.repeat_mode),
           -- homes per kind (0008): a snapshot from Resources (a folder) restores into Tasks
           home = case when r.home = 'inbox' then 'inbox' else 'tasks' end::item_home,
           folder_id = null, position = r.position
      from jsonb_populate_record(null::tasks, v_rev.snapshot) r
     where t.id = p_entity and not t.dormant;
  elsif p_type = 'event' then
    update events e set title = r.title, description = r.description, all_day = r.all_day,
           start_local = r.start_local, end_local = r.end_local, start_date = r.start_date,
           end_date = r.end_date, timezone = r.timezone, rrule = r.rrule,
           exceptions = r.exceptions, location = r.location,
           reminders = r.reminders, attendee_ids = r.attendee_ids,
           -- homes per kind (0008): a snapshot from Resources (a folder) restores into the Calendar
           labels = r.labels, home = case when r.home = 'inbox' then 'inbox' else 'calendar' end::item_home,
           folder_id = null, position = r.position
      from jsonb_populate_record(null::events, v_rev.snapshot) r
     where e.id = p_entity and not e.dormant;
  elsif p_type = 'inbox' then
    -- inbox entries (0009): title, text, position; the home is always the Inbox
    update inbox_entries x set title = r.title, text = r.text, position = r.position
      from jsonb_populate_record(null::inbox_entries, v_rev.snapshot) r
     where x.id = p_entity and not x.dormant;
  else
    raise exception 'restore_revision: % is not restorable', p_type using errcode = '22023';
  end if;
  get diagnostics n = row_count;

  perform clear_restore_mark();

  if n = 0 then
    raise exception 'object not found' using errcode = 'P0002';
  end if;

  -- the version the restore wrote: the registry counter, which the row copies (ADR-035, 0006)
  select e.version into v_new from entities e where e.id = p_entity;
  return v_new;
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
    -- the item's live kind (0007; the registry, RLS: members); not an item kind: no such link end
    select e.kind::text::entity_type into v_target_type from entities e where e.id = v_target;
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
                   entity_table(v_owner_type), entity_table(v_target_type),
                   case when v_target_type in ('document', 'task', 'event', 'inbox') then ' and not dormant' else '' end)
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
             from (select entity_table(e.kind::text::entity_type) as t, l.item_id as id
                     from item_links l join entities e on e.id = l.item_id
                    where coalesce(l.project_id, l.area_id) = p_id) x
            order by x.id loop
    execute format('select 1 from %I where id = $1 and not dormant for update', r.t) using r.id;
  end loop;

  for r in select c.item_type, c.item_id, c.is_shared from archive_candidates(p_id) c order by c.item_id loop
    if r.is_shared then
      v_shared := v_shared + 1;
    elsif p_action = 'archive' then
      execute format('update %I set archived_at = now() where id = $1 and not dormant', entity_table(r.item_type))
        using r.item_id;
      get diagnostics n = row_count;
      v_affected := v_affected + n;
    elsif p_action = 'inbox' then
      execute format(
        'update %1$I x set home = ''inbox'', folder_id = null,
                position = position_after((select max(y.position) filter (where is_valid_position(y.position))
                                             from %1$I y where y.space_id = x.space_id and y.home = ''inbox''
                                              and not y.dormant))
          where x.id = $1 and x.home <> ''inbox'' and not x.dormant', entity_table(r.item_type))
        using r.item_id;
      get diagnostics n = row_count;
      v_affected := v_affected + n;
    end if;
  end loop;

  execute format('update %I set archived_at = now() where id = $1', v_table) using p_id;
  return query select v_affected, v_shared;
end $$;

-- Inbox entries (0009): the item triggers of documents, tasks and events (their names and order),
-- kind `inbox`, table inbox_entries. No t1_archived_place: an inbox entry never has a folder.
create trigger t0_entity before insert on inbox_entries for each row execute function entity_register('inbox');
create trigger t1_guard before update on inbox_entries for each row execute function guard_immutable();
create trigger t1_archived before update on inbox_entries for each row execute function archive_guard();
create trigger t2_archive before insert or update on inbox_entries for each row execute function archive_set_archived_by();
create trigger t2_home before insert or update on inbox_entries for each row execute function item_set_home_changed_at();
create trigger t2_trash before insert or update on inbox_entries for each row execute function trash_set_deleted_by();
create trigger t3_bump before insert on inbox_entries for each row execute function bump_version();
create trigger t3_bump_update before update on inbox_entries for each row when (not new.dormant) execute function bump_version();
create trigger t9_entity_gone after delete on inbox_entries for each row execute function entity_unregister();
create trigger t9_revision after insert on inbox_entries for each row execute function write_revision('inbox');
create trigger t9_revision_update after update on inbox_entries for each row when (not new.dormant) execute function write_revision('inbox');
create trigger t9_notify after insert or delete on inbox_entries for each row execute function notify_change('inbox');
create trigger t9_notify_update after update on inbox_entries for each row when (not new.dormant) execute function notify_change('inbox');
create constraint trigger t9_one_live after insert or update of dormant or delete on inbox_entries
  deferrable initially deferred for each row execute function entity_check_one_live();

-- ---------------------------------------------------------------- Row Level Security and grants
-- items (capture-classify.md 2.3 layer 1): members read, editors and owners write, never a dormant row
alter table inbox_entries enable row level security;
create policy inbox_entries_select on inbox_entries for select to organizer_app
  using (not dormant and has_role(space_id, 'viewer'));
create policy inbox_entries_insert on inbox_entries for insert to organizer_app
  with check (has_role(space_id, 'editor'));
create policy inbox_entries_update on inbox_entries for update to organizer_app
  using (not dormant and has_role(space_id, 'editor')) with check (not dormant and has_role(space_id, 'editor'));
grant select on inbox_entries to organizer_app;
grant insert (id, space_id, title, text, position) on inbox_entries to organizer_app;
grant update (id, space_id, title, text, position, deleted_at, archived_at)
  on inbox_entries to organizer_app;
