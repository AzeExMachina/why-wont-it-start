// `npm run e2e:update-snapshots` (ADR-0014): makes the 3D map's screenshot baselines on Linux, the platform CI compares
// them on, by running the chromium-webgl project in Playwright's container image with --update-snapshots. The image is
// the one of the locked @playwright/test, so the baselines come from the browser that checks them. Docker must run.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ui = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repository = resolve(ui, '..');
const lock = JSON.parse(readFileSync(join(ui, 'package-lock.json'), 'utf8'));
const version = lock.packages['node_modules/@playwright/test'].version;

const { status, error } = spawnSync(
  'docker',
  [
    'run',
    '--rm',
    '-v',
    `${repository}:/work`,
    // An empty volume over node_modules keeps the host's out of the container: its native packages wouldn't run on
    // Linux. `npm ci` fills it.
    '-v',
    '/work/ui/node_modules',
    '-w',
    '/work/ui',
    `mcr.microsoft.com/playwright:v${version}-noble`,
    'sh',
    '-c',
    'npm ci && npx playwright test --project=chromium-webgl --update-snapshots',
  ],
  { stdio: 'inherit' },
);
if (error) throw error;
process.exit(status ?? 1);
