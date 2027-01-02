import type { ApiClient, TaskInstance, TaskStatus, TaskTimeLog } from '@organizer/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ApiContext } from './context.tsx';
import {
  useCompleteTaskInstance,
  useCreateTaskStatus,
  useCreateTaskTimeLog,
  useDeleteTaskStatus,
  useDeleteTaskTimeLog,
  useEntityTaskExecutionLogs,
  useEntityTaskInstances,
  useEntityTaskTimeLogs,
  useSpaceTaskExecutionLogs,
  useSpaceTaskInstances,
  useTaskStatuses,
  useUndoTaskInstance,
  useUpdateTaskInstance,
  useUpdateTaskStatus,
  useUpdateTaskTimeLog,
} from './tasks.ts';

const SPACE_ID = '00000000-0000-4000-8000-000000000001';
const ENTITY_ID = '00000000-0000-4000-8000-000000000010';
const STATUS_ID = '00000000-0000-4000-8000-000000000030';
const INSTANCE_ID = '00000000-0000-4000-8000-000000000040';
const LOG_ID = '00000000-0000-4000-8000-000000000050';
const USER_ID = '00000000-0000-4000-8000-0000000000aa';

function sampleStatus(overrides: Partial<TaskStatus> = {}): TaskStatus {
  return {
    id: STATUS_ID,
    spaceId: SPACE_ID,
    name: 'To do',
    category: 'open',
    color: 'neutral',
    position: 'a0',
    isDefault: true,
    createdAt: '2027-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function sampleInstance(overrides: Partial<TaskInstance> = {}): TaskInstance {
  return {
    id: INSTANCE_ID,
    spaceId: SPACE_ID,
    entityId: ENTITY_ID,
    statusId: STATUS_ID,
    occurrenceIndex: 0,
    dueDate: '2027-01-05',
    completedAt: null,
    completedBy: null,
    assignees: [],
    version: 1,
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function sampleTimeLog(overrides: Partial<TaskTimeLog> = {}): TaskTimeLog {
  return {
    id: LOG_ID,
    spaceId: SPACE_ID,
    entityId: ENTITY_ID,
    instanceId: INSTANCE_ID,
    eventEntityId: null,
    userId: USER_ID,
    startedAt: '2027-01-02T09:00:00.000Z',
    endedAt: '2027-01-02T10:00:00.000Z',
    durationSeconds: 3600,
    note: null,
    createdAt: '2027-01-02T10:00:00.000Z',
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

describe('tasks API hooks', () => {
  it('task status CRUD hooks', async () => {
    const status = sampleStatus();
    const listTaskStatuses = vi.fn(async () => ({ statuses: [status] }));
    const createTaskStatus = vi.fn(async () => status);
    const patchTaskStatus = vi.fn(async () => sampleStatus({ name: 'Doing' }));
    const deleteTaskStatus = vi.fn(async () => undefined);

    const { wrapper } = setup({
      listTaskStatuses,
      createTaskStatus,
      patchTaskStatus,
      deleteTaskStatus,
    });

    const { result } = renderHook(
      () => ({
        list: useTaskStatuses(SPACE_ID),
        create: useCreateTaskStatus(SPACE_ID),
        update: useUpdateTaskStatus(SPACE_ID),
        del: useDeleteTaskStatus(SPACE_ID),
      }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.list.isSuccess).toBe(true));
    expect(result.current.list.data?.statuses).toEqual([status]);

    await act(async () => {
      await result.current.create.mutateAsync({ name: 'To do', category: 'open' });
      await result.current.update.mutateAsync({ id: STATUS_ID, body: { name: 'Doing' } });
      await result.current.del.mutateAsync(STATUS_ID);
    });

    expect(createTaskStatus).toHaveBeenCalledWith(SPACE_ID, { name: 'To do', category: 'open' });
    expect(patchTaskStatus).toHaveBeenCalledWith(STATUS_ID, { name: 'Doing' });
    expect(deleteTaskStatus).toHaveBeenCalledWith(STATUS_ID);
    await waitFor(() => expect(listTaskStatuses.mock.calls.length).toBeGreaterThan(1));
  });

  it('task instance list, patch, complete, and undo hooks', async () => {
    const inst = sampleInstance();
    const listSpaceTaskInstances = vi.fn(async () => ({ items: [inst], nextCursor: null }));
    const listEntityTaskInstances = vi.fn(async () => ({ items: [inst], nextCursor: null }));
    const patchTaskInstance = vi.fn(async () => sampleInstance({ version: 2 }));
    const completeTaskInstance = vi.fn(async () =>
      sampleInstance({ version: 3, completedAt: '2027-01-02T12:00:00.000Z' }),
    );
    const undoTaskInstance = vi.fn(async () => sampleInstance({ version: 4, completedAt: null }));

    const { wrapper } = setup({
      listSpaceTaskInstances,
      listEntityTaskInstances,
      patchTaskInstance,
      completeTaskInstance,
      undoTaskInstance,
    });

    const { result } = renderHook(
      () => ({
        spaceList: useSpaceTaskInstances(SPACE_ID),
        entityList: useEntityTaskInstances(ENTITY_ID),
        patch: useUpdateTaskInstance(),
        complete: useCompleteTaskInstance(),
        undo: useUndoTaskInstance(),
      }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.spaceList.isSuccess).toBe(true);
      expect(result.current.entityList.isSuccess).toBe(true);
    });

    await act(async () => {
      await result.current.patch.mutateAsync({
        instanceId: INSTANCE_ID,
        body: { baseVersion: 1, dueDate: '2027-01-06' },
      });
      await result.current.complete.mutateAsync({
        instanceId: INSTANCE_ID,
        body: { baseVersion: 2 },
      });
      await result.current.undo.mutateAsync({
        instanceId: INSTANCE_ID,
        body: { baseVersion: 3 },
      });
    });

    expect(patchTaskInstance).toHaveBeenCalledWith(INSTANCE_ID, {
      baseVersion: 1,
      dueDate: '2027-01-06',
    });
    expect(completeTaskInstance).toHaveBeenCalledWith(INSTANCE_ID, { baseVersion: 2 });
    expect(undoTaskInstance).toHaveBeenCalledWith(INSTANCE_ID, { baseVersion: 3 });
    await waitFor(() => {
      expect(listSpaceTaskInstances.mock.calls.length).toBeGreaterThan(1);
      expect(listEntityTaskInstances.mock.calls.length).toBeGreaterThan(1);
    });
  });

  it('execution logs and time logs hooks', async () => {
    const timeLog = sampleTimeLog();
    const listSpaceTaskLogs = vi.fn(async () => ({ items: [], nextCursor: null }));
    const listEntityExecutionLogs = vi.fn(async () => ({ items: [], nextCursor: null }));
    const listEntityTimeLogs = vi.fn(async () => ({ items: [timeLog], nextCursor: null }));
    const createEntityTimeLog = vi.fn(async () => timeLog);
    const patchTimeLog = vi.fn(async () => sampleTimeLog({ note: 'Updated' }));
    const deleteTimeLog = vi.fn(async () => undefined);

    const { wrapper } = setup({
      listSpaceTaskLogs,
      listEntityExecutionLogs,
      listEntityTimeLogs,
      createEntityTimeLog,
      patchTimeLog,
      deleteTimeLog,
    });

    const { result } = renderHook(
      () => ({
        spaceExec: useSpaceTaskExecutionLogs(SPACE_ID),
        entityExec: useEntityTaskExecutionLogs(ENTITY_ID),
        timeLogs: useEntityTaskTimeLogs(ENTITY_ID),
        createTime: useCreateTaskTimeLog(ENTITY_ID),
        updateTime: useUpdateTaskTimeLog(ENTITY_ID),
        deleteTime: useDeleteTaskTimeLog(ENTITY_ID),
      }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.spaceExec.isSuccess).toBe(true);
      expect(result.current.entityExec.isSuccess).toBe(true);
      expect(result.current.timeLogs.isSuccess).toBe(true);
    });

    await act(async () => {
      await result.current.createTime.mutateAsync({
        startedAt: '2027-01-02T09:00:00.000Z',
        endedAt: '2027-01-02T10:00:00.000Z',
      });
      await result.current.updateTime.mutateAsync({ logId: LOG_ID, body: { note: 'Updated' } });
      await result.current.deleteTime.mutateAsync(LOG_ID);
    });

    expect(createEntityTimeLog).toHaveBeenCalledWith(ENTITY_ID, {
      startedAt: '2027-01-02T09:00:00.000Z',
      endedAt: '2027-01-02T10:00:00.000Z',
    });
    expect(patchTimeLog).toHaveBeenCalledWith(LOG_ID, { note: 'Updated' });
    expect(deleteTimeLog).toHaveBeenCalledWith(LOG_ID);
    await waitFor(() => expect(listEntityTimeLogs.mock.calls.length).toBeGreaterThan(1));
  });
});
