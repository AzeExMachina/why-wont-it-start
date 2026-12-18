// Fake mode without the demo stack (spec §6): the empty fixture set, and a ?fake= that names no fixture set.
import { expect, test } from '@playwright/test';

test('[FR-P4] with no Compose projects, shows the explanation and "docker compose up -d"', async ({ page }) => {
  await page.goto('/?fake=empty');

  await expect(page.getByRole('heading', { level: 1, name: "Why won't it start?" })).toBeVisible();
  await expect(page.getByText('No Compose projects yet. Start one, and it shows up here:')).toBeVisible();
  await expect(page.getByText('docker compose up -d', { exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: /^Project/ })).toHaveCount(0);
});

test('[§6] a ?fake= that names no fixture set shows which sets there are, in place of the app', async ({ page }) => {
  await page.goto('/?fake=nope');

  await expect(page.getByRole('alert')).toHaveText('No fixture set named "nope". Sets: empty, wwis-demo, wwis-net.');
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(0);
});
