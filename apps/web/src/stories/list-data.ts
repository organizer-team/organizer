import { personalSpace } from '../fixtures.ts';
import { area, plainArea, plainProject, project, taskEntry, uuid } from '../test/para-fixtures.ts';

export const S = personalSpace.id;

export const sampleProjects = [
  project(1, {
    title: 'Kitchen renovation',
    description: 'New cabinets, worktop and lighting before the holidays.',
    deadline: '2020-11-30',
    openTasks: [
      {
        id: uuid(9001),
        title: 'Order worktop',
        dueDate: '2020-11-01',
        overdue: true,
        isRoutine: false,
      },
      {
        id: uuid(9002),
        title: 'Book electrician',
        dueDate: '2030-01-10',
        overdue: false,
        isRoutine: false,
      },
      { id: uuid(9003), title: 'Water the plants', dueDate: null, overdue: false, isRoutine: true },
    ],
    openTaskCount: 14,
    docCount: 3,
    upcomingEventCount: 1,
    areas: [{ id: uuid(2001), title: 'Home' }],
  }),
  // the right card column (0011)
  project(2, {
    column: 1,
    title: 'Trip to Lisbon',
    deadline: '2030-05-01',
    docCount: 1,
    areas: [{ id: uuid(2002), title: 'Travel' }],
  }),
  project(3, { title: 'Learn Portuguese', description: 'Twenty minutes a day.' }),
];

export const completedProjects = [
  project(4, {
    title: 'Tax return 2025',
    status: 'completed',
    completedAt: '2026-04-01T10:00:00.000Z',
  }),
];

export const sampleAreas = [
  area(1, {
    title: 'Home',
    description: 'Everything about the flat.',
    projects: [
      { id: uuid(1001), title: 'Kitchen renovation', deadline: '2030-11-30' },
      { id: uuid(1005), title: 'Balcony', deadline: null },
    ],
    openTasks: [
      {
        id: uuid(9004),
        title: 'Change the filter',
        dueDate: '2030-02-01',
        overdue: false,
        isRoutine: true,
      },
    ],
    openTaskCount: 1,
    docCount: 2,
  }),
  area(2, { column: 1, title: 'Health', description: 'Body and mind.' }),
];

export const sampleTasks = [
  taskEntry(1, {
    description: 'Oak, 3 m. Ask for the offcut price too.',
    links: [{ id: uuid(1001), title: 'Kitchen renovation', kind: 'project' }],
    title: 'Order worktop',
    dueDate: '2020-11-01',
    homePath: [{ id: uuid(50), title: 'Home' }],
  }),
  taskEntry(2, {
    title: 'Book electrician',
    description: 'Two sockets and the ceiling light.',
    links: [
      { id: uuid(1001), title: 'Kitchen renovation', kind: 'project' },
      { id: uuid(2001), title: 'Home', kind: 'area' },
    ],
    dueDate: '2030-01-10',
    assignee: { id: uuid(77), name: 'Sam Lee', avatarUrl: null, former: false },
  }),
  taskEntry(3, { title: 'Water the plants', repeatRule: 'FREQ=WEEKLY', home: 'inbox' }),
  taskEntry(4, { title: 'Draft the plan', status: 'in_progress' }),
  taskEntry(5, {
    title: 'Measure the room',
    status: 'done',
    done: true,
    completedAt: '2026-12-16T10:00:00.000Z',
  }),
];

const page = (items: unknown[]) => ({ items, nextCursor: null });

/** The routes every list story needs. */
export function listRoutes(over: Record<string, unknown> = {}) {
  return {
    'GET /api/spaces/:id/projects': ({ url }: { url: URL }) =>
      page(url.searchParams.get('status') === 'completed' ? completedProjects : sampleProjects),
    'GET /api/spaces/:id/areas': page(sampleAreas),
    'GET /api/spaces/:id/tasks': page(sampleTasks),
    'GET /api/spaces/:id/members': { members: [] },
    'GET /api/spaces/:id/counts': {
      inbox: 4,
      inboxReady: 0,
      projects: 2,
      areas: 1,
      tasks: 3,
      tasksOverdue: 1,
      tasksToday: 0,
    },
    'GET /api/projects/:id': plainProject(sampleProjects[0]!),
    'GET /api/areas/:id': plainArea(sampleAreas[0]!),
    'GET /api/projects/:id/links': {
      areas: [{ linkId: uuid(7100), position: 'a0', id: uuid(2001), title: 'Home', type: 'area' }],
      items: [
        {
          linkId: uuid(7001),
          position: 'a1',
          id: uuid(3001),
          title: 'Order worktop',
          type: 'task',
          status: 'todo',
          version: 1,
          dueDate: '2026-12-18',
          repeatRule: null,
          assigneeId: null,
        },
        {
          linkId: uuid(7002),
          position: 'a2',
          id: uuid(3002),
          title: 'Book electrician',
          type: 'task',
          status: 'done',
          version: 1,
          dueDate: null,
          repeatRule: null,
          assigneeId: null,
        },
        {
          linkId: uuid(7003),
          position: 'a3',
          id: uuid(4001),
          title: 'Cabinet sketches',
          type: 'document',
          updatedAt: '2026-12-03T09:00:00.000Z',
        },
        {
          linkId: uuid(7004),
          position: 'a4',
          id: uuid(5001),
          title: 'Delivery',
          type: 'event',
          startsAt: '2027-01-07T08:00:00.000Z',
          endsAt: '2027-01-07T09:00:00.000Z',
          allDay: false,
          startDate: null,
        },
      ],
      hiddenArchivedCount: 0,
    },
    'GET /api/areas/:id/links': {
      projects: [
        {
          linkId: uuid(7200),
          position: 'a0',
          id: uuid(1001),
          title: 'Kitchen renovation',
          type: 'project',
          status: 'active',
          deadline: '2027-02-27',
        },
      ],
      items: [
        {
          linkId: uuid(7005),
          position: 'a1',
          id: uuid(3003),
          title: 'Change the filter',
          type: 'task',
          status: 'todo',
          version: 1,
          dueDate: '2026-12-26',
          repeatRule: 'FREQ=MONTHLY',
          assigneeId: null,
        },
      ],
      hiddenArchivedCount: 0,
    },
    'GET /api/projects/:id/archive-preview': { unique: 3, shared: 1 },
    ...over,
  };
}
