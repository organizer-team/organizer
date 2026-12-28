import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../App.tsx';
import { SIDEBAR_COLLAPSED_KEY } from '../lib/sidebar.ts';
import { fakeApi, fakeSession, sampleSpaces, seededQueryClient } from '../fixtures.ts';
import { routes } from '../routes.tsx';
import { mockMatchMedia } from '../test-media.ts';

function renderApp(path = `/s/${sampleSpaces[1]!.id}/inbox`) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  return render(
    <AppProviders api={fakeApi()} session={fakeSession()} queryClient={seededQueryClient()}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
}

const sidebar = () => screen.getByRole('navigation', { name: 'Sidebar' });

afterEach(() => vi.unstubAllGlobals());

describe('AppShell', () => {
  it('shows the sidebar entries in order and the page title', () => {
    mockMatchMedia({ width: 1440 });
    renderApp();
    expect(screen.getByRole('heading', { level: 1, name: 'Inbox' })).toBeInTheDocument();
    const links = screen.getAllByRole('link').map((l) => l.textContent);
    expect(links).toEqual([
      'Inbox',
      'Agenda',
      'Projects',
      'Areas',
      'Resources',
      'Tasks',
      'Calendar',
      'Activity',
      'Archive',
      'Trash',
      'AMAlex Morganalex@example.com',
    ]);
    expect(screen.getByRole('link', { name: 'Inbox' })).toHaveAttribute('aria-current', 'page');
  });

  it('gives every entry a one-row class string; only the current one is active', () => {
    mockMatchMedia({ width: 1440 });
    renderApp();
    const inbox = screen.getByRole('link', { name: 'Inbox' });
    const agenda = screen.getByRole('link', { name: 'Agenda' });
    // regression: the tooltip trigger once stringified NavLink's className function into the DOM
    for (const link of [inbox, agenda]) {
      expect(link.className).not.toContain('=>');
      expect(link.classList).toContain('flex');
      expect(link.classList).toContain('items-center');
    }
    expect(inbox.classList).toContain('bg-sidebar-active-bg');
    expect(agenda.classList).not.toContain('bg-sidebar-active-bg');
    expect(agenda.classList).not.toContain('font-semibold');
  });

  it('collapses by the button and remembers it after a reload', async () => {
    mockMatchMedia({ width: 1440 });
    const user = userEvent.setup();
    const first = renderApp();
    expect(sidebar()).toHaveAttribute('data-collapsed', 'false');
    await user.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    expect(sidebar()).toHaveAttribute('data-collapsed', 'true');
    expect(localStorage.getItem(SIDEBAR_COLLAPSED_KEY)).toBe('true');
    first.unmount();

    renderApp();
    expect(sidebar()).toHaveAttribute('data-collapsed', 'true');
    expect(screen.getByRole('link', { name: 'Inbox' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Expand sidebar' }));
    expect(sidebar()).toHaveAttribute('data-collapsed', 'false');
    expect(localStorage.getItem(SIDEBAR_COLLAPSED_KEY)).toBe('false');
  });

  it('toggles with Ctrl+\\ and Cmd+\\', () => {
    mockMatchMedia({ width: 1440 });
    renderApp();
    fireEvent.keyDown(window, { key: '\\', ctrlKey: true });
    expect(sidebar()).toHaveAttribute('data-collapsed', 'true');
    fireEvent.keyDown(window, { key: '\\', metaKey: true });
    expect(sidebar()).toHaveAttribute('data-collapsed', 'false');
    fireEvent.keyDown(window, { key: '\\' });
    expect(sidebar()).toHaveAttribute('data-collapsed', 'false');
  });

  it('keeps focus on the collapse button when it toggles the rail', async () => {
    mockMatchMedia({ width: 1440 });
    const user = userEvent.setup();
    renderApp();
    screen.getByRole('button', { name: 'Collapse sidebar' }).focus();
    await user.keyboard('{Enter}');
    expect(sidebar()).toHaveAttribute('data-collapsed', 'true');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Expand sidebar' }));
  });

  it('keeps focus on a nav link when the shortcut toggles the rail', () => {
    mockMatchMedia({ width: 1440 });
    renderApp();
    const link = screen.getByRole('link', { name: 'Projects' });
    link.focus();
    fireEvent.keyDown(link, { key: '\\', ctrlKey: true });
    expect(sidebar()).toHaveAttribute('data-collapsed', 'true');
    expect(document.activeElement).toBe(link);
    fireEvent.keyDown(link, { key: '\\', ctrlKey: true });
    expect(sidebar()).toHaveAttribute('data-collapsed', 'false');
    expect(document.activeElement).toBe(link);
  });

  it('ignores the shortcut at 960 px (the stored choice does not flip)', () => {
    mockMatchMedia({ width: 960 });
    renderApp();
    fireEvent.keyDown(window, { key: '\\', ctrlKey: true });
    expect(localStorage.getItem(SIDEBAR_COLLAPSED_KEY)).toBe('false');
    expect(sidebar()).toHaveAttribute('data-collapsed', 'true');
  });

  it('uses the rail between 768 and 1024 px and the stored state again when wider', () => {
    const media = mockMatchMedia({ width: 960 });
    renderApp();
    expect(sidebar()).toHaveAttribute('data-collapsed', 'true');
    expect(screen.queryByRole('button', { name: /sidebar/ })).not.toBeInTheDocument();
    act(() => media.set({ width: 1440 }));
    expect(sidebar()).toHaveAttribute('data-collapsed', 'false');
  });

  it('opens the drawer from the menu button below 768 px and closes it with Escape', async () => {
    mockMatchMedia({ width: 720 });
    const user = userEvent.setup();
    renderApp();
    expect(screen.queryByRole('navigation', { name: 'Sidebar' })).not.toBeInTheDocument();
    const menu = screen.getByRole('button', { name: 'Open navigation' });
    await user.click(menu);
    expect(screen.getByRole('dialog', { name: 'Navigation' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(menu).toHaveFocus();
  });

  it('shows Page not found for unknown routes', () => {
    mockMatchMedia();
    renderApp('/nope');
    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to my spaces' })).toHaveAttribute('href', '/');
  });
});
