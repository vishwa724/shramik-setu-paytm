import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    // Fresh module registry per file, so the API client's module-level
    // refresh latch cannot leak between test files.
    isolate: true,
    restoreMocks: true,
  },
});
