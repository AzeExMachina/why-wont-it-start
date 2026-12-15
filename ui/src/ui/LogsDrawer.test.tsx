// The log peek (FR-L1, FR-L2): a drawer with a container's last 50 log lines, opened from a timeline row or a finding,
// and a button that copies them. It reads the real project store's log peek (spec §8, "Log peek"), on the fake gateway
// and the recorded fixtures (src/test/storeOnFixtures.ts); the expected lines are the captured `docker logs` output.
import { DockerMuiV6ThemeProvider } from '@docker/docker-mui-theme';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import App from '../App';
import type { FakeDockerGateway } from '../docker/fakeGateway';
import type { ProjectStore } from '../state/projectStore';
import workerLogsRaw from '../test/fixtures/wwis-demo/logs/worker-1.txt?raw';
import { demo } from '../test/demoStack';
import { disposeStores, memoryStorage, storeOnFixtures } from '../test/storeOnFixtures';
import { LogsDrawer } from './LogsDrawer';

const PROJECT = 'wwis-demo';
const WORKER = demo('worker');
const API = demo('api');
/** worker's six lines in the capture, as Docker writes them: each starts with its time in UTC (--timestamps). */
const WORKER_LINES = workerLogsRaw.split('\n').filter((line) => line !== '');
const COPY_FAILED = "Couldn't copy the log lines.";

/** A store with wwis-demo chosen and its history read (FR-P3, FR-T5), its clock and its gateway. */
async function chosenProject() {
  const { store, now, gateway } = await storeOnFixtures({ storage: memoryStorage(PROJECT) });
  await store.start();
  return { store, now, gateway };
}

function renderDrawer(store: ProjectStore) {
  return render(
    <DockerMuiV6ThemeProvider>
      <LogsDrawer store={store} />
    </DockerMuiV6ThemeProvider>,
  );
}

/** Opens the log peek of this container, as a timeline row or a finding does, and waits for its lines. */
async function showLogs(store: ProjectStore, containerId: string): Promise<void> {
  await act(async () => {
    await store.showLogs(containerId);
  });
}

/** Holds the gateway's next logs answer, which still answers as the fake does, until the function returned is called. */
function holdNextLogs(gateway: FakeDockerGateway): () => void {
  let release = (): void => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const logs = gateway.logs.bind(gateway);
  vi.spyOn(gateway, 'logs').mockImplementationOnce(async (id, tail) => {
    await released;
    return logs(id, tail);
  });
  return release;
}

/** The drawer of this container's log peek: a dialog titled with the container's name. */
const drawerOf = (name: string): HTMLElement => screen.getByRole('dialog', { name: new RegExp(name) });

/** Expects `element` to show each of `lines`, whole and in their order. */
function expectLinesInOrder(element: HTMLElement, lines: string[]): void {
  const text = element.textContent ?? '';
  let from = 0;
  for (const line of lines) {
    const at = text.indexOf(line, from);
    expect(at, `"${line}" is shown after the lines before it`).toBeGreaterThanOrEqual(from);
    from = at + line.length;
  }
}

const copyButton = (drawer: HTMLElement): HTMLElement => within(drawer).getByRole('button', { name: /copy/i });

