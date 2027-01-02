import type { Meta, StoryObj } from '@storybook/react-vite';
import { Calendar, Folder, FileText, Tag } from 'lucide-react';
import { useState } from 'react';
import { AvatarStack } from '../components/ui/avatar-stack.tsx';
import { Breadcrumbs } from '../components/ui/breadcrumbs.tsx';
import { Button } from '../components/ui/button.tsx';
import { CalendarDot } from '../components/ui/calendar-dot.tsx';
import { CalendarGrid, EventBlock, MonthGrid } from '../components/ui/calendar-grid.tsx';
import { CalendarList } from '../components/ui/calendar-list.tsx';
import { CommandPalette } from '../components/ui/command-palette.tsx';
import { EmptyState, Skeleton } from '../components/ui/empty-state.tsx';
import { EntityCard } from '../components/ui/entity-card.tsx';
import { EntityRow } from '../components/ui/entity-row.tsx';
import { FilterBar } from '../components/ui/filter-bar.tsx';
import { InlineTitle } from '../components/ui/inline-title.tsx';
import { PageHeader } from '../components/ui/page-header.tsx';
import { PresenceAvatars, SyncBadge } from '../components/ui/presence-avatars.tsx';
import { AddPropertyButton, PropertyRow } from '../components/ui/property-row.tsx';
import { RepeatPicker } from '../components/ui/repeat-picker.tsx';
import { SegmentedControl } from '../components/ui/segmented-control.tsx';
import { StatusPill } from '../components/ui/status-pill.tsx';
import { StatusSelect } from '../components/ui/status-select.tsx';
import { TimeLogWidget } from '../components/ui/time-log-widget.tsx';
import { TreeNav } from '../components/ui/tree-nav.tsx';

const meta: Meta = {
  title: 'UI/Stage 3 Primitives',
  parameters: { layout: 'padded' },
};
export default meta;
type Story = StoryObj;

function NavigationAndHeadersDemo() {
  const [view, setView] = useState<'list' | 'board' | 'calendar'>('list');
  const [selected, setSelected] = useState('p1');
  return (
    <div className="flex max-w-2xl flex-col gap-6 bg-surface p-4">
      <PageHeader
        title="Q1 Product Launch"
        subtitle="Active project"
        breadcrumbs={
          <Breadcrumbs
            items={[
              { id: 'home', label: 'Workspace', onClick: () => {} },
              { id: 'area', label: 'Product', onClick: () => {} },
              { id: 'proj', label: 'Q1 Product Launch' },
            ]}
          />
        }
        actions={
          <SegmentedControl
            aria-label="View mode"
            value={view}
            onChange={setView}
            options={[
              { value: 'list', label: 'List' },
              { value: 'board', label: 'Board' },
              { value: 'calendar', label: 'Calendar' },
            ]}
          />
        }
      />
      <div className="w-64 rounded-xl border border-border-card bg-surface-raised p-2">
        <TreeNav
          selectedId={selected}
          onSelect={setSelected}
          defaultExpandedIds={['a1']}
          items={[
            { id: 'a1', parent_id: null, label: 'Product', icon: <Folder className="size-4" /> },
            {
              id: 'p1',
              parent_id: 'a1',
              label: 'Q1 Launch',
              icon: <FileText className="size-4" />,
            },
            {
              id: 'p2',
              parent_id: 'a1',
              label: 'Design System',
              icon: <FileText className="size-4" />,
            },
            { id: 'a2', parent_id: null, label: 'Personal', icon: <Folder className="size-4" /> },
          ]}
        />
      </div>
    </div>
  );
}

export const NavigationAndHeaders: Story = {
  render: () => <NavigationAndHeadersDemo />,
};

export const EntityDisplay: Story = {
  render: () => (
    <div className="flex max-w-2xl flex-col gap-6 bg-surface p-4">
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill category="open" />
        <StatusPill category="in_progress" />
        <StatusPill category="done" />
        <StatusPill category="skipped" />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {(['cobalt', 'rose', 'emerald', 'amber', 'plum', 'teal', 'slate'] as const).map((c) => (
          <CalendarDot key={c} color={c} label={c} size="md" />
        ))}
        <AvatarStack
          people={[
            { id: '1', name: 'Ann Smith' },
            { id: '2', name: 'Bob Jones' },
            { id: '3', name: 'Cara Lee' },
            { id: '4', name: 'Dan Kim' },
          ]}
        />
      </div>
      <div className="rounded-xl border border-border-card bg-surface-raised p-2">
        <EntityRow
          title="Finalize visual tokens"
          roleBadge="Task"
          status={{ category: 'in_progress', label: 'In progress' }}
          meta="Due Fri"
        />
        <EntityRow
          title="Publish release notes"
          roleBadge="Doc"
          status={{ category: 'open', label: 'To do' }}
          meta="Next week"
        />
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <EntityCard
          title="Kitchen renovation"
          description="Cabinets, lighting, and plumbing schedule."
          badge={<StatusPill category="in_progress" />}
          footer={<span>12 tasks · 4 done</span>}
        />
        <div className="rounded-xl border border-border-card bg-surface-raised p-4">
          <PropertyRow label="Status" icon={<Tag className="size-3.5" />}>
            <StatusPill category="done" />
          </PropertyRow>
          <PropertyRow label="Due date" icon={<Calendar className="size-3.5" />}>
            <span>Jan 15, 2027</span>
          </PropertyRow>
          <AddPropertyButton onClick={() => {}} />
        </div>
      </div>
      <EmptyState
        title="No items yet"
        description="Capture a task or note to get started."
        action={<Button size="sm">New item</Button>}
      />
      <div className="flex flex-col gap-2">
        <Skeleton variant="text" className="w-1/2" />
        <Skeleton variant="rect" className="h-12" />
      </div>
    </div>
  ),
};

