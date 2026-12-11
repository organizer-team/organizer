import { describe, expect, it } from 'vitest';
import { MeResponse, SpaceRole, SpacesResponse } from './index.js';

const ID = '0b7e7f3e-8c1a-4a57-9d6e-2f0c6a1b2c3d';

describe('API schemas', () => {
  it('SpaceRole accepts the three roles only', () => {
    for (const r of ['owner', 'editor', 'viewer']) expect(SpaceRole.parse(r)).toBe(r);
    expect(SpaceRole.safeParse('admin').success).toBe(false);
  });

  it('MeResponse parses a valid body and strips unknown keys', () => {
    const body = {
      id: ID,
      name: 'Ann',
      email: 'ann@example.com',
      emailVerified: true,
      personalSpaceId: ID,
    };
    expect(MeResponse.parse({ ...body, keycloak_sub: 'x' })).toEqual(body);
  });

  it('MeResponse rejects a missing personal space and a non-uuid id', () => {
    expect(MeResponse.safeParse({ id: ID, name: 'Ann', email: 'a@b.c' }).success).toBe(false);
    expect(
      MeResponse.safeParse({ id: 'x', name: 'Ann', email: 'a@b.c', personalSpaceId: ID }).success,
    ).toBe(false);
  });

  it('SpacesResponse parses a list and rejects a bad role', () => {
    const space = { id: ID, name: 'Personal', role: 'owner', isPersonal: true };
    expect(SpacesResponse.parse({ spaces: [space] })).toEqual({ spaces: [space] });
    expect(SpacesResponse.safeParse({ spaces: [{ ...space, role: 'root' }] }).success).toBe(false);
  });
});
