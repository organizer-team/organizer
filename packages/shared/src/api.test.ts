import { describe, expect, it } from 'vitest';
import {
  AcceptInviteBody,
  AlreadyMemberResponse,
  CreateInviteBody,
  Invite,
  InviteEmailMismatchResponse,
  InviteInfo,
  InvitesQuery,
  InviteTokenParams,
  MemberParams,
  MemberRoleBody,
  MeResponse,
  SpaceNameBody,
  SpaceParams,
  SpaceRole,
  SpacesResponse,
} from './index.js';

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

describe('request schemas', () => {
  it('SpaceNameBody trims and accepts 1-200 characters', () => {
    expect(SpaceNameBody.parse({ name: '  Team ' })).toEqual({ name: 'Team' });
    expect(SpaceNameBody.safeParse({ name: 'x'.repeat(200) }).success).toBe(true);
    for (const bad of [
      { name: '' },
      { name: '   ' },
      { name: 'x'.repeat(201) },
      {},
      { name: 1 },
      null,
    ])
      expect(SpaceNameBody.safeParse(bad).success).toBe(false);
  });

  it('path params need UUIDs', () => {
    expect(SpaceParams.safeParse({ id: ID }).success).toBe(true);
    expect(SpaceParams.safeParse({ id: 'not-a-uuid' }).success).toBe(false);
    expect(MemberParams.safeParse({ id: ID, userId: '1' }).success).toBe(false);
  });

  it('MemberRoleBody accepts the three roles', () => {
    expect(MemberRoleBody.parse({ role: 'owner' })).toEqual({ role: 'owner' });
    expect(MemberRoleBody.safeParse({ role: 'admin' }).success).toBe(false);
  });

  it('CreateInviteBody needs an email and rejects role owner', () => {
    expect(CreateInviteBody.parse({ email: 'b@example.com', role: 'editor' })).toEqual({
      email: 'b@example.com',
      role: 'editor',
    });
    expect(CreateInviteBody.safeParse({ email: 'b@example.com', role: 'viewer' }).success).toBe(
      true,
    );
    expect(CreateInviteBody.safeParse({ email: 'b@example.com', role: 'owner' }).success).toBe(
      false,
    );
    expect(CreateInviteBody.safeParse({ email: 'nope', role: 'viewer' }).success).toBe(false);
    expect(CreateInviteBody.safeParse({ role: 'viewer' }).success).toBe(false);
  });

  it('AcceptInviteBody needs a 43-character base64url token', () => {
    const token = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE';
    expect(token).toHaveLength(43);
    expect(AcceptInviteBody.safeParse({ token }).success).toBe(true);
    for (const bad of [token.slice(1), `${token}A`, `${token.slice(1)}=`, `${token.slice(1)}+`, ''])
      expect(AcceptInviteBody.safeParse({ token: bad }).success).toBe(false);
  });

  it('Invite is strict: a token or hash field is rejected; status and the optional fields', () => {
    const invite = {
      id: ID,
      email: 'b@example.com',
      role: 'viewer',
      status: 'pending',
      createdAt: '2026-12-11T10:00:00.000Z',
      createdBy: ID,
      expiresAt: '2026-12-18T10:00:00.000Z',
    };
    expect(Invite.parse(invite)).toEqual(invite);
    expect(Invite.safeParse({ ...invite, tokenHash: 'ab' }).success).toBe(false);
    expect(Invite.safeParse({ ...invite, role: 'owner' }).success).toBe(false);
    expect(Invite.safeParse({ ...invite, status: 'invalid' }).success).toBe(false);
    const used = { ...invite, status: 'used', acceptedAt: invite.createdAt, acceptedBy: ID };
    expect(Invite.parse(used)).toEqual(used);
    const revoked = { ...invite, status: 'revoked', revokedAt: invite.createdAt, createdBy: null };
    expect(Invite.parse(revoked)).toEqual(revoked);
  });

  it('InvitesQuery: status is a comma list of statuses', () => {
    expect(InvitesQuery.parse({})).toEqual({ limit: 100 });
    expect(InvitesQuery.parse({ status: 'pending' }).status).toEqual(['pending']);
    expect(InvitesQuery.parse({ status: 'used,revoked', limit: '5' })).toEqual({
      status: ['used', 'revoked'],
      limit: 5,
    });
    for (const bad of ['', 'nope', 'pending,', 'Pending'])
      expect(InvitesQuery.safeParse({ status: bad }).success).toBe(false);
  });

  it('InviteInfo and the invite error bodies are strict', () => {
    const info = {
      spaceId: ID,
      spaceName: 'Team',
      inviterName: null,
      role: 'editor',
      expiresAt: '2026-12-18T10:00:00.000Z',
    };
    expect(InviteInfo.parse(info)).toEqual(info);
    expect(InviteInfo.safeParse({ ...info, email: 'b@example.com' }).success).toBe(false);
    const mismatch = { error: 'invite_email_mismatch', maskedEmail: 's***@gmail.com' };
    expect(InviteEmailMismatchResponse.parse(mismatch)).toEqual(mismatch);
    expect(InviteEmailMismatchResponse.safeParse({ ...mismatch, spaceName: 'x' }).success).toBe(
      false,
    );
    const member = { error: 'already_member', spaceId: ID, spaceName: 'Team' };
    expect(AlreadyMemberResponse.parse(member)).toEqual(member);
  });

  it('InviteTokenParams takes any string (a malformed token is 404 in the route)', () => {
    expect(InviteTokenParams.safeParse({ token: 'x' }).success).toBe(true);
    expect(InviteTokenParams.safeParse({ token: 'x'.repeat(5000) }).success).toBe(true);
    expect(InviteTokenParams.safeParse({}).success).toBe(false);
  });
});
