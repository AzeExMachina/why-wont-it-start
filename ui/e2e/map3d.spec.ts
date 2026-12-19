// The 3D map in a browser with software WebGL (FR-M7–FR-M12, NFR-2, NFR-4; ADR-0014), in fake mode on the wwis-net
// fixtures (spec §6, §10). Runs in the chromium-webgl project only (playwright.config.ts).
//
// Nothing moves on a screenshot: the user prefers reduced motion, so there is no pulse and a button's move happens at
// once (FR-M3, FR-M10), and Playwright's clock is paused once the view stands, so no frame is drawn until a test runs
// it again. The paused clock also keeps the view from drawing in software at every animation frame while a test reads
// the page, which would load the machine for no use. The baselines are made on Linux, in Playwright's container image:
// `npm run e2e:update-snapshots`.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { firstView, screenPoint } from '../src/ui/mapCamera3d';
import { tabTo } from './tabTo';
import { projectPicker } from './wwisDemo';
import {
  openMap,
  PROJECT,
  recordedLayout3d,
  serviceButton,
  servicesList,
  SERVICES_3D,
  topOfStandingBlock,
  viewButton,
} from './wwisNet';

/** The hint under the 3D view (FR-M10). */
const HINT = 'Drag to rotate · Scroll to zoom · Click a block to select it';

/** The first view's screenshot of wwis-net (FR-M8, FR-M10). */
const FIRST_VIEW = 'wwis-net-3d.png';

test.use({ reducedMotion: 'reduce' });

/** Opens wwis-net in fake mode, on Playwright's clock. */
async function open(page: Page): Promise<void> {
  await page.clock.install();
  await page.goto(`/?fake=${PROJECT}`);
}

/**
 * Waits until the 3D view stands, with the stats of the running services in its labels (FR-M3, FR-M4) and WebGL
 * running (FR-M12); then lets it draw a frame of that and pauses the clock: no frame is drawn until it runs again.
 */
async function viewStands(page: Page, map: Locator): Promise<void> {
  await expect(map.getByText(HINT)).toBeVisible();
  await expect(servicesList(map).getByRole('button')).toHaveCount(SERVICES_3D.length);
  await expect(serviceButton(map, 'cache')).toHaveAccessibleName(/, CPU /);
  await expect(map.getByRole('alert')).toHaveCount(0);
  const nowMs = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(nowMs + 1000);
}

/** Chooses 3D with the pointer, which then leaves, so no block is under it, and waits until the view stands. */
async function show3d(page: Page, map: Locator): Promise<Locator> {
  await viewButton(map, '3D').click();
  await page.mouse.move(0, 0);
  await viewStands(page, map);
  return map.locator('canvas');
}

/** Presses one of the view's buttons (FR-M10), with the pointer, then takes it off, and draws the frames that follow. */
async function press(page: Page, map: Locator, name: string): Promise<void> {
  await map.getByRole('button', { name, exact: true }).click();
  await page.mouse.move(0, 0);
  await page.clock.runFor(1000);
}

test('[FR-M8] the 3D view of wwis-net matches its screenshot', async ({ page }) => {
  await open(page);
  const view = await show3d(page, await openMap(page));

  // Three floors, metrics' pillar and pads, and the arrow from shop to api in the error colour (FR-M8, FR-M9).
  await expect(view).toHaveScreenshot(FIRST_VIEW);
});

test("[FR-M11] a click on db's block, where the camera puts it, selects db", async ({ page }) => {
  await open(page);
  const map = await openMap(page);
  const view = await show3d(page, map);
  const db = serviceButton(map, 'db');
  // db is healthy, so its block stands.
  await expect(db).toHaveAccessibleName(/^db, healthy,/);
  await expect(db).toHaveAttribute('aria-pressed', 'false');

  // The centre of the top of its block, in the first view, as the app's camera works it out (spec §7, "3D camera").
  await view.scrollIntoViewIfNeeded();
  const box = await view.boundingBox();
  if (box === null) throw new Error('the 3D view has no box on the page');
  const layout = recordedLayout3d();
  const at = screenPoint(firstView(layout, box.width / box.height), topOfStandingBlock(layout, 'db'), box);
  await page.mouse.click(box.x + at.x, box.y + at.y);

  await expect(db).toHaveAttribute('aria-pressed', 'true');
  await expect(map.getByText('Selected: db')).toBeVisible();
});

