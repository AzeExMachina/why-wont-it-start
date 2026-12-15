import { defineConfig, devices } from '@playwright/test';

// Browser end-to-end tests (docs/testing.md): the real UI in Chromium, served by the Vite dev server, in fake mode
// (spec §6), so they read recorded fixtures and no Docker. `npm run e2e`; first run: `npx playwright install chromium`.
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: 'http://localhost:3000',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:3000',
    reuseExistingServer: true,
  },
});
