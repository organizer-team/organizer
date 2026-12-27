import { ApiError } from '@organizer/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { screen } from 'storybook/test';
import { personalSpace, sampleMe, sampleSpaces } from '../fixtures.ts';
import { SearchPalette } from '../components/search/SearchPalette.tsx';
import { AccountDeletedScreen } from '../components/AccountDeletedScreen.tsx';
import { AccountNotDeletedScreen } from '../pages/CallbackPage.tsx';
import { DeletedSpacesPage } from '../pages/DeletedSpacesPage.tsx';
import { InvitePage, InviteSignInPrompt } from '../pages/InvitePage.tsx';
import { SearchPage } from '../pages/SearchPage.tsx';
import { DeleteAccountDialog, SettingsIndex, SettingsPage } from '../pages/SettingsPage.tsx';
import { SpaceSettingsPage } from '../pages/SpaceSettingsPage.tsx';
import { RECENT_KEY } from '../lib/recent.ts';
import { storyApi, type Handler } from './mock-api.ts';
import { StoryScreen } from './StoryScreen.tsx';
import { darkCalm, darkVivid, lightCalm, lightVivid } from './themes.ts';

// Phase 2 screens: search (palette and results), space settings, members and invites, the invite
// accept screen with its errors, deleted spaces, profile and account deletion.

const S = personalSpace.id;
const FAMILY = sampleSpaces[1]!.id;
const WORK = sampleSpaces[3]!.id;
const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const hits = {
  items: [
    {
      type: 'task',
      id: u(1),
      spaceId: S,
      spaceName: 'Personal',
      title: 'Buy milk',
      home: 'inbox',
      folderId: null,
      homePath: [],
      archived: false,
      dueDate: '2020-01-01',
      done: false,
    },
    {
      type: 'document',
      id: u(2),
      spaceId: S,
      spaceName: 'Personal',
      title: 'Groceries',
      home: 'resources',
      folderId: u(50),
      homePath: [{ id: u(50), title: 'Home' }],
      archived: false,
      snippet: { text: 'eggs, milk and bread', match: [6, 10] },
    },
    {
      type: 'project',
      id: u(3),
      spaceId: FAMILY,
      spaceName: 'Family',
      title: 'Milk subscription',
      home: 'project',
      folderId: null,
      homePath: [],
      archived: true,
    },
  ],
  nextCursor: null,
  textSearched: true,
};

const members = {
  members: [
    {
      userId: sampleMe.id,
      name: 'Alex Morgan',
      email: sampleMe.email,
      avatarUrl: null,
      role: 'owner',
    },
    { userId: u(77), name: 'Sam Lee', email: 'sam@x.test', avatarUrl: null, role: 'editor' },
    { userId: u(78), name: 'Kim Park', email: 'kim@x.test', avatarUrl: null, role: 'viewer' },
  ],
};
const invites = {
  items: [
    {
      id: u(90),
      email: 'jo@x.test',
      role: 'editor',
      status: 'pending',
      createdAt: '2026-12-20T10:00:00Z',
      createdBy: sampleMe.id,
      expiresAt: '2026-12-27T10:00:00Z',
    },
    {
      id: u(91),
      email: 'lee@x.test',
      role: 'viewer',
      status: 'used',
      createdAt: '2026-12-10T10:00:00Z',
      createdBy: sampleMe.id,
      expiresAt: '2026-12-17T10:00:00Z',
    },
    {
      id: u(92),
      email: 'max@x.test',
      role: 'viewer',
      status: 'expired',
      createdAt: '2026-11-10T10:00:00Z',
      createdBy: sampleMe.id,
      expiresAt: '2026-11-17T10:00:00Z',
    },
  ],
  nextCursor: null,
};
const spaceRoutes = {
  'GET /api/spaces/:id/members': (c: { url: URL }) =>
    c.url.searchParams.get('former') === 'true' ? { members: [] } : members,
  'GET /api/spaces/:id/invites': invites,
};

