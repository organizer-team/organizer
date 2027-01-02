import type { ApiClient, EntityLink } from '@organizer/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ApiContext } from './context.tsx';
import { agendaKey, linksKey } from './keys.ts';
import {
  useCreateLink,
  useCreateLinksBatch,
  useDeleteLink,
  useEntityLinks,
  useUpdateLink,
} from './links.ts';

const SPACE_ID = '00000000-0000-4000-8000-000000000001';
const SOURCE_ID = '00000000-0000-4000-8000-000000000010';
const TARGET_ID = '00000000-0000-4000-8000-000000000011';
const LINK_ID = '00000000-0000-4000-8000-000000000060';
const USER_ID = '00000000-0000-4000-8000-0000000000aa';

function sampleLink(overrides: Partial<EntityLink> = {}): EntityLink {
  return {
    id: LINK_ID,
    spaceId: SPACE_ID,
    sourceId: SOURCE_ID,
    targetId: TARGET_ID,
    position: 'a0',
    createdBy: USER_ID,
    createdAt: '2027-01-01T00:00:00.000Z',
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

describe('links API hooks', () => {
  it('lists, creates, batches, patches, and deletes entity links', async () => {
    const link = sampleLink();
    const listEntityLinks = vi.fn(async () => ({ links: [link] }));
    const createLink = vi.fn(async () => link);
    const createLinksBatch = vi.fn(async () => ({ links: [link] }));
    const patchLink = vi.fn(async () => sampleLink({ position: 'a1' }));
    const deleteLink = vi.fn(async () => undefined);

    const { qc, wrapper } = setup({
      listEntityLinks,
      createLink,
      createLinksBatch,
      patchLink,
      deleteLink,
    });
    qc.setQueryData(linksKey(TARGET_ID), { links: [] });
    qc.setQueryData(agendaKey(SPACE_ID, { tz: 'UTC' }), {});

    const { result } = renderHook(
      () => ({
        list: useEntityLinks(SOURCE_ID),
        create: useCreateLink(),
        batch: useCreateLinksBatch(),
        update: useUpdateLink(),
        del: useDeleteLink({ sourceId: SOURCE_ID, targetId: TARGET_ID, spaceId: SPACE_ID }),
      }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.list.isSuccess).toBe(true));
    expect(result.current.list.data?.links).toEqual([link]);

    await act(async () => {
      await result.current.create.mutateAsync({ sourceId: SOURCE_ID, targetId: TARGET_ID });
      await result.current.batch.mutateAsync({
        links: [{ sourceId: SOURCE_ID, targetId: TARGET_ID }],
      });
      await result.current.update.mutateAsync({ id: LINK_ID, body: { position: 'a1' } });
      await result.current.del.mutateAsync(LINK_ID);
    });

    expect(createLink).toHaveBeenCalledWith({ sourceId: SOURCE_ID, targetId: TARGET_ID });
    expect(createLinksBatch).toHaveBeenCalledWith({
      links: [{ sourceId: SOURCE_ID, targetId: TARGET_ID }],
    });
    expect(patchLink).toHaveBeenCalledWith(LINK_ID, { position: 'a1' });
    expect(deleteLink).toHaveBeenCalledWith(LINK_ID);
    await waitFor(() => expect(listEntityLinks.mock.calls.length).toBeGreaterThan(1));
    expect(qc.getQueryState(linksKey(TARGET_ID))?.isInvalidated).toBe(true);
    expect(qc.getQueryState(agendaKey(SPACE_ID, { tz: 'UTC' }))?.isInvalidated).toBe(true);
  });
});
