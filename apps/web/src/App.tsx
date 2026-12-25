import { ApiError, NetworkError, type ApiClient } from '@organizer/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { ApiContext } from './api/context.tsx';
import { SessionContext, type Session } from './auth/session.tsx';
import { Toaster } from './components/Toaster.tsx';
import { TooltipProvider } from './components/ui/tooltip.tsx';
import { useApplyAppearance } from './lib/appearance.ts';
import { CollabContext, type CollabConnector } from './collab/context.tsx';
import { LiveContext, type LiveConnector } from './live/live.ts';

/** Retries only what may pass later: no answer, 5xx (503 `auth_unavailable` after `Retry-After`). */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (error instanceof NetworkError) return failureCount < 3;
  if (error instanceof ApiError) return error.status >= 500 && failureCount < 3;
  return false;
}

export function retryDelay(attempt: number, error: unknown): number {
  if (error instanceof ApiError && error.retryAfter !== null) return error.retryAfter * 1000;
  return Math.min(1000 * 2 ** attempt, 30_000);
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: shouldRetry, retryDelay },
      mutations: { retry: false },
    },
  });
}

/**
 * Providers around every screen (also used by tests and Storybook): TanStack Query, tooltips, and
 * when given the API client, the session and the live-update connector; the toasts.
 */
export function AppProviders({
  children,
  api,
  session,
  queryClient: given,
  live,
  collab,
}: {
  children: ReactNode;
  api?: ApiClient;
  session?: Session;
  queryClient?: QueryClient;
  live?: LiveConnector;
  /** The co-editing sessions of documents (Hocuspocus in the app, fakes in tests and stories). */
  collab?: CollabConnector;
}) {
  const [queryClient] = useState(() => given ?? createQueryClient());
  let tree = (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={300}>
        {children}
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
  if (live) tree = <LiveContext.Provider value={live}>{tree}</LiveContext.Provider>;
  if (collab) tree = <CollabContext.Provider value={collab}>{tree}</CollabContext.Provider>;
  if (api) tree = <ApiContext.Provider value={api}>{tree}</ApiContext.Provider>;
  if (session) tree = <SessionContext.Provider value={session}>{tree}</SessionContext.Provider>;
  return tree;
}

/** Keeps `<html data-theme data-style>` in step with the preferences. */
export function AppearanceSync() {
  useApplyAppearance();
  return null;
}
