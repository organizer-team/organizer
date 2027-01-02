import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AvatarStack } from './avatar-stack.tsx';
import { Breadcrumbs } from './breadcrumbs.tsx';
import { IconButton } from './button.tsx';
import { CalendarDot } from './calendar-dot.tsx';
import { CalendarGrid, EventBlock, MonthGrid } from './calendar-grid.tsx';
import { CalendarList } from './calendar-list.tsx';
import { CommandPalette } from './command-palette.tsx';
import { EmptyState, Skeleton } from './empty-state.tsx';
import { EntityCard } from './entity-card.tsx';
import { EntityRow } from './entity-row.tsx';
import { FilterBar } from './filter-bar.tsx';
import { InlineTitle } from './inline-title.tsx';
import { PageHeader } from './page-header.tsx';
import { AnchoredPopover } from './popover.tsx';
import { PresenceAvatars, SyncBadge } from './presence-avatars.tsx';
import { AddPropertyButton, PropertyRow } from './property-row.tsx';
import { RepeatPicker } from './repeat-picker.tsx';
import { SegmentedControl } from './segmented-control.tsx';
import { Sheet } from './sheet.tsx';
import { StatusPill } from './status-pill.tsx';
import { StatusSelect } from './status-select.tsx';
import { TimeLogWidget } from './time-log-widget.tsx';
import { TreeNav } from './tree-nav.tsx';

