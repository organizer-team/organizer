-- 0003 (2026-12-26): per-column partial indexes on the link targets. Under RLS the planner cannot use
-- item_links_target_idx (an index on coalesce(), which it treats as leaky), so the Inbox and Tasks-view
-- link queries filter by the target column (`= any`, leakproof) and use these.
create index item_links_document_idx on item_links (document_id) where document_id is not null;
create index item_links_task_idx on item_links (task_id) where task_id is not null;
create index item_links_event_idx on item_links (event_id) where event_id is not null;
