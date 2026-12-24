import type { ApiClient } from '@organizer/shared';
import { createContext, useContext } from 'react';

/** The API client of the app (a fake in tests and stories). */
export const ApiContext = createContext<ApiClient | null>(null);

export function useApi(): ApiClient {
  const api = useContext(ApiContext);
  if (!api) throw new Error('useApi outside ApiContext');
  return api;
}
