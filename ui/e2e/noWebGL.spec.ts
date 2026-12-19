// The map where WebGL can't start (FR-M12; ADR-0014), in fake mode on the wwis-net fixtures (spec §6, §10). Runs in the
// chromium project, which has no WebGL: choosing 3D falls back to the 2D map and says why.
import { expect, test } from '@playwright/test';
import { NO_WEBGL, openMap, PROJECT, servicesList, SERVICES_3D, viewButton } from './wwisNet';

test('[FR-M12] choosing 3D shows the 2D map with the explanation', async ({ page }) => {
  await page.goto(`/?fake=${PROJECT}`);
  const map = await openMap(page);

  await viewButton(map, '3D').click();

  await expect(map.getByRole('alert')).toHaveText(NO_WEBGL);
  await expect(viewButton(map, '2D')).toHaveAttribute('aria-pressed', 'true');
  await expect(viewButton(map, '3D')).toBeDisabled();
  // The 2D map: its canvas and a button over each node, and none of the 3D view's hint.
  await expect(map.locator('canvas')).toBeVisible();
  await expect(servicesList(map).getByRole('button')).toHaveCount(SERVICES_3D.length);
  await expect(map.getByText('Drag to rotate · Scroll to zoom · Click a block to select it')).toHaveCount(0);

  // The disabled 3D button says why as its tooltip.
  const box = await viewButton(map, '3D').boundingBox();
  if (box === null) throw new Error('the 3D button has no box on the page');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByRole('tooltip')).toHaveText(NO_WEBGL);
});
