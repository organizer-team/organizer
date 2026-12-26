import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/brygada-1918/500.css';
import '@fontsource/brygada-1918/600.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { apiClient } from './api/client.ts';
import { AppearanceSync, AppProviders } from './App.tsx';
import { OidcSessionProvider } from './auth/oidc.tsx';
import { browserCollabConnector } from './collab/hocuspocus.ts';
import { installBrowserErrorReporter } from './lib/browser-error-reporter.ts';
import { browserLiveConnector } from './live/connector.ts';
import { routes } from './routes.tsx';

installBrowserErrorReporter();
const router = createBrowserRouter(routes);

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <OidcSessionProvider>
      <AppProviders api={apiClient} live={browserLiveConnector} collab={browserCollabConnector}>
        <AppearanceSync />
        <RouterProvider router={router} />
      </AppProviders>
    </OidcSessionProvider>
  </StrictMode>,
);
