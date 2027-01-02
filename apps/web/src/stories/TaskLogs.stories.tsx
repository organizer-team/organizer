import type { Meta, StoryObj } from '@storybook/react-vite';
import type { TaskTimeLog } from '@organizer/shared';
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

const sampleLogs: TaskTimeLog[] = [
  {
    id: uuid(8201),
    spaceId: S,
    taskId: TASK_ID,
    startedAt: '2027-01-01T09:00:00.000Z',
    endedAt: '2027-01-01T10:30:00.000Z',
    durationSeconds: 5400,
    eventId: uuid(8301),
    eventTitle: 'Focus block',
    completionId: null,
    taskTitle: sampleTask.title,
    note: 'Drafted executive summary and key metrics',
    createdBy: sampleMe.id,
    createdAt: '2027-01-01T10:30:00.000Z',
    updatedBy: sampleMe.id,
    updatedAt: '2027-01-01T10:30:00.000Z',
  },
  {
    id: uuid(8202),
    spaceId: S,
    taskId: TASK_ID,
    startedAt: '2027-01-02T13:15:00.000Z',
    endedAt: '2027-01-02T14:00:00.000Z',
    durationSeconds: 2700,
    eventId: null,
    eventTitle: null,
    completionId: null,
    taskTitle: sampleTask.title,
    note: 'Reviewed charts with team',
    createdBy: sampleMe.id,
    createdAt: '2027-01-02T14:00:00.000Z',
    updatedBy: sampleMe.id,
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
        'GET /api/tasks/:id/time-logs': {
          logs: sampleLogs,
          totalDurationSeconds: 8100,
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
        'GET /api/tasks/:id/time-logs': {
          logs: [],
          totalDurationSeconds: 0,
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
        startedAt: sampleLogs[0]!.startedAt,
        endedAt: sampleLogs[0]!.endedAt,
        durationSeconds: sampleLogs[0]!.durationSeconds,
        note: sampleLogs[0]!.note,
      }}
      onSave={() => {}}
      onClose={() => {}}
    />
  ),
};
