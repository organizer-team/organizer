import {
  Archive,
  Calendar,
  createLucideIcon,
  Clock,
  File,
  Folder,
  Hexagon,
  Inbox,
  ListChecks,
  Trash2,
  type LucideIcon,
} from 'lucide-react';

/** The Activity icon of the mockups (Sidebar.dc.html): a pulse line. */
export const ActivityIcon = createLucideIcon('ActivityPulse', [
  ['path', { d: 'M3 12h4l3-7 4 14 3-7h4', key: 'pulse' }],
]);

export interface NavEntry {
  /** Path segment under `/s/:spaceId/`. */
  path: string;
  title: string;
  icon: LucideIcon;
  /** Empty-state text of the placeholder page. */
  empty: string;
}

export interface NavSection {
  label: string;
  entries: NavEntry[];
}

/** The sidebar sections in order (decision 42; Agenda first in Views, 2026-12-29). */
export const navSections: NavSection[] = [
  {
    label: 'Space',
    entries: [
      { path: 'inbox', title: 'Inbox', icon: Inbox, empty: 'Nothing in your Inbox yet.' },
      { path: 'tasks', title: 'Tasks', icon: ListChecks, empty: 'No tasks yet.' },
      { path: 'projects', title: 'Projects', icon: Folder, empty: 'No projects yet.' },
      { path: 'areas', title: 'Areas', icon: Hexagon, empty: 'No areas yet.' },
      { path: 'resources', title: 'Resources', icon: File, empty: 'No resources yet.' },
    ],
  },
  {
    label: 'Views',
    entries: [
      { path: 'agenda', title: 'Agenda', icon: Clock, empty: 'Nothing planned for today.' },
      { path: 'calendar', title: 'Calendar', icon: Calendar, empty: 'No events yet.' },
      { path: 'activity', title: 'Activity', icon: ActivityIcon, empty: 'No activity yet.' },
    ],
  },
  {
    label: 'Storage',
    entries: [
      { path: 'archive', title: 'Archive', icon: Archive, empty: 'Nothing archived.' },
      { path: 'trash', title: 'Trash', icon: Trash2, empty: 'Trash is empty.' },
    ],
  },
];

export const navEntries: NavEntry[] = navSections.flatMap((s) => s.entries);
