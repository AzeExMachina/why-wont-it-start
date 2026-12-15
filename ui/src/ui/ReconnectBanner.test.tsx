// The reconnect banner (FR-C1): "Reconnecting to Docker…" under the header while a `docker events` stream is down, on
// the real project store with the fake gateway and the recorded fixtures (src/test/storeOnFixtures.ts). The fake's
// endStream() ends every open stream, as when Docker stops; the store opens them again 1 s later, and a stream that
// sends nothing is back once it has stayed open for 2 s (§8, "Reconnect"). Vitest's fake timers move the clock.
import { act, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import App from '../App';
import { RECONNECT_MIN_MS, RECONNECT_SETTLE_MS, type ProjectStore } from '../state/projectStore';
import { disposeStores, memoryStorage, storeOnFixtures } from '../test/storeOnFixtures';

const PROJECT = 'wwis-demo';
const RECONNECTING = 'Reconnecting to Docker…';
/** From the end of the streams until the last of them is back: reopened after 1 s, settled 2 s later. */
const BACK_AFTER_MS = RECONNECT_MIN_MS + RECONNECT_SETTLE_MS;

/** Moves the clock, and the timers that read it, `ms` on. */
async function wait(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Docker stops: the fake ends every open stream. */
function dockerStops(gateway: { endStream(): void }): void {
  act(() => gateway.endStream());
}

const connectionOf = (store: ProjectStore): string => store.getSnapshot().connection;

/** Expects `element` to come after the header and before the project picker in the page. */
function expectBetweenHeaderAndPicker(element: HTMLElement): void {
  const header = screen.getByRole('heading', { level: 1, name: "Why won't it start?" });
  const picker = screen.getByRole('combobox', { name: /^Project/ });
  expect(header.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING, 'after the header').toBeTruthy();
  expect(element.compareDocumentPosition(picker) & Node.DOCUMENT_POSITION_FOLLOWING, 'before the picker').toBeTruthy();
}

describe('ReconnectBanner', () => {
  afterEach(() => {
    disposeStores();
    vi.useRealTimers();
  });

  it('[FR-C1] shows "Reconnecting to Docker…" while reconnecting and hides it when live again', async () => {
    vi.useFakeTimers();
    const { store, now, gateway } = await storeOnFixtures({ storage: memoryStorage(PROJECT) });
    await store.start();
    render(<App store={store} now={now} />);
    await wait(0);

    // Live: no banner.
    expect(connectionOf(store)).toBe('live');
    expect(screen.queryByText(RECONNECTING)).not.toBeInTheDocument();

    // Docker stops: both streams end, and the banner shows between the header and the project picker. The chosen
    // project stays on the page as it was.
    dockerStops(gateway);
    expect(connectionOf(store)).toBe('reconnecting');
    const banner = screen.getByText(RECONNECTING);
    expect(banner).toBeVisible();
    expectBetweenHeaderAndPicker(banner);
    expect(screen.getByRole('tabpanel', { name: 'Timeline' })).toBeVisible();
    expect(within(screen.getByRole('region', { name: 'Findings' })).getAllByRole('article')).toHaveLength(8);

    // The streams open again after 1 s. The project's is back at once, the project list's only once it has stayed
    // open for 2 s: the banner stays until then...
    await wait(BACK_AFTER_MS - 1);
    expect(connectionOf(store)).toBe('reconnecting');
    expect(screen.getByText(RECONNECTING)).toBeVisible();

    // ...and goes once every stream is back.
    await wait(1);
    expect(connectionOf(store)).toBe('live');
    expect(screen.queryByText(RECONNECTING)).not.toBeInTheDocument();
    expect(screen.getByRole('tabpanel', { name: 'Timeline' })).toBeVisible();
  });

  it('[FR-C1] shows the banner before a project is chosen too, when the project-list stream ends', async () => {
    vi.useFakeTimers();
    const { store, now, gateway } = await storeOnFixtures();
    await store.start();
    render(<App store={store} now={now} />);
    await wait(0);
    expect(screen.getByText('Choose a project to see how it started.')).toBeVisible();

    // Only the project-list stream is open: its end shows the banner, and the picker stays.
    dockerStops(gateway);
    expect(connectionOf(store)).toBe('reconnecting');
    expect(screen.getByText(RECONNECTING)).toBeVisible();
    expect(screen.getByRole('combobox', { name: /^Project/ })).toBeVisible();

    await wait(BACK_AFTER_MS);
    expect(connectionOf(store)).toBe('live');
    expect(screen.queryByText(RECONNECTING)).not.toBeInTheDocument();
  });

  it('[NFR-4] the banner is announced as a status, without axe violations', async () => {
    vi.useFakeTimers();
    const { store, now, gateway } = await storeOnFixtures({ storage: memoryStorage(PROJECT) });
    await store.start();
    const { container } = render(<App store={store} now={now} />);
    await wait(0);

    dockerStops(gateway);

    // A status: screen readers announce it without moving the focus.
    expect(screen.getByRole('status')).toHaveTextContent(RECONNECTING);

    // axe waits on real timers.
    vi.useRealTimers();
    expect(await axe(container)).toHaveNoViolations();
  });
});
