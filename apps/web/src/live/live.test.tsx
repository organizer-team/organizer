import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { spacesKey } from '../api/hooks.ts';
import {
  activityKey,
  agendaKey,
  archiveKey,
  calendarRangeKey,
  calendarsKey,
  entitiesKey,
  entityKey,
  entityMutationKey,
  entityTaskExecutionLogsKey,
  entityTaskInstancesKey,
  invitesKey,
  linksKey,
  membersKey,
  searchKey,
  taskExecutionLogsKey,
  taskInstancesKey,
  taskStatusesKey,
  trashKey,
} from '../api/keys.ts';
import {
  LiveContext,
  applyLiveMessage,
  onLiveMessage,
  resetLiveState,
  useLiveState,
  useLiveUpdates,
  type LiveHandlers,
} from './live.ts';

const SPACE_ID = '00000000-0000-4000-8000-000000000001';
const ENTITY_ID = '00000000-0000-4000-8000-000000000010';
const CAL_ID = '00000000-0000-4000-8000-000000000020';
const STATUS_ID = '00000000-0000-4000-8000-000000000030';
const INSTANCE_ID = '00000000-0000-4000-8000-000000000040';
const LINK_ID = '00000000-0000-4000-8000-000000000060';
const ME_ID = '00000000-0000-4000-8000-0000000000aa';

afterEach(() => resetLiveState());

function createQc() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function stale(qc: QueryClient, key: readonly unknown[]) {
  return qc.getQueryState(key)?.isInvalidated ?? false;
}

