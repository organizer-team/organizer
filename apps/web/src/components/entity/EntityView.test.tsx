import type { RegistryEntity } from '@organizer/shared';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../../App.tsx';
import { API, server, testApi } from '../../test/msw.ts';
import { EntityView } from './EntityView.tsx';

const SPACE_ID = '00000000-0000-4000-8000-000000000001';
const ENTITY_ID = '00000000-0000-4000-8000-000000000010';
const CAL_ID = '00000000-0000-4000-8000-000000000020';
const USER_ID = '00000000-0000-4000-8000-0000000000aa';

function makeEntity(overrides: Partial<RegistryEntity> = {}): RegistryEntity {
  return {
    id: ENTITY_ID,
    spaceId: SPACE_ID,
    parentId: null,
    paraRole: 'inbox',
    title: 'Quarterly review',
    description: '',
    position: 'a0',
    column: 0,
    homeChangedAt: '2027-01-01T00:00:00.000Z',
    activityAt: '2027-01-01T00:00:00.000Z',
    hasDoc: false,
    contentText: null,
    contentUpdatedAt: null,
    isTask: false,
    task: null,
    event: null,
    project: null,
    version: 1,
    createdAt: '2027-01-01T00:00:00.000Z',
    createdBy: USER_ID,
    updatedAt: '2027-01-01T00:00:00.000Z',
    updatedBy: USER_ID,
    archivedAt: null,
    archivedBy: null,
    deletedAt: null,
    deletedBy: null,
    ...overrides,
  };
}

function setupDefaultHandlers(entity: RegistryEntity) {
  server.use(
    http.get(`${API}/api/entities/${entity.id}`, () => HttpResponse.json(entity)),
    http.get(`${API}/api/entities/${entity.id}/links`, () => HttpResponse.json({ links: [] })),
    http.get(`${API}/api/spaces/${SPACE_ID}/entities`, () =>
      HttpResponse.json({ items: [], nextCursor: null }),
    ),
    http.get(`${API}/api/spaces/${SPACE_ID}/task-statuses`, () =>
      HttpResponse.json({
        statuses: [
          {
            id: '00000000-0000-4000-8000-000000000030',
            spaceId: SPACE_ID,
            name: 'Open',
            category: 'open',
            color: null,
            position: 'a0',
            isDefault: true,
            createdAt: '2027-01-01T00:00:00.000Z',
            updatedAt: '2027-01-01T00:00:00.000Z',
          },
        ],
      }),
    ),
    http.get(`${API}/api/entities/${entity.id}/instances`, () =>
      HttpResponse.json({ items: [], nextCursor: null }),
    ),
    http.get(`${API}/api/entities/${entity.id}/time-logs`, () =>
      HttpResponse.json({ items: [], nextCursor: null }),
    ),
    http.get(`${API}/api/spaces/${SPACE_ID}/calendars`, () =>
      HttpResponse.json({
        calendars: [
          {
            id: CAL_ID,
            spaceId: SPACE_ID,
            name: 'Personal',
            color: 'cobalt',
            timezone: 'UTC',
            isDefault: true,
            position: 'a0',
            createdAt: '2027-01-01T00:00:00.000Z',
            createdBy: USER_ID,
            updatedAt: '2027-01-01T00:00:00.000Z',
            updatedBy: USER_ID,
            deletedAt: null,
            deletedBy: null,
            isVisible: true,
            colorOverride: null,
          },
        ],
      }),
    ),
  );
}

