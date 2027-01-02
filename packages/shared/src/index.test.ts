import { describe, expect, it } from 'vitest';
import {
  Calendar,
  ChangeType,
  EntityLink,
  ParaRole,
  RegistryEntity,
  TaskInstance,
  TaskStatus,
  createApiClient,
} from './index.js';

describe('@organizer/shared index exports', () => {
  it('exports core unified schemas and client factory', () => {
    expect(ParaRole.options).toEqual(['inbox', 'project', 'area', 'resource']);
    expect(RegistryEntity).toBeDefined();
    expect(Calendar).toBeDefined();
    expect(TaskStatus).toBeDefined();
    expect(TaskInstance).toBeDefined();
    expect(EntityLink).toBeDefined();
    expect(ChangeType).toBeDefined();
    expect(typeof createApiClient).toBe('function');
  });
});