const at = (
  path: string,
  url: string,
  element: React.ReactNode,
  routes: Record<string, Handler | unknown> = {},
  storage = {},
  bare = false,
) =>
  function Screen() {
    return (
      <StoryScreen
        path={path}
        url={url}
        element={element}
        api={storyApi(routes)}
        storage={storage}
        bare={bare}
      />
    );
  };

const fail =
  (status: number, code: string, extra: Record<string, unknown> = {}) =>
  () => {
    throw new ApiError(status, code, { error: code, ...extra }, null);
  };
const info = {
  spaceId: FAMILY,
  spaceName: 'Garden club',
  inviterName: 'Sam Lee',
  inviterAvatarUrl: null,
  role: 'editor',
  expiresAt: '2027-01-01T10:00:00Z',
};
const invite = (handler: Handler | unknown) =>
  at(
    '/invite/:token',
    '/invite/tok',
    <InvitePage />,
    { 'GET /api/invites/:token': handler },
    {},
    true,
  );

function PaletteStory() {
  const [open, setOpen] = useState(true);
  return (
    <SearchPalette
      open={open}
      onOpenChange={setOpen}
      spaceId={S}
      commands={[
        { id: 'task', label: 'New task', run: () => {} },
        { id: 'agenda', label: 'Go to Agenda', run: () => {} },
        { id: 'switch', label: 'Switch to Family', run: () => {} },
      ]}
    />
  );
}

function DeleteDialogStory() {
  const [open, setOpen] = useState(true);
  return <DeleteAccountDialog open={open} onClose={() => setOpen(false)} />;
}

const stories: Record<string, StoryObj> = {
  Palette: {
    render: at(
      '/',
      '/',
      <PaletteStory />,
      { 'GET /api/search': hits },
      {
        [RECENT_KEY]: [{ type: 'document', id: u(2), title: 'Groceries', spaceId: S }],
      },
    ),
  },
  PaletteResults: {
    render: at('/', '/', <PaletteStory />, { 'GET /api/search': hits }),
    play: async ({ userEvent }) => {
      await userEvent.type(await screen.findByRole('combobox', { name: 'Search' }), 'milk');
      await screen.findByRole('group', { name: 'Titles' });
    },
  },
  SearchResults: {
    render: at('/s/:spaceId/search', `/s/${S}/search?q=milk`, <SearchPage />, {
      'GET /api/search': hits,
    }),
  },
  SearchShortQuery: {
    render: at('/s/:spaceId/search', `/s/${S}/search?q=mi`, <SearchPage />, {
      'GET /api/search': { items: [], nextCursor: null, textSearched: false },
    }),
  },
  SearchError: {
    render: at('/s/:spaceId/search', `/s/${S}/search?q=milk`, <SearchPage />, {
      'GET /api/search': 'error',
    }),
  },
  SpaceSettingsOwner: {
    render: at('/s/:spaceId/settings', `/s/${FAMILY}/settings`, <SpaceSettingsPage />, spaceRoutes),
  },
  SpaceSettingsEditor: {
    render: at('/s/:spaceId/settings', `/s/${WORK}/settings`, <SpaceSettingsPage />, spaceRoutes),
  },
  SpaceSettingsPersonal: {
    render: at('/s/:spaceId/settings', `/s/${S}/settings`, <SpaceSettingsPage />, spaceRoutes),
  },
  SpaceSettingsNoInvites: {
    render: at('/s/:spaceId/settings', `/s/${FAMILY}/settings`, <SpaceSettingsPage />, {
      ...spaceRoutes,
      'GET /api/spaces/:id/invites': { items: [], nextCursor: null },
    }),
  },
  SpaceSettingsError: {
    render: at('/s/:spaceId/settings', `/s/${FAMILY}/settings`, <SpaceSettingsPage />, {
      'GET /api/spaces/:id/members': 'error',
      'GET /api/spaces/:id/invites': 'error',
    }),
  },
  DeletedSpaces: {
    render: at('/spaces/deleted', '/spaces/deleted', <DeletedSpacesPage />, {
      'GET /api/spaces/trash': {
        spaces: [
          {
            id: u(60),
            name: 'Old club',
            deletedAt: '2026-12-20T10:00:00Z',
            deletedBy: sampleMe.id,
            purgeAt: '2027-01-19T10:00:00Z',
          },
        ],
      },
    }),
  },
  DeletedSpacesEmpty: {
    render: at('/spaces/deleted', '/spaces/deleted', <DeletedSpacesPage />, {
      'GET /api/spaces/trash': { spaces: [] },
    }),
  },
  InviteSignIn: {
    render: at('/invite/:token', '/invite/tok', <InviteSignInPrompt />, {}, {}, true),
  },
  Invite: { render: invite(info) },
  InviteExpired: { render: invite(fail(410, 'invite_expired')) },
  InviteEmailMismatch: {
    render: invite(fail(403, 'invite_email_mismatch', { maskedEmail: 'k***@x.test' })),
  },
  InviteAlreadyMember: {
    render: invite(fail(409, 'already_member', { spaceId: WORK, spaceName: 'Work' })),
  },
  Settings: { render: at('/settings/:section', '/settings/profile', <SettingsPage />) },
  SettingsAppearance: {
    render: at('/settings/:section', '/settings/appearance', <SettingsPage />),
  },
  SettingsAccount: { render: at('/settings/:section', '/settings/account', <SettingsPage />) },
  SettingsSectionList: {
    render: at('/settings', '/settings', <SettingsIndex />),
    globals: { viewport: { value: 'w720', isRotated: false } },
  },
  DeleteAccount: {
    render: at('/settings', '/settings', <DeleteDialogStory />, {
      'GET /api/me/deletion-check': { blockedBy: [] },
    }),
  },
  DeleteAccountBlocked: {
    render: at('/settings', '/settings', <DeleteDialogStory />, {
      'GET /api/me/deletion-check': { blockedBy: [{ id: FAMILY, name: 'Family' }] },
    }),
  },
  AccountDeleted: { render: at('/', '/', <AccountDeletedScreen />, {}, {}, true) },
  AccountNotDeleted: {
    render: () => (
      <AccountNotDeletedScreen status="cancelled" onRetry={() => {}} onDone={() => {}} />
    ),
  },
};

