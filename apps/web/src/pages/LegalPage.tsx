import { Link } from 'react-router';
import { PageTitle } from './PageHeader.tsx';

/** Placeholder Terms / Privacy pages (public). */
export function LegalPage({ title }: { title: string }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-2xl flex-col gap-4 bg-surface px-6 py-12 text-ink">
      <PageTitle>{title}</PageTitle>
      <p className="text-muted">This page will be published before the launch.</p>
      <Link className="text-primary underline underline-offset-4" to="/signin">
        Back to sign-in
      </Link>
    </main>
  );
}
