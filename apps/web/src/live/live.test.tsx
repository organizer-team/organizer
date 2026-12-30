import { act, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProviders, createQueryClient } from '../App.tsx';
import { taskCompletionsKey } from '../api/completions.ts';
import { spacesKey } from '../api/hooks.ts';
import { entityKey, entityMutationKey, itemKindKey, linksKey, listKey } from '../api/keys.ts';
import {
  fakeApi,
  fakeSession,
  personalSpace,
  sampleMe,
  sampleSpaces,
  seededQueryClient,
} from '../fixtures.ts';
import { routes } from '../routes.tsx';
import { mockMatchMedia } from '../test-media.ts';
import { project } from '../test/para-fixtures.ts';
import { applyLiveMessage, resetLiveState, type LiveHandlers } from './live.ts';

const S = personalSpace.id;
const P = project(1).id;

afterEach(() => resetLiveState());

function stale(qc: ReturnType<typeof createQueryClient>, key: readonly unknown[]) {
  return qc.getQueryState(key)?.isInvalidated ?? false;
}

describe('applyLiveMessage', () => {
  it('a project change invalidates the lists, the counts and its page', () => {
    const qc = createQueryClient();
    qc.setQueryData([...listKey(S, 'projects'), { sort: 'manual' }], { pages: [], pageParams: [] });
    qc.setQueryData([...listKey(S, 'areas'), {}], { pages: [], pageParams: [] });
    qc.setQueryData(entityKey('project', P), project(1));
    qc.setQueryData([...listKey(S, 'counts')], {
      inbox: 1,
      inboxReady: 0,
      projects: 1,
      areas: 0,
      tasks: 0,
    });
    applyLiveMessage(
      qc,
      { type: 'project.updated', id: P, spaceId: S, version: 2 },
      { meId: undefined },
    );
    expect(stale(qc, [...listKey(S, 'projects'), { sort: 'manual' }])).toBe(true);
    expect(stale(qc, [...listKey(S, 'areas'), {}])).toBe(true);
    expect(stale(qc, entityKey('project', P))).toBe(true);
    // the sidebar counts active projects and areas
    expect(stale(qc, listKey(S, 'counts'))).toBe(true);
  });

  it('a task change refreshes counts and the cards', () => {
    const qc = createQueryClient();
    qc.setQueryData(listKey(S, 'counts'), { inbox: 1 });
    qc.setQueryData([...listKey(S, 'projects'), {}], { pages: [], pageParams: [] });
    applyLiveMessage(
      qc,
      { type: 'task.created', id: P, spaceId: S, version: 1 },
      { meId: undefined },
    );
    expect(stale(qc, listKey(S, 'counts'))).toBe(true);
    expect(stale(qc, [...listKey(S, 'projects'), {}])).toBe(true);
  });

  it('a folder change refreshes the counts and the Tasks view', () => {
    const qc = createQueryClient();
    qc.setQueryData(listKey(S, 'counts'), { inbox: 1 });
    qc.setQueryData([...listKey(S, 'tasks'), {}], { pages: [], pageParams: [] });
    applyLiveMessage(
      qc,
      { type: 'folder.deleted', id: P, spaceId: S, version: 2 },
      { meId: undefined },
    );
    expect(stale(qc, listKey(S, 'counts'))).toBe(true);
    expect(stale(qc, [...listKey(S, 'tasks'), {}])).toBe(true);
  });

  it('own edit: skipped while a mutation of that entity is pending', async () => {
    const qc = createQueryClient();
    const key = [...listKey(S, 'projects'), {}];
    qc.setQueryData(key, {
      pages: [{ items: [project(1)], nextCursor: null }],
      pageParams: [null],
    });
    let release!: () => void;
    const m = qc.getMutationCache().build(qc, {
      mutationKey: entityMutationKey('project', P),
      mutationFn: () => new Promise<void>((r) => (release = r)),
    });
    const running = m.execute(undefined);
    await waitFor(() => expect(qc.isMutating()).toBe(1));
    applyLiveMessage(
      qc,
      { type: 'project.updated', id: P, spaceId: S, version: 5 },
      { meId: undefined },
    );
    expect(stale(qc, key)).toBe(false);
    release();
    await running;
  });

  it('own edit: skipped when every cached copy already has a newer version', () => {
    const qc = createQueryClient();
    const key = [...listKey(S, 'projects'), {}];
    qc.setQueryData(key, {
      pages: [{ items: [project(1, { version: 4 })], nextCursor: null }],
      pageParams: [null],
    });
    applyLiveMessage(
      qc,
      { type: 'project.updated', id: P, spaceId: S, version: 3 },
      { meId: undefined },
    );
    expect(stale(qc, key)).toBe(false);
    applyLiveMessage(
      qc,
      { type: 'project.updated', id: P, spaceId: S, version: 5 },
      { meId: undefined },
    );
    expect(stale(qc, key)).toBe(true);
  });

  it('a card column move (no new version, 0011) of a project or area still refetches the lists', () => {
    const qc = createQueryClient();
    const key = [...listKey(S, 'projects'), { sort: 'manual' }];
    qc.setQueryData(key, {
      pages: [{ items: [project(1, { version: 4 })], nextCursor: null }],
      pageParams: [null],
    });
    applyLiveMessage(
      qc,
      { type: 'project.updated', id: P, spaceId: S, version: 4 },
      { meId: undefined },
    );
    expect(stale(qc, key)).toBe(true);
  });

  it('an item change refreshes the link lists of project and area pages', () => {
    const qc = createQueryClient();
    const projectLinks = linksKey('project', P, S);
    const areaLinks = linksKey('area', P, S);
    qc.setQueryData(projectLinks, { areas: [], items: [], hiddenArchivedCount: 0 });
    qc.setQueryData(areaLinks, { projects: [], items: [], hiddenArchivedCount: 0 });
    applyLiveMessage(
      qc,
      { type: 'task.deleted', id: project(9).id, spaceId: S, version: 3 },
      { meId: undefined },
    );
    expect(stale(qc, projectLinks)).toBe(true);
    expect(stale(qc, areaLinks)).toBe(true);
  });

  it('entity.kind_changed refreshes every item list and the counts and drops the old kind', () => {
    const qc = createQueryClient();
    const id = project(7).id;
    qc.setQueryData(listKey(S, 'counts'), { inbox: 1 });
    qc.setQueryData([...listKey(S, 'tasks'), {}], { pages: [], pageParams: [] });
    qc.setQueryData([...listKey(S, 'inbox'), {}], { pages: [], pageParams: [] });
    qc.setQueryData([...listKey(S, 'documents'), {}], { pages: [], pageParams: [] });
    qc.setQueryData(linksKey('project', P, S), { areas: [], items: [], hiddenArchivedCount: 0 });
    qc.setQueryData(entityKey('task', id), { id });
    qc.setQueryData(entityKey('document', id), { id });
    applyLiveMessage(
      qc,
      { type: 'entity.kind_changed', id, spaceId: S, kind: 'document', version: 5 },
      { meId: undefined },
    );
    for (const key of [
      listKey(S, 'counts'),
      [...listKey(S, 'tasks'), {}],
      [...listKey(S, 'inbox'), {}],
      [...listKey(S, 'documents'), {}],
      linksKey('project', P, S),
      entityKey('document', id),
    ])
      expect(stale(qc, key)).toBe(true);
    expect(qc.getQueryData(entityKey('task', id))).toBeUndefined();
    // an open panel or document page of this id switches to the new kind in place (CC-05 c3)
    expect(qc.getQueryData(itemKindKey(id))).toBe('document');
  });

  it("task.updated refreshes that task's completions (the undo line and the Agenda mark)", () => {
    const qc = createQueryClient();
    const id = project(9).id;
    const key = taskCompletionsKey(id);
    const other = taskCompletionsKey(project(8).id);
    qc.setQueryData(key, { items: [], nextCursor: null });
    qc.setQueryData(other, { items: [], nextCursor: null });
    applyLiveMessage(qc, { type: 'task.updated', id, spaceId: S, version: 3 }, { meId: undefined });
    expect(stale(qc, key)).toBe(true);
    expect(stale(qc, other)).toBe(false);
  });

  it('an item change refreshes link lists of its own space only', () => {
    const qc = createQueryClient();
    const other = sampleSpaces[1]!.id;
    const own = linksKey('project', P, S);
    const foreign = linksKey('project', project(3).id, other);
    qc.setQueryData(own, { areas: [], items: [], hiddenArchivedCount: 0 });
    qc.setQueryData(foreign, { areas: [], items: [], hiddenArchivedCount: 0 });
    applyLiveMessage(
      qc,
      { type: 'task.updated', id: project(9).id, spaceId: S, version: 3 },
      { meId: undefined },
    );
    expect(stale(qc, own)).toBe(true);
    expect(stale(qc, foreign)).toBe(false);
  });

  it('a project change refreshes area link lists; an area change project link lists', () => {
    const qc = createQueryClient();
    const projectLinks = linksKey('project', project(2).id, S);
    const areaLinks = linksKey('area', P, S);
    qc.setQueryData(projectLinks, { areas: [], items: [], hiddenArchivedCount: 0 });
    qc.setQueryData(areaLinks, { projects: [], items: [], hiddenArchivedCount: 0 });
    applyLiveMessage(
      qc,
      { type: 'project.updated', id: P, spaceId: S, version: 9 },
      { meId: undefined },
    );
    expect(stale(qc, areaLinks)).toBe(true);
    expect(stale(qc, projectLinks)).toBe(false);
    applyLiveMessage(
      qc,
      { type: 'area.updated', id: P, spaceId: S, version: 9 },
      { meId: undefined },
    );
    expect(stale(qc, projectLinks)).toBe(true);
  });

  it('the version check only reads the queries the event would refresh', () => {
    const qc = createQueryClient();
    const key = [...listKey(S, 'projects'), {}];
    qc.setQueryData(key, {
      pages: [{ items: [project(1, { version: 2 })], nextCursor: null }],
      pageParams: [null],
    });
    // an unrelated cache entry holding a newer copy must not hide the change
    qc.setQueryData(['unrelated'], project(1, { version: 7 }));
    applyLiveMessage(
      qc,
      { type: 'project.updated', id: P, spaceId: S, version: 5 },
      { meId: undefined },
    );
    expect(stale(qc, key)).toBe(true);
  });

  it('member.created for me refetches the spaces', () => {
    const qc = seededQueryClient();
    applyLiveMessage(
      qc,
      { type: 'member.created', id: sampleMe.id, spaceId: S, version: null },
      { meId: sampleMe.id },
    );
    expect(stale(qc, spacesKey)).toBe(true);
  });
});