describe('EntityView', () => {
  it('renders any entity role including project trait when paraRole is project', async () => {
    const project = makeEntity({
      paraRole: 'project',
      title: 'Launch v2',
      project: { projectStatus: 'active', deadline: '2027-06-01' },
    });
    setupDefaultHandlers(project);

    render(
      <MemoryRouter initialEntries={[`/s/${SPACE_ID}/e/${ENTITY_ID}`]}>
        <AppProviders api={testApi()}>
          <EntityView entityId={ENTITY_ID} spaceId={SPACE_ID} mode="page" />
        </AppProviders>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('button', { name: 'Launch v2' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'PARA role' })).toHaveTextContent('Project');
    expect(screen.getByRole('combobox', { name: 'Project status' })).toHaveTextContent('Active');
    expect(screen.getByLabelText('Project deadline')).toHaveValue('2027-06-01');
  });

  it('updates title via InlineTitle and PATCH /api/entities/:id', async () => {
    const user = userEvent.setup();
    const entity = makeEntity();
    setupDefaultHandlers(entity);
    const patchSpy = vi.fn();
    server.use(
      http.patch(`${API}/api/entities/${ENTITY_ID}`, async ({ request }) => {
        const body = (await request.json()) as { title?: string };
        patchSpy(body);
        return HttpResponse.json(makeEntity({ title: body.title ?? entity.title, version: 2 }));
      }),
    );

    render(
      <MemoryRouter initialEntries={[`/s/${SPACE_ID}/e/${ENTITY_ID}`]}>
        <AppProviders api={testApi()}>
          <EntityView entityId={ENTITY_ID} spaceId={SPACE_ID} mode="page" />
        </AppProviders>
      </MemoryRouter>,
    );

    const titleBtn = await screen.findByRole('button', { name: 'Quarterly review' });
    await user.click(titleBtn);
    const input = screen.getByRole('textbox', { name: 'Title' });
    await user.clear(input);
    await user.type(input, 'Annual review{Enter}');

    await waitFor(() => {
      expect(patchSpy).toHaveBeenCalledWith({ baseVersion: 1, title: 'Annual review' });
    });
  });

  it('navigates to /s/:spaceId/e/:entityId when Expand button is clicked in sheet mode', async () => {
    const user = userEvent.setup();
    const entity = makeEntity();
    setupDefaultHandlers(entity);

    render(
      <MemoryRouter initialEntries={[`/s/${SPACE_ID}/inbox`]}>
        <AppProviders api={testApi()}>
          <Routes>
            <Route
              path="/s/:spaceId/inbox"
              element={<EntityView entityId={ENTITY_ID} spaceId={SPACE_ID} mode="sheet" />}
            />
            <Route path="/s/:spaceId/e/:entityId" element={<div>Full entity page</div>} />
          </Routes>
        </AppProviders>
      </MemoryRouter>,
    );

    const expandBtn = await screen.findByRole('button', { name: 'Expand to full page' });
    await user.click(expandBtn);

    expect(await screen.findByText('Full entity page')).toBeInTheDocument();
  });

  it('toggles the History panel and loads revisions', async () => {
    const user = userEvent.setup();
    const entity = makeEntity();
    setupDefaultHandlers(entity);
    server.use(
      http.get(`${API}/api/entities/${ENTITY_ID}/revisions`, () =>
        HttpResponse.json({
          items: [
            {
              id: '00000000-0000-4000-8000-000000000040',
              spaceId: SPACE_ID,
              entityType: 'registry',
              entityId: ENTITY_ID,
              version: 1,
              op: 'create',
              source: 'user',
              changedFields: ['title'],
              snapshot: { title: 'Quarterly review' },
              authorIds: [USER_ID],
              contributorIds: [],
              createdBy: USER_ID,
              createdAt: '2027-01-01T10:00:00.000Z',
              restoredFrom: null,
              undidVersion: null,
            },
          ],
          nextCursor: null,
        }),
      ),
    );

    render(
      <MemoryRouter initialEntries={[`/s/${SPACE_ID}/e/${ENTITY_ID}`]}>
        <AppProviders api={testApi()}>
          <EntityView entityId={ENTITY_ID} spaceId={SPACE_ID} mode="page" />
        </AppProviders>
      </MemoryRouter>,
    );

    await screen.findByRole('button', { name: 'Quarterly review' });
    await user.click(screen.getByRole('button', { name: 'History' }));

    expect(await screen.findByRole('region', { name: 'Revision history' })).toBeInTheDocument();
    expect(await screen.findByText('v1')).toBeInTheDocument();
  });

  it('adds Task and Calendar traits on demand', async () => {
    const user = userEvent.setup();
    const entity = makeEntity();
    setupDefaultHandlers(entity);
    server.use(
      http.patch(`${API}/api/entities/${ENTITY_ID}`, async ({ request }) => {
        const body = (await request.json()) as { isTask?: boolean; event?: unknown };
        return HttpResponse.json(
          makeEntity({
            isTask: body.isTask ?? entity.isTask,
            version: entity.version + 1,
          }),
        );
      }),
    );

    render(
      <MemoryRouter initialEntries={[`/s/${SPACE_ID}/e/${ENTITY_ID}`]}>
        <AppProviders api={testApi()}>
          <EntityView entityId={ENTITY_ID} spaceId={SPACE_ID} mode="page" />
        </AppProviders>
      </MemoryRouter>,
    );

    await screen.findByRole('button', { name: 'Quarterly review' });
    expect(screen.queryByTestId('task-trait')).not.toBeInTheDocument();
    expect(screen.queryByTestId('calendar-trait')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Add task properties' }));
    expect(await screen.findByTestId('task-trait')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Add to calendar' }));
    expect(await screen.findByTestId('calendar-trait')).toBeInTheDocument();
  });

  it('enforces read-only mode for viewers and archived entities', async () => {
    const archived = makeEntity({ archivedAt: '2027-01-02T00:00:00.000Z' });
    setupDefaultHandlers(archived);

    render(
      <MemoryRouter initialEntries={[`/s/${SPACE_ID}/e/${ENTITY_ID}`]}>
        <AppProviders api={testApi()}>
          <EntityView entityId={ENTITY_ID} spaceId={SPACE_ID} mode="page" readOnly />
        </AppProviders>
      </MemoryRouter>,
    );

    const view = await screen.findByTestId('entity-view');
    expect(view).toHaveAttribute('data-readonly', 'true');
    expect(screen.getByRole('combobox', { name: 'PARA role' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Add task properties' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add to calendar' })).not.toBeInTheDocument();
  });
});
