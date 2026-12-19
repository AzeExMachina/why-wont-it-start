// The demo flow with the keyboard only (NFR-4), in fake mode on the wwis-demo fixtures (spec §6).
import { expect, test } from '@playwright/test';
import { tabTo } from './tabTo';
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
