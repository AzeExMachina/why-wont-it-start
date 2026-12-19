// Moving the focus with the keyboard only (NFR-4).
import { expect, type Locator, type Page } from '@playwright/test';

/** The most Tab presses a step may take: the timeline's markers are tab stops too (FR-T3). */
const MAX_TABS = 400;

/** Presses Tab (or Shift+Tab) until `target` has the focus. */
export async function tabTo(page: Page, target: Locator, { backwards = false } = {}): Promise<void> {
  await expect(target).toBeVisible();
  for (let presses = 0; presses < MAX_TABS; presses += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press(backwards ? 'Shift+Tab' : 'Tab');
  }
  throw new Error(`${MAX_TABS} presses of ${backwards ? 'Shift+Tab' : 'Tab'} didn't reach ${target.toString()}`);
}
