import type { ApiClient, RegistryEntity } from '@organizer/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ApiContext } from './context.tsx';
import {
  useArchive,
  useArchiveEntity,
  useCreateEntity,
  useDeleteEntity,
  useDeleteEntityForever,
  useEmptyTrash,
  useEntities,
  useEntity,
  useEntityRevisionContent,
  useEntityRevisions,
  useMoveEntity,
  useResolveItems,
  useRestoreEntity,
  useRestoreEntityRevision,
  useSearch,
  useTrash,
  useUnarchiveEntity,
  useUpdateEntity,
} from './entities.ts';
import { archiveKey, entitiesKey, entityKey, trashKey } from './keys.ts';

const SPACE_ID = '00000000-0000-4000-8000-000000000001';
const ENTITY_ID = '00000000-0000-4000-8000-000000000010';
const USER_ID = '00000000-0000-4000-8000-0000000000aa';

function sampleEntity(overrides: Partial<RegistryEntity> = {}): RegistryEntity {
  return {
    id: ENTITY_ID,
    spaceId: SPACE_ID,
    parentId: null,
    paraRole: 'inbox',
    title: 'Sample entity',
    description: '',
    position: 'a0',
    column: 0,
    homeChangedAt: '2027-01-01T00:00:00.000Z',
    activityAt: '2027-01-01T00:00:00.000Z',
    hasDoc: false,
    contentText: null,
    contentUpdatedAt: null,
    isTask: false,
    task: null,
    event: null,
    project: null,
    version: 1,
    createdAt: '2027-01-01T00:00:00.000Z',
    createdBy: USER_ID,
    updatedAt: '2027-01-01T00:00:00.000Z',
    updatedBy: USER_ID,
    archivedAt: null,
    archivedBy: null,
    deletedAt: null,
    deletedBy: null,
    ...overrides,
  };
}

function setup(apiOverrides: Partial<ApiClient> = {}) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const api = apiOverrides as ApiClient;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ApiContext.Provider value={api}>
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    </ApiContext.Provider>
  );
  return { qc, wrapper };
}

