// What a stats sample renders again on the page (NFR-3; spec §8, "Snapshot"): the map, whose canvas and services list
// show the samples, and nothing else. Each part of the page is wrapped in a spy that runs the real component and counts
// its renders; nothing is replaced. Header and ProjectPicker render again whenever App does, and FindingsPanel,
// LogsDrawer and MapView whenever the workspace does. The real store runs on the fake gateway and the recorded wwis-demo
// capture (src/test/storeOnFixtures.ts); Vitest's fake timers move the clock that both read.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { disposeStores, memoryStorage, storeOnFixtures } from './test/storeOnFixtures';
import { DebugPanel } from './ui/DebugPanel';
import { ErrorAlerts } from './ui/ErrorAlerts';
import { FindingsPanel } from './ui/FindingsPanel';
import { Header } from './ui/Header';
import { LogsDrawer } from './ui/LogsDrawer';
import { MapView } from './ui/MapView';
import { ProjectPicker } from './ui/ProjectPicker';
import { ReconnectBanner } from './ui/ReconnectBanner';

vi.mock('./ui/DebugPanel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ui/DebugPanel')>();
  return { ...actual, DebugPanel: vi.fn(actual.DebugPanel) };
});
vi.mock('./ui/ErrorAlerts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ui/ErrorAlerts')>();
  return { ...actual, ErrorAlerts: vi.fn(actual.ErrorAlerts) };
});
vi.mock('./ui/FindingsPanel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ui/FindingsPanel')>();
  return { ...actual, FindingsPanel: vi.fn(actual.FindingsPanel) };
});
vi.mock('./ui/Header', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ui/Header')>();
  return { ...actual, Header: vi.fn(actual.Header) };
});
vi.mock('./ui/LogsDrawer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ui/LogsDrawer')>();
  return { ...actual, LogsDrawer: vi.fn(actual.LogsDrawer) };
});
vi.mock('./ui/MapView', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ui/MapView')>();
  return { ...actual, MapView: vi.fn(actual.MapView) };
});
vi.mock('./ui/ProjectPicker', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ui/ProjectPicker')>();
  return { ...actual, ProjectPicker: vi.fn(actual.ProjectPicker) };
});
vi.mock('./ui/ReconnectBanner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ui/ReconnectBanner')>();
  return { ...actual, ReconnectBanner: vi.fn(actual.ReconnectBanner) };
});

const PROJECT = 'wwis-demo';
/** STATS_INTERVAL_MS (§8, "Stats"). */
const INTERVAL_MS = 2000;

/** The parts of the page that show no stats. */
const NO_STATS = { DebugPanel, ErrorAlerts, FindingsPanel, Header, LogsDrawer, ProjectPicker, ReconnectBanner };

/** Moves the clock, and the timers that read it, `ms` on. */
async function wait(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('App', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    disposeStores();
    vi.useRealTimers();
  });

  it('[NFR-3] a stats sample renders the map again, and nothing else on the page', async () => {
    const { store, now } = await storeOnFixtures({ storage: memoryStorage(PROJECT) });
    await store.start();
    render(<App store={store} now={now} />);

    // The Map tab samples at once (FR-M4).
    fireEvent.click(screen.getByRole('tab', { name: 'Map' }));
    await wait(0);
    const first = store.getSnapshot().stats;
    expect(first).toBeDefined();
    vi.clearAllMocks();

    // The next sample.
    await wait(INTERVAL_MS);
    expect(store.getSnapshot().stats).not.toBe(first);
    expect(vi.mocked(MapView)).toHaveBeenCalled();
    for (const [name, component] of Object.entries(NO_STATS)) expect(vi.mocked(component), name).not.toHaveBeenCalled();
  });
});
