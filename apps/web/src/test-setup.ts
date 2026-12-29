import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';
import { clearToasts, setToastLifetime } from './lib/toast.ts';

// findBy* and waitFor wait for a condition; under a loaded CI runner (every worker busy) 1 s, the
// default, is too short for a lazy page or a chain of requests. A longer limit costs nothing when the
// condition holds early; tests never sleep for a fixed time instead.
configure({ asyncUtilTimeout: 5_000 });
// toasts stay until dismissed: a test clicking Undo must not race the real 5 s timer (Toaster.test
// turns the timer back on, with fake timers)
setToastLifetime(null);

afterEach(() => {
  cleanup();
  // toasts no longer expire in unit tests: the module-level store must not leak into the next test
  clearToasts();
  if (typeof window !== 'undefined') window.localStorage.clear();
});
