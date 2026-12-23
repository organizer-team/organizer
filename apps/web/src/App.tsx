import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { TooltipProvider } from './components/ui/tooltip.tsx';
import { useApplyAppearance } from './lib/appearance.ts';

/** Providers around every screen (also used by Storybook). */
export function AppProviders({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={300}>{children}</TooltipProvider>
    </QueryClientProvider>
  );
}

/** Keeps `<html data-theme data-style>` in step with the preferences. */
export function AppearanceSync() {
  useApplyAppearance();
  return null;
}
