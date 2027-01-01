import { describe, expect, it } from 'vitest';
import {
  AcceptInviteBody,
  AccountDeletedResponse,
  ClientConfigResponse,
  ClientErrorReport,
  redactInviteTokens,
  DeleteMeBody,
  DeletionCheckResponse,
  EmailMismatchResponse,
  FormerMember,
  MissingEmailResponse,
  PatchMeBody,
  SoleOwnerResponse,
  StoredPreferences,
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
  SpacePatchBody,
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
      displayName: 'Ann',
      customName: null,
      email: 'ann@example.com',
      emailVerified: true,
      avatarUrl: null,
      preferences: {
        theme: 'system',
        weekStart: 'monday',
        style: 'calm',
        dateFormat: 'dmy',
        timeFormat: '24h',
      },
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
    const space = {
      id: ID,
      name: 'Personal',
      role: 'owner',
      isPersonal: true,
      version: 1,
      memberCount: 1,
    };
    expect(SpacesResponse.parse({ spaces: [space] })).toEqual({ spaces: [space] });
    const noCount: Partial<typeof space> = { ...space };
    delete noCount.memberCount;
    expect(SpacesResponse.safeParse({ spaces: [noCount] }).success).toBe(false);
    expect(SpacesResponse.safeParse({ spaces: [{ ...space, memberCount: 0 }] }).success).toBe(
      false,
    );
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

  it('SpacePatchBody needs a name and a baseVersion >= 1', () => {
    expect(SpacePatchBody.parse({ name: ' Team ', baseVersion: 2 })).toEqual({
      name: 'Team',
      baseVersion: 2,
    });
    for (const bad of [{ name: 'Team' }, { name: 'Team', baseVersion: 0 }, { baseVersion: 1 }])
      expect(SpacePatchBody.safeParse(bad).success).toBe(false);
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
    // a used invite whose acceptor deleted the account keeps no email
    expect(Invite.parse({ ...used, email: null })).toEqual({ ...used, email: null });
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
      inviterAvatarUrl: null,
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

describe('me and account schemas', () => {
  it('PatchMeBody trims the display name, accepts 1-100 code points and null, rejects unknown keys', () => {
    expect(PatchMeBody.parse({ displayName: '  Ann  ' })).toEqual({ displayName: 'Ann' });
    expect(PatchMeBody.parse({ displayName: null })).toEqual({ displayName: null });
    expect(PatchMeBody.parse({ displayName: '😀'.repeat(100) }).displayName).toBe('😀'.repeat(100));
    for (const bad of [
      { displayName: '' },
      { displayName: '   ' },
      { displayName: 'x'.repeat(101) },
      { displayName: 1 },
      { name: 'Ann' },
      { preferences: { theme: 'blue' } },
      { preferences: { weekStart: 'friday' } },
      { preferences: { style: 'loud' } },
      { preferences: { dateFormat: 'ymd' } },
      { preferences: { timeFormat: '10h' } },
      { preferences: { theme: 'dark', other: 1 } },
    ])
      expect(PatchMeBody.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    expect(PatchMeBody.parse({ preferences: { weekStart: 'sunday' } })).toEqual({
      preferences: { weekStart: 'sunday' },
    });
    expect(PatchMeBody.parse({ preferences: { style: 'vivid' } })).toEqual({
      preferences: { style: 'vivid' },
    });
    expect(PatchMeBody.parse({ preferences: { dateFormat: 'iso', timeFormat: '12h' } })).toEqual({
      preferences: { dateFormat: 'iso', timeFormat: '12h' },
    });
  });

  it('StoredPreferences fills defaults and ignores unknown or invalid stored values', () => {
    expect(StoredPreferences.parse({})).toEqual({
      theme: 'system',
      weekStart: 'monday',
      style: 'calm',
      dateFormat: 'dmy',
      timeFormat: '24h',
    });
    expect(
      StoredPreferences.parse({
        theme: 'dark',
        weekStart: 'x',
        style: 'loud',
        dateFormat: 'bad',
        timeFormat: 'bad',
        extra: 1,
      }),
    ).toEqual({
      theme: 'dark',
      weekStart: 'monday',
      style: 'calm',
      dateFormat: 'dmy',
      timeFormat: '24h',
    });
    expect(StoredPreferences.parse({ style: 'vivid' }).style).toBe('vivid');
    expect(StoredPreferences.parse({ dateFormat: 'mdy', timeFormat: '12h' })).toMatchObject({
      dateFormat: 'mdy',
      timeFormat: '12h',
    });
  });

  it('account bodies and errors', () => {
    expect(DeleteMeBody.safeParse({ confirmEmail: 'a@b.c' }).success).toBe(true);
    expect(DeleteMeBody.safeParse({}).success).toBe(false);
    expect(
      DeletionCheckResponse.parse({ blockedBy: [{ id: ID, name: 'Team' }] }).blockedBy,
    ).toHaveLength(1);
    expect(SoleOwnerResponse.safeParse({ error: 'sole_owner', spaces: [] }).success).toBe(false);
    expect(
      SoleOwnerResponse.safeParse({ error: 'sole_owner', spaces: [{ id: ID, name: 'T' }] }).success,
    ).toBe(true);
    expect(MissingEmailResponse.parse({ error: 'missing_email' })).toEqual({
      error: 'missing_email',
    });
    expect(AccountDeletedResponse.parse({ error: 'account_deleted' })).toEqual({
      error: 'account_deleted',
    });
    expect(EmailMismatchResponse.parse({ error: 'email_mismatch' })).toEqual({
      error: 'email_mismatch',
    });
    expect(EmailMismatchResponse.safeParse({ error: 'invalid_request' }).success).toBe(false);
    expect(
      FormerMember.safeParse({
        userId: ID,
        name: 'Deleted user',
        email: null,
        avatarUrl: null,
        leftAt: '2026-12-16T00:00:00.000Z',
      }).success,
    ).toBe(true);
  });

  it('ClientConfigResponse takes x.y.z versions only', () => {
    const v = { ios: '1.2.3', android: '0.10.0' };
    expect(ClientConfigResponse.safeParse({ minVersion: v, latestVersion: v }).success).toBe(true);
    for (const bad of ['1.2', '01.2.3', '1.2.3-beta', 'v1.2.3', ''])
      expect(
        ClientConfigResponse.safeParse({ minVersion: { ...v, ios: bad }, latestVersion: v })
          .success,
        bad,
      ).toBe(false);
  });

  it('ClientErrorReport enforces limits and rejects extra keys', () => {
    const ok = { route: '/tasks', message: 'boom', version: 'abc', userAgent: 'UA' };
    expect(ClientErrorReport.safeParse(ok).success).toBe(true);
    expect(ClientErrorReport.safeParse({ ...ok, stack: 's'.repeat(8192) }).success).toBe(true);
    expect(ClientErrorReport.safeParse({ ...ok, stack: 's'.repeat(8193) }).success).toBe(false);
    expect(ClientErrorReport.safeParse({ ...ok, route: 'r'.repeat(501) }).success).toBe(false);
    expect(ClientErrorReport.safeParse({ ...ok, message: 'm'.repeat(2001) }).success).toBe(false);
    expect(ClientErrorReport.safeParse({ ...ok, version: 'v'.repeat(65) }).success).toBe(false);
    expect(ClientErrorReport.safeParse({ ...ok, userAgent: 'u'.repeat(501) }).success).toBe(false);
    expect(ClientErrorReport.safeParse({ ...ok, content: 'x' }).success).toBe(false);
    const noMessage: Record<string, unknown> = { ...ok };
    delete noMessage.message;
    expect(ClientErrorReport.safeParse(noMessage).success).toBe(false);
  });

  it('redactInviteTokens hides invite tokens in routes, messages and stacks', () => {
    expect(redactInviteTokens('/invite/abc_DEF-123')).toBe('/invite/[redacted]');
    expect(redactInviteTokens('/invite/abc?x=1#h')).toBe('/invite/[redacted]?x=1#h');
    expect(redactInviteTokens('GET https://h/api/invites/tok123 failed')).toBe(
      'GET https://h/api/invites/[redacted] failed',
    );
    expect(redactInviteTokens('at "/api/invites/tok/x"')).toBe('at "/api/invites/[redacted]/x"');
    expect(redactInviteTokens('POST /api/invites/accept')).toBe('POST /api/invites/accept');
    expect(redactInviteTokens('/s/1/tasks')).toBe('/s/1/tasks');
  });
});
