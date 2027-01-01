import { Page } from '../components/Page.tsx';
import { useDocumentTitle } from '../lib/document-title.ts';
import { useRestoreSpace, useTrashedSpaces } from '../api/people.ts';
import { formatStamp } from '../components/task/TaskPanel.tsx';
import { useInTopBar } from '../components/TopBarSlot.tsx';
import { Button } from '../components/ui/button.tsx';
import { PageTitle, TopBarTitle } from './PageHeader.tsx';

/** `/spaces/deleted` (SP-*): the trashed spaces I own, with Restore; deleted forever after 30 days. */
export function DeletedSpacesPage() {
  useDocumentTitle('Deleted spaces');
  const inTopBar = useInTopBar();
  const trashed = useTrashedSpaces();
  const restore = useRestoreSpace();
  return (
    <Page width="wide">
      <TopBarTitle>Deleted spaces</TopBarTitle>
      {inTopBar ? (
        <h1 className="sr-only">Deleted spaces</h1>
      ) : (
        <PageTitle>Deleted spaces</PageTitle>
      )}
      <div className="max-w-[672px]">
        <p className="mt-2 text-sm text-muted">Deleted spaces are removed forever after 30 days.</p>
        {trashed.isPending ? (
          <p aria-busy="true" className="mt-6 text-muted">
            Loading…
          </p>
        ) : trashed.isError ? (
          <p role="alert" className="mt-6">
            Couldn’t load the deleted spaces.
          </p>
        ) : trashed.data.length === 0 ? (
          <p className="mt-6 text-muted">No deleted spaces.</p>
        ) : (
          <ul
            aria-label="Deleted spaces"
            className="mt-6 flex flex-col divide-y divide-border rounded-xl border border-border-card bg-surface-raised"
          >
            {trashed.data.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
                <span className="min-w-0 flex-1 truncate">{s.name}</span>
                <span className="text-xs text-muted">Deleted forever {formatStamp(s.purgeAt)}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={`Restore ${s.name}`}
                  disabled={restore.isPending}
                  onClick={() => restore.mutate({ id: s.id, name: s.name })}
                >
                  Restore
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Page>
  );
}