function InputsAndControlsDemo() {
  const [title, setTitle] = useState('Quarterly review');
  const [status, setStatus] = useState('s1');
  const [rrule, setRrule] = useState<string | null>('FREQ=WEEKLY');
  const [paletteOpen, setPaletteOpen] = useState(false);
  return (
    <div className="flex max-w-xl flex-col gap-5 bg-surface p-4">
      <InlineTitle value={title} onSave={setTitle} />
      <StatusSelect
        value={status}
        onChange={setStatus}
        options={[
          { id: 's1', name: 'To do', category: 'open' },
          { id: 's2', name: 'In progress', category: 'in_progress' },
          { id: 's3', name: 'Done', category: 'done' },
          { id: 's4', name: 'Skipped', category: 'skipped' },
        ]}
      />
      <RepeatPicker value={rrule} onChange={setRrule} />
      <FilterBar
        filters={[
          { id: 'f1', label: 'Status', value: 'Open', onRemove: () => {} },
          { id: 'f2', label: 'Assignee', value: 'Ann', onRemove: () => {} },
        ]}
        onClearAll={() => {}}
      />
      <div>
        <Button variant="secondary" size="sm" onClick={() => setPaletteOpen(true)}>
          Open Command Palette
        </Button>
        <CommandPalette
          open={paletteOpen}
          onOpenChange={setPaletteOpen}
          enableShortcut={false}
          items={[
            { id: '1', label: 'New task', group: 'Actions', hint: 'N', onSelect: () => {} },
            {
              id: '2',
              label: 'Go to Calendar',
              group: 'Navigation',
              hint: 'G C',
              onSelect: () => {},
            },
          ]}
        />
      </div>
    </div>
  );
}

export const InputsAndControls: Story = {
  render: () => <InputsAndControlsDemo />,
};

function CalendarAndTimeDemo() {
  const [cals, setCals] = useState([
    { id: 'c1', name: 'Personal', color: 'cobalt', visible: true },
    { id: 'c2', name: 'Work', color: 'rose', visible: true },
    { id: 'c3', name: 'Health', color: 'emerald', visible: false },
  ]);
  const [tasksVisible, setTasksVisible] = useState(true);
  return (
    <div className="flex max-w-3xl flex-col gap-6 bg-surface p-4">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-[220px_1fr]">
        <div className="rounded-xl border border-border-card bg-surface-raised p-3">
          <CalendarList
            calendars={cals}
            onToggleCalendar={(id, visible) =>
              setCals((prev) => prev.map((c) => (c.id === id ? { ...c, visible } : c)))
            }
            onMenuClick={() => {}}
            showTasksLayer
            tasksLayerVisible={tasksVisible}
            onToggleTasksLayer={setTasksVisible}
          />
        </div>
        <CalendarGrid
          days={[
            { key: 'mon', label: 'Mon 4', isToday: true },
            { key: 'tue', label: 'Tue 5' },
            { key: 'wed', label: 'Wed 6' },
          ]}
          startHour={9}
          endHour={12}
          renderDayContent={(day) =>
            day === 'mon' ? (
              <EventBlock title="Design sync" timeLabel="09:00 – 10:00" color="cobalt" />
            ) : day === 'wed' ? (
              <EventBlock title="Dentist" timeLabel="11:00" color="rose" />
            ) : null
          }
        />
      </div>
      <MonthGrid
        cells={[
          { key: 'd1', dayNumber: 1, isCurrentMonth: true },
          { key: 'd2', dayNumber: 2, isCurrentMonth: true },
          { key: 'd3', dayNumber: 3, isCurrentMonth: true },
          {
            key: 'd4',
            dayNumber: 4,
            isCurrentMonth: true,
            isToday: true,
            events: <EventBlock title="Sprint kickoff" color="emerald" compact />,
          },
          { key: 'd5', dayNumber: 5, isCurrentMonth: true },
          { key: 'd6', dayNumber: 6, isCurrentMonth: true },
          { key: 'd7', dayNumber: 7, isCurrentMonth: true },
        ]}
      />
      <TimeLogWidget
        entries={[
          { id: 't1', durationMinutes: 45, note: 'Component audit', loggedAt: 'Today' },
          { id: 't2', durationMinutes: 30, note: 'Token review', loggedAt: 'Yesterday' },
        ]}
        onAddManual={() => {}}
        onDeleteEntry={() => {}}
      />
    </div>
  );
}

export const CalendarAndTime: Story = {
  render: () => <CalendarAndTimeDemo />,
};

export const PresenceAndSync: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-4 bg-surface p-4">
      <PresenceAvatars
        collaborators={[
          { id: '1', name: 'Ann Smith' },
          { id: '2', name: 'Sergey' },
        ]}
      />
      <SyncBadge state="synced" />
      <SyncBadge state="syncing" />
      <SyncBadge state="offline" />
      <SyncBadge state="error" />
    </div>
  ),
};