describe('LogsDrawer', () => {
  afterEach(() => {
    disposeStores();
    vi.restoreAllMocks();
  });

  it('[FR-L1] opening logs for worker requests 50 lines with timestamps and shows them', async () => {
    const { store, gateway } = await chosenProject();
    const logs = vi.spyOn(gateway, 'logs');
    renderDrawer(store);
    // Nothing is shown until a peek opens.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await showLogs(store, WORKER.id);

    // docker logs --tail 50 --timestamps of worker's container (§8).
    expect(logs).toHaveBeenCalledExactlyOnceWith(WORKER.id, 50);
    // Titled with the container's name, it shows the lines as Docker writes them, each with its time in UTC.
    const drawer = drawerOf(WORKER.name);
    expect(drawer).toBeVisible();
    expect(WORKER_LINES).toHaveLength(6);
    for (const line of WORKER_LINES) {
      expect(line).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{9}Z worker: REDIS_URL is not set$/);
    }
    expectLinesInOrder(drawer, WORKER_LINES);
  });

  it('[FR-L1] says "Reading the logs…" while it reads, and "No log lines." for a container without output', async () => {
    const { store, gateway } = await chosenProject();
    const release = holdNextLogs(gateway);
    renderDrawer(store);

    // api never started, so it has no output.
    let showing = Promise.resolve();
    act(() => {
      showing = store.showLogs(API.id);
    });
    const drawer = drawerOf(API.name);
    expect(within(drawer).getByText('Reading the logs…')).toBeVisible();
    // Nothing to copy yet (FR-L2).
    expect(copyButton(drawer)).toBeDisabled();

    await act(async () => {
      release();
      await showing;
    });
    expect(within(drawer).queryByText('Reading the logs…')).not.toBeInTheDocument();
    expect(within(drawer).getByText('No log lines.')).toBeVisible();
    expect(copyButton(drawer)).toBeDisabled();
  });

  it('[FR-L1] can be opened from a timeline row and from a finding', async () => {
    const { store, now } = await chosenProject();
    const user = userEvent.setup();
    render(<App store={store} now={now} />);

    // worker's timeline row opens the peek of its container.
    const row = screen.getByRole('group', { name: 'worker' });
    await user.click(within(row).getByRole('button', { name: /logs/i }));
    const fromRow = await screen.findByRole('dialog', { name: new RegExp(WORKER.name) });
    expectLinesInOrder(fromRow, WORKER_LINES);

    // Escape closes it.
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(store.getSnapshot().logs).toBeUndefined();

    // api's finding opens the peek of its container (its containerId).
    const finding = screen.getByRole('article', { name: 'api is waiting for db' });
    await user.click(within(finding).getByRole('button', { name: /logs/i }));
    const fromFinding = await screen.findByRole('dialog', { name: new RegExp(API.name) });
    expect(within(fromFinding).getByText('No log lines.')).toBeVisible();
  });

  it('[FR-L2] Copy writes the lines to the clipboard; a clipboard failure shows a short message', async () => {
    const { store } = await chosenProject();
    // user-event puts a clipboard of its own in navigator.clipboard.
    const user = userEvent.setup();
    const { unmount } = renderDrawer(store);
    await showLogs(store, WORKER.id);
    const drawer = drawerOf(WORKER.name);

    // The shown lines, each followed by a line break, as Docker prints them.
    await user.click(copyButton(drawer));
    expect(await navigator.clipboard.readText()).toBe(workerLogsRaw);
    expect(within(drawer).queryByText(COPY_FAILED)).not.toBeInTheDocument();

    // The page may not write to the clipboard.
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(
      new DOMException('Write permission denied.', 'NotAllowedError'),
    );
    await user.click(copyButton(drawer));
    expect(await within(drawer).findByText(COPY_FAILED)).toBeVisible();
    unmount();

    // A page without a clipboard (not a secure context) fails the same way.
    Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: undefined });
    renderDrawer(store);
    const again = drawerOf(WORKER.name);
    await user.click(copyButton(again));
    expect(await within(again).findByText(COPY_FAILED)).toBeVisible();
  });

  it('[FR-C3] a failed logs command shows an alert in the drawer with the command name and its stderr', async () => {
    const { store, gateway } = await chosenProject();
    const noSuchContainer = `Error response from daemon: No such container: ${WORKER.id}`;
    gateway.failNext('logs', noSuchContainer);
    renderDrawer(store);

    await showLogs(store, WORKER.id);

    const drawer = drawerOf(WORKER.name);
    const alert = within(drawer).getByRole('alert');
    expect(alert).toHaveTextContent('logs');
    expect(alert).toHaveTextContent(noSuchContainer);
    // No lines were read, so there are none to show or copy.
    expect(within(drawer).queryByText('Reading the logs…')).not.toBeInTheDocument();
    expect(within(drawer).queryByText('No log lines.')).not.toBeInTheDocument();
    expect(copyButton(drawer)).toBeDisabled();
  });

  it('[NFR-4] the open drawer has no axe violations', async () => {
    const { store } = await chosenProject();
    renderDrawer(store);
    await showLogs(store, WORKER.id);

    expect(await axe(drawerOf(WORKER.name))).toHaveNoViolations();
  });
});
