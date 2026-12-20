// The stats sampler (spec §8, "Stats"; FR-M4): while the map's tab is shown, useStatsSampler has the project store
// sample the selected project's running containers every 2 s, one `docker stats` at a time, and the snapshot keeps each
// container's last two samples. The real store runs on the fake gateway and the recorded wwis-demo capture
// (src/test/storeOnFixtures.ts), whose running containers are admin, cache, db and docs; Vitest's fake timers move the
// clock that both read. The expected samples are read from stats.jsonl with parseStatsLine, as the store reads them.
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import statsRaw from '../test/fixtures/wwis-demo/stats.jsonl?raw';
import { loadFixtureSet, type FakeDockerGateway, type FixtureSet } from '../docker/fakeGateway';
import { parseStatsLine } from '../domain/stats';
import type { StatsSample } from '../domain/types';
import { DEMO_NOW_MS, demo, eventsOf, handWritten } from '../test/demoStack';
import { disposeStores, memoryStorage, OTHER_PROJECT, storeOnFixtures, withOtherProject } from '../test/storeOnFixtures';
import type { ProjectStore, ProjectStoreSnapshot, StatsPair } from './projectStore';
import { useProjectStore } from './useProjectStore';
import { useStatsSampler } from './useStatsSampler';

const PROJECT = 'wwis-demo';
/** STATS_INTERVAL_MS (§8, "Stats"). */
const INTERVAL_MS = 2000;
/** The demo's running containers, in the order of the project's services (by name). */
const RUNNING = ['admin', 'cache', 'db', 'docs'];
const RUNNING_IDS = RUNNING.map((service) => demo(service).id);
/** What Docker writes when one of the ids given to `docker stats` no longer exists. */
const NO_SUCH_CONTAINER = `Error response from daemon: No such container: ${demo('docs').id}`;

const statsLines = statsRaw.split('\n').filter((line) => line !== '');

/** The captured stats of the demo's container of this service, as a sample taken at `atMs`. */
function sampleOf(service: string, atMs: number): StatsSample {
  const id = demo(service).id;
  const line = statsLines.find((candidate) => (JSON.parse(candidate) as { Container: string }).Container === id);
  const sample = line === undefined ? null : parseStatsLine(line, atMs);
  if (sample === null) throw new Error(`the capture has no stats of ${service}`);
  return sample;
}

/** The stats of these services' containers, as the snapshot keeps them: `previous` taken at `previousMs`, when given. */
function pairsOf(services: string[], latestMs: number, previousMs?: number): Record<string, StatsPair> {
  return Object.fromEntries(
    services.map((service) => [
      demo(service).id,
      previousMs === undefined
        ? { latest: sampleOf(service, latestMs) }
        : { previous: sampleOf(service, previousMs), latest: sampleOf(service, latestMs) },
    ]),
  );
}

/** One item of `docker inspect`: the fields these tests read or change. */
interface InspectJson {
  Id: string;
  State: { Status: string; Running: boolean };
}

/** The item as Docker gives it once the container has stopped: a copy, exited. */
function stopped(item: InspectJson): InspectJson {
  const copy = JSON.parse(JSON.stringify(item)) as InspectJson;
  copy.State.Status = 'exited';
  copy.State.Running = false;
  return copy;
}

/** The wwis-demo set with only these services' containers still running, the others stopped (in memory only). */
async function withOnlyRunning(...services: string[]): Promise<FixtureSet> {
  const set = await loadFixtureSet('wwis-demo');
  const keep = new Set(services.map((service) => demo(service).id));
  const items = (JSON.parse(set.inspect) as InspectJson[]).map((item) =>
    item.State.Status === 'running' && !keep.has(item.Id) ? stopped(item) : item,
  );
  return { ...set, inspect: JSON.stringify(items) };
}

/** A started store on the fake gateway and the wwis-demo set (or `fixtures`), with wwis-demo restored as selected. */
async function selectedDemo(fixtures?: FixtureSet) {
  const found = await storeOnFixtures({ fixtures: fixtures ?? 'wwis-demo', storage: memoryStorage(PROJECT) });
  await found.store.start();
  expect(found.store.getSnapshot().selected).toBe(PROJECT);
  return found;
}

