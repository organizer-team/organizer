import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Dev only: with VITE_API_URL unset the app calls `/api/...` on its own origin and the dev server
  // forwards it to the local API (no CORS needed; the API has no CORS support).
  server: { proxy: { '/api': 'http://localhost:3000' } },
});