describe('Stage 3 Part 3 visual primitives', () => {
  it('Sheet renders optional expand button and calls onExpand', async () => {
    const user = userEvent.setup();
    const onExpand = vi.fn();
    const onClose = vi.fn();
    const ref = createRef<HTMLElement>();
    render(
      <Sheet
        docked
        label="Task panel"
        sheetRef={ref}
        onRequestClose={onClose}
        onExpand={onExpand}
        expandLabel="Open task page"
        header={<span>Task</span>}
      >
        <p>Body</p>
      </Sheet>,
    );
    const btn = screen.getByRole('button', { name: 'Open task page' });
    await user.click(btn);
    expect(onExpand).toHaveBeenCalledTimes(1);
  });

  it('AnchoredPopover applies z-[60]', () => {
    const anchor = createRef<HTMLButtonElement>();
    render(
      <div>
        <button ref={anchor} type="button">
          Anchor
        </button>
        <AnchoredPopover label="Options" anchor={anchor} onClose={() => {}}>
          <span>Inside</span>
        </AnchoredPopover>
      </div>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Options' });
    expect(dialog.className).toContain('z-[60]');
  });

  it('PageHeader and Breadcrumbs render accessible navigation', async () => {
    const user = userEvent.setup();
    const onRoot = vi.fn();
    render(
      <PageHeader
        title="Kitchen renovation"
        subtitle="Active project"
        breadcrumbs={
          <Breadcrumbs
            items={[
              { id: 'home', label: 'Home', onClick: onRoot },
              { id: 'proj', label: 'Kitchen renovation' },
            ]}
          />
        }
        actions={<IconButton aria-label="More">…</IconButton>}
      />,
    );
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Home' }));
    expect(onRoot).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('heading', { name: 'Kitchen renovation' })).toBeInTheDocument();
  });

  it('TreeNav expands and collapses nested items and selects nodes', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <TreeNav
        items={[
          { id: 'a', parent_id: null, label: 'Work' },
          { id: 'b', parent_id: 'a', label: 'Q1 Roadmap' },
        ]}
        onSelect={onSelect}
      />,
    );
    expect(screen.queryByText('Q1 Roadmap')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Expand Work' }));
    expect(screen.getByText('Q1 Roadmap')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Q1 Roadmap' }));
    expect(onSelect).toHaveBeenCalledWith('b');
    await user.click(screen.getByRole('button', { name: 'Collapse Work' }));
    expect(screen.queryByText('Q1 Roadmap')).not.toBeInTheDocument();
  });

  it('SegmentedControl switches active option', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <SegmentedControl
        aria-label="Calendar view"
        value="week"
        onChange={onChange}
        options={[
          { value: 'day', label: 'Day' },
          { value: 'week', label: 'Week' },
          { value: 'month', label: 'Month' },
        ]}
      />,
    );
    expect(screen.getByRole('radio', { name: 'Week' })).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('radio', { name: 'Month' }));
    expect(onChange).toHaveBeenCalledWith('month');
  });

  it('CommandPalette filters items and selects on Enter', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const onNewTask = vi.fn();
    const onGoHome = vi.fn();
    render(
      <CommandPalette
        open
        onOpenChange={onOpenChange}
        items={[
          { id: '1', label: 'New task', group: 'Actions', onSelect: onNewTask },
          { id: '2', label: 'Go to Home', group: 'Navigation', onSelect: onGoHome },
        ]}
      />,
    );
    const input = screen.getByRole('textbox');
    await user.type(input, 'home');
    expect(screen.queryByRole('option', { name: 'New task' })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Go to Home' })).toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onGoHome).toHaveBeenCalledTimes(1);
  });

  it('StatusPill renders all four categories with semantic token classes', () => {
    const { container } = render(
      <div>
        <StatusPill category="open" />
        <StatusPill category="in_progress" />
        <StatusPill category="done" />
        <StatusPill category="skipped" />
      </div>,
    );
    expect(container.querySelector('[data-status-category="open"]')?.className).toContain(
      'bg-status-open-bg',
    );
    expect(container.querySelector('[data-status-category="in_progress"]')?.className).toContain(
      'bg-status-in-progress-bg',
    );
    expect(container.querySelector('[data-status-category="done"]')?.className).toContain(
      'bg-status-done-bg',
    );
    expect(container.querySelector('[data-status-category="skipped"]')?.className).toContain(
      'bg-status-skipped-bg',
    );
  });

  it('CalendarDot maps known colors and falls back to cobalt', () => {
    const { container } = render(
      <div>
        <CalendarDot color="emerald" />
        <CalendarDot color="unknown-color" />
      </div>,
    );
    const dots = container.querySelectorAll('[data-cal-color]');
    expect(dots[0]).toHaveAttribute('data-cal-color', 'emerald');
    expect(dots[1]).toHaveAttribute('data-cal-color', 'cobalt');
  });

  it('AvatarStack shows overflow count when people exceed max', () => {
    render(
      <AvatarStack
        max={2}
        people={[
          { id: '1', name: 'Ann Smith' },
          { id: '2', name: 'Bob Jones' },
          { id: '3', name: 'Cara Lee' },
          { id: '4', name: 'Dan Kim' },
        ]}
      />,
    );
    expect(screen.getByText('+2')).toBeInTheDocument();
  });

  it('EntityRow, EntityCard, PropertyRow, AddPropertyButton, EmptyState, Skeleton render', () => {
    render(
      <div>
        <EntityRow
          title="Draft spec"
          roleBadge="Task"
          status={{ category: 'in_progress', label: 'Doing' }}
        />
        <EntityCard title="Home" description="Household tasks" />
        <PropertyRow label="Owner">
          <span>Ann</span>
        </PropertyRow>
        <AddPropertyButton onClick={() => {}} />
        <EmptyState title="Nothing here" description="Create your first item." />
        <Skeleton variant="text" />
      </div>,
    );
    expect(screen.getByText('Draft spec')).toBeInTheDocument();
    expect(screen.getByText('Household tasks')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add property' })).toBeInTheDocument();
    expect(screen.getByText('Nothing here')).toBeInTheDocument();
  });

  it('InlineTitle saves on Enter, reverts on Escape, and handles 409 conflict with Retry', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    const { rerender } = render(<InlineTitle value="Original" onSave={onSave} />);

    // Esc reverts without saving
    await user.click(screen.getByRole('button', { name: 'Original' }));
    const input = screen.getByRole('textbox', { name: 'Title' });
    await user.clear(input);
    await user.type(input, 'Draft{Escape}');
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Original' })).toBeInTheDocument();

    // Enter saves
    await user.click(screen.getByRole('button', { name: 'Original' }));
    const input2 = screen.getByRole('textbox', { name: 'Title' });
    await user.clear(input2);
    await user.type(input2, 'Updated{Enter}');
    expect(onSave).toHaveBeenCalledWith('Updated');

    // 409 conflict shows alert banner and Retry button
    const onRetry = vi.fn();
    const conflictSave = vi.fn().mockRejectedValue({ status: 409 });
    rerender(<InlineTitle value="Original" onSave={conflictSave} onRetry={onRetry} />);
    await user.click(screen.getByRole('button', { name: 'Original' }));
    const input3 = screen.getByRole('textbox', { name: 'Title' });
    await user.clear(input3);
    await user.type(input3, 'Conflicting{Enter}');
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('StatusSelect opens listbox and selects a status', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <StatusSelect
        value="s1"
        onChange={onChange}
        options={[
          { id: 's1', name: 'To do', category: 'open' },
          { id: 's2', name: 'Done', category: 'done' },
        ]}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Task status: To do' }));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(onChange).toHaveBeenCalledWith('s2');
  });

  it('RepeatPicker switches presets and custom RRULE', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<RepeatPicker value={null} onChange={onChange} />);
    const select = screen.getByRole('combobox', { name: 'Repeat' });
    await user.selectOptions(select, 'weekly');
    expect(onChange).toHaveBeenCalledWith('FREQ=WEEKLY');
    await user.selectOptions(select, 'custom');
    expect(screen.getByRole('textbox', { name: 'Custom RRULE' })).toBeInTheDocument();
  });

  it('FilterBar removes individual filter and clears all', async () => {
    const user = userEvent.setup();
    const onRemove = vi.fn();
    const onClearAll = vi.fn();
    render(
      <FilterBar
        filters={[{ id: 'status', label: 'Status', value: 'Open', onRemove }]}
        onClearAll={onClearAll}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Remove Status filter' }));
    expect(onRemove).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(onClearAll).toHaveBeenCalledTimes(1);
  });

  it('CalendarList toggles calendars and optional Tasks layer', async () => {
    const user = userEvent.setup();
    const onToggleCal = vi.fn();
    const onToggleTasks = vi.fn();
    render(
      <CalendarList
        calendars={[{ id: 'c1', name: 'Personal', color: 'cobalt', visible: true }]}
        onToggleCalendar={onToggleCal}
        showTasksLayer
        tasksLayerVisible={false}
        onToggleTasksLayer={onToggleTasks}
      />,
    );
    await user.click(screen.getByLabelText('Personal'));
    expect(onToggleCal).toHaveBeenCalledWith('c1', false);
    await user.click(screen.getByLabelText('Tasks'));
    expect(onToggleTasks).toHaveBeenCalledWith(true);
  });

  it('CalendarGrid, MonthGrid, and EventBlock render cleanly', () => {
    render(
      <div>
        <CalendarGrid
          days={[{ key: 'mon', label: 'Mon 1', isToday: true }]}
          startHour={9}
          endHour={10}
          renderDayContent={() => <EventBlock title="Standup" timeLabel="09:00" color="rose" />}
        />
        <MonthGrid
          cells={[
            {
              key: '2027-01-01',
              dayNumber: 1,
              isToday: true,
              events: <EventBlock title="Launch" color="emerald" compact />,
            },
          ]}
        />
      </div>,
    );
    expect(screen.getByText('Standup')).toBeInTheDocument();
    expect(screen.getByText('Launch')).toBeInTheDocument();
  });

  it('TimeLogWidget starts/stops timer and logs manual duration', async () => {
    const user = userEvent.setup();
    const onStart = vi.fn();
    const onStop = vi.fn();
    const onAddManual = vi.fn();
    render(
      <TimeLogWidget
        entries={[{ id: 'e1', durationMinutes: 30, note: 'Planning' }]}
        onStart={onStart}
        onStop={onStop}
        onAddManual={onAddManual}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Start timer' }));
    expect(onStart).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Stop timer' }));
    expect(onStop).toHaveBeenCalledTimes(1);

    await user.type(screen.getByLabelText('Duration in minutes'), '45');
    await user.type(screen.getByLabelText('Time log note'), 'Review');
    await user.click(screen.getByRole('button', { name: 'Log' }));
    expect(onAddManual).toHaveBeenCalledWith(45, 'Review');
  });

  it('PresenceAvatars and SyncBadge render states', () => {
    render(
      <div>
        <PresenceAvatars collaborators={[{ id: 'u1', name: 'Ann Smith' }]} />
        <SyncBadge state="synced" />
        <SyncBadge state="offline" />
        <SyncBadge state="error" />
      </div>,
    );
    expect(screen.getByText('Synced')).toBeInTheDocument();
    expect(screen.getByText('Offline')).toBeInTheDocument();
    expect(screen.getByText('Sync error')).toBeInTheDocument();
  });
});