describe('entities API hooks', () => {
  it('useEntities fetches paginated list', async () => {
    const entity = sampleEntity();
    const listEntities = vi.fn(async () => ({ items: [entity], nextCursor: 'cur-2' }));
    const { wrapper } = setup({ listEntities });
    const { result } = renderHook(() => useEntities(SPACE_ID, { paraRole: 'inbox' }), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(listEntities).toHaveBeenCalledWith(SPACE_ID, { paraRole: 'inbox' });
    expect(result.current.data?.pages[0]?.items).toEqual([entity]);
    expect(result.current.hasNextPage).toBe(true);
  });

  it('useEntity fetches single entity', async () => {
    const entity = sampleEntity();
    const getEntity = vi.fn(async () => entity);
    const { wrapper } = setup({ getEntity });
    const { result } = renderHook(() => useEntity(ENTITY_ID), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(getEntity).toHaveBeenCalledWith(ENTITY_ID);
    expect(result.current.data).toEqual(entity);
  });

  it('useCreateEntity caches entity and invalidates lists', async () => {
    const created = sampleEntity({ title: 'New' });
    const createEntity = vi.fn(async () => created);
    const { qc, wrapper } = setup({ createEntity });
    qc.setQueryData(entitiesKey(SPACE_ID, {}), { pages: [], pageParams: [] });
    const { result } = renderHook(() => useCreateEntity(SPACE_ID), { wrapper });
    act(() => result.current.mutate({ title: 'New' }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(qc.getQueryData(entityKey(ENTITY_ID))).toEqual(created);
    expect(qc.getQueryState(entitiesKey(SPACE_ID, {}))?.isInvalidated).toBe(true);
  });

  it('useUpdateEntity patches entity and updates cache', async () => {
    const updated = sampleEntity({ title: 'Renamed', version: 2 });
    const patchEntity = vi.fn(async () => updated);
    const { qc, wrapper } = setup({ patchEntity });
    const { result } = renderHook(() => useUpdateEntity(ENTITY_ID), { wrapper });
    act(() => result.current.mutate({ baseVersion: 1, title: 'Renamed' }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(patchEntity).toHaveBeenCalledWith(ENTITY_ID, { baseVersion: 1, title: 'Renamed' });
    expect(qc.getQueryData(entityKey(ENTITY_ID))).toEqual(updated);
  });

  it('useMoveEntity, useArchiveEntity, useUnarchiveEntity, useDeleteEntity, useRestoreEntity', async () => {
    const moved = sampleEntity({ paraRole: 'project', version: 2 });
    const archived = sampleEntity({ archivedAt: '2027-01-02T00:00:00.000Z', version: 3 });
    const unarchived = sampleEntity({ archivedAt: null, version: 4 });
    const deleted = sampleEntity({ deletedAt: '2027-01-02T00:00:00.000Z', version: 5 });
    const restored = sampleEntity({ deletedAt: null, version: 6 });
    const moveEntity = vi.fn(async () => moved);
    const archiveEntity = vi.fn(async () => archived);
    const unarchiveEntity = vi.fn(async () => unarchived);
    const deleteEntity = vi.fn(async () => deleted);
    const restoreEntity = vi.fn(async () => restored);
    const { qc, wrapper } = setup({
      moveEntity,
      archiveEntity,
      unarchiveEntity,
      deleteEntity,
      restoreEntity,
    });
    qc.setQueryData(archiveKey(SPACE_ID, {}), { pages: [], pageParams: [] });
    qc.setQueryData(trashKey(SPACE_ID, {}), { pages: [], pageParams: [] });

    const { result } = renderHook(
      () => ({
        move: useMoveEntity(ENTITY_ID),
        archive: useArchiveEntity(ENTITY_ID),
        unarchive: useUnarchiveEntity(ENTITY_ID),
        del: useDeleteEntity(ENTITY_ID),
        restore: useRestoreEntity(ENTITY_ID),
      }),
      { wrapper },
    );

    await act(async () => {
      await result.current.move.mutateAsync({ baseVersion: 1, paraRole: 'project' });
      await result.current.archive.mutateAsync({ baseVersion: 2 });
      await result.current.unarchive.mutateAsync({ baseVersion: 3 });
      await result.current.del.mutateAsync({ baseVersion: 4 });
      await result.current.restore.mutateAsync({ baseVersion: 5 });
    });

    expect(moveEntity).toHaveBeenCalledWith(ENTITY_ID, { baseVersion: 1, paraRole: 'project' });
    expect(archiveEntity).toHaveBeenCalledWith(ENTITY_ID, { baseVersion: 2 });
    expect(unarchiveEntity).toHaveBeenCalledWith(ENTITY_ID, { baseVersion: 3 });
    expect(deleteEntity).toHaveBeenCalledWith(ENTITY_ID, { baseVersion: 4 });
    expect(restoreEntity).toHaveBeenCalledWith(ENTITY_ID, { baseVersion: 5 });
    expect(qc.getQueryData(entityKey(ENTITY_ID))).toEqual(restored);
    expect(qc.getQueryState(archiveKey(SPACE_ID, {}))?.isInvalidated).toBe(true);
    expect(qc.getQueryState(trashKey(SPACE_ID, {}))?.isInvalidated).toBe(true);
  });

  it('useDeleteEntityForever removes entity from cache', async () => {
    const deleteEntityForever = vi.fn(async () => undefined);
    const { qc, wrapper } = setup({ deleteEntityForever });
    qc.setQueryData(entityKey(ENTITY_ID), sampleEntity());
    const { result } = renderHook(() => useDeleteEntityForever(SPACE_ID), { wrapper });
    await act(async () => {
      await result.current.mutateAsync(ENTITY_ID);
    });
    expect(deleteEntityForever).toHaveBeenCalledWith(ENTITY_ID);
    expect(qc.getQueryData(entityKey(ENTITY_ID))).toBeUndefined();
  });

  it('revisions, archive, trash, search, and resolve hooks call ApiClient', async () => {
    const listEntityRevisions = vi.fn(async () => ({ items: [], nextCursor: null }));
    const getEntityRevisionContent = vi.fn(async () => ({
      entityId: ENTITY_ID,
      version: 1,
      content: [],
    }));
    const restoreEntityRevision = vi.fn(async () => sampleEntity({ version: 2 }));
    const listArchive = vi.fn(async () => ({ items: [], nextCursor: null }));
    const listTrash = vi.fn(async () => ({ items: [], nextCursor: null }));
    const emptyTrash = vi.fn(async () => ({ deletedCount: 2 }));
    const search = vi.fn(async () => ({ items: [], nextCursor: null }));
    const resolveItems = vi.fn(async () => ({ items: [] }));

    const { wrapper } = setup({
      listEntityRevisions,
      getEntityRevisionContent,
      restoreEntityRevision,
      listArchive,
      listTrash,
      emptyTrash,
      search,
      resolveItems,
    });

    const { result } = renderHook(
      () => ({
        revs: useEntityRevisions(ENTITY_ID),
        revContent: useEntityRevisionContent(ENTITY_ID, 1),
        restoreRev: useRestoreEntityRevision(ENTITY_ID),
        archive: useArchive(SPACE_ID),
        trash: useTrash(SPACE_ID),
        empty: useEmptyTrash(SPACE_ID),
        search: useSearch({ q: 'hello' }),
        resolve: useResolveItems(),
      }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.revs.isSuccess).toBe(true);
      expect(result.current.revContent.isSuccess).toBe(true);
      expect(result.current.archive.isSuccess).toBe(true);
      expect(result.current.trash.isSuccess).toBe(true);
      expect(result.current.search.isSuccess).toBe(true);
    });

    await act(async () => {
      await result.current.restoreRev.mutateAsync({ version: 1, body: { baseVersion: 1 } });
      await result.current.empty.mutateAsync();
      await result.current.resolve.mutateAsync({ ids: [ENTITY_ID] });
    });

    expect(restoreEntityRevision).toHaveBeenCalledWith(ENTITY_ID, 1, { baseVersion: 1 });
    expect(emptyTrash).toHaveBeenCalledWith(SPACE_ID);
    expect(resolveItems).toHaveBeenCalledWith({ ids: [ENTITY_ID] });
  });
});
