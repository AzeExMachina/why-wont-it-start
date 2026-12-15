/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: './',                       // Docker Desktop serves the UI from /ui
  build: { outDir: 'build' },       // the Dockerfile copies ui/build
  server: { port: 3000, strictPort: true },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    // The Extensions SDK client names its entry only in "browser", which the build reads and Vitest doesn't, and that
    // file is an ES module in a CommonJS package: tests point at it, and Vite transforms it instead of Node loading it.
    alias: { '@docker/extension-api-client': '@docker/extension-api-client/dist/index.js' },
    server: { deps: { inline: ['@docker/extension-api-client'] } },
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      exclude: ['src/test/**', 'src/main.tsx'],
      thresholds: { lines: 80, 'src/domain/**': { lines: 90 } },
    },
  },
});
