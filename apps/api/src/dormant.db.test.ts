import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbTestAdminUrl } from '@organizer/db/test-gate';
import { startDbHarness, type DbHarness, type Team } from './test-utils/db-harness.js';

// Superuser admin connection (scratch server only); never DATABASE_URL.
const adminUrl = dbTestAdminUrl('dormant.db.test.ts');
const DB_NAME = 'organizer_api_dormant_test';

/**
 * The guard (capture-classify.md 2.3): an item that was a task (due today, linked to a project and an
 * area, assigned) and became a document is absent as a task from every route that lists or reads
 * tasks, and present once as a document where documents are listed; the same after switching back
 * (task live, document dormant). Each probe answers the kinds under which the item's id appears.
 */
type Kinds = string[];
interface Ctx {
  h: DbHarness;
  t: Team;
  id: string;
  project: string;
  area: string;
  today: string;
}
type Probe = [name: string, run: (c: Ctx) => Promise<Kinds>];

const get = async (c: Ctx, url: string) => {
  const res = await c.h.call('GET', url, c.t.editor);
  expect([url, res.statusCode]).toEqual([url, 200]);
  return res.json() as Record<string, unknown>;
};
const idsOf = (list: unknown, id: string, type: (x: Record<string, unknown>) => string): Kinds =>
  (list as Record<string, unknown>[]).filter((x) => x.id === id).map(type);

const PROBES: Probe[] = [
  [
    'GET /api/tasks/:id',
    async (c) =>
      (await c.h.call('GET', `/api/tasks/${c.id}`, c.t.editor)).statusCode === 200 ? ['task'] : [],
  ],
  [
    'GET /api/documents/:id',
    async (c) =>
      (await c.h.call('GET', `/api/documents/${c.id}`, c.t.editor)).statusCode === 200
        ? ['document']
        : [],
  ],
  [
    'Tasks view',
    async (c) => idsOf((await get(c, `/api/spaces/${c.t.space}/tasks`)).items, c.id, () => 'task'),
  ],
  [
    'documents list',
    async (c) =>
      idsOf((await get(c, `/api/spaces/${c.t.space}/documents`)).items, c.id, () => 'document'),
  ],
  [
    'Inbox',
    async (c) =>
      idsOf((await get(c, `/api/spaces/${c.t.space}/inbox`)).items, c.id, (x) => x.type as string),
  ],
  [
    'Agenda today',
    async (c) =>
      idsOf(
        (await get(c, `/api/spaces/${c.t.space}/agenda?tz=UTC`)).today,
        c.id,
        (x) => x.kind as string,
      ),
  ],
  [
    'Calendar',
    async (c) => {
      const to = new Date(Date.parse(c.today) + 86400000).toISOString().slice(0, 10);
      const cal = await get(c, `/api/spaces/${c.t.space}/calendar?from=${c.today}&to=${to}&tz=UTC`);
      return idsOf(cal.tasks, c.id, () => 'task');
    },
  ],
  [
    'counts',
    async (c) => {
      const n = await get(c, `/api/spaces/${c.t.space}/counts?tz=UTC`);
      return [...(n.tasksToday === 1 ? ['task'] : []), ...(n.inbox === 1 ? ['inbox-item'] : [])];
    },
  ],
  [
    'projects include=openTasks',
    async (c) => {
      const p = (await get(c, `/api/spaces/${c.t.space}/projects?include=openTasks&tz=UTC`))
        .items as {
        openTasks: { id: string }[];
      }[];
      return idsOf(
        p.flatMap((x) => x.openTasks),
        c.id,
        () => 'task',
      );
    },
  ],
  [
    'areas include=openTasks',
    async (c) => {
      const a = (await get(c, `/api/spaces/${c.t.space}/areas?include=openTasks&tz=UTC`)).items as {
        openTasks: { id: string }[];
      }[];
      return idsOf(
        a.flatMap((x) => x.openTasks),
        c.id,
        () => 'task',
      );
    },
  ],
  [
    'project links',
    async (c) =>
      idsOf(
        (await get(c, `/api/projects/${c.project}/links`)).items,
        c.id,
        (x) => x.type as string,
      ),
  ],
  [
    'area links',
    async (c) =>
      idsOf((await get(c, `/api/areas/${c.area}/links`)).items, c.id, (x) => x.type as string),
  ],
  [
    'search',
    async (c) =>
      idsOf((await get(c, `/api/search?q=Zqghost`)).items, c.id, (x) => x.type as string),
  ],
  [
    'resolve',
    async (c) => {
      const res = await c.h.call('POST', '/api/items/resolve', c.t.editor, { ids: [c.id] });
      return idsOf((res.json() as { items: unknown }).items, c.id, (x) => x.type as string);
    },
  ],
  [
    'activity targets',
    async (c) => {
      const feed = (await get(c, `/api/activity?spaceId=${c.t.space}`)).items as {
        target: { id: string; type: string; state: string };
      }[];
      const kinds = new Set(
        feed
          .filter((e) => e.target.id === c.id && e.target.state === 'live')
          .map((e) => e.target.type),
      );
      return [...kinds];
    },
  ],
  [
    'events list',
    async (c) => {
      const to = new Date(Date.parse(c.today) + 86400000).toISOString().slice(0, 10);
      return idsOf(
        (
          await get(
            c,
            `/api/spaces/${c.t.space}/events?from=${c.today}T00:00:00Z&to=${to}T00:00:00Z`,
          )
        ).items,
        c.id,
        () => 'event',
      );
    },
  ],
  [
    'Resources root',
    async (c) =>
      idsOf(
        (await get(c, `/api/spaces/${c.t.space}/resources`)).items,
        c.id,
        (x) => ((x.item as Record<string, unknown> | undefined)?.type ?? x.type) as string,
      ),
  ],
  ...(['tasks', 'documents'] as const).flatMap((path): Probe[] => [
    [
      `GET /api/${path}/:id/links`,
      async (c) =>
        (await c.h.call('GET', `/api/${path}/${c.id}/links`, c.t.editor)).statusCode === 200
          ? [path.slice(0, -1)]
          : [],
    ],
    [
      `GET /api/${path}/:id/revisions`,
      async (c) =>
        (await c.h.call('GET', `/api/${path}/${c.id}/revisions`, c.t.editor)).statusCode === 200
          ? [path.slice(0, -1)]
          : [],
    ],
  ]),
];

