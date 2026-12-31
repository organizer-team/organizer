import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiContext } from '../api/context.tsx';
import { clearInteractionHistory, recordOpened } from '../lib/interaction-history.ts';
import { sampleEvent } from '../test/event-fixtures.ts';
import { API, server, testApi } from '../test/msw.ts';
import { taskEntry } from '../test/para-fixtures.ts';
import { docItem } from '../test/storage-fixtures.ts';
import { LinkExistingDialog, type LinkableKind } from './LinkExistingDialog.tsx';

const S = '10000000-0000-4000-8000-000000000001';
const P = '20000000-0000-4000-8000-000000000001';
const U = '30000000-0000-4000-8000-000000000001';
const id = (n: number) => `40000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function renderDialog(
  kind: LinkableKind,
  { exclude = [], onClose = vi.fn() }: { exclude?: string[]; onClose?: () => void } = {},
) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const api = testApi();
  return {
    onClose,
    ...render(
      <QueryClientProvider client={qc}>
        <ApiContext.Provider value={api}>
          <LinkExistingDialog
            open
            onClose={onClose}
            spaceId={S}
            kind={kind}
            page={{ type: 'project', id: P }}
            exclude={exclude}
          />
        </ApiContext.Provider>
      </QueryClientProvider>,
    ),
  };
}

describe('LinkExistingDialog', () => {
  beforeEach(() => {
    clearInteractionHistory();
  });

  it('renders full-screen, shows ranked suggestions, and links via keyboard (ArrowDown + Enter)', async () => {
    const t1 = taskEntry(1, {
      title: 'Alpha task',
      createdAt: '2025-01-01T00:00:00Z',
      updatedAt: '2025-01-01T00:00:00Z',
    });
    const t2 = taskEntry(2, {
      title: 'Beta task',
      createdAt: '2025-01-01T00:00:00Z',
      updatedAt: '2025-01-01T00:00:00Z',
    });
    recordOpened({ id: t2.id, type: 'task', spaceId: S });

    const linked: unknown[] = [];
    server.use(
      http.get(`${API}/api/spaces/${S}/tasks`, () =>
        HttpResponse.json({
          items: [t1, t2],
          nextCursor: null,
        }),
      ),
      http.post(`${API}/api/links`, async ({ request }) => {
        const body = await request.json();
        linked.push(body);
        return HttpResponse.json(
          {
            id: id(99),
            spaceId: S,
            fromType: 'project',
            fromId: P,
            toType: 'task',
            toId: t1.id,
            position: 'a0',
            createdBy: U,
            createdAt: '2026-01-01T00:00:00Z',
          },
          { status: 201 },
        );
      }),
    );

    const { onClose } = renderDialog('task');
    const dialog = await screen.findByRole('dialog', { name: 'Link existing task' });
    expect(dialog.className).toContain('fixed inset-0');

    const listbox = await within(dialog).findByRole('listbox', { name: 'Tasks' });
    const options = within(listbox).getAllByRole('option');
    // t2 was recently opened, so it ranks first
    expect(options[0]).toHaveTextContent('Beta task');
    expect(options[0]).toHaveTextContent('Recently opened');
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    expect(options[1]).toHaveTextContent('Alpha task');

    const input = within(dialog).getByRole('combobox');
    await userEvent.type(input, '{ArrowDown}{Enter}');

    await waitFor(() =>
      expect(linked).toEqual([
        { from: { type: 'project', id: P }, to: { type: 'task', id: t1.id } },
      ]),
    );
    expect(onClose).toHaveBeenCalled();
  });

  it('filters by query and closes on Escape', async () => {
    const d1 = docItem(10, { spaceId: S, title: 'Architecture notes' });
    const d2 = docItem(11, { spaceId: S, title: 'Shopping list' });
    server.use(
      http.get(`${API}/api/spaces/${S}/documents`, () =>
        HttpResponse.json({
          items: [d1, d2],
          nextCursor: null,
        }),
      ),
      http.get(`${API}/api/search`, () =>
        HttpResponse.json({ items: [], nextCursor: null, textSearched: true }),
      ),
    );

    const { onClose } = renderDialog('document');
    const dialog = await screen.findByRole('dialog', { name: 'Link existing document' });
    await within(dialog).findByText('Architecture notes');

    const input = within(dialog).getByRole('combobox');
    await userEvent.type(input, 'Shop');
    await waitFor(() => {
      expect(within(dialog).queryByText('Architecture notes')).toBeNull();
      expect(within(dialog).getByText('Shopping list')).toBeInTheDocument();
    });

    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });

  it('links an existing event', async () => {
    const e1 = sampleEvent({ spaceId: S, title: 'Design review' });
    const linked: unknown[] = [];
    server.use(
      http.get(`${API}/api/spaces/${S}/events`, () =>
        HttpResponse.json({
          items: [e1],
          nextCursor: null,
        }),
      ),
      http.post(`${API}/api/links`, async ({ request }) => {
        linked.push(await request.json());
        return HttpResponse.json(
          {
            id: id(98),
            spaceId: S,
            fromType: 'project',
            fromId: P,
            toType: 'event',
            toId: e1.id,
            position: 'a0',
            createdBy: U,
            createdAt: '2026-01-01T00:00:00Z',
          },
          { status: 201 },
        );
      }),
    );

    renderDialog('event');
    const dialog = await screen.findByRole('dialog', { name: 'Link existing event' });
    await userEvent.click(await within(dialog).findByText('Design review'));
    await waitFor(() =>
      expect(linked).toEqual([
        { from: { type: 'project', id: P }, to: { type: 'event', id: e1.id } },
      ]),
    );
  });
});
