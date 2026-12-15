// The error alerts (FR-C3) and the debug panel (NFR-7): what went wrong reading Docker, on the real project store with
// the fake gateway and the recorded fixtures (src/test/storeOnFixtures.ts). The fake's failNext(command, stderr) makes
// the next call of a command fail as Docker does (§8, "Fake gateway"); the store keeps the latest failure of each
// command until it next succeeds (§8, "Errors"). Vitest's fake timers move the clock, and with it the recheck, which
// inspects the containers that stay created (api and web) every 2 s (§8, "Recheck").
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import App from '../App';
import { CREATED_RECHECK_MS, type ProjectStore } from '../state/projectStore';
import { demo } from '../test/demoStack';
import { disposeStores, memoryStorage, storeOnFixtures, withBadInput } from '../test/storeOnFixtures';

const PROJECT = 'wwis-demo';
const NO_SUCH_OBJECT = `Error response from daemon: No such object: ${demo('worker').id}`;
const DOCKER_DOWN = 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?';

/** Moves the clock, and the timers that read it, `ms` on. */
async function wait(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** The commands of the store's errors, oldest first. */
const failedCommands = (store: ProjectStore): string[] => store.getSnapshot().errors.map(({ command }) => command);

// ---- Reading the page ----------------------------------------------------------------------------------------------

/** The alerts shown, in their order. */
const alerts = (): HTMLElement[] => screen.queryAllByRole('alert');

/** Expects these alerts, in this order: each with its title (`docker <command> failed`) and its stderr. */
function expectAlerts(expected: [title: string, stderr: string][]): void {
  const shown = alerts();
  expect(shown.map((alert) => alert.textContent)).toHaveLength(expected.length);
  shown.forEach((alert, i) => {
    const [title, stderr] = expected[i];
    expect(alert).toHaveTextContent(title);
    expect(alert).toHaveTextContent(stderr);
  });
}

/** The alert's button that hides it. */
const closeButtonOf = (alert: HTMLElement): HTMLElement => within(alert).getByRole('button', { name: 'Close' });

/** Expects `element` to come after the header and before the project picker in the page. */
function expectBetweenHeaderAndPicker(element: HTMLElement): void {
  const header = screen.getByRole('heading', { level: 1, name: "Why won't it start?" });
  const picker = screen.getByRole('combobox', { name: /^Project/ });
  expect(header.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING, 'after the header').toBeTruthy();
  expect(element.compareDocumentPosition(picker) & Node.DOCUMENT_POSITION_FOLLOWING, 'before the picker').toBeTruthy();
}

/** The rest of the page works: the chosen project's timeline, with a row per service, and its findings. */
function expectProjectShown(): void {
  const timeline = screen.getByRole('tabpanel', { name: 'Timeline' });
  expect(within(within(timeline).getByRole('list', { name: 'Services' })).getAllByRole('group')).toHaveLength(9);
  expect(within(screen.getByRole('region', { name: 'Findings' })).getAllByRole('article').length).toBeGreaterThan(0);
}

/** The button that shows and hides the debug panel (NFR-7). */
const debugToggle = (): HTMLElement => screen.getByRole('button', { name: 'Debug' });

/** The element a disclosure button shows and hides (its aria-controls). */
function controlledBy(button: HTMLElement): HTMLElement {
  const id = button.getAttribute('aria-controls');
  const element = id === null ? null : document.getElementById(id);
  if (element === null) throw new Error('the button controls no element in the page');
  return element;
}

/** The counts an element shows, label and number, in order: a description list, a term and a definition for each. */
function countsIn(element: HTMLElement): [string, string][] {
  const terms = within(element).queryAllByRole('term');
  const definitions = within(element).queryAllByRole('definition');
  expect(definitions).toHaveLength(terms.length);
  return terms.map((term, i) => [term.textContent ?? '', definitions[i].textContent ?? '']);
}

describe('ErrorAlerts', () => {
  afterEach(() => {
    disposeStores();
    vi.useRealTimers();
  });

  it('[FR-C3] a command error shows a dismissible alert with the command name and stderr', async () => {
    vi.useFakeTimers();
    const { store, now, gateway } = await storeOnFixtures();
    await store.start();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<App store={store} now={now} />);
    await wait(0);
    expect(alerts()).toEqual([]);

    // inspect fails while wwis-demo is chosen: the details read with the list are kept, and the past events give the
    // history (§8, "Errors").
    gateway.failNext('inspect', NO_SUCH_OBJECT);
    await act(async () => {
      await store.select(PROJECT);
    });
    expect(failedCommands(store)).toEqual(['inspect']);

    // One alert, titled with the command's name, with its stderr, between the header and the picker.
    expectAlerts([['docker inspect failed', NO_SUCH_OBJECT]]);
    const [alert] = alerts();
    expectBetweenHeaderAndPicker(alert);
    // It doesn't block the rest of the page.
    expectProjectShown();

    // Its Close button hides it. The store still holds the error: only the alert is gone.
    await user.click(closeButtonOf(alert));
    expect(alerts()).toEqual([]);
    expect(failedCommands(store)).toEqual(['inspect']);
    expectProjectShown();
  });

  it('[FR-C3] each failed command has its alert, oldest first; an alert goes once its command succeeds', async () => {
    vi.useFakeTimers();
    const { store, now, gateway } = await storeOnFixtures();
    await store.start();
    render(<App store={store} now={now} />);
    await wait(0);

    // The past events fail while wwis-demo is chosen: its timelines come from inspect alone (FR-T5).
    gateway.failNext('events', DOCKER_DOWN);
    await act(async () => {
      await store.select(PROJECT);
    });
    // 2 s later the recheck of api and web, which stay created, fails too.
    gateway.failNext('inspect', NO_SUCH_OBJECT);
    await wait(CREATED_RECHECK_MS);
    expect(failedCommands(store)).toEqual(['events', 'inspect']);
    expectAlerts([
      ['docker events failed', DOCKER_DOWN],
      ['docker inspect failed', NO_SUCH_OBJECT],
    ]);
    expectProjectShown();

    // The next recheck succeeds: inspect's alert goes. The past events aren't read again, so their alert stays.
    await wait(CREATED_RECHECK_MS);
    expect(failedCommands(store)).toEqual(['events']);
    expectAlerts([['docker events failed', DOCKER_DOWN]]);
    expectProjectShown();
  });

  it('[FR-C3] a closed alert stays hidden while its command fails the same way, and shows when it fails anew', async () => {
    vi.useFakeTimers();
    const { store, now, gateway } = await storeOnFixtures({ storage: memoryStorage(PROJECT) });
    await store.start();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<App store={store} now={now} />);
    await wait(0);

    // The recheck fails: its alert shows, and is closed.
    gateway.failNext('inspect', NO_SUCH_OBJECT);
    await wait(CREATED_RECHECK_MS);
    expectAlerts([['docker inspect failed', NO_SUCH_OBJECT]]);
    await user.click(closeButtonOf(alerts()[0]));
    expect(alerts()).toEqual([]);

    // The next recheck fails the same way: the store renews the error, and the alert stays hidden.
    const closedAtMs = now();
    gateway.failNext('inspect', NO_SUCH_OBJECT);
    await wait(CREATED_RECHECK_MS);
    const renewed = store.getSnapshot().errors;
    expect(renewed).toHaveLength(1);
    expect(renewed[0]).toMatchObject({ command: 'inspect', stderr: NO_SUCH_OBJECT });
    expect(renewed[0].atMs).toBeGreaterThan(closedAtMs);
    expect(alerts()).toEqual([]);

    // It fails another way: the alert shows again, with the new stderr. It is closed again.
    gateway.failNext('inspect', DOCKER_DOWN);
    await wait(CREATED_RECHECK_MS);
    expectAlerts([['docker inspect failed', DOCKER_DOWN]]);
    await user.click(closeButtonOf(alerts()[0]));
    expect(alerts()).toEqual([]);

    // The next recheck succeeds, and the error goes. When inspect fails again, even with the stderr of the alert that
    // was closed, its alert shows again.
    await wait(CREATED_RECHECK_MS);
    expect(failedCommands(store)).toEqual([]);
    gateway.failNext('inspect', DOCKER_DOWN);
    await wait(CREATED_RECHECK_MS);
    expectAlerts([['docker inspect failed', DOCKER_DOWN]]);
  });

  it('[NFR-7] the debug panel shows the number of skipped lines', async () => {
    vi.useFakeTimers();
    // A bad event line in the past window and another one live, 1 s after the capture; an inspect item of the project
    // that can't be read; a depends_on entry on api with an unknown condition.
    const { store, now, gateway } = await storeOnFixtures({
      fixtures: await withBadInput(),
      storage: memoryStorage(PROJECT),
    });
    await store.start();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<App store={store} now={now} />);
    await wait(0);
    expect(store.getSnapshot().skipped).toEqual({ eventLines: 1, inspectItems: 1, dependencies: 1, statsLines: 0 });

    // The panel is hidden at first.
    const toggle = debugToggle();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(countsIn(controlledBy(toggle))).toEqual([]);

    // Its button opens it: the store's counts, each with its label.
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(countsIn(controlledBy(toggle))).toEqual([
      ['Skipped event lines', '1'],
      ['Skipped inspect items', '1'],
      ['Skipped dependencies', '1'],
      ['Skipped stats lines', '0'],
    ]);

    // The counts follow the store: the bad live line adds one.
    await wait(1000);
    expect(store.getSnapshot().skipped.eventLines).toBe(2);
    expect(countsIn(controlledBy(toggle))).toEqual([
      ['Skipped event lines', '2'],
      ['Skipped inspect items', '1'],
      ['Skipped dependencies', '1'],
      ['Skipped stats lines', '0'],
    ]);

    // A stats sample (the store runs them while the map is shown) adds one for each line that gives no sample.
    vi.spyOn(gateway, 'stats').mockResolvedValue(['Error: not JSON']);
    act(() => store.startStats());
    await wait(0);
    act(() => store.stopStats());
    expect(countsIn(controlledBy(toggle))).toEqual([
      ['Skipped event lines', '2'],
      ['Skipped inspect items', '1'],
      ['Skipped dependencies', '1'],
      ['Skipped stats lines', '1'],
    ]);
    // The rest is read as usual.
    expectProjectShown();

    // A second click hides it again.
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(countsIn(controlledBy(toggle))).toEqual([]);
  });

  it('[NFR-4] the alerts and the open debug panel have no axe violations', async () => {
    vi.useFakeTimers();
    const { store, now, gateway } = await storeOnFixtures({ fixtures: await withBadInput() });
    await store.start();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { container } = render(<App store={store} now={now} />);
    await wait(0);

    // Two alerts, and the debug panel open.
    gateway.failNext('events', DOCKER_DOWN);
    await act(async () => {
      await store.select(PROJECT);
    });
    gateway.failNext('inspect', NO_SUCH_OBJECT);
    await wait(CREATED_RECHECK_MS);
    await user.click(debugToggle());
    expect(alerts()).toHaveLength(2);
    expect(countsIn(controlledBy(debugToggle()))).toHaveLength(4);

    // axe waits on real timers.
    vi.useRealTimers();
    expect(await axe(container)).toHaveNoViolations();
  });
});
