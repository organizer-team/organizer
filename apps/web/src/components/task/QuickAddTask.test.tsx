import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../../App.tsx';
import { fakeApi, personalSpace, seededQueryClient } from '../../fixtures.ts';
import { API, server, testApi } from '../../test/msw.ts';
import { taskItem } from '../../test/storage-fixtures.ts';
import { mockMatchMedia } from '../../test-media.ts';
import { QuickAddTask } from './QuickAddTask.tsx';

afterEach(() => vi.unstubAllGlobals());

function renderAdd(onOpen = vi.fn()) {
  const fake = fakeApi();
  render(
    <AppProviders
      api={testApi({ getMe: fake.getMe, getSpaces: fake.getSpaces })}
      queryClient={seededQueryClient()}
    >
      <QuickAddTask spaceId={personalSpace.id} onOpen={onOpen} />
    </AppProviders>,
  );
  return onOpen;
}

describe('QuickAddTask', () => {
  it('wide: the "Open" button next to the field', () => {
    mockMatchMedia({ width: 1024 });
    renderAdd();
    expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument();
    expect(screen.getByLabelText('Add task')).toHaveAttribute(
      'placeholder',
      'Add task (Enter, Shift+Enter to open)',
    );
  });

  it('narrow: no "Open" button and a short placeholder; Shift+Enter still opens', async () => {
    mockMatchMedia({ width: 390 });
    const task = taskItem(1, { title: 'Call Anna' });
    server.use(http.post(`${API}/api/tasks`, () => HttpResponse.json(task, { status: 201 })));
    const onOpen = renderAdd();
    expect(screen.queryByRole('button', { name: 'Open' })).toBeNull();
    const field = screen.getByLabelText('Add task');
    expect(field).toHaveAttribute('placeholder', 'Add task');
    await userEvent.type(field, 'Call Anna{Shift>}{Enter}{/Shift}');
    await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));
  });
});
