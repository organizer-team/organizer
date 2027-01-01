/** The content entity kinds of the data model (PARA, ADR-019). */
export const entityKinds = ['project', 'area', 'folder', 'document', 'task', 'event'] as const;

export type EntityKind = (typeof entityKinds)[number];

export function isEntityKind(value: string): value is EntityKind {
  return (entityKinds as readonly string[]).includes(value);
}

export * from './api.js';
export * from './activity.js';
export * from './agenda.js';
export * from './archive.js';
export * from './blocks.js';
export * from './calendar.js';
export * from './content.js';
export * from './collab.js';
export * from './links.js';
export * from './live.js';
export * from './para.js';
export * from './routines.js';
export * from './search.js';
export * from './time-logs.js';
export * from './trash.js';
export * from './client.js';
export * from './live-client.js';
export * from './oidc.js';
