// What the e2e tests expect of the wwis-demo fixture set in fake mode (spec §6, §10), and where the page shows it.
import type { Locator, Page } from '@playwright/test';

export const PROJECT = 'wwis-demo';

/**
 * The titles of the findings in the golden order (spec §7, "Findings"; the golden test in engine.test.ts): the root
 * cause first, then the errors by time, then blocked, warning and info.
 */
export const GOLDEN_FINDINGS = [
  'db is unhealthy',
  "web can't use port 18080",
  'worker keeps crashing',
  'hog ran out of memory',
  'oneshot exited with code 2',
  'api is waiting for db',
  'docs took 40 s to become healthy',
  "web doesn't wait for cache to be ready",
];

/** The demo's services, in the order of the timeline's rows (FR-T1): by name. */
export const SERVICES = ['admin', 'api', 'cache', 'db', 'docs', 'hog', 'oneshot', 'web', 'worker'];

/** The line worker writes to stderr before it exits (§10). */
export const WORKER_ERROR = 'REDIS_URL is not set';

/** The map's legend (FR-M6). */
export const LEGEND =
  'Arrows show dependencies, not traffic. Docker reports network use per container, not between containers.';

export const projectPicker = (page: Page): Locator => page.getByRole('combobox', { name: /^Project/ });

export const findings = (page: Page): Locator => page.getByRole('region', { name: 'Findings' });

/** The titles of the live findings' cards, in the order the panel shows them. */
export const findingTitles = (page: Page): Locator => findings(page).getByRole('article').getByRole('heading');

/** The finding card with this title. */
export const findingCard = (page: Page, title: string): Locator =>
  findings(page).getByRole('article', { name: title, exact: true });

/** The body rows of the timeline's table view (FR-T8). */
export const tableRows = (page: Page): Locator =>
  page.getByRole('table', { name: 'Timeline' }).locator('tbody').getByRole('row');

/** The log peek of a container (FR-L1), titled with its name. */
export const logPeek = (page: Page, container: string): Locator => page.getByRole('dialog', { name: `Logs ${container}` });