describe('applyLiveMessage', () => {
  it('registry.updated invalidates entity, lists, archive, trash, agenda, calendar, taskInstances, activity, search', () => {
    const qc = createQc();
    const keys = [
      entitiesKey(SPACE_ID, { paraRole: 'inbox' }),
      entityKey(ENTITY_ID),
      archiveKey(SPACE_ID, {}),
      trashKey(SPACE_ID, {}),
      agendaKey(SPACE_ID, { tz: 'UTC' }),
      calendarRangeKey(SPACE_ID, { from: '2027-01-01', to: '2027-01-08', tz: 'UTC' }),
      taskInstancesKey(SPACE_ID, {}),
      activityKey(SPACE_ID, {}),
      searchKey({ q: 'test' }),
    ];
    for (const k of keys) qc.setQueryData(k, { id: ENTITY_ID, version: 1 });

    applyLiveMessage(
      qc,
      { type: 'registry.updated', id: ENTITY_ID, spaceId: SPACE_ID, version: 2 },
      { meId: ME_ID },
    );

    for (const k of keys) expect(stale(qc, k)).toBe(true);
  });

  it('registry.content invalidates only that entity', () => {
    const qc = createQc();
    qc.setQueryData(entityKey(ENTITY_ID), { id: ENTITY_ID, version: 1 });
    qc.setQueryData(entitiesKey(SPACE_ID, {}), { pages: [], pageParams: [] });

    applyLiveMessage(
      qc,
      {
        type: 'registry.content',
        id: ENTITY_ID,
        spaceId: SPACE_ID,
        contentUpdatedAt: '2027-01-02T10:00:00.000Z',
      },
      { meId: ME_ID },
    );

    expect(stale(qc, entityKey(ENTITY_ID))).toBe(true);
    expect(stale(qc, entitiesKey(SPACE_ID, {}))).toBe(false);
  });

  it('skips registry.updated while a mutation of that entity is pending', async () => {
    const qc = createQc();
    qc.setQueryData(entityKey(ENTITY_ID), { id: ENTITY_ID, version: 1 });
    let release!: () => void;
    const m = qc.getMutationCache().build(qc, {
      mutationKey: entityMutationKey(ENTITY_ID),
      mutationFn: () => new Promise<void>((r) => (release = r)),
    });
    const running = m.execute(undefined);
    await waitFor(() => expect(qc.isMutating()).toBe(1));

    applyLiveMessage(
      qc,
      { type: 'registry.updated', id: ENTITY_ID, spaceId: SPACE_ID, version: 5 },
      { meId: ME_ID },
    );
    expect(stale(qc, entityKey(ENTITY_ID))).toBe(false);

    release();
    await running;
  });

  it('skips registry.updated when cached version is already >= event version', () => {
    const qc = createQc();
    qc.setQueryData(entityKey(ENTITY_ID), { id: ENTITY_ID, version: 4 });

    applyLiveMessage(
      qc,
      { type: 'registry.updated', id: ENTITY_ID, spaceId: SPACE_ID, version: 4 },
      { meId: ME_ID },
    );
    expect(stale(qc, entityKey(ENTITY_ID))).toBe(false);

    applyLiveMessage(
      qc,
      { type: 'registry.updated', id: ENTITY_ID, spaceId: SPACE_ID, version: 5 },
      { meId: ME_ID },
    );
    expect(stale(qc, entityKey(ENTITY_ID))).toBe(true);
  });

  it('calendar.* invalidates calendars, calendarRange, and agenda', () => {
    const qc = createQc();
    qc.setQueryData(calendarsKey(SPACE_ID), { calendars: [] });
    qc.setQueryData(
      calendarRangeKey(SPACE_ID, { from: '2027-01-01', to: '2027-01-08', tz: 'UTC' }),
      {},
    );
    qc.setQueryData(agendaKey(SPACE_ID, { tz: 'UTC' }), {});

    applyLiveMessage(
      qc,
      { type: 'calendar.updated', id: CAL_ID, spaceId: SPACE_ID, version: null },
      { meId: ME_ID },
    );

    expect(stale(qc, calendarsKey(SPACE_ID))).toBe(true);
    expect(
      stale(qc, calendarRangeKey(SPACE_ID, { from: '2027-01-01', to: '2027-01-08', tz: 'UTC' })),
    ).toBe(true);
    expect(stale(qc, agendaKey(SPACE_ID, { tz: 'UTC' }))).toBe(true);
  });

  it('task_status.* invalidates taskStatuses, taskInstances, and agenda', () => {
    const qc = createQc();
    qc.setQueryData(taskStatusesKey(SPACE_ID), { statuses: [] });
    qc.setQueryData(taskInstancesKey(SPACE_ID, {}), { pages: [], pageParams: [] });
    qc.setQueryData(agendaKey(SPACE_ID, { tz: 'UTC' }), {});

    applyLiveMessage(
      qc,
      { type: 'task_status.created', id: STATUS_ID, spaceId: SPACE_ID, version: null },
      { meId: ME_ID },
    );

    expect(stale(qc, taskStatusesKey(SPACE_ID))).toBe(true);
    expect(stale(qc, taskInstancesKey(SPACE_ID, {}))).toBe(true);
    expect(stale(qc, agendaKey(SPACE_ID, { tz: 'UTC' }))).toBe(true);
  });

  it('task_instance.* invalidates space and entity taskInstances, executionLogs, agenda, calendar, activity', () => {
    const qc = createQc();
    qc.setQueryData(taskInstancesKey(SPACE_ID, {}), { pages: [], pageParams: [] });
    qc.setQueryData(entityTaskInstancesKey(ENTITY_ID, {}), { pages: [], pageParams: [] });
    qc.setQueryData(taskExecutionLogsKey(SPACE_ID, {}), { pages: [], pageParams: [] });
    qc.setQueryData(entityTaskExecutionLogsKey(ENTITY_ID, {}), { pages: [], pageParams: [] });
    qc.setQueryData(agendaKey(SPACE_ID, { tz: 'UTC' }), {});
    qc.setQueryData(
      calendarRangeKey(SPACE_ID, { from: '2027-01-01', to: '2027-01-08', tz: 'UTC' }),
      {},
    );
    qc.setQueryData(activityKey(SPACE_ID, {}), { pages: [], pageParams: [] });

    applyLiveMessage(
      qc,
      { type: 'task_instance.updated', id: INSTANCE_ID, spaceId: SPACE_ID, version: 2 },
      { meId: ME_ID },
    );

    expect(stale(qc, taskInstancesKey(SPACE_ID, {}))).toBe(true);
    expect(stale(qc, entityTaskInstancesKey(ENTITY_ID, {}))).toBe(true);
    expect(stale(qc, taskExecutionLogsKey(SPACE_ID, {}))).toBe(true);
    expect(stale(qc, entityTaskExecutionLogsKey(ENTITY_ID, {}))).toBe(true);
    expect(stale(qc, agendaKey(SPACE_ID, { tz: 'UTC' }))).toBe(true);
    expect(
      stale(qc, calendarRangeKey(SPACE_ID, { from: '2027-01-01', to: '2027-01-08', tz: 'UTC' })),
    ).toBe(true);
    expect(stale(qc, activityKey(SPACE_ID, {}))).toBe(true);
  });

  it('link.* invalidates entity links and agenda', () => {
    const qc = createQc();
    qc.setQueryData(linksKey(ENTITY_ID), { links: [] });
    qc.setQueryData(agendaKey(SPACE_ID, { tz: 'UTC' }), {});

    applyLiveMessage(
      qc,
      { type: 'link.created', id: LINK_ID, spaceId: SPACE_ID, version: null },
      { meId: ME_ID },
    );

    expect(stale(qc, linksKey(ENTITY_ID))).toBe(true);
    expect(stale(qc, agendaKey(SPACE_ID, { tz: 'UTC' }))).toBe(true);
  });

  it('member.created for me clears revoked spaces and invalidates spaces and members', () => {
    const qc = createQc();
    qc.setQueryData(spacesKey, []);
    qc.setQueryData(membersKey(SPACE_ID), []);
    qc.setQueryData(invitesKey(SPACE_ID), []);

    applyLiveMessage(qc, { type: 'access_revoked', spaceId: SPACE_ID }, { meId: ME_ID });
    expect(stale(qc, spacesKey)).toBe(true);

    applyLiveMessage(
      qc,
      { type: 'member.created', id: ME_ID, spaceId: SPACE_ID, version: null },
      { meId: ME_ID },
    );
    expect(stale(qc, membersKey(SPACE_ID))).toBe(true);

    applyLiveMessage(
      qc,
      { type: 'invite.created', id: LINK_ID, spaceId: SPACE_ID, version: null },
      { meId: ME_ID },
    );
    expect(stale(qc, invitesKey(SPACE_ID))).toBe(true);
  });
});

describe('useLiveUpdates', () => {
  it('connects, updates status, forwards messages, and stops on unmount', () => {
    const qc = createQc();
    const ref: { h: LiveHandlers | null; stopped: boolean } = { h: null, stopped: false };
    const connector = (h: LiveHandlers) => {
      ref.h = h;
      return () => {
        ref.stopped = true;
      };
    };
    const listener = vi.fn();
    const unsub = onLiveMessage(listener);

    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>
        <LiveContext.Provider value={connector}>{children}</LiveContext.Provider>
      </QueryClientProvider>
    );

    const { result, unmount } = renderHook(
      () => ({ status: useLiveUpdates(), state: useLiveState() }),
      { wrapper },
    );

    expect(result.current.status).toBe('connecting');
    act(() => ref.h!.onStatus('connected'));
    expect(result.current.status).toBe('connected');

    act(() => ref.h!.onMessage({ type: 'access_revoked', spaceId: SPACE_ID }));
    expect(result.current.state.revoked.has(SPACE_ID)).toBe(true);
    expect(listener).toHaveBeenCalledWith({ type: 'access_revoked', spaceId: SPACE_ID });

    unmount();
    unsub();
    expect(ref.stopped).toBe(true);
  });
});
