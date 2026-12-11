/** The four entity kinds of the data model. */
export const entityKinds = ['area', 'document', 'task', 'event'] as const;

export type EntityKind = (typeof entityKinds)[number];

export function isEntityKind(value: string): value is EntityKind {
  return (entityKinds as readonly string[]).includes(value);
}

export * from './api.js';
export * from './content.js';
export * from './collab.js';
export * from './live.js';
