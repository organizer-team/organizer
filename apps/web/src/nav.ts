import {
  Archive,
  Calendar,
  FolderKanban,
  Inbox,
  Layers,
  Library,
  SquareCheckBig,
  Sun,
  Trash2,
  type LucideIcon,
} from 'lucide-react';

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

/** The sidebar sections in order (decision 42). */
export const navSections: NavSection[] = [
  {
    label: 'Space',
    entries: [
      { path: 'inbox', title: 'Inbox', icon: Inbox, empty: 'Nothing in your Inbox yet.' },
      { path: 'agenda', title: 'Agenda', icon: Sun, empty: 'Nothing planned for today.' },
      { path: 'projects', title: 'Projects', icon: FolderKanban, empty: 'No projects yet.' },
      { path: 'areas', title: 'Areas', icon: Layers, empty: 'No areas yet.' },
      { path: 'resources', title: 'Resources', icon: Library, empty: 'No resources yet.' },
      { path: 'tasks', title: 'Tasks', icon: SquareCheckBig, empty: 'No tasks yet.' },
    ],
  },
  {
    label: 'Views',
    entries: [{ path: 'calendar', title: 'Calendar', icon: Calendar, empty: 'No events yet.' }],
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
