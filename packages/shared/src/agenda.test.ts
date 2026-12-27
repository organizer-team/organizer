import { describe, expect, it } from 'vitest';
import { AgendaItem, AgendaQuery } from './agenda.js';

const id = '3f1e7d0c-2b8a-4c1e-9f3a-1d2c3b4a5e6f';

describe('agenda schemas', () => {
  it('AgendaQuery: tz required, filters parsed, bad values rejected', () => {
    expect(AgendaQuery.parse({ tz: 'Europe/Amsterdam' })).toEqual({ tz: 'Europe/Amsterdam' });
    expect(
      AgendaQuery.parse({
        tz: 'UTC',
        types: 'tasks,deadlines',
        assignees: `me,unassigned,${id}`,
        links: id,
        notLinked: 'true',
        showDone: 'false',
        showPast: 'false',
        showTomorrow: 'false',
      }),
    ).toEqual({
      tz: 'UTC',
      types: ['tasks', 'deadlines'],
      assignees: ['me', 'unassigned', id],
      links: [id],
      notLinked: true,
      showDone: false,
      showPast: false,
      showTomorrow: false,
    });
    for (const bad of [
      {},
      { tz: 'Mars/Base' },
      { tz: 'UTC', types: 'notes' },
      { tz: 'UTC', assignees: 'none' },
      { tz: 'UTC', links: 'x' },
      { tz: 'UTC', showDone: '1' },
    ]) {
      expect([bad, AgendaQuery.safeParse(bad).success]).toEqual([bad, false]);
    }
  });

  it('AgendaItem: one shape per kind', () => {
    const deadline = {
      kind: 'project_deadline',
      id,
      title: 'P',
      deadline: '2027-01-01',
      status: 'active',
      links: [],
    };
    expect(AgendaItem.safeParse(deadline).success).toBe(true);
    expect(AgendaItem.safeParse({ ...deadline, kind: 'task' }).success).toBe(false);
    expect(
      AgendaItem.safeParse({
        kind: 'routine_completion',
        id,
        taskId: id,
        title: 'R',
        done: true,
        isRoutine: true,
        completedAt: '2027-01-01T08:40:00.000Z',
        completedBy: null,
        dueDate: '2027-01-01',
        home: 'inbox',
        links: [{ id, title: 'A', kind: 'area' }],
      }).success,
    ).toBe(true);
    // task and event rows carry their home (inbox | resources)
    const completion = {
      kind: 'routine_completion',
      id,
      taskId: id,
      title: 'R',
      done: true,
      isRoutine: true,
      completedAt: '2027-01-01T08:40:00.000Z',
      completedBy: null,
      dueDate: '2027-01-01',
      links: [],
    };
    expect(AgendaItem.safeParse(completion).success).toBe(false);
    expect(AgendaItem.safeParse({ ...completion, home: 'folder' }).success).toBe(false);
  });
});
