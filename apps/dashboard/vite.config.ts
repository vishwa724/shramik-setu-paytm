import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // Proxy to the core service in development so the browser sees one origin
    // and there is no CORS setup to get wrong.
    // CORE_URL points it elsewhere, e.g. the prototype's API on :3100.
    proxy: {
      '/v1': process.env.CORE_URL ?? 'http://localhost:3000',
      '/health': process.env.CORE_URL ?? 'http://localhost:3000',
    },
  },
});
