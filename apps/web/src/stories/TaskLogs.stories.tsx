import type { TaskLogEntry } from '@organizer/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { TimeLogDialog } from '../components/task/TimeLogDialog.tsx';
import { personalSpace, sampleMe } from '../fixtures.ts';
import { TaskLogsPage } from '../pages/TaskLogsPage.tsx';
import { fullTask, taskEntry, uuid } from '../test/para-fixtures.ts';
import { storyApi } from './mock-api.ts';
import { StoryScreen } from './StoryScreen.tsx';

const S = personalSpace.id;
const TASK_ID = uuid(8101);

const sampleTask = fullTask(taskEntry(1, { id: TASK_ID, title: 'Write quarterly report' }), {
  spaceId: S,
  status: 'in_progress',
});

const sampleLogs: TaskLogEntry[] = [
  {
    id: uuid(8201),
    spaceId: S,
    taskId: TASK_ID,
    kind: 'time',
    userId: sampleMe.id,
    occurredAt: '2027-01-01T10:30:00.000Z',
    source: 'event',
    startedAt: '2027-01-01T09:00:00.000Z',
    endedAt: '2027-01-01T10:30:00.000Z',
    durationSeconds: 5400,
    eventId: uuid(8301),
    completionId: null,
    fromStatus: null,
    toStatus: null,
    dueDate: null,
    nextDueDate: null,
    taskVersion: null,
    voidedAt: null,
    voidedBy: null,
    note: 'Drafted executive summary and key metrics',
    createdAt: '2027-01-01T10:30:00.000Z',
    updatedAt: '2027-01-01T10:30:00.000Z',
  },
  {
    id: uuid(8202),
    spaceId: S,
    taskId: TASK_ID,
    kind: 'time',
    userId: sampleMe.id,
    occurredAt: '2027-01-02T14:00:00.000Z',
    source: 'manual',
    startedAt: '2027-01-02T13:15:00.000Z',
    endedAt: '2027-01-02T14:00:00.000Z',
    durationSeconds: 2700,
    eventId: null,
    completionId: null,
    fromStatus: null,
    toStatus: null,
    dueDate: null,
    nextDueDate: null,
    taskVersion: null,
    voidedAt: null,
    voidedBy: null,
    note: 'Reviewed charts with team',
    createdAt: '2027-01-02T14:00:00.000Z',
    updatedAt: '2027-01-02T14:00:00.000Z',
  },
];

const meta: Meta = {
  title: 'Tasks/Time logs',
};
export default meta;
type Story = StoryObj;

export const TaskLogsPopulated: Story = {
  render: () => (
    <StoryScreen
      path="/s/:spaceId/tasks/:taskId/logs"
      url={`/s/${S}/tasks/${TASK_ID}/logs`}
      element={<TaskLogsPage />}
      api={storyApi({
        'GET /api/tasks/:id': sampleTask,
        'GET /api/tasks/:id/log': {
          items: sampleLogs,
          nextCursor: null,
          stats: {
            completions: 0,
            lastCompletedAt: null,
            totalSeconds: 8100,
            unlinkedSeconds: 8100,
          },
        },
      })}
    />
  ),
};

export const TaskLogsEmpty: Story = {
  render: () => (
    <StoryScreen
      path="/s/:spaceId/tasks/:taskId/logs"
      url={`/s/${S}/tasks/${TASK_ID}/logs`}
      element={<TaskLogsPage />}
      api={storyApi({
        'GET /api/tasks/:id': sampleTask,
        'GET /api/tasks/:id/log': {
          items: [],
          nextCursor: null,
          stats: {
            completions: 0,
            lastCompletedAt: null,
            totalSeconds: 0,
            unlinkedSeconds: 0,
          },
        },
      })}
    />
  ),
};

export const DialogCreate: Story = {
  render: () => (
    <TimeLogDialog
      open
      mode="create"
      initial={{
        startedAt: '2027-01-02T10:00:00.000Z',
        endedAt: '2027-01-02T10:45:00.000Z',
        durationSeconds: 2700,
      }}
      onSave={() => {}}
      onClose={() => {}}
    />
  ),
};

export const DialogEdit: Story = {
  render: () => (
    <TimeLogDialog
      open
      mode="edit"
      initial={{
        startedAt: sampleLogs[0]!.startedAt ?? undefined,
        endedAt: sampleLogs[0]!.endedAt ?? undefined,
        durationSeconds: sampleLogs[0]!.durationSeconds ?? undefined,
        note: sampleLogs[0]!.note,
      }}
      onSave={() => {}}
      onClose={() => {}}
    />
  ),
};