/** A fake connector: the test drives the handlers. */
function fakeConnector() {
  const ref: { h: LiveHandlers | null; stopped: boolean } = { h: null, stopped: false };
  const connector = (h: LiveHandlers) => {
    ref.h = h;
    return () => {
      ref.stopped = true;
    };
  };
  return { ref, connector };
}

function renderShell(
  path: string,
  connector: ReturnType<typeof fakeConnector>['connector'],
  api = fakeApi(),
) {
  mockMatchMedia();
  const qc = seededQueryClient();
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <AppProviders api={api} session={fakeSession()} queryClient={qc} live={connector}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return { qc, router };
}

describe('live updates in the shell', () => {
  it('the sidebar indicator follows the stream status', async () => {
    const { ref, connector } = fakeConnector();
    renderShell(`/s/${S}/inbox`, connector);
    expect(
      await screen.findByRole('status', { name: 'Live updates: connecting' }),
    ).toBeInTheDocument();
    act(() => ref.h!.onStatus('connected'));
    expect(screen.getByRole('status', { name: 'Live updates: connected' })).toBeInTheDocument();
    act(() => ref.h!.onStatus('reconnecting'));
    expect(screen.getByRole('status', { name: 'Live updates: reconnecting' })).toBeInTheDocument();
    act(() => ref.h!.onStatus('offline'));
    expect(screen.getByRole('status', { name: 'Live updates: offline' })).toBeInTheDocument();
  });

  it('reconnect and polling refetch the visible queries', async () => {
    const { ref, connector } = fakeConnector();
    const getSpaces = vi.fn(async () => sampleSpaces);
    renderShell(`/s/${S}/inbox`, connector, fakeApi({ getSpaces }));
    await waitFor(() => expect(ref.h).not.toBeNull());
    await waitFor(() => expect(getSpaces).toHaveBeenCalled());
    const before = getSpaces.mock.calls.length;
    act(() => ref.h!.onReconnect());
    await waitFor(() => expect(getSpaces.mock.calls.length).toBe(before + 1));
    act(() => ref.h!.onPoll());
    await waitFor(() => expect(getSpaces.mock.calls.length).toBe(before + 2));
  });

  it('access_revoked for the current space shows the no-access screen and refetches the spaces', async () => {
    const { ref, connector } = fakeConnector();
    const getSpaces = vi.fn(async () => sampleSpaces);
    renderShell(`/s/${sampleSpaces[1]!.id}/inbox`, connector, fakeApi({ getSpaces }));
    await waitFor(() => expect(ref.h).not.toBeNull());
    const before = getSpaces.mock.calls.length;
    act(() => ref.h!.onMessage({ type: 'access_revoked', spaceId: sampleSpaces[1]!.id }));
    expect(
      await screen.findByRole('heading', { name: 'No access to this space' }),
    ).toBeInTheDocument();
    await waitFor(() => expect(getSpaces.mock.calls.length).toBeGreaterThan(before));
  });

  it('access_revoked for another space leaves the screen alone', async () => {
    const { ref, connector } = fakeConnector();
    renderShell(`/s/${S}/inbox`, connector);
    await waitFor(() => expect(ref.h).not.toBeNull());
    act(() => ref.h!.onMessage({ type: 'access_revoked', spaceId: sampleSpaces[1]!.id }));
    expect(screen.queryByRole('heading', { name: 'No access to this space' })).toBeNull();
  });
});
