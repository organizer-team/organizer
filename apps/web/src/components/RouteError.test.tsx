import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { withErrorBoundaries } from '../routes.tsx';
import { RouteErrorScreen } from './RouteError.tsx';

function Boom(): never {
  throw new Error('render failed');
}

afterEach(() => vi.restoreAllMocks());

describe('route error boundary', () => {
  it('a render error shows "Something went wrong" in place of the screen, logged, the layout stays', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const router = createMemoryRouter(
      withErrorBoundaries([
        {
          element: (
            <div>
              <nav>Shell nav</nav>
              <Outlet />
            </div>
          ),
          children: [{ path: '/x', element: <Boom /> }],
        },
      ]),
      { initialEntries: ['/x'] },
    );
    render(<RouterProvider router={router} />);
    expect(
      await screen.findByRole('heading', { name: 'Something went wrong' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Shell nav')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(
      log.mock.calls.some((c) => c[0] instanceof Error && c[0].message === 'render failed'),
    ).toBe(true);
  });

  it('Reload reloads', async () => {
    const onReload = vi.fn();
    render(<RouteErrorScreen onReload={onReload} />);
    await userEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(onReload).toHaveBeenCalled();
  });
});
