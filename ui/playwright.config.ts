import { defineConfig, devices } from '@playwright/test';

// Browser end-to-end tests (docs/testing.md): the real UI in Chromium, served by the Vite dev server, in fake mode
// (spec §6), so they read recorded fixtures and no Docker. `npm run e2e`; first run: `npx playwright install chromium`.
//
// Two projects (ADR-0014): `chromium` runs every spec but the 3D map's, without WebGL; `chromium-webgl` runs only the 3D
// map's, with WebGL drawn in software by SwiftShader, since the runners have no GPU. Its screenshots are compared with
// baselines made on Linux in Playwright's container image, the image CI runs the tests in: `npm run e2e:update-snapshots`.
// Elsewhere fonts and rendering differ, so on other platforms the screenshots aren't compared; everything else is.
const MAP3D_SPEC = '**/map3d.spec.ts';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: 'http://localhost:3000',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      testIgnore: MAP3D_SPEC,
      use: {
        ...devices['Desktop Chrome'],
        // Playwright turns SwiftShader on in every Chromium it launches, so WebGL is turned off here: choosing 3D falls
        // back to the 2D map, as where WebGL can't start (FR-M12).
        launchOptions: { args: ['--disable-webgl'] },
      },
    },
    {
      name: 'chromium-webgl',
      testMatch: MAP3D_SPEC,
      ignoreSnapshots: process.platform !== 'linux',
      use: {
        ...devices['Desktop Chrome'],
        // WebGL in software, through SwiftShader, on every machine, a GPU or not, so the frames are the same (ADR-0014).
        // Fine for these tests, which load nothing but the app.
        launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader-webgl', '--enable-unsafe-swiftshader'] },
      },
    },
  ],
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:3000',
    reuseExistingServer: true,
  },
});
