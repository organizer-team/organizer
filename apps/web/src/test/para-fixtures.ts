import {
  Area,
  Project,
  type AreaListEntry,
  type ProjectListEntry,
  type Task,
  type TaskListEntry,
} from '@organizer/shared';
import { personalSpace } from '../fixtures.ts';

const ts = '2026-12-01T10:00:00.000Z';

export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export function project(n: number, over: Partial<ProjectListEntry> = {}): ProjectListEntry {
  return {
    id: uuid(1000 + n),
    spaceId: personalSpace.id,
    version: 1,
    createdAt: ts,
    updatedAt: ts,
    createdBy: null,
    updatedBy: null,
    archivedAt: null,
    archivedBy: null,
    title: `Project ${n}`,
    description: '',
    deadline: null,
    status: 'active',
    completedAt: null,
    position: `a${n}`,
    column: 0,
    activityAt: ts,
    openTasks: [],
    openTaskCount: 0,
    docCount: 0,
    upcomingEventCount: 0,
    areas: [],
    ...over,
  };
}

export function area(n: number, over: Partial<AreaListEntry> = {}): AreaListEntry {
  return {
    id: uuid(2000 + n),
    spaceId: personalSpace.id,
    version: 1,
    createdAt: ts,
    updatedAt: ts,
    createdBy: null,
    updatedBy: null,
    archivedAt: null,
    archivedBy: null,
    title: `Area ${n}`,
    description: '',
    position: `a${n}`,
    column: 0,
    activityAt: ts,
    openTasks: [],
    openTaskCount: 0,
    docCount: 0,
    upcomingEventCount: 0,
    projects: [],
    ...over,
  };
}

/** The plain object of a list entry (no card fields), as the object routes answer. */
export const plainProject = (p: ProjectListEntry): Project => Project.parse(p);
export const plainArea = (a: AreaListEntry): Area => Area.parse(a);

export function taskEntry(n: number, over: Partial<TaskListEntry> = {}): TaskListEntry {
  return {
    id: uuid(3000 + n),
    title: `Task ${n}`,
    description: '',
    links: [],
    completedAt: null,
    lastCompletedAt: null,
    completionsCount: 0,
    status: 'todo',
    done: false,
    dueDate: null,
    home: 'tasks',
    folderId: null,
    homePath: [],
    assignee: null,
    repeatRule: null,
    repeatMode: 'by_schedule',
    version: 1,
    createdAt: ts,
    updatedAt: ts,
    ...over,
  };
}

/** The full Task of a list entry (the PATCH / complete answers). */
export function fullTask(t: TaskListEntry, over: Partial<Task> = {}): Task {
  return {
    id: t.id,
    spaceId: personalSpace.id,
    version: t.version,
    createdAt: ts,
    updatedAt: ts,
    createdBy: null,
    updatedBy: null,
    archivedAt: null,
    archivedBy: null,
    home: t.home,
    folderId: t.folderId,
    title: t.title,
    description: '',
    status: t.status,
    done: t.done,
    completedAt: null,
    completedBy: null,
    dueDate: t.dueDate,
    assigneeId: null,
    priority: 0,
    position: 'a0',
    repeatRule: t.repeatRule,
    repeatStart: null,
    repeatMode: t.repeatMode,
    repeatCount: 0,
    completionsCount: t.completionsCount,
    lastCompletedAt: t.lastCompletedAt,
    ...over,
  };
}
