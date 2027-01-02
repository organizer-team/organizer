import {
  Archive,
  Calendar,
  ClipboardList,
  Clock,
  createLucideIcon,
  File,
  Folder,
  Hexagon,
  Inbox,
  ListChecks,
  Settings,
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

export const workNavEntries: NavEntry[] = [
  { path: 'inbox', title: 'Inbox', icon: Inbox, empty: 'Nothing in your Inbox yet.' },
  { path: 'projects', title: 'Projects', icon: Folder, empty: 'No projects yet.' },
  { path: 'areas', title: 'Areas', icon: Hexagon, empty: 'No areas yet.' },
  { path: 'resources', title: 'Resources', icon: File, empty: 'No resources yet.' },
  { path: 'tasks', title: 'Tasks', icon: ListChecks, empty: 'No tasks yet.' },
  { path: 'task-logs', title: 'Task Logs', icon: ClipboardList, empty: 'No task logs yet.' },
];

export const calendarNavEntries: NavEntry[] = [
  { path: 'agenda', title: 'Agenda', icon: Clock, empty: 'Nothing planned for today.' },
  { path: 'calendar', title: 'Calendar', icon: Calendar, empty: 'No events yet.' },
];

export const utilityNavEntries: NavEntry[] = [
  { path: 'activity', title: 'Activity', icon: ActivityIcon, empty: 'No activity yet.' },
  { path: 'archive', title: 'Archive', icon: Archive, empty: 'Nothing archived.' },
  { path: 'trash', title: 'Trash', icon: Trash2, empty: 'Trash is empty.' },
  { path: 'settings', title: 'Space Settings', icon: Settings, empty: 'Space settings.' },
];

/** The two primary sidebar sections: Work (PARA + Tasks) and Calendar. */
export const navSections: NavSection[] = [
  { label: 'Work', entries: workNavEntries },
  { label: 'Calendar', entries: calendarNavEntries },
];

export const navEntries: NavEntry[] = [
  ...workNavEntries,
  ...calendarNavEntries,
  ...utilityNavEntries,
];
