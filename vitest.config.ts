import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    testTimeout: 60000,
    hookTimeout: 60000,
    fileParallelism: false,
    setupFiles: ['./tests/helpers/test-setup.ts'],
    exclude: ['**/node_modules/**', '**/tests/e2e/**', '**/tests/load/**'],
  },
});
