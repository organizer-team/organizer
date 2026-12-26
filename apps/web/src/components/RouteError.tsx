import { useEffect } from 'react';
import { useRouteError } from 'react-router';
import { Button } from './ui/button.tsx';

/** The screen of a route's error boundary: a render error never blanks the app. */
export function RouteErrorScreen({ onReload }: { onReload?: () => void }) {
  return (
    <div className="flex min-h-[50dvh] flex-col items-center justify-center gap-4 bg-surface px-6 text-center text-ink">
      <h1 className="font-heading text-3xl font-semibold text-heading">Something went wrong</h1>
      <p role="alert" className="max-w-md text-muted">
        This screen could not be shown. Reload to try again.
      </p>
      <Button size="lg" onClick={onReload ?? (() => window.location.reload())}>
        Reload
      </Button>
    </div>
  );
}

/** `errorElement` of every route: logs the error to the console and shows `RouteErrorScreen`. */
export function RouteError() {
  const error = useRouteError();
  useEffect(() => {
    console.error(error);
  }, [error]);
  return <RouteErrorScreen />;
}
