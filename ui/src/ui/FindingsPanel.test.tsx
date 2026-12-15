// The findings panel (FR-D1–FR-D12, NFR-4): a card for each finding of the chosen project, root cause first, and the
// resolved ones in a collapsed section. It reads the real project store, on the fake gateway and the recorded fixtures
// (src/test/storeOnFixtures.ts); the expected texts come from the store's own findings, which the domain tests check
// against the same capture. Times are checked through the `datetime` of their <time> elements, which doesn't depend on
// the time zone the tests run in.
import { DockerMuiV6ThemeProvider } from '@docker/docker-mui-theme';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import type { Finding } from '../domain/types';
import type { FixtureSet } from '../docker/fakeGateway';
import type { ProjectStore } from '../state/projectStore';
import { demo, demoContainers } from '../test/demoStack';
import {
  OTHER_PROJECT,
  disposeStores,
  memoryStorage,
  storeOnFixtures,
  withOtherProject,
} from '../test/storeOnFixtures';
import { FindingsPanel } from './FindingsPanel';

const PROJECT = 'wwis-demo';
/** The earliest creation of the stack's containers, by inspect (docs'). */
const START_MS = Math.min(...demoContainers.map(({ createdMs }) => createdMs));
/** web's wait for admin (FR-D5): from web's creation until admin becomes healthy, 3.1 s into the stack (§10). */
const WEB_WAITS_FOR_ADMIN = 'web is waiting for admin';

const iso = (ms: number): string => new Date(ms).toISOString();

/** A store with `project` chosen and its history read (FR-P3, FR-T5), and the clock it reads. */
async function chosenProject({
  fixtures,
  startMs,
  project = PROJECT,
}: { fixtures?: FixtureSet; startMs?: number; project?: string } = {}) {
  const { store, now } = await storeOnFixtures({ fixtures, startMs, storage: memoryStorage(project) });
  await store.start();
  return { store, now };
}

function renderPanel(store: ProjectStore) {
  return render(
    <DockerMuiV6ThemeProvider>
      <FindingsPanel store={store} />
    </DockerMuiV6ThemeProvider>,
  );
}

/** The store's live findings, in its order (FR-D10). */
const liveFindings = (store: ProjectStore): Finding[] =>
  store.getSnapshot().findings.filter(({ resolvedMs }) => resolvedMs === undefined);

// ---- Reading the panel ---------------------------------------------------------------------------------------------

/** The cards shown, in their order: one per finding, named after its title. Hidden cards (collapsed) aren't counted. */
const cards = (): HTMLElement[] => screen.queryAllByRole('article');
/** The card shown with this title. */
const card = (title: string): HTMLElement => screen.getByRole('article', { name: title });

function expectCards(titles: string[]): void {
  const shown = cards();
  expect(shown).toHaveLength(titles.length);
  shown.forEach((shownCard, i) => expect(shownCard).toHaveAccessibleName(titles[i]));
}

/** A card's evidence, label and value, in order: a description list, a term and a definition for each. */
function evidenceOf(shownCard: HTMLElement): [string, string][] {
  const terms = within(shownCard).queryAllByRole('term');
  const definitions = within(shownCard).queryAllByRole('definition');
  expect(definitions).toHaveLength(terms.length);
  return terms.map((term, i) => [term.textContent ?? '', definitions[i].textContent ?? '']);
}

/** The times an element shows, by their `datetime`. */
const timesIn = (element: HTMLElement): (string | null)[] =>
  [...element.querySelectorAll('time')].map((time) => time.getAttribute('datetime'));

/** The button that opens and closes the resolved findings (FR-D11). */
const resolvedToggle = (): HTMLElement => screen.getByRole('button', { name: /^Resolved/ });

/** The element a disclosure button shows and hides (its aria-controls). */
function controlledBy(button: HTMLElement): HTMLElement {
  const id = button.getAttribute('aria-controls');
  const element = id === null ? null : document.getElementById(id);
  if (element === null) throw new Error('the button controls no element in the page');
  return element;
}

/** The shape of an icon: the outlines of its paths, whatever its colour. */
const shapeOf = (icon: Element): string =>
  [...icon.querySelectorAll('path')].map((path) => path.getAttribute('d')).join(' ');

