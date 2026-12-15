// The demo flow in a browser, in fake mode on the wwis-demo fixtures (spec §6, docs/testing.md): choose the project,
// read its findings, its table, the worker's logs and the map.
import { expect, test } from '@playwright/test';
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

test.beforeEach(async ({ page }) => {
  await page.goto(`/?fake=${PROJECT}`);
});

test('[FR-P1] the picker lists wwis-demo with 9 services and status error', async ({ page }) => {
  await projectPicker(page).click();

  const option = page.getByRole('option', { name: new RegExp(`^${PROJECT}`) });
  await expect(option).toContainText('9 services');
  await expect(option).toContainText('error');
});

test.describe('with wwis-demo chosen', () => {
  test.beforeEach(async ({ page }) => {
    await projectPicker(page).click();
    await page.getByRole('option', { name: new RegExp(`^${PROJECT}`) }).click();
  });

  test('[FR-D10] the findings appear in the golden order, the root cause first', async ({ page }) => {
    await expect(findingTitles(page)).toHaveText(GOLDEN_FINDINGS);
    await expect(findingCard(page, 'db is unhealthy')).toContainText('Root cause');
  });

  test('[FR-T8] the table view lists the 9 services', async ({ page }) => {
    await page.getByRole('button', { name: 'Table' }).click();

    await expect(tableRows(page)).toHaveCount(SERVICES.length);
    await expect(tableRows(page).locator('td:first-child')).toHaveText(SERVICES);
  });

  test(`[FR-L1] the worker's logs contain "${WORKER_ERROR}"`, async ({ page }) => {
    await findingCard(page, 'worker keeps crashing').getByRole('button', { name: 'Logs of worker' }).click();

    const peek = logPeek(page, 'wwis-demo-worker-1');
    await expect(peek).toContainText(WORKER_ERROR);
    await peek.getByRole('button', { name: 'Close' }).click();
    await expect(peek).toBeHidden();
  });

  test('[FR-M6] the Map tab shows the canvas and the legend', async ({ page }) => {
    await page.getByRole('tab', { name: 'Map' }).click();

    const map = page.getByRole('tabpanel', { name: 'Map' });
    await expect(map.locator('canvas')).toBeVisible();
    await expect(map.getByRole('list', { name: 'Services on the map' }).getByRole('button')).toHaveCount(
      SERVICES.length,
    );
    await expect(map.getByText(LEGEND)).toBeVisible();
  });
});
