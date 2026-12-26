import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // The build's version (git SHA; the image build passes GIT_SHA), shown in Settings and sent with
  // client error reports. `dev` when neither is set.
  define: {
    __APP_VERSION__: JSON.stringify(process.env.VITE_APP_VERSION || process.env.GIT_SHA || 'dev'),
  },
  // Dev only: with VITE_API_URL unset the app calls `/api/...` on its own origin and the dev server
  // forwards it to the local API (no CORS needed; the API has no CORS support); `/collab` (with
  // VITE_COLLAB_URL unset) goes to the local co-editing server's WebSocket.
  server: {
    proxy: {
      '/api': 'http://localhost:3000',
      '/collab': { target: 'ws://localhost:1234', ws: true },
    },
  },
});