/** Moves the clock, and the timers that read it, `ms` on. */
async function wait(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('FindingsPanel', () => {
  afterEach(() => {
    disposeStores();
    vi.useRealTimers();
  });

  it(`[FR-D10] the first card is db, marked "Root cause"; api's card says it's waiting for db and links to db's card`, async () => {
    const { store } = await chosenProject();
    renderPanel(store);

    // A card for each live finding, in the FR-D10 order of the store: db's unhealthy healthcheck, the root cause of
    // api's wait, comes first.
    expectCards(liveFindings(store).map(({ title }) => title));
    const [first, ...rest] = cards();
    expect(first).toHaveAccessibleName('db is unhealthy');
    expect(within(first).getByText('Root cause')).toBeVisible();
    // No other finding is a root cause.
    for (const other of rest) expect(within(other).queryByText('Root cause')).not.toBeInTheDocument();

    // api's card says what it waits for, and links to the card of db's finding (blockedBy).
    const api = card('api is waiting for db');
    expect(api).toHaveTextContent('api starts only once db is healthy, so it hasn\'t started yet.');
    const link = within(api).getByRole('link', { name: /db/ });
    expect(first.id).not.toBe('');
    expect(link).toHaveAttribute('href', `#${first.id}`);
  });

  it('[FR-D*] each card shows title, explanation, evidence and next step', async () => {
    const { store } = await chosenProject();
    renderPanel(store);

    // The eight findings of the demo stack (§10).
    const findings = liveFindings(store);
    expect(findings).toHaveLength(8);
    for (const { title, explanation, evidence, nextStep } of findings) {
      const shownCard = card(title);
      expect(within(shownCard).getByRole('heading', { name: title })).toBeVisible();
      expect(shownCard).toHaveTextContent(explanation);
      expect(evidenceOf(shownCard)).toEqual(evidence.map(({ label, value }): [string, string] => [label, value]));
      expect(shownCard).toHaveTextContent(nextStep);
    }
  });

  it("[FR-D1] the worker card shows its exits, restarts and last exit code, and no log lines (FR-L1's log peek shows them)", async () => {
    const { store } = await chosenProject();
    renderPanel(store);

    // worker started 6 times and exited with code 1 each time, all within the last 5 min (A8).
    const worker = card('worker keeps crashing');
    expect(evidenceOf(worker)).toEqual([
      ['Exits in the last 5 min', '6'],
      ['Restarts', '5'],
      ['Last exit code', '1 — application error'],
    ]);
    expect(worker).toHaveTextContent('Read the error in the logs: the process exits right after starting.');
    // Findings carry no log lines (§4.3): worker's error is in its logs, which the log peek opens.
    expect(worker).not.toHaveTextContent('REDIS_URL is not set');
  });

  it('[FR-D11] resolved findings are in a collapsed "Resolved" section with their time', async () => {
    vi.useFakeTimers();
    // 3 s into the stack: web has been created and waits for admin to be healthy, which it becomes at 3.1 s.
    const { store } = await chosenProject({ startMs: START_MS + 3000 });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPanel(store);
    expect(card(WEB_WAITS_FOR_ADMIN)).toBeVisible();

    // admin becomes healthy: web no longer waits for it, and its finding is resolved from then on.
    await wait(1000);
    const resolved = store.getSnapshot().findings.filter(({ resolvedMs }) => resolvedMs !== undefined);
    expect(resolved.map(({ title }) => title)).toEqual([WEB_WAITS_FOR_ADMIN]);
    const [{ resolvedMs }] = resolved;
    if (resolvedMs === undefined) throw new Error('a resolved finding has a resolvedMs');

    // The section is collapsed: the live findings show, the resolved one doesn't.
    const toggle = resolvedToggle();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expectCards(liveFindings(store).map(({ title }) => title));
    expect(screen.queryByRole('article', { name: WEB_WAITS_FOR_ADMIN })).not.toBeInTheDocument();

    // Opened, it shows the resolved finding with the time it resolved.
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const resolvedCard = within(controlledBy(toggle)).getByRole('article', { name: WEB_WAITS_FOR_ADMIN });
    expect(resolvedCard).toBeVisible();
    expect(timesIn(resolvedCard)).toContain(iso(resolvedMs));

    // A click closes it again.
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('article', { name: WEB_WAITS_FOR_ADMIN })).not.toBeInTheDocument();
  });

  it('[FR-D12] a healthy project shows "Everything started"', async () => {
    // wwis-other's only container, a copy of cache, has been healthy since it started, and has no findings.
    const { store } = await chosenProject({ fixtures: await withOtherProject(), project: OTHER_PROJECT });
    const { container } = renderPanel(store);
    const cacheStartedMs = demo('cache').startedMs;
    if (cacheStartedMs === undefined) throw new Error('the capture has no start time for cache');
    expect(store.getSnapshot().findings).toEqual([]);

    // It says so, with the time the last service became ready.
    expect(screen.getByText(/Everything started/)).toBeVisible();
    expect(timesIn(container)).toEqual([iso(cacheStartedMs)]);
    expect(cards()).toHaveLength(0);

    // The demo project has findings: they show instead.
    await act(async () => {
      await store.select(PROJECT);
    });
    expect(screen.queryByText(/Everything started/)).not.toBeInTheDocument();
    expect(cards()).toHaveLength(8);
  });

  it('[NFR-4] severity is shown as text and icon, not only colour; no axe violations', async () => {
    // The whole panel: 44 s into the stack all eight findings are live, of every severity, and web's wait for admin,
    // which ended at 3.1 s, is resolved.
    vi.useFakeTimers();
    const { store } = await chosenProject({ startMs: START_MS + 3000 });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { container } = renderPanel(store);
    await wait(41_000);
    await user.click(resolvedToggle());
    await wait(1000);

    // Each card says its severity in a word, with an icon beside it that the word already says for screen readers.
    // Each severity has an icon of its own.
    const findings = liveFindings(store);
    expect(findings).toHaveLength(8);
    const shapes = new Map<string, Set<string>>();
    for (const { title, severity } of findings) {
      const label = within(card(title)).getByText(severity);
      expect(label).toBeVisible();
      const icon = label.querySelector('svg');
      if (icon === null) throw new Error(`the severity of "${title}" has no icon`);
      expect(icon).toHaveAttribute('aria-hidden', 'true');
      shapes.set(severity, (shapes.get(severity) ?? new Set()).add(shapeOf(icon)));
    }
    expect([...shapes.keys()].sort()).toEqual(['blocked', 'error', 'info', 'warning']);
    for (const ofSeverity of shapes.values()) expect(ofSeverity.size).toBe(1);
    expect(new Set([...shapes.values()].flatMap((ofSeverity) => [...ofSeverity])).size).toBe(4);

    // axe waits on real timers.
    vi.useRealTimers();
    expect(await axe(container)).toHaveNoViolations();
  });
});
