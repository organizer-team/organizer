import { Link } from 'react-router';
import { useDocumentTitle } from '../lib/document-title.ts';
import { PageTitle } from './PageHeader.tsx';

/**
 * Terms / Privacy (public): clearly marked drafts. The real texts are required before other people
 * are invited (deploy runbook).
 */
export function LegalPage({ title }: { title: string }) {
  useDocumentTitle(title);
  return (
    <main className="mx-auto flex min-h-dvh max-w-2xl flex-col gap-4 bg-surface px-6 py-12 text-ink">
      <div className="flex flex-wrap items-center gap-3">
        <PageTitle>{title}</PageTitle>
        <span className="rounded-md border border-danger px-2 py-0.5 text-sm font-semibold text-danger">
          Draft
        </span>
      </div>
      <p role="note" className="text-muted">
        This is a draft placeholder, not the final text. The {title.toLowerCase()} text will be
        published here before other people are invited.
      </p>
      <Link className="text-primary underline underline-offset-4" to="/signin">
        Back to sign-in
      </Link>
    </main>
  );
}