interface StatsCalls {
  /** Each `stats` the store ran: when, in ms after recordStats, and for which containers. */
  calls: { afterMs: number; ids: string[] }[];
  /** The most `stats` calls that ran at the same time. */
  mostRunning(): number;
}

/** Records the store's `stats` calls; the gateway still answers as the fake does, `delayMs` after each call. */
function recordStats(gateway: FakeDockerGateway, now: () => number, { delayMs = 0 } = {}): StatsCalls {
  const startMs = now();
  const answer = gateway.stats.bind(gateway);
  const calls: StatsCalls['calls'] = [];
  let running = 0;
  let mostRunning = 0;
  vi.spyOn(gateway, 'stats').mockImplementation(async (ids) => {
    calls.push({ afterMs: now() - startMs, ids: [...ids] });
    running += 1;
    mostRunning = Math.max(mostRunning, running);
    try {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      return await answer(ids);
    } finally {
      running -= 1;
    }
  });
  return { calls, mostRunning: () => mostRunning };
}

const timesOf = ({ calls }: StatsCalls): number[] => calls.map(({ afterMs }) => afterMs);

/** The hook as the map uses it: `active` while its tab is shown. */
function renderSampler(store: ProjectStore, active = true) {
  return renderHook(({ active: shown }: { active: boolean }) => useStatsSampler(store, shown), {
    initialProps: { active },
  });
}

