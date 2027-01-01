import { Page } from '../components/Page.tsx';
import { useInTopBar } from '../components/TopBarSlot.tsx';
import type { NavEntry } from '../nav.ts';
import { PageTitle, TopBarTitle } from './PageHeader.tsx';

/** A section's page until its real screen exists: the title and an empty state. */
export function PlaceholderPage({ entry }: { entry: NavEntry }) {
  const Icon = entry.icon;
  const inTopBar = useInTopBar();
  return (
    <Page width="wide">
      <TopBarTitle>{entry.title}</TopBarTitle>
      {inTopBar ? <h1 className="sr-only">{entry.title}</h1> : <PageTitle>{entry.title}</PageTitle>}
      <div className="mt-8 flex flex-col items-center gap-3 rounded-xl border border-border-card bg-surface-raised px-6 py-16 text-center">
        <Icon aria-hidden="true" className="size-8 text-accent" />
        <p className="text-muted">{entry.empty}</p>
      </div>
    </Page>
  );
}
