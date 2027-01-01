import { Link } from 'react-router';
import { useDocumentTitle } from '../lib/document-title.ts';
import { Button } from '../components/ui/button.tsx';
import { PageTitle } from './PageHeader.tsx';

export function NotFoundPage() {
  useDocumentTitle('Not found');
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-surface px-6 text-center text-ink">
      <PageTitle>Page not found</PageTitle>
      <p className="text-muted">This page does not exist or was moved.</p>
      <Button asChild>
        <Link to="/">Go to my spaces</Link>
      </Button>
    </main>
  );
}