/**
 * The task's due date for an Agenda probe: through PATCH while the task is live, directly on the
 * dormant row otherwise (as the superuser: a dormant row makes no version), so the Agenda's overdue and
 * tomorrow sections are probed with a dormant task due on those days too.
 */
async function setDue(c: Ctx, date: string): Promise<void> {
  const live = (await c.h.q('select kind::text as k from entities where id = $1', [c.id])).rows[0]
    .k as string;
  if (live === 'task') {
    const cur = (await get(c, `/api/tasks/${c.id}`)) as { version: number };
    const res = await c.h.call('PATCH', `/api/tasks/${c.id}`, c.t.editor, {
      baseVersion: cur.version,
      dueDate: date,
    });
    expect(res.statusCode).toBe(200);
  } else {
    await c.h.q('update tasks set due_date = $2 where id = $1 and dormant', [c.id, date]);
  }
}
const dayOffset = (today: string, days: number) =>
  new Date(Date.parse(today) + days * 86400000).toISOString().slice(0, 10);

/** Archive and trash lists (the item is archived or trashed for the probe, then restored). */
const STATE_PROBES: Probe[] = [
  [
    'archive list',
    async (c) => {
      const kind = (
        await c.h.call('POST', '/api/items/resolve', c.t.editor, { ids: [c.id] })
      ).json() as {
        items: { type: string }[];
      };
      const path = `${kind.items[0]!.type}s`;
      const cur = (await get(c, `/api/${path}/${c.id}`)) as { version: number };
      expect(
        (
          await c.h.call('POST', `/api/${path}/${c.id}/archive`, c.t.editor, {
            baseVersion: cur.version,
          })
        ).statusCode,
      ).toBe(200);
      const list = idsOf(
        (await get(c, `/api/spaces/${c.t.space}/archive`)).items,
        c.id,
        (x) => x.type as string,
      );
      expect(
        (await c.h.call('POST', `/api/${path}/${c.id}/unarchive`, c.t.editor, {})).statusCode,
      ).toBe(200);
      return list;
    },
  ],
  [
    'trash list',
    async (c) => {
      const kind = (
        await c.h.call('POST', '/api/items/resolve', c.t.editor, { ids: [c.id] })
      ).json() as {
        items: { type: string }[];
      };
      const path = `${kind.items[0]!.type}s`;
      expect((await c.h.call('DELETE', `/api/${path}/${c.id}`, c.t.editor)).statusCode).toBe(204);
      const list = idsOf(
        (await get(c, `/api/spaces/${c.t.space}/trash`)).items,
        c.id,
        (x) => x.type as string,
      );
      expect(
        (await c.h.call('POST', `/api/${path}/${c.id}/restore`, c.t.editor, {})).statusCode,
      ).toBe(200);
      return list;
    },
  ],
  ...(
    [
      ['Agenda overdue', -1, 'overdue'],
      ['Agenda tomorrow', 1, 'tomorrow'],
    ] as const
  ).map(([name, days, section]): Probe => [
    name,
    async (c) => {
      await setDue(c, dayOffset(c.today, days));
      const list = idsOf(
        (await get(c, `/api/spaces/${c.t.space}/agenda?tz=UTC`))[section],
        c.id,
        (x) => x.kind as string,
      );
      await setDue(c, c.today);
      return list;
    },
  ]),
];

