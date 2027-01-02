import type { Meta, StoryObj } from '@storybook/react-vite';
import { MemoryRouter } from 'react-router';
import { Avatar } from '../components/Avatar.tsx';
import { InInboxMarker } from '../components/item/InInboxMarker.tsx';
import { Logo, Wordmark } from '../components/Logo.tsx';
import { SignOutButton } from '../components/SignOutButton.tsx';
import { Linkified } from '../components/task/Linkified.tsx';
import { Button } from '../components/ui/button.tsx';
import { Checkbox } from '../components/ui/field.tsx';
import { FitChips } from '../components/ui/fit-chips.tsx';
import { NewButton } from '../components/ui/new-button.tsx';
import { rowControl, rowPadX, rowTap, rowTarget } from '../components/ui/row.tsx';

const meta: Meta = {
  title: 'UI/Primitives',
  parameters: { layout: 'padded' },
};
export default meta;
type Story = StoryObj;

export const BrandMarks: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-6 bg-surface p-4">
      <Logo size={24} />
      <Logo size={32} />
      <Logo size={48} />
      <Wordmark />
    </div>
  ),
};

export const Avatars: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-4 bg-surface p-4">
      <Avatar name="Ann Smith" url={null} />
      <Avatar name="Sergey" url={null} />
      <Avatar name="Maya Lin-Chen" url={null} className="size-9 text-sm" />
      <Avatar name="Alex Rivera" url="https://invalid.example/broken.png" className="size-10" />
    </div>
  ),
};

export const NewButtons: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-4 bg-surface p-4">
      <NewButton label="New project" canEdit onClick={() => {}} />
      <NewButton label="New project" canEdit={false} onClick={() => {}} />
    </div>
  ),
};

export const SignOutButtons: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-4 bg-surface p-4">
      <SignOutButton variant="secondary" onSignOut={() => new Promise(() => {})} />
      <SignOutButton variant="ghost" onSignOut={() => {}}>
        Log out of account
      </SignOutButton>
    </div>
  ),
};

export const InInboxMarkers: Story = {
  render: () => (
    <MemoryRouter>
      <div className="flex flex-wrap items-center gap-4 bg-surface p-4">
        <InInboxMarker spaceId="s1" id="item-1" title="Call the plumber" />
        <InInboxMarker spaceId="s1" id="item-2" title="Dentist appointment" compact />
      </div>
    </MemoryRouter>
  ),
};

export const LinkifiedText: Story = {
  render: () => (
    <div className="max-w-lg bg-surface p-4 text-sm whitespace-pre-wrap text-ink">
      <Linkified
        text={
          'Check the agenda at https://example.com/agenda and the notes (https://example.com/notes).\nPlain text stays escaped: <script>alert(1)</script>.'
        }
      />
    </div>
  ),
};

const chipPill =
  'inline-flex h-6 items-center rounded-full bg-plum-soft px-2.5 text-xs font-medium text-on-plum-soft whitespace-nowrap';

const SAMPLE_CHIPS = [
  'Kitchen renovation',
  'Home',
  'Summer trip',
  'Health & fitness',
  'Taxes 2026',
].map((name, i) => ({
  key: `c-${i}`,
  text: name,
  node: <span className={chipPill}>{name}</span>,
}));

export const FitChipsOverflow: Story = {
  render: () => (
    <div className="flex flex-col gap-6 bg-surface p-4">
      <div className="w-[460px] rounded-lg border border-border p-3">
        <p className="mb-2 text-xs text-muted">Wide container (460 px, single line)</p>
        <FitChips
          chips={SAMPLE_CHIPS}
          label="Linked containers"
          listClassName="flex-nowrap [contain:inline-size]"
          moreClassName="rounded-full bg-surface-raised px-2 py-0.5 text-xs text-muted border border-border"
        />
      </div>
      <div className="w-[220px] rounded-lg border border-border p-3">
        <p className="mb-2 text-xs text-muted">Narrow container (220 px, collapses to +N)</p>
        <FitChips
          chips={SAMPLE_CHIPS}
          label="Linked containers"
          listClassName="flex-nowrap [contain:inline-size]"
          moreClassName="rounded-full bg-surface-raised px-2 py-0.5 text-xs text-muted border border-border"
        />
      </div>
      <div className="w-[220px] rounded-lg border border-border p-3">
        <p className="mb-2 text-xs text-muted">Wrapping layout (shows all)</p>
        <FitChips chips={SAMPLE_CHIPS} label="Linked containers" listClassName="flex-wrap" />
      </div>
    </div>
  ),
};

export const TappableListRow: Story = {
  render: () => (
    <MemoryRouter>
      <ul className="max-w-lg divide-y divide-border rounded-xl border border-border-card bg-surface-raised">
        {['Buy milk', 'Renew passport'].map((title, i) => (
          <li key={title} className={`${rowTap} ${rowPadX} flex items-center gap-3 py-3`}>
            <Checkbox aria-label={`Complete ${title}`} className={rowControl} />
            <a href={`#item-${i}`} className={`${rowTarget} flex-1 text-sm font-medium text-ink`}>
              {title}
            </a>
            <Button variant="ghost" size="sm" className={rowControl}>
              Edit
            </Button>
          </li>
        ))}
      </ul>
    </MemoryRouter>
  ),
};