test("[FR-M10] Rotate right, then Reset view, gives the first view's screenshot again", async ({ page }) => {
  await open(page);
  const map = await openMap(page);
  const view = await show3d(page, map);
  const first = await view.screenshot();

  await press(page, map, 'Rotate right');
  expect(await view.screenshot(), 'the view turned').not.toEqual(first);

  await press(page, map, 'Reset view');
  await expect(view).toHaveScreenshot(FIRST_VIEW);
});

/** The canvas's drawing buffer, and its CSS size in device pixels: equal when the view draws at its size. */
const sizesOf = (view: Locator): Promise<{ buffer: number[]; css: number[] }> =>
  view.evaluate((canvas: HTMLCanvasElement) => ({
    buffer: [canvas.width, canvas.height],
    css: [canvas.clientWidth, canvas.clientHeight].map((px) => Math.round(px * window.devicePixelRatio)),
  }));

test('[FR-M8] the 3D view draws at the size of its canvas, also after the window changes size', async ({ page }) => {
  await open(page);
  const view = await show3d(page, await openMap(page));
  const first = await sizesOf(view);
  expect(first.buffer).toEqual(first.css);

  // A narrower window: the page lays the canvas out smaller, and the next frames draw at its new size.
  const viewport = page.viewportSize();
  if (viewport === null) throw new Error('the page has no viewport size');
  await page.setViewportSize({ width: viewport.width - 280, height: viewport.height });
  await expect.poll(async () => (await sizesOf(view)).css, 'the canvas laid out smaller').not.toEqual(first.css);
  await page.clock.runFor(100);
  const after = await sizesOf(view);
  expect(after.buffer).toEqual(after.css);
});

test("[NFR-2] the 3D code isn't requested until 3D is chosen", async ({ page }) => {
  const requested: URL[] = [];
  page.on('request', (request) => requested.push(new URL(request.url())));
  await open(page);
  const map = await openMap(page);
  // The 2D map is shown first (FR-M7).
  await expect(viewButton(map, '2D')).toHaveAttribute('aria-pressed', 'true');
  await expect(servicesList(map).getByRole('button')).toHaveCount(SERVICES_3D.length);
  await expect(map.locator('canvas')).toBeVisible();
  expect(
    requested.filter(({ pathname }) => /three/i.test(pathname)).map(String),
    'the 3D view and Three.js, before 3D is chosen',
  ).toEqual([]);

  await viewButton(map, '3D').click();
  await expect(map.getByText(HINT)).toBeVisible();
  expect(
    requested.some(({ pathname }) => pathname.includes('threeRenderer')),
    'the 3D view, once 3D is chosen',
  ).toBe(true);
  // From the app's own files (NFR-2).
  const origin = new URL(page.url()).origin;
  expect(requested.filter((url) => url.origin !== origin).map(String), 'from anywhere else').toEqual([]);
});

test("[NFR-4] the 3D view with the keyboard only: the switch, the list and the view's buttons", async ({ page }) => {
  await open(page);

  // Choose the project, then the Map tab.
  await tabTo(page, projectPicker(page));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('option', { name: new RegExp(`^${PROJECT}`) })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(projectPicker(page)).toContainText(PROJECT);
  await tabTo(page, page.getByRole('tab', { name: 'Timeline' }));
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Map' })).toBeFocused();
  await page.keyboard.press('Enter');
  const map = page.getByRole('tabpanel', { name: 'Map' });

  // The switch (FR-M7).
  await tabTo(page, viewButton(map, '3D'));
  await page.keyboard.press('Enter');
  await expect(viewButton(map, '3D')).toHaveAttribute('aria-pressed', 'true');
  await viewStands(page, map);

  // The list (FR-M11).
  const db = serviceButton(map, 'db');
  await tabTo(page, db);
  await page.keyboard.press('Enter');
  await expect(db).toHaveAttribute('aria-pressed', 'true');
  await expect(map.getByText('Selected: db')).toBeVisible();

  // The view's buttons (FR-M10): Zoom in four times reaches half the first distance, its limit; Reset view goes back.
  const zoomIn = map.getByRole('button', { name: 'Zoom in', exact: true });
  await tabTo(page, zoomIn);
  for (let presses = 0; presses < 4; presses += 1) await page.keyboard.press('Enter');
  await expect(zoomIn).toBeDisabled();
  const reset = map.getByRole('button', { name: 'Reset view', exact: true });
  await tabTo(page, reset);
  await page.keyboard.press('Enter');
  await expect(zoomIn).toBeEnabled();
});
