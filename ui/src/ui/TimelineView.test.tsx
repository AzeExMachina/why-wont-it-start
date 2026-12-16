// The timeline view (FR-T1–FR-T7, FR-T9, FR-M5, NFR-3, NFR-4): a row for each container of the chosen project, with its
// phases and markers on one time axis, and the service selected on the map marked. It reads the real project store, on
// the fake gateway and the recorded fixtures (src/test/storeOnFixtures.ts); the expected phases and times come from the
// same capture, read by the domain (src/test/demoStack.ts). Times are checked through the `datetime` of their <time> elements, which doesn't depend on
// the time zone the tests run in.
import { DockerMuiV6ThemeProvider } from '@docker/docker-mui-theme';
import { act, render, screen, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import type { FixtureSet } from '../docker/fakeGateway';
import type { ProjectStore } from '../state/projectStore';
import { DEMO_NOW_MS, demo, demoContainers, demoTimelines, eventsOf } from '../test/demoStack';
import {
  disposeStores,
  memoryStorage,
  storeOnFixtures,
  withEventsLostBefore,
  withSecondCache,
} from '../test/storeOnFixtures';
import { TimelineView } from './TimelineView';

const PROJECT = 'wwis-demo';
const SERVICES = ['admin', 'api', 'cache', 'db', 'docs', 'hog', 'oneshot', 'web', 'worker'];
/** The earliest creation of the stack's containers, by inspect (docs'): where the timeline starts (FR-T4). */
const START_MS = Math.min(...demoContainers.map(({ createdMs }) => createdMs));
/** The end of the capture: the store's clock reads it when a test begins, unless the test says otherwise. */
const END_MS = DEMO_NOW_MS;
const MINUTE_MS = 60_000;

const iso = (ms: number): string => new Date(ms).toISOString();

/** A store with the demo project chosen and its history read (FR-P3, FR-T5), and the clock it reads. */
async function chosenProject({ fixtures, startMs }: { fixtures?: FixtureSet; startMs?: number } = {}) {
  const { store, now } = await storeOnFixtures({ fixtures, startMs, storage: memoryStorage(PROJECT) });
  await store.start();
  return { store, now };
}

function renderTimeline(store: ProjectStore, now: () => number) {
  return render(
    <DockerMuiV6ThemeProvider>
      <TimelineView store={store} now={now} />
    </DockerMuiV6ThemeProvider>,
  );
}

// ---- Reading the view ----------------------------------------------------------------------------------------------

/** The project's services, one entry each (FR-T1). */
const services = (): HTMLElement => screen.getByRole('list', { name: 'Services' });
/** A container's row: named after its service, and its number too when the service is scaled (FR-T1). */
const row = (name: string): HTMLElement => within(services()).getByRole('group', { name });
/** The spans of a row, in time order. */
const spansOf = (name: string): HTMLElement[] =>
  within(within(row(name)).getByRole('list', { name: 'Phases' })).queryAllByRole('listitem');
/** The text of each span of a row: its phase, then its exit code and "approximate" when they apply (FR-T2, FR-T5). */
const phasesOf = (name: string): string[] => spansOf(name).map((span) => span.textContent ?? '');
/** The phase of each span of a row, without the rest. */
const phaseNamesOf = (name: string): string[] => phasesOf(name).map((text) => text.split(', ')[0]);
/** The markers of a row, in time order (FR-T3). */
const markersOf = (name: string): HTMLElement[] =>
  within(within(row(name)).getByRole('list', { name: 'Events' })).queryAllByRole('button');

function expectMarkers(name: string, expected: string[]): void {
  const markers = markersOf(name);
  expect(markers).toHaveLength(expected.length);
  markers.forEach((marker, i) => expect(marker).toHaveAccessibleName(expected[i]));
}

/** Where the axis starts and ends: the times of its first and last labels (FR-T4). */
function axisWindow(): [string | null | undefined, string | null | undefined] {
  const times = [...screen.getByRole('list', { name: 'Time axis' }).querySelectorAll('time')];
  return [times.at(0)?.getAttribute('datetime'), times.at(-1)?.getAttribute('datetime')];
}

const zoom = (label: string): HTMLElement =>
  within(screen.getByRole('group', { name: 'Zoom' })).getByRole('button', { name: label });

/** Presses Tab until `element` has the focus, as a keyboard user would reach it. */
async function tabTo(user: UserEvent, element: HTMLElement): Promise<void> {
  for (let presses = 0; presses < 100 && document.activeElement !== element; presses++) await user.tab();
  expect(element).toHaveFocus();
}

/** Moves the clock, and the timers that read it, `ms` on. */
async function wait(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('TimelineView', () => {
  afterEach(() => {
    disposeStores();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('[FR-T1] one row per service; a scaled service shows #1, #2 sub-rows', async () => {
    // cache scaled to two containers: the capture's, and a copy numbered 2.
    const { store, now } = await chosenProject({ fixtures: await withSecondCache() });
    renderTimeline(store, now);

    // One entry per service, named after it.
    for (const service of SERVICES) expect(within(services()).getByRole('listitem', { name: service })).toBeVisible();

    // One row per container, in the order of the services and their container numbers. A service with one container
    // has one row, named after the service; cache has a sub-row for each of its containers.
    const rows = ['admin', 'api', 'cache #1', 'cache #2', 'db', 'docs', 'hog', 'oneshot', 'web', 'worker'];
    const groups = within(services()).getAllByRole('group');
    expect(groups).toHaveLength(rows.length);
    groups.forEach((group, i) => expect(group).toHaveAccessibleName(rows[i]));

    // cache's sub-rows are in its entry, each labelled with its container number.
    const cache = within(services()).getByRole('listitem', { name: 'cache' });
    expect(within(cache).getAllByRole('group')).toHaveLength(2);
    expect(within(row('cache #1')).getByText('#1')).toBeVisible();
    expect(within(row('cache #2')).getByText('#2')).toBeVisible();
    // A service with one container shows no number.
    expect(within(row('docs')).queryByText(/^#\d+$/)).not.toBeInTheDocument();
  });

  it('[FR-T2] each span shows its phase as text (visible or accessible name), e.g. "healthy", "unhealthy", "created"', async () => {
    const { store, now } = await chosenProject();
    renderTimeline(store, now);

    // Every span of every row, in time order, says its phase in words.
    for (const { service, spans } of demoTimelines) {
      expect(phaseNamesOf(service)).toEqual(spans.map(({ phase }) => phase));
    }
    expect(phasesOf('cache')).toEqual(['created', 'starting', 'healthy']);
    expect(phasesOf('db')).toEqual(['created', 'starting', 'unhealthy']);
    expect(phasesOf('api')).toEqual(['created']);
    // An exit says its code too.
    expect(phasesOf('oneshot')).toEqual(['created', 'running', 'exited, exit code 2']);
    expect(phasesOf('hog')).toEqual(['created', 'running', 'oom-killed, exit code 137']);
  });

  it('[FR-T5] approximate spans are labelled "approximate"', async () => {
    // The daemon has lost the events of the stack's first 5 s (A4): admin has none left, docs only its healthy event
    // (43 s), worker only its last start and exit (5.3 s and 5.5 s).
    const { store, now } = await chosenProject({ fixtures: await withEventsLostBefore(START_MS + 5000) });
    renderTimeline(store, now);

    // What inspect says came before the first event is approximate; what an event opened isn't.
    expect(phasesOf('admin')).toEqual(['created, approximate', 'healthy, approximate']);
    expect(phasesOf('docs')).toEqual(['created, approximate', 'starting, approximate', 'healthy']);
    expect(phasesOf('worker')).toEqual(['created, approximate', 'running', 'exited, exit code 1']);
  });

  it('[FR-T3] markers can be focused with the keyboard and show time and exit code in a tooltip', async () => {
    const { store, now } = await chosenProject();
    const user = userEvent.setup();
    renderTimeline(store, now);

    // Every event but create and destroy is a marker (their phases show them), in time order, and says what happened.
    // A start after the first is a restart (FR-T9).
    expectMarkers('docs', ['Started', 'Became healthy']);
    expectMarkers('db', ['Started', 'Became unhealthy']);
    expectMarkers('hog', ['Started', 'Out of memory', 'Exited with code 137']);
    expectMarkers('api', []);
    expectMarkers('worker', [
      'Started', 'Exited with code 1',
      ...Array.from({ length: 5 }, () => ['Restarted', 'Exited with code 1']).flat(),
    ]);

    // Tab reaches worker's first exit. Its tooltip shows when it happened, and its exit code in words (FR-D9).
    const firstExit = eventsOf(demo('worker')).find(({ kind }) => kind === 'die');
    if (firstExit === undefined) throw new Error('the capture has no exit of worker');
    await tabTo(user, markersOf('worker')[1]);
    const tooltip = await screen.findByRole('tooltip', { name: /Exit code 1 — application error/ });
    expect(tooltip.querySelector('time')).toHaveAttribute('datetime', iso(firstExit.timeMs));
  });

  it('[FR-T4] the axis runs from the earliest container creation to now, and moves with time', async () => {
    vi.useFakeTimers();
    const { store, now } = await chosenProject();
    renderTimeline(store, now);

    // Since project start, the default: from docs' creation, the earliest, to now.
    expect(zoom('Since project start')).toHaveAttribute('aria-pressed', 'true');
    expect(axisWindow()).toEqual([iso(START_MS), iso(END_MS)]);

    // A second later, the axis ends a second later.
    await wait(1000);
    expect(axisWindow()).toEqual([iso(START_MS), iso(END_MS + 1000)]);
  });

  it('[FR-T4] zoom presets change the time window shown on the axis', async () => {
    vi.useFakeTimers();
    const { store, now } = await chosenProject();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderTimeline(store, now);

    // Each preset shows the window that ends now, even when the project is younger than the window (80 s here).
    for (const [label, minutes] of [['Last 15 min', 15], ['Last 5 min', 5], ['Last 1 min', 1]] as const) {
      await user.click(zoom(label));
      expect(zoom(label)).toHaveAttribute('aria-pressed', 'true');
      expect(axisWindow()).toEqual([iso(END_MS - minutes * MINUTE_MS), iso(END_MS)]);
    }

    // Only what is in the window is drawn (NFR-3). In the last minute, from 20 s into the stack, worker's crashes
    // are over: no marker is left, and its last exit, still its phase, is cut at the start of the window. docs was
    // starting until 43 s, when it became healthy.
    expect(phaseNamesOf('worker')).toEqual(['exited']);
    expectMarkers('worker', []);
    expect(phaseNamesOf('docs')).toEqual(['starting', 'healthy']);
    expectMarkers('docs', ['Became healthy']);

    // Back to the whole history.
    await user.click(zoom('Since project start'));
    expect(axisWindow()).toEqual([iso(START_MS), iso(END_MS)]);
    // created, then 6 runs and 6 exits.
    expect(spansOf('worker')).toHaveLength(13);
  });

  it('[NFR-3] a clock tick moves the time window, and leaves the spans and markers of the rows as they are', async () => {
    vi.useFakeTimers();
    const { store, now } = await chosenProject();
    renderTimeline(store, now);

    // Every change made to the rows' phases and events from here on.
    const changes: MutationRecord[] = [];
    const observer = new MutationObserver((records) => changes.push(...records));
    for (const list of within(services()).getAllByRole('list', { name: /^(Phases|Events)$/ })) {
      observer.observe(list, { subtree: true, attributes: true, childList: true, characterData: true });
    }

    await wait(1000);
    changes.push(...observer.takeRecords());
    observer.disconnect();

    // The axis ends a second later, so the window has moved on (FR-T4)...
    expect(axisWindow()).toEqual([iso(START_MS), iso(END_MS + 1000)]);
    // ...but no span or marker changed: they change only when events arrive (ADR-0007), so the work of a tick doesn't
    // grow with the number of containers.
    expect(changes.map(({ type, attributeName, target }) => `${type} ${attributeName ?? ''} of "${target.textContent ?? ''}"`))
      .toEqual([]);
  });

  it('[FR-T7] docs shows "healthy after 40 s" (± fixture timing)', async () => {
    const { store, now } = await chosenProject();
    renderTimeline(store, now);

    // From its first start to its first healthy event: 40.4 s in the capture (FR-D8 reads the same time).
    expect(within(row('docs')).getByText('healthy after 40 s')).toBeVisible();
    expect(within(row('cache')).getByText('healthy after 2 s')).toBeVisible();
    // db has never been healthy.
    expect(within(row('db')).queryByText(/^healthy after/)).not.toBeInTheDocument();
  });

  it('[FR-T7] a container not started or not healthy yet shows how long it has waited; an exited one, how long it ran', async () => {
    vi.useFakeTimers();
    // 30 s into the stack: docs is still starting (since 2.6 s), api has waited for db since its creation (0.5 s).
    const { store, now } = await chosenProject({ startMs: START_MS + 30_000 });
    renderTimeline(store, now);

    expect(within(row('docs')).getByText('waiting for 27 s')).toBeVisible();
    expect(within(row('api')).getByText('waiting for 29 s')).toBeVisible();
    // oneshot exited 0.2 s after it started.
    expect(within(row('oneshot')).getByText('ran 0 s before exiting')).toBeVisible();

    // docs becomes healthy at 43 s: it no longer waits, and says how long that took. api still waits.
    await wait(15_000);
    expect(within(row('docs')).queryByText(/^waiting for/)).not.toBeInTheDocument();
    expect(within(row('docs')).getByText('healthy after 40 s')).toBeVisible();
    expect(within(row('api')).getByText('waiting for 44 s')).toBeVisible();
  });

  it('[FR-T9] worker shows its restart count', async () => {
    const { store, now } = await chosenProject();
    renderTimeline(store, now);

    // worker started 6 times: 5 restarts (A8).
    expect(within(row('worker')).getByText('5 restarts')).toBeVisible();
  });

  it('[NFR-4] no axe violations in either view', async () => {
    const { store, now } = await chosenProject();
    const user = userEvent.setup();
    const { container } = renderTimeline(store, now);
    expect(await axe(container)).toHaveNoViolations();

    // Each phase has a colour of its own as well as its text (FR-T2): healthy and unhealthy differ.
    const healthy = spansOf('docs').at(-1);
    const unhealthy = spansOf('db').at(-1);
    if (healthy === undefined || unhealthy === undefined) throw new Error('docs and db should have spans');
    expect(getComputedStyle(healthy).backgroundColor).not.toBe(getComputedStyle(unhealthy).backgroundColor);

    // The table view.
    await user.click(screen.getByRole('button', { name: 'Table' }));
    expect(screen.getByRole('table', { name: 'Timeline' })).toBeVisible();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-M5] the service selected on the map is marked as current, and scrolled into view', async () => {
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
    const { store, now } = await chosenProject();
    const view = render(
      <DockerMuiV6ThemeProvider>
        <TimelineView store={store} now={now} selectedService="api" />
      </DockerMuiV6ThemeProvider>,
    );
    const entry = (service: string): HTMLElement => within(services()).getByRole('listitem', { name: service });

    // api's entry is the current one, and the timeline scrolls it into view.
    expect(entry('api')).toHaveAttribute('aria-current', 'true');
    for (const service of SERVICES.filter((name) => name !== 'api')) {
      expect(entry(service), service).not.toHaveAttribute('aria-current');
    }
    expect(scrolled.mock.contexts).toEqual([entry('api')]);

    // With no service selected, none is.
    view.rerender(
      <DockerMuiV6ThemeProvider>
        <TimelineView store={store} now={now} />
      </DockerMuiV6ThemeProvider>,
    );
    for (const service of SERVICES) expect(entry(service), service).not.toHaveAttribute('aria-current');
  });
});
