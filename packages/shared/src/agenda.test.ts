import { describe, expect, it } from 'vitest';
import { AgendaQuery, AgendaResponse } from './agenda.js';

const UUID1 = '11111111-1111-4111-8111-111111111111';
const UUID2 = '22222222-2222-4222-8222-222222222222';
const UUID3 = '33333333-3333-4333-8333-333333333333';
const TS = '2026-12-20T10:00:00Z';

describe('agenda schemas', () => {
  it('parses AgendaQuery', () => {
    const q = AgendaQuery.parse({
      tz: 'Europe/Berlin',
      types: 'tasks,events',
      assignees: `me,${UUID1},unassigned`,
      showDone: 'false',
      showTomorrow: 'true',
    });
    expect(q.types).toEqual(['tasks', 'events']);
    expect(q.showDone).toBe(false);
    expect(q.showTomorrow).toBe(true);
  });

  it('parses AgendaResponse', () => {
    const res = AgendaResponse.parse({
      todayDate: '2026-12-20',
      tomorrowDate: '2026-12-21',
      overdue: [
        {
          kind: 'deadline',
          entityId: UUID1,
          title: 'Overdue project',
          deadline: '2026-12-19',
          projectStatus: 'active',
          links: [],
        },
      ],
      overdueTotal: 1,
      today: [
        {
          kind: 'task',
          entityId: UUID1,
          instanceId: UUID2,
          title: 'Write docs',
          status: {
            id: UUID3,
            spaceId: UUID2,
            name: 'Open',
            category: 'open',
            color: 'gray',
            position: 'a0',
            isDefault: true,
            createdAt: TS,
          },
          dueDate: '2026-12-20',
          completedAt: null,
          completedBy: null,
          isRoutine: false,
          assignees: [],
          version: 1,
          paraRole: 'inbox',
          links: [{ id: UUID2, title: 'Proj', paraRole: 'project' }],
        },
      ],
      tomorrow: [],
      truncated: { today: false, tomorrow: false },
    });
    expect(res.overdue).toHaveLength(1);
    expect(res.today).toHaveLength(1);
  });
});
