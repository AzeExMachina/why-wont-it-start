// The table view (FR-T8): the timeline's data as an accessible table, one row per container, shown with the toggle of
// the timeline view. It reads the real project store, on the fake gateway and the recorded fixtures
// (src/test/storeOnFixtures.ts); the expected times come from the same capture, read by the domain
// (src/test/demoStack.ts). Times are checked through the `datetime` of their <time> elements, which doesn't depend on
// the time zone the tests run in.
import { DockerMuiV6ThemeProvider } from '@docker/docker-mui-theme';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { FixtureSet } from '../docker/fakeGateway';
import type { ProjectStore } from '../state/projectStore';
import { demo, demoContainers, demoTimelines } from '../test/demoStack';
import { disposeStores, memoryStorage, storeOnFixtures, withEventsLostBefore } from '../test/storeOnFixtures';
import { TimelineView } from './TimelineView';

const PROJECT = 'wwis-demo';
/** The earliest creation of the stack's containers, by inspect (docs'). */
const START_MS = Math.min(...demoContainers.map(({ createdMs }) => createdMs));

const iso = (ms: number): string => new Date(ms).toISOString();

/** A store with the demo project chosen and its history read (FR-P3, FR-T5), and the clock it reads. */
async function chosenProject({ fixtures }: { fixtures?: FixtureSet } = {}) {
  const { store, now } = await storeOnFixtures({ fixtures, storage: memoryStorage(PROJECT) });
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

/** When the current phase of the service's container began, in the capture: the start of its last span. */
function sinceOf(service: string): string {
  const span = demoTimelines.find(({ containerId }) => containerId === demo(service).id)?.spans.at(-1);
  if (span === undefined) throw new Error(`the capture gives ${service} no spans`);
  return iso(span.fromMs);
}

/** What a cell says: the time it holds, by its `datetime`, or else its text. */
const cellValue = (cell: HTMLTableCellElement): string =>
  cell.querySelector('time')?.getAttribute('datetime') ?? cell.textContent ?? '';

/** The rows of the table below its header, each as the values of its cells. */
function bodyRows(table: HTMLElement): string[][] {
  const [, ...rows] = within(table).getAllByRole('row') as HTMLTableRowElement[];
  return rows.map((row) => [...row.cells].map(cellValue));
}

/** Switches the timeline view to its table, and gives the table. */
async function showTable(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.click(screen.getByRole('button', { name: 'Table' }));
  return screen.getByRole('table', { name: 'Timeline' });
}

describe('TimelineTable', () => {
  afterEach(() => {
    disposeStores();
  });

  it('[FR-T8] the table toggle shows service, container, phase, since, restarts and last exit code', async () => {
    const { store, now } = await chosenProject();
    const user = userEvent.setup();
    renderTimeline(store, now);

    // The chart comes first; the toggle offers the table.
    const toTable = screen.getByRole('button', { name: 'Table' });
    expect(toTable).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();

    const table = await showTable(user);
    expect(toTable).toHaveAttribute('aria-pressed', 'true');
    expect(within(table).getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      'Service', 'Container', 'Phase', 'Since', 'Restarts', 'Last exit code',
    ]);
    // One row per container, in the order of the timeline's rows. Since is when the current phase began; the last
    // exit code is said in words as the findings say it (FR-D9), and left empty when there is none.
    expect(bodyRows(table)).toEqual([
      ['admin', 'wwis-demo-admin-1', 'healthy', sinceOf('admin'), '0', ''],
      ['api', 'wwis-demo-api-1', 'created', sinceOf('api'), '0', ''],
      ['cache', 'wwis-demo-cache-1', 'healthy', sinceOf('cache'), '0', ''],
      ['db', 'wwis-demo-db-1', 'unhealthy', sinceOf('db'), '0', ''],
      ['docs', 'wwis-demo-docs-1', 'healthy', sinceOf('docs'), '0', ''],
      ['hog', 'wwis-demo-hog-1', 'oom-killed', sinceOf('hog'), '0', '137 — killed by signal 9 (SIGKILL): out of memory'],
      ['oneshot', 'wwis-demo-oneshot-1', 'exited', sinceOf('oneshot'), '0', '2 — misuse / usage error'],
      ['web', 'wwis-demo-web-1', 'created', sinceOf('web'), '0', ''],
      ['worker', 'wwis-demo-worker-1', 'exited', sinceOf('worker'), '5', '1 — application error'],
    ]);

    // The other button brings the chart back.
    await user.click(screen.getByRole('button', { name: 'Chart' }));
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Services' })).toBeVisible();
  });

  it('[FR-T5] the table marks a current phase that is approximate', async () => {
    // The daemon has lost the events of the stack's first 5 s (A4): admin has none left, so inspect says it has been
    // healthy since it started; docs became healthy at 43 s, an event.
    const { store, now } = await chosenProject({ fixtures: await withEventsLostBefore(START_MS + 5000) });
    const user = userEvent.setup();
    renderTimeline(store, now);

    const adminStartedMs = demo('admin').startedMs;
    if (adminStartedMs === undefined) throw new Error('the capture has no start time for admin');

    const rows = bodyRows(await showTable(user));
    const admin = rows.find(([service]) => service === 'admin');
    const docs = rows.find(([service]) => service === 'docs');
    expect(admin?.slice(2, 4)).toEqual(['healthy, approximate', iso(adminStartedMs)]);
    expect(docs?.slice(2, 4)).toEqual(['healthy', sinceOf('docs')]);
  });
});