const meta: Meta = { title: 'People/Screens' };
export default meta;

const combos = { lightCalm, lightVivid, darkCalm, darkVivid };
const variant = (story: StoryObj, combo: keyof typeof combos): StoryObj => ({
  ...story,
  globals: { ...story.globals, ...combos[combo].globals },
});

export const PaletteLightCalm = variant(stories.Palette!, 'lightCalm');
export const PaletteLightVivid = variant(stories.Palette!, 'lightVivid');
export const PaletteDarkCalm = variant(stories.Palette!, 'darkCalm');
export const PaletteDarkVivid = variant(stories.Palette!, 'darkVivid');
export const PaletteResultsLightCalm = variant(stories.PaletteResults!, 'lightCalm');
export const PaletteResultsLightVivid = variant(stories.PaletteResults!, 'lightVivid');
export const PaletteResultsDarkCalm = variant(stories.PaletteResults!, 'darkCalm');
export const PaletteResultsDarkVivid = variant(stories.PaletteResults!, 'darkVivid');
export const SearchResultsLightCalm = variant(stories.SearchResults!, 'lightCalm');
export const SearchResultsLightVivid = variant(stories.SearchResults!, 'lightVivid');
export const SearchResultsDarkCalm = variant(stories.SearchResults!, 'darkCalm');
export const SearchResultsDarkVivid = variant(stories.SearchResults!, 'darkVivid');
export const SearchShortQueryLightCalm = variant(stories.SearchShortQuery!, 'lightCalm');
export const SearchShortQueryLightVivid = variant(stories.SearchShortQuery!, 'lightVivid');
export const SearchShortQueryDarkCalm = variant(stories.SearchShortQuery!, 'darkCalm');
export const SearchShortQueryDarkVivid = variant(stories.SearchShortQuery!, 'darkVivid');
export const SearchErrorLightCalm = variant(stories.SearchError!, 'lightCalm');
export const SearchErrorLightVivid = variant(stories.SearchError!, 'lightVivid');
export const SearchErrorDarkCalm = variant(stories.SearchError!, 'darkCalm');
export const SearchErrorDarkVivid = variant(stories.SearchError!, 'darkVivid');
export const SpaceSettingsOwnerLightCalm = variant(stories.SpaceSettingsOwner!, 'lightCalm');
export const SpaceSettingsOwnerLightVivid = variant(stories.SpaceSettingsOwner!, 'lightVivid');
export const SpaceSettingsOwnerDarkCalm = variant(stories.SpaceSettingsOwner!, 'darkCalm');
export const SpaceSettingsOwnerDarkVivid = variant(stories.SpaceSettingsOwner!, 'darkVivid');
export const SpaceSettingsEditorLightCalm = variant(stories.SpaceSettingsEditor!, 'lightCalm');
export const SpaceSettingsEditorLightVivid = variant(stories.SpaceSettingsEditor!, 'lightVivid');
export const SpaceSettingsEditorDarkCalm = variant(stories.SpaceSettingsEditor!, 'darkCalm');
export const SpaceSettingsEditorDarkVivid = variant(stories.SpaceSettingsEditor!, 'darkVivid');
export const SpaceSettingsPersonalLightCalm = variant(stories.SpaceSettingsPersonal!, 'lightCalm');
export const SpaceSettingsPersonalLightVivid = variant(
  stories.SpaceSettingsPersonal!,
  'lightVivid',
);
export const SpaceSettingsPersonalDarkCalm = variant(stories.SpaceSettingsPersonal!, 'darkCalm');
export const SpaceSettingsPersonalDarkVivid = variant(stories.SpaceSettingsPersonal!, 'darkVivid');
export const SpaceSettingsNoInvitesLightCalm = variant(
  stories.SpaceSettingsNoInvites!,
  'lightCalm',
);
export const SpaceSettingsNoInvitesLightVivid = variant(
  stories.SpaceSettingsNoInvites!,
  'lightVivid',
);
export const SpaceSettingsNoInvitesDarkCalm = variant(stories.SpaceSettingsNoInvites!, 'darkCalm');
export const SpaceSettingsNoInvitesDarkVivid = variant(
  stories.SpaceSettingsNoInvites!,
  'darkVivid',
);
export const SpaceSettingsErrorLightCalm = variant(stories.SpaceSettingsError!, 'lightCalm');
export const SpaceSettingsErrorLightVivid = variant(stories.SpaceSettingsError!, 'lightVivid');
export const SpaceSettingsErrorDarkCalm = variant(stories.SpaceSettingsError!, 'darkCalm');
export const SpaceSettingsErrorDarkVivid = variant(stories.SpaceSettingsError!, 'darkVivid');
export const DeletedSpacesLightCalm = variant(stories.DeletedSpaces!, 'lightCalm');
export const DeletedSpacesLightVivid = variant(stories.DeletedSpaces!, 'lightVivid');
export const DeletedSpacesDarkCalm = variant(stories.DeletedSpaces!, 'darkCalm');
export const DeletedSpacesDarkVivid = variant(stories.DeletedSpaces!, 'darkVivid');
export const DeletedSpacesEmptyLightCalm = variant(stories.DeletedSpacesEmpty!, 'lightCalm');
export const DeletedSpacesEmptyLightVivid = variant(stories.DeletedSpacesEmpty!, 'lightVivid');
export const DeletedSpacesEmptyDarkCalm = variant(stories.DeletedSpacesEmpty!, 'darkCalm');
export const DeletedSpacesEmptyDarkVivid = variant(stories.DeletedSpacesEmpty!, 'darkVivid');
export const InviteSignInLightCalm = variant(stories.InviteSignIn!, 'lightCalm');
export const InviteSignInLightVivid = variant(stories.InviteSignIn!, 'lightVivid');
export const InviteSignInDarkCalm = variant(stories.InviteSignIn!, 'darkCalm');
export const InviteSignInDarkVivid = variant(stories.InviteSignIn!, 'darkVivid');
export const InviteLightCalm = variant(stories.Invite!, 'lightCalm');
export const InviteLightVivid = variant(stories.Invite!, 'lightVivid');
export const InviteDarkCalm = variant(stories.Invite!, 'darkCalm');
export const InviteDarkVivid = variant(stories.Invite!, 'darkVivid');
export const InviteExpiredLightCalm = variant(stories.InviteExpired!, 'lightCalm');
export const InviteExpiredLightVivid = variant(stories.InviteExpired!, 'lightVivid');
export const InviteExpiredDarkCalm = variant(stories.InviteExpired!, 'darkCalm');
export const InviteExpiredDarkVivid = variant(stories.InviteExpired!, 'darkVivid');
export const InviteEmailMismatchLightCalm = variant(stories.InviteEmailMismatch!, 'lightCalm');
export const InviteEmailMismatchLightVivid = variant(stories.InviteEmailMismatch!, 'lightVivid');
export const InviteEmailMismatchDarkCalm = variant(stories.InviteEmailMismatch!, 'darkCalm');
export const InviteEmailMismatchDarkVivid = variant(stories.InviteEmailMismatch!, 'darkVivid');
export const InviteAlreadyMemberLightCalm = variant(stories.InviteAlreadyMember!, 'lightCalm');
export const InviteAlreadyMemberLightVivid = variant(stories.InviteAlreadyMember!, 'lightVivid');
export const InviteAlreadyMemberDarkCalm = variant(stories.InviteAlreadyMember!, 'darkCalm');
export const InviteAlreadyMemberDarkVivid = variant(stories.InviteAlreadyMember!, 'darkVivid');
export const SettingsLightCalm = variant(stories.Settings!, 'lightCalm');
export const SettingsLightVivid = variant(stories.Settings!, 'lightVivid');
export const SettingsDarkCalm = variant(stories.Settings!, 'darkCalm');
export const SettingsDarkVivid = variant(stories.Settings!, 'darkVivid');
export const DeleteAccountLightCalm = variant(stories.DeleteAccount!, 'lightCalm');
export const DeleteAccountLightVivid = variant(stories.DeleteAccount!, 'lightVivid');
export const DeleteAccountDarkCalm = variant(stories.DeleteAccount!, 'darkCalm');
export const DeleteAccountDarkVivid = variant(stories.DeleteAccount!, 'darkVivid');
export const DeleteAccountBlockedLightCalm = variant(stories.DeleteAccountBlocked!, 'lightCalm');
export const DeleteAccountBlockedLightVivid = variant(stories.DeleteAccountBlocked!, 'lightVivid');
export const DeleteAccountBlockedDarkCalm = variant(stories.DeleteAccountBlocked!, 'darkCalm');
export const DeleteAccountBlockedDarkVivid = variant(stories.DeleteAccountBlocked!, 'darkVivid');
export const AccountDeletedLightCalm = variant(stories.AccountDeleted!, 'lightCalm');
export const AccountDeletedLightVivid = variant(stories.AccountDeleted!, 'lightVivid');
export const AccountDeletedDarkCalm = variant(stories.AccountDeleted!, 'darkCalm');
export const AccountDeletedDarkVivid = variant(stories.AccountDeleted!, 'darkVivid');
export const AccountNotDeletedLightCalm = variant(stories.AccountNotDeleted!, 'lightCalm');
export const AccountNotDeletedLightVivid = variant(stories.AccountNotDeleted!, 'lightVivid');
export const AccountNotDeletedDarkCalm = variant(stories.AccountNotDeleted!, 'darkCalm');
export const AccountNotDeletedDarkVivid = variant(stories.AccountNotDeleted!, 'darkVivid');
