/**
 * TanStack Query keys of the content screens. Space-scoped lists start with `['space', spaceId, <list>]`
 * so a live update can invalidate a whole list family; single objects are `[<kind>, id]`.
 */
export type ListName =
  | 'projects'
  | 'areas'
  | 'tasks'
  | 'counts'
  | 'members'
  | 'documents'
  | 'events'
  | 'agenda'
  | 'calendar'
  | 'inbox'
  | 'resources'
  | 'folders'
  | 'archive'
  | 'trash';

export const spaceKey = (spaceId: string) => ['space', spaceId] as const;
export const listKey = (spaceId: string, list: ListName) => ['space', spaceId, list] as const;
export const entityKey = (kind: string, id: string) => [kind, id] as const;
/**
 * The link list of a project or area page (`GET /api/projects|areas/:id/links`); the space is part
 * of the key so a live event invalidates only the lists of its own space.
 */
export const linksKey = (kind: 'project' | 'area', id: string, spaceId: string) =>
  [kind, id, 'links', spaceId] as const;
/** Mutation key of a change to one entity: a live event for it is not applied while one is pending. */
export const entityMutationKey = (kind: string, id: string) => ['entity', kind, id] as const;

/**
 * The live kind of an item id as last learnt (`entity.kind_changed`, a type change made here, a
 * resolve): an open panel or document page of another kind switches to it in place (CC-05 c3).
 */
export const itemKindKey = (id: string) => ['itemKind', id] as const;