// expected kinds per probe: [as a task (before and after switching back), as a document]
const EXPECTED: Record<string, [Kinds, Kinds]> = {
  'GET /api/tasks/:id': [['task'], []],
  'GET /api/documents/:id': [['document'], ['document']],
  'Tasks view': [['task'], []],
  'documents list': [[], ['document']],
  Inbox: [['task'], []],
  'Agenda today': [['task'], []],
  Calendar: [['task'], []],
  counts: [['task', 'inbox-item'], []],
  'projects include=openTasks': [['task'], []],
  'areas include=openTasks': [['task'], []],
  'project links': [['task'], ['document']],
  'area links': [['task'], ['document']],
  search: [['task'], ['document']],
  resolve: [['task'], ['document']],
  'activity targets': [['task'], ['document']],
  'archive list': [['task'], ['document']],
  'trash list': [['task'], ['document']],
  'events list': [[], []],
  'Resources root': [[], ['document']],
  'GET /api/tasks/:id/links': [['task'], []],
  'GET /api/documents/:id/links': [[], ['document']],
  'GET /api/tasks/:id/revisions': [['task'], []],
  'GET /api/documents/:id/revisions': [['document'], ['document']],
  'Agenda overdue': [['task'], []],
  'Agenda tomorrow': [['task'], []],
};

describe.skipIf(!adminUrl)(
  'dormant rows are invisible on every read route (capture-classify.md 2.3)',
  () => {
    let h: DbHarness;
    let c: Ctx;

    beforeAll(async () => {
      h = await startDbHarness(adminUrl!, DB_NAME);
      const t = await h.team('dormant');
      const today = new Date().toISOString().slice(0, 10);
      const post = async (url: string, body: unknown) => {
        const res = await h.call('POST', url, t.editor, body);
        expect([url, res.statusCode]).toEqual([url, expect.any(Number)]);
        return res.json() as { id: string; version: number };
      };
      const project = await post('/api/projects', { spaceId: t.space, title: 'Ghost project' });
      const area = await post('/api/areas', { spaceId: t.space, title: 'Ghost area' });
      const task = await post('/api/tasks', {
        spaceId: t.space,
        title: 'Zqghost item',
        home: 'inbox',
        dueDate: today,
        assigneeId: t.editorId,
      });
      await post('/api/links', {
        from: { type: 'project', id: project.id },
        to: { type: 'task', id: task.id },
      });
      await post('/api/links', {
        from: { type: 'area', id: area.id },
        to: { type: 'task', id: task.id },
      });
      c = { h, t, id: task.id, project: project.id, area: area.id, today };
    });
    afterAll(async () => {
      await h?.close();
    });

    async function switchTo(kind: string) {
      const ver = (await h.q('select version from entities where id = $1', [c.id])).rows[0]
        .version as number;
      const res = await h.call('POST', `/api/items/${c.id}/kind`, c.t.editor, {
        kind,
        baseVersion: ver,
      });
      expect(res.statusCode).toBe(200);
    }

    async function sendToResources() {
      const ver = (await h.q('select version from entities where id = $1', [c.id])).rows[0]
        .version as number;
      const res = await h.call('POST', `/api/items/${c.id}/send`, c.t.editor, { baseVersion: ver });
      expect(res.statusCode).toBe(200);
    }

    const phases: [label: string, index: 0 | 1, before?: () => Promise<void>][] = [
      ['before a switch (a task)', 0],
      [
        'after the switch and a Send to the Resources root (a document; the task row dormant)',
        1,
        async () => {
          await switchTo('document');
          await sendToResources();
        },
      ],
      ['after switching back (a task; the document row dormant)', 0, () => switchTo('task')],
    ];
    for (const [label, index, before] of phases) {
      it(label, async () => {
        if (before) await before();
        for (const [name, run] of [...PROBES, ...STATE_PROBES]) {
          expect([name, (await run(c)).sort()]).toEqual([name, [...EXPECTED[name]![index]].sort()]);
        }
      });
    }
  },
);
