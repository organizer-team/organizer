import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../App.tsx';
import { AppShell } from './AppShell.tsx';
import { PageHeader } from '../pages/PageHeader.tsx';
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
      'Tasks',
      'Projects',
      'Areas',
      'Resources',
      'Agenda',
      'Calendar',
      'Activity',
      'Archive',
      'Trash',
      'AMAlex Morganalex@example.com',
    ]);
    expect(screen.getByRole('link', { name: 'Inbox' })).toHaveAttribute('aria-current', 'page');
  });

  it.each([
    ['wide sidebar', 1440],
    ['rail', 960],
  ])('groups Agenda first in Views (%s), active state follows the route', (_, width) => {
    mockMatchMedia({ width });
    renderApp(`/s/${sampleSpaces[1]!.id}/agenda`);
    const names = (list: HTMLElement) =>
      Array.from(list.querySelectorAll('a')).map(
        (a) => a.getAttribute('aria-label') ?? a.textContent,
      );
    const lists = screen.getAllByRole('list');
    const byName = (n: string) =>
      lists.find(
        (l) =>
          l.getAttribute('aria-label') === n || l.getAttribute('aria-labelledby') === `nav-${n}`,
      )!;
    expect(names(byName('Space'))).toEqual(['Inbox', 'Tasks', 'Projects', 'Areas', 'Resources']);
    expect(names(byName('Views'))).toEqual(['Agenda', 'Calendar', 'Activity']);
    expect(screen.getByRole('link', { name: 'Agenda' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Inbox' })).not.toHaveAttribute('aria-current');
    // the nav list scrolls on its own with its scrollbar hidden
    expect(screen.getByTestId('sidebar-scroll')).toHaveClass('scrollbar-none', 'overflow-y-auto');
  });

  it('keeps the same order in the drawer (390 px)', async () => {
    mockMatchMedia({ width: 390 });
    const user = userEvent.setup();
    renderApp(`/s/${sampleSpaces[1]!.id}/agenda`);
    await user.click(screen.getByRole('button', { name: 'Open navigation' }));
    const drawer = screen.getByRole('dialog', { name: 'Navigation' });
    const links = Array.from(drawer.querySelectorAll('[data-testid="sidebar-scroll"] a')).map(
      (a) => a.textContent,
    );
    expect(links).toEqual([
      'Inbox',
      'Tasks',
      'Projects',
      'Areas',
      'Resources',
      'Agenda',
      'Calendar',
      'Activity',
      'Archive',
      'Trash',
    ]);
    expect(screen.getByRole('link', { name: 'Agenda' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('sidebar-scroll')).toHaveClass('scrollbar-none');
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
    await waitFor(() => expect(sidebar()).toHaveAttribute('data-collapsed', 'true'));
    expect(localStorage.getItem(SIDEBAR_COLLAPSED_KEY)).toBe('true');
    first.unmount();

    renderApp();
    expect(sidebar()).toHaveAttribute('data-collapsed', 'true');
    expect(screen.getByRole('link', { name: 'Inbox' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Expand sidebar' }));
    expect(sidebar()).toHaveAttribute('data-collapsed', 'false');
    expect(localStorage.getItem(SIDEBAR_COLLAPSED_KEY)).toBe('false');
  });

  it('toggles with Ctrl+\\ and Cmd+\\', async () => {
    mockMatchMedia({ width: 1440 });
    renderApp();
    fireEvent.keyDown(window, { key: '\\', ctrlKey: true });
    await waitFor(() => expect(sidebar()).toHaveAttribute('data-collapsed', 'true'));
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
    await waitFor(() => expect(sidebar()).toHaveAttribute('data-collapsed', 'true'));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Expand sidebar' }));
  });

  it('keeps focus on a nav link when the shortcut toggles the rail', async () => {
    mockMatchMedia({ width: 1440 });
    renderApp();
    const link = screen.getByRole('link', { name: 'Projects' });
    link.focus();
    fireEvent.keyDown(link, { key: '\\', ctrlKey: true });
    await waitFor(() => expect(sidebar()).toHaveAttribute('data-collapsed', 'true'));
    expect(document.activeElement).toBe(link);
    fireEvent.keyDown(link, { key: '\\', ctrlKey: true });
    expect(sidebar()).toHaveAttribute('data-collapsed', 'false');
    expect(document.activeElement).toBe(link);
  });

  it('collapse slides the box to the rail width (labels fade, then the rail), expand slides back', async () => {
    mockMatchMedia({ width: 1440 });
    const user = userEvent.setup();
    renderApp();
    const box = sidebar().closest<HTMLElement>('[data-sidebar-box]')!;
    expect(box.style.width).toBe('248px');
    expect(box.style.transition).toBe('width 220ms ease-in-out');
    await user.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    // the box narrows at once; the expanded sidebar stays inside it with its labels fading out
    expect(box.style.width).toBe('64px');
    expect(box).toHaveAttribute('data-sidebar-phase', 'collapsing');
    expect(box).toHaveAttribute('data-sidebar-labels', 'hidden');
    expect(sidebar()).toHaveAttribute('data-collapsed', 'false');
    // button label/icon switches at the start of the slide
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeInTheDocument();
    // nav icon keeps identical size and horizontal offset during and after the transition
    const linkDuring = screen.getByRole('link', { name: 'Projects' });
    expect(linkDuring).toHaveClass('px-2.5');
    expect(linkDuring.querySelector('svg')).toHaveClass('size-[18px]');
    await waitFor(() => expect(box).toHaveAttribute('data-sidebar-phase', 'idle'));
    expect(sidebar()).toHaveAttribute('data-collapsed', 'true');
    expect(sidebar()).toHaveClass('pr-px');
    const linkAfter = screen.getByRole('link', { name: 'Projects' });
    expect(linkAfter.querySelector('svg')).toHaveClass('size-[18px]');
    await user.click(screen.getByRole('button', { name: 'Expand sidebar' }));
    expect(box.style.width).toBe('248px');
    expect(sidebar()).toHaveAttribute('data-collapsed', 'false');
    expect(box).toHaveAttribute('data-sidebar-phase', 'expanding');
    // button label/icon switches at the start of the expand slide
    expect(screen.getByRole('button', { name: 'Collapse sidebar' })).toBeInTheDocument();
    await waitFor(() => expect(box).toHaveAttribute('data-sidebar-labels', 'shown'));
    await waitFor(() => expect(box).toHaveAttribute('data-sidebar-phase', 'idle'));
  });

  it('reduced motion: collapse and expand switch at once, without a transition', async () => {
    mockMatchMedia({ width: 1440 });
    const mm = window.matchMedia;
    vi.stubGlobal('matchMedia', (q: string) =>
      q.includes('prefers-reduced-motion')
        ? ({
            matches: true,
            media: q,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
          } as unknown as MediaQueryList)
        : mm(q),
    );
    const user = userEvent.setup();
    renderApp();
    const box = sidebar().closest<HTMLElement>('[data-sidebar-box]')!;
    expect(box.style.transition).toBe('');
    await user.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    expect(sidebar()).toHaveAttribute('data-collapsed', 'true');
    expect(box.style.width).toBe('64px');
    expect(box).toHaveAttribute('data-sidebar-phase', 'idle');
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

  it('drawer: 85 % wide in portrait, at most 320 px in landscape and from 600 px; a dark scrim', async () => {
    mockMatchMedia({ width: 390 });
    renderApp();
    await userEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const drawer = screen.getByRole('dialog', { name: 'Navigation' });
    expect(drawer).toHaveClass(
      'w-[85vw]',
      'landscape:w-[min(85vw,320px)]',
      'min-[600px]:w-[min(85vw,320px)]',
    );
    expect(drawer).toHaveAttribute('data-drawer-content');
    // the sidebar fills the drawer, on the page's one edge
    expect(sidebar()).toHaveClass('w-full', 'px-edge');
    expect(screen.getByTestId('drawer-backdrop')).toHaveClass('bg-scrim');
  });

  it('drawer: a swipe to the left past 40 % closes it; a short one snaps back', async () => {
    mockMatchMedia({ width: 390 });
    renderApp();
    const menu = screen.getByRole('button', { name: 'Open navigation' });
    await userEvent.click(menu);
    const drawer = screen.getByRole('dialog', { name: 'Navigation' });
    vi.spyOn(drawer, 'getBoundingClientRect').mockReturnValue({ width: 330 } as DOMRect);
    let t = 1000;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => t);
    // short and slow: follows the finger, then snaps back
    fireEvent.pointerDown(drawer, { clientX: 300, clientY: 400, pointerId: 1, button: 0 });
    t += 500;
    fireEvent.pointerMove(drawer, { clientX: 250, clientY: 400, pointerId: 1 });
    expect(drawer.style.transform).toBe('translateX(-50px)');
    t += 500;
    fireEvent.pointerUp(drawer, { clientX: 250, clientY: 400, pointerId: 1 });
    expect(drawer.style.transform).toBe('');
    expect(screen.getByRole('dialog', { name: 'Navigation' })).toBeInTheDocument();
    // past 40 % of 330 px
    fireEvent.pointerDown(drawer, { clientX: 300, clientY: 400, pointerId: 1, button: 0 });
    t += 500;
    fireEvent.pointerMove(drawer, { clientX: 100, clientY: 400, pointerId: 1 });
    t += 500;
    fireEvent.pointerUp(drawer, { clientX: 100, clientY: 400, pointerId: 1 });
    now.mockRestore();
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('drawer: a keyboard click after a snapped-back swipe is not swallowed', async () => {
    mockMatchMedia({ width: 390 });
    renderApp();
    await userEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
    const drawer = screen.getByRole('dialog', { name: 'Navigation' });
    vi.spyOn(drawer, 'getBoundingClientRect').mockReturnValue({ width: 330 } as DOMRect);
    let t = 1000;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => t);
    fireEvent.pointerDown(drawer, { clientX: 300, clientY: 400, pointerId: 1, button: 0 });
    t += 500;
    fireEvent.pointerMove(drawer, { clientX: 270, clientY: 400, pointerId: 1 });
    t += 500;
    fireEvent.pointerUp(drawer, { clientX: 270, clientY: 400, pointerId: 1 });
    now.mockRestore();
    expect(screen.getByRole('dialog', { name: 'Navigation' })).toBeInTheDocument();
    // Enter on a link: the key press forgets the drag, so its click navigates (and closes)
    const tasks = within(drawer).getByRole('link', { name: 'Tasks' });
    fireEvent.keyDown(tasks, { key: 'Enter' });
    fireEvent.click(tasks, { detail: 0 });
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('shows Page not found for unknown routes', () => {
    mockMatchMedia();
    renderApp('/nope');
    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to my spaces' })).toHaveAttribute('href', '/');
  });

  it('narrow (< 600 px): PageHeader puts the page title in the top bar slot and hides "organizer"', () => {
    mockMatchMedia({ width: 390 });
    render(
      <MemoryRouter>
        <AppShell spaceId="s1">
          <PageHeader title="Agenda" />
        </AppShell>
      </MemoryRouter>,
    );
    const slot = screen.getByTestId('top-bar-slot');
    expect(within(slot).getByText('Agenda')).toBeInTheDocument();
    expect(screen.queryByText('organizer')).toBeNull();
  });

  it('narrow (< 600 px): PageHeader puts breadcrumbs in the top bar slot without duplicating them in main', () => {
    mockMatchMedia({ width: 390 });
    render(
      <MemoryRouter>
        <AppShell spaceId="s1">
          <PageHeader
            title="Kitchen"
            before={
              <nav aria-label="Breadcrumb">
                <a href="/s/s1/projects">Projects</a>
                <span aria-hidden="true"> / </span>
                <span aria-current="page">Kitchen</span>
              </nav>
            }
          />
        </AppShell>
      </MemoryRouter>,
    );
    const slot = screen.getByTestId('top-bar-slot');
    expect(within(slot).getByRole('navigation', { name: 'Breadcrumb' })).toBeInTheDocument();
    expect(
      within(screen.getByRole('main')).queryByRole('navigation', { name: 'Breadcrumb' }),
    ).toBeNull();
    expect(screen.queryByText('organizer')).toBeNull();
  });
});
