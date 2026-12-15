// The demo flow with the keyboard only (NFR-4), in fake mode on the wwis-demo fixtures (spec §6).
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  findingCard,
  findingTitles,
  GOLDEN_FINDINGS,
  LEGEND,
  logPeek,
  PROJECT,
  projectPicker,
  SERVICES,
  tableRows,
  WORKER_ERROR,
} from './wwisDemo';

/** The most Tab presses a step may take: the timeline's markers are tab stops too (FR-T3). */
const MAX_TABS = 400;

/** Presses Tab (or Shift+Tab) until `target` has the focus. */
async function tabTo(page: Page, target: Locator, { backwards = false } = {}): Promise<void> {
  await expect(target).toBeVisible();
  for (let presses = 0; presses < MAX_TABS; presses += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press(backwards ? 'Shift+Tab' : 'Tab');
  }
  throw new Error(`${MAX_TABS} presses of ${backwards ? 'Shift+Tab' : 'Tab'} didn't reach ${target.toString()}`);
}

test('[NFR-4] the whole demo flow works with the keyboard only', async ({ page }) => {
  await page.goto(`/?fake=${PROJECT}`);

  // Choose the project.
  await tabTo(page, projectPicker(page));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('option', { name: new RegExp(`^${PROJECT}`) })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(projectPicker(page)).toContainText(PROJECT);

  // Its findings, in the golden order.
  await expect(findingTitles(page)).toHaveText(GOLDEN_FINDINGS);

  // The table view.
  await tabTo(page, page.getByRole('button', { name: 'Table' }));
  await page.keyboard.press('Enter');
  await expect(tableRows(page)).toHaveCount(SERVICES.length);

  // The worker's logs, from its finding; Escape closes them and gives the focus back.
  const workerLogs = findingCard(page, 'worker keeps crashing').getByRole('button', { name: 'Logs of worker' });
  await tabTo(page, workerLogs);
  await page.keyboard.press('Enter');
  const peek = logPeek(page, 'wwis-demo-worker-1');
  await expect(peek).toContainText(WORKER_ERROR);
  await page.keyboard.press('Escape');
  await expect(peek).toBeHidden();
  await expect(workerLogs).toBeFocused();

  // The Map tab: back to the tabs, then the arrow keys and Enter.
  await tabTo(page, page.getByRole('tab', { name: 'Timeline' }), { backwards: true });
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Map' })).toBeFocused();
  await page.keyboard.press('Enter');
  const map = page.getByRole('tabpanel', { name: 'Map' });
  await expect(map.getByText(LEGEND)).toBeVisible();

  // A node of the map selects its service and offers its logs (FR-M5).
  const worker = map.getByRole('list', { name: 'Services on the map' }).getByRole('button', { name: /^worker,/ });
  await tabTo(page, worker);
  await page.keyboard.press('Enter');
  await expect(worker).toHaveAttribute('aria-pressed', 'true');
  await expect(map.getByText('Selected: worker')).toBeVisible();
  const nodeLogs = map.getByRole('button', { name: 'Logs of worker' });
  await tabTo(page, nodeLogs);
  await page.keyboard.press('Enter');
  await expect(peek).toContainText(WORKER_ERROR);
  await page.keyboard.press('Escape');
  await expect(peek).toBeHidden();
});