/** Moves the clock, and the timers that read it, `ms` on. */
async function wait(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('useStatsSampler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    disposeStores();
    vi.useRealTimers();
  });

  it('[FR-M4] samples every 2 s while active', async () => {
    const { store, gateway, now } = await selectedDemo();
    const sampled = recordStats(gateway, now);

    // A sample at once, then one every 2 s.
    renderSampler(store);
    await wait(0);
    expect(timesOf(sampled)).toEqual([0]);
    await wait(3 * INTERVAL_MS);
    expect(timesOf(sampled)).toEqual([0, 2000, 4000, 6000]);
  });

  it('[FR-M4] samples the running containers of the selected project, in its order, in one stats; none when none runs', async () => {
    const { store, gateway, now } = await selectedDemo();
    const sampled = recordStats(gateway, now);
    renderSampler(store);
    await wait(INTERVAL_MS);
    // Not api and web (created), nor hog, oneshot and worker (exited), nor wwis-plain, which isn't in the project.
    expect(sampled.calls).toEqual([
      { afterMs: 0, ids: RUNNING_IDS },
      { afterMs: 2000, ids: RUNNING_IDS },
    ]);

    // With no container running, no command runs, and the snapshot has no stats.
    const idle = await selectedDemo(await withOnlyRunning());
    const idleStats = vi.spyOn(idle.gateway, 'stats');
    renderSampler(idle.store);
    await wait(5 * INTERVAL_MS);
    expect(idleStats).not.toHaveBeenCalled();
    expect(idle.store.getSnapshot().stats).toBeUndefined();
  });

  it('[FR-M4] when the last running container stops, no command runs and the samples are left out', async () => {
    // Only cache runs. It stops 3 s after the capture: Docker sends its die event, and inspect gives it as exited from
    // then on, which the store reads in the inspect refresh that the event asks for.
    const cache = demo('cache');
    const dieMs = DEMO_NOW_MS + 3000;
    const cacheStart = eventsOf(cache).find(({ kind }) => kind === 'start');
    if (cacheStart === undefined) throw new Error('the capture has no start event of cache');
    const cacheDies = handWritten(cacheStart, 'die', dieMs - cacheStart.timeMs, { exitCode: '0' });
    const set = await withOnlyRunning('cache');
    const { store, gateway, now } = await selectedDemo({ ...set, events: `${set.events.trimEnd()}\n${cacheDies.raw}\n` });
    const startMs = now();
    expect(startMs).toBe(DEMO_NOW_MS);
    const inspect = gateway.inspect.bind(gateway);
    vi.spyOn(gateway, 'inspect').mockImplementation(async (ids) =>
      (await inspect(ids)).map((item) =>
        now() >= dieMs && (item as InspectJson).Id === cache.id ? stopped(item as InspectJson) : item,
      ),
    );
    const sampled = recordStats(gateway, now);

    // cache is sampled at 0 s and 2 s.
    renderSampler(store);
    await wait(INTERVAL_MS);
    expect(sampled.calls).toEqual([
      { afterMs: 0, ids: [cache.id] },
      { afterMs: 2000, ids: [cache.id] },
    ]);
    expect(store.getSnapshot().stats).toEqual(pairsOf(['cache'], startMs + 2000, startMs));

    // It stops at 3 s. The tick at 4 s finds no container running: no command runs, and the samples are left out.
    await wait(1000);
    const services = store.getSnapshot().project?.services ?? [];
    expect(services.find(({ name }) => name === 'cache')?.containers[0].status).toBe('exited');
    await wait(1000);
    expect(store.getSnapshot().stats).toBeUndefined();
    await wait(10_000);
    expect(timesOf(sampled)).toEqual([0, 2000]);
    expect(store.getSnapshot().stats).toBeUndefined();
  });

  it("[FR-M4] doesn't sample while inactive (Map tab hidden), and stops on unmount", async () => {
    const { store, gateway, now } = await selectedDemo();
    const sampled = recordStats(gateway, now);

    // The map's tab is hidden: nothing is sampled.
    const sampler = renderSampler(store, false);
    await wait(10_000);
    expect(sampled.calls).toEqual([]);
    expect(store.getSnapshot().stats).toBeUndefined();

    // It shows: a sample at once, then every 2 s.
    sampler.rerender({ active: true });
    await wait(INTERVAL_MS);
    expect(timesOf(sampled)).toEqual([10_000, 12_000]);
    expect(store.getSnapshot().stats).toBeDefined();

    // Hidden again: the sampling stops, and the samples are left out.
    sampler.rerender({ active: false });
    expect(store.getSnapshot().stats).toBeUndefined();
    await wait(10_000);
    expect(timesOf(sampled)).toEqual([10_000, 12_000]);

    // Shown, then the map goes: the sampling stops with it.
    sampler.rerender({ active: true });
    await wait(0);
    expect(timesOf(sampled)).toEqual([10_000, 12_000, 22_000]);
    sampler.unmount();
    expect(store.getSnapshot().stats).toBeUndefined();
    await wait(10_000);
    expect(timesOf(sampled)).toEqual([10_000, 12_000, 22_000]);
  });

  it('[FR-M4] never starts a new sample while one is still running (a 3 s call skips a tick)', async () => {
    const { store, gateway, now } = await selectedDemo();
    const sampled = recordStats(gateway, now, { delayMs: 3000 });

    // The call at 0 s answers at 3 s, so the tick at 2 s is skipped; the one at 4 s runs until 7 s, so 6 s is skipped.
    renderSampler(store);
    await wait(9000);
    expect(timesOf(sampled)).toEqual([0, 4000, 8000]);
    expect(sampled.mostRunning()).toBe(1);
  });

  it('[NFR-3] a call still running when the map hides and shows again counts until it ends, and its answer is dropped', async () => {
    const { store, gateway, now } = await selectedDemo();
    const startMs = now();
    const sampled = recordStats(gateway, now, { delayMs: 3000 });

    // The call at 0 s runs until 3 s. The tab hides at 1 s and shows at 1.5 s: that call still counts, so no sample
    // runs at once, and its answer at 3 s is for a sampling that has stopped.
    const sampler = renderSampler(store);
    await wait(1000);
    sampler.rerender({ active: false });
    await wait(500);
    sampler.rerender({ active: true });
    await wait(1500);
    expect(timesOf(sampled)).toEqual([0]);
    expect(store.getSnapshot().stats).toBeUndefined();

    // The new sampling's first tick, 2 s after it began, runs, and its answer comes at 6.5 s.
    await wait(500);
    expect(timesOf(sampled)).toEqual([0, 3500]);
    await wait(3000);
    expect(store.getSnapshot().stats).toEqual(pairsOf(RUNNING, startMs + 6500));
    expect(sampled.mostRunning()).toBe(1);
  });

  it('[FR-M4] keeps the last two samples per container for interpolation', async () => {
    const { store, gateway, now } = await selectedDemo();
    const startMs = now();
    renderSampler(store);

    // The first sample has no previous one.
    await wait(0);
    expect(store.getSnapshot().stats).toEqual(pairsOf(RUNNING, startMs));
    // Each later one moves the latest to previous.
    await wait(INTERVAL_MS);
    expect(store.getSnapshot().stats).toEqual(pairsOf(RUNNING, startMs + 2000, startMs));
    await wait(INTERVAL_MS);
    expect(store.getSnapshot().stats).toEqual(pairsOf(RUNNING, startMs + 4000, startMs + 2000));

    // Docker's next answer has no line for docs, as for a container that has stopped: docs leaves the stats.
    const answer = gateway.stats.bind(gateway);
    vi.spyOn(gateway, 'stats').mockImplementationOnce(async (ids) =>
      (await answer(ids)).filter((line) => !line.includes(demo('docs').id)),
    );
    await wait(INTERVAL_MS);
    expect(store.getSnapshot().stats).toEqual(pairsOf(['admin', 'cache', 'db'], startMs + 6000, startMs + 4000));
  });

  it('[NFR-3] a sample changes stats alone: every other part of the snapshot stays the same object', async () => {
    const { store } = await selectedDemo();
    renderSampler(store);
    await wait(0);
    const before = store.getSnapshot();
    expect(before.stats).toBeDefined();

    // The next sample, 2 s on, gives a new snapshot with new stats, and the parts it didn't change as they were.
    await wait(INTERVAL_MS);
    const after = store.getSnapshot();
    expect(after).not.toBe(before);
    expect(after.stats).not.toBe(before.stats);
    const parts = Object.keys(after) as (keyof ProjectStoreSnapshot)[];
    expect(parts).toEqual(Object.keys(before));
    for (const part of parts.filter((name) => name !== 'stats')) expect(after[part], part).toBe(before[part]);
  });

  it('[NFR-3] useProjectStore(store, ...parts) gives those parts alone, and renders again only when one of them changes', async () => {
    const { store } = await selectedDemo();
    // A component that shows no stats, like the findings panel, and one that does, like the map.
    let findingsRenders = 0;
    let mapRenders = 0;
    const findings = renderHook(() => {
      findingsRenders += 1;
      return useProjectStore(store, 'project', 'timelines', 'findings');
    });
    const map = renderHook(() => {
      mapRenders += 1;
      return useProjectStore(store, 'project', 'stats');
    });
    const { project, timelines, findings: kept } = store.getSnapshot();
    expect(findings.result.current).toStrictEqual({ project, timelines, findings: kept });
    expect(map.result.current).toStrictEqual({ project, stats: undefined });

    // Two samples: the map renders again for each, the findings for neither.
    renderSampler(store);
    await wait(0);
    await wait(INTERVAL_MS);
    expect(mapRenders).toBe(3);
    expect(map.result.current.stats).toBe(store.getSnapshot().stats);
    expect(findingsRenders).toBe(1);
    expect(findings.result.current.project).toBe(store.getSnapshot().project);
  });

  it('[FR-C2] selecting another project leaves the samples out, drops a late answer and samples the new project', async () => {
    const { store, gateway, now } = await selectedDemo(await withOtherProject());
    const sampled = recordStats(gateway, now, { delayMs: 1000 });
    renderSampler(store);

    // wwis-demo is sampled at 0 s and 2 s; the second call answers at 3 s.
    await wait(2500);
    expect(store.getSnapshot().stats).toBeDefined();
    await act(async () => {
      await store.select(OTHER_PROJECT);
    });
    expect(store.getSnapshot().stats).toBeUndefined();
    await wait(500);
    expect(store.getSnapshot().stats).toBeUndefined();

    // The next tick reads wwis-other's running container.
    await wait(1000);
    const otherIds = store.getSnapshot().project?.services.flatMap(({ containers }) => containers.map(({ id }) => id));
    expect(otherIds).toHaveLength(1);
    expect(sampled.calls).toEqual([
      { afterMs: 0, ids: RUNNING_IDS },
      { afterMs: 2000, ids: RUNNING_IDS },
      { afterMs: 4000, ids: otherIds },
    ]);
  });

  it('[FR-C3] a failed sample is an error until the next one succeeds, keeps the samples, and goes when the map hides', async () => {
    const { store, gateway, now } = await selectedDemo();
    const startMs = now();
    const sampler = renderSampler(store);
    await wait(0);
    const first = store.getSnapshot().stats;
    expect(first).toEqual(pairsOf(RUNNING, startMs));

    // The next sample fails: an error with the command and its stderr, and the samples stay.
    gateway.failNext('stats', NO_SUCH_CONTAINER);
    await wait(INTERVAL_MS);
    expect(store.getSnapshot().errors).toEqual([{ command: 'stats', stderr: NO_SUCH_CONTAINER, atMs: startMs + 2000 }]);
    expect(store.getSnapshot().stats).toEqual(first);

    // The one after succeeds: the error goes, and the samples kept are the previous ones.
    await wait(INTERVAL_MS);
    expect(store.getSnapshot().errors).toEqual([]);
    expect(store.getSnapshot().stats).toEqual(pairsOf(RUNNING, startMs + 4000, startMs));

    // It fails again, then the map's tab hides: the error goes with the samples, since nothing shows them.
    gateway.failNext('stats', NO_SUCH_CONTAINER);
    await wait(INTERVAL_MS);
    expect(store.getSnapshot().errors.map(({ command }) => command)).toEqual(['stats']);
    sampler.rerender({ active: false });
    expect(store.getSnapshot().errors).toEqual([]);
    expect(store.getSnapshot().stats).toBeUndefined();
  });

  it('[NFR-7] lines that give no sample are counted as skipped stats lines', async () => {
    const { store, gateway } = await selectedDemo();
    // Each answer has two lines parseStatsLine can't read: not JSON, and JSON without a Container.
    const answer = gateway.stats.bind(gateway);
    vi.spyOn(gateway, 'stats').mockImplementation(async (ids) => [
      ...(await answer(ids)),
      'Error: not JSON',
      '{"Container":""}',
    ]);
    renderSampler(store);

    await wait(0);
    expect(store.getSnapshot().skipped.statsLines).toBe(2);
    // The other lines are read as usual.
    expect(Object.keys(store.getSnapshot().stats ?? {}).sort()).toEqual([...RUNNING_IDS].sort());
    await wait(INTERVAL_MS);
    expect(store.getSnapshot().skipped.statsLines).toBe(4);
  });

  it("[§8] startStats() while sampling runs, and stopStats() while it doesn't, do nothing", async () => {
    const { store, gateway, now } = await selectedDemo();
    const sampled = recordStats(gateway, now);

    store.stopStats();
    store.startStats();
    store.startStats();
    await vi.advanceTimersByTimeAsync(2 * INTERVAL_MS);
    expect(timesOf(sampled)).toEqual([0, 2000, 4000]);

    store.stopStats();
    store.stopStats();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(timesOf(sampled)).toEqual([0, 2000, 4000]);
  });

  it('[FR-C2] dispose() stops the sampling', async () => {
    const { store, gateway, now } = await selectedDemo();
    const sampled = recordStats(gateway, now);
    renderSampler(store);
    await wait(INTERVAL_MS);
    expect(timesOf(sampled)).toEqual([0, 2000]);

    store.dispose();
    await wait(10_000);
    expect(timesOf(sampled)).toEqual([0, 2000]);
  });
});
