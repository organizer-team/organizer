import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../App.tsx';
import { fakeApi, seededQueryClient } from '../fixtures.ts';
import { useToggleTask } from './tasks.ts';

const SPACE_ID = '00000000-0000-4000-8000-000000000002';
const TASK_ID = '00000000-0000-4000-8000-000000000101';
const USER_ID = '00000000-0000-4000-8000-0000000000aa';
const ENTRY_ID = '00000000-0000-4000-8000-000000008001';
const TS = '2027-01-01T12:00:00.000Z';

const routineTask = {
  id: TASK_ID,
  title: 'Water the plants',
  status: 'todo' as const,
  done: false,
  version: 3,
  repeatRule: 'FREQ=WEEKLY',
  repeatMode: 'ask' as const,
};

function completeResponse(nextDueDate: string | null) {
  return {
    task: {
      id: TASK_ID,
      spaceId: SPACE_ID,
      title: 'Water the plants',
      description: '',
      status: 'todo',
      done: false,
      completedAt: null,
      completedBy: null,
      dueDate: nextDueDate,
      assigneeId: null,
      position: 'a1',
      home: 'tasks',
      repeatRule: 'FREQ=WEEKLY',
      repeatStart: '2027-01-01',
      repeatMode: 'ask',
      completionsCount: 1,
      lastCompletedAt: TS,
      version: 4,
      createdBy: USER_ID,
      updatedBy: USER_ID,
      createdAt: TS,
      updatedAt: TS,
      archivedAt: null,
      deletedAt: null,
      deletedBy: null,
    },
    entry: {
      id: ENTRY_ID,
      spaceId: SPACE_ID,
      taskId: TASK_ID,
      kind: 'completion',
      userId: USER_ID,
      occurredAt: TS,
      source: null,
      startedAt: null,
      endedAt: null,
      durationSeconds: null,
      eventId: null,
      completionId: null,
      fromStatus: null,
      toStatus: null,
      dueDate: '2027-01-01',
      nextDueDate,
      taskVersion: 4,
      voidedAt: null,
      voidedBy: null,
      note: '',
      createdAt: TS,
      updatedAt: TS,
    },
  };
}

function setup() {
  const bodies: unknown[] = [];
  const request = vi.fn(async (method: string, path: string, opts?: { body?: unknown }) => {
    if (method === 'POST' && path === `/api/tasks/${TASK_ID}/complete`) {
      bodies.push(opts?.body);
      const next =
        opts?.body && typeof opts.body === 'object' && 'nextDueDate' in opts.body
          ? ((opts.body as { nextDueDate: string | null }).nextDueDate ?? null)
          : '2027-01-08';
      return completeResponse(next);
    }
    throw new Error(`unexpected ${method} ${path}`);
  });
  const api = fakeApi({ request: request as never });
  const qc = seededQueryClient();
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <AppProviders api={api} queryClient={qc}>
      {children}
    </AppProviders>
  );
  return { bodies, Wrapper };
}

describe('useToggleTask', () => {
  it('omits nextDueDate when undefined', async () => {
    const { bodies, Wrapper } = setup();
    const { result } = renderHook(() => useToggleTask(SPACE_ID), { wrapper: Wrapper });
    act(() => result.current.mutate({ task: routineTask }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies).toEqual([{ baseVersion: 3 }]);
    expect(bodies[0]).not.toHaveProperty('nextDueDate');
  });

  it('forwards nextDueDate when given a date string', async () => {
    const { bodies, Wrapper } = setup();
    const { result } = renderHook(() => useToggleTask(SPACE_ID), { wrapper: Wrapper });
    act(() => result.current.mutate({ task: routineTask, nextDueDate: '2027-01-10' }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies).toEqual([{ baseVersion: 3, nextDueDate: '2027-01-10' }]);
  });

  it('forwards nextDueDate when null', async () => {
    const { bodies, Wrapper } = setup();
    const { result } = renderHook(() => useToggleTask(SPACE_ID), { wrapper: Wrapper });
    act(() => result.current.mutate({ task: routineTask, nextDueDate: null }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies).toEqual([{ baseVersion: 3, nextDueDate: null }]);
  });
});
