// The project store (spec §8, "Project store"): what the UI reads, built from the gateway and the domain. The store
// runs on the fake gateway and the recorded wwis-demo capture; Vitest's fake timers move the clock both of them read.
// The expected timelines and findings come from the domain functions the spec builds them with.
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import eventsRaw from '../test/fixtures/wwis-demo/events.jsonl?raw';
import workerLogsRaw from '../test/fixtures/wwis-demo/logs/worker-1.txt?raw';
import metaRaw from '../test/fixtures/wwis-demo/meta.json?raw';
import { FakeDockerGateway, loadFixtureSet, type FixtureSet } from '../docker/fakeGateway';
import type { LiveEventsFilter } from '../docker/gateway';
import { backfillTimeline } from '../domain/backfill';
import { diffFindings, runRules, sortFindings } from '../domain/findings/engine';
import type { ContainerInfo, ContainerTimeline, Finding } from '../domain/types';
import { demo, demoContainers, demoEvents, demoProject, demoTimelines } from '../test/demoStack';
import {
  createProjectStore,
  type ProjectStore,
  type ProjectStoreSnapshot,
  type ProjectStoreStorage,
} from './projectStore';
import { useProjectStore } from './useProjectStore';

const PROJECT = 'wwis-demo';
const OTHER = 'wwis-other';
const SAVED_KEY = 'wwis.selectedProject';
/** Ids of hand-written containers: a copy of cache in another project, and an inspect item that can't be read. */
const OTHER_ID = '0f'.repeat(32);
const BROKEN_ID = '0e'.repeat(32);
const DOCKER_DOWN = 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?';

// The capture window (meta.json): every event of the set is in it, and the fake answers ps and inspect as Docker did
// at its end.
const { sinceSec: SINCE_SEC, untilSec: UNTIL_SEC } = JSON.parse(metaRaw) as { sinceSec: number; untilSec: number };
const START_MS = SINCE_SEC * 1000;
const END_MS = UNTIL_SEC * 1000;

/** The findings of the whole capture, in the FR-D10 order: the golden test in engine.test.ts. */
const GOLDEN = [
  'FR-D2 db (root cause)', 'FR-D3 web', 'FR-D1 worker', 'FR-D4 hog', 'FR-D7 oneshot', 'FR-D5 api', 'FR-D8 docs',
  'FR-D6 web',
];

function ordered(findings: readonly Finding[]): string[] {
  return findings.map(
    ({ ruleId, service, rootCause, resolvedMs }) =>
      `${ruleId} ${service}${rootCause ? ' (root cause)' : ''}${resolvedMs === undefined ? '' : ' (resolved)'}`,
  );
}

// ---- Event lines ---------------------------------------------------------------------------------------------------

/** One line of `docker events --format {{json .}}` (spec §13 A9): the fields these tests read or change. */
interface EventJson {
  Action: string;
  Actor: { ID: string; Attributes: Record<string, string> };
  time: number;
  timeNano: number;
}

const eventJson = (line: string): EventJson => JSON.parse(line) as EventJson;
/** When Docker sent the event, in whole milliseconds, as the domain reads it. */
const msOf = (line: string): number => Math.floor(eventJson(line).timeNano / 1e6);
/** Every line of the capture, in the order Docker sent them. */
const eventLines = eventsRaw.split('\n').filter((line) => line !== '');

/** The line of this action of this container (by name). */
function lineOf(action: string, container: string): string {
  const line = eventLines.find((candidate) => {
    const json = eventJson(candidate);
    return json.Action === action && json.Actor.Attributes.name === container;
  });
  if (line === undefined) throw new Error(`the capture has no ${action} event of ${container}`);
  return line;
}

/** A hand-written line, for what the capture doesn't have: a copy of `line`, `ms` later, with another action. */
function laterLine(line: string, action: string, ms: number): string {
  const json = eventJson(line);
  json.Action = action;
  json.timeNano += ms * 1e6;
  json.time = Math.floor(json.timeNano / 1e9);
  return JSON.stringify(json);
}

/** A bad line (NFR-7): JSON that the fake can replay, but without the Actor.ID that parseEventLine needs. */
function withoutActorId(line: string): string {
  const json = eventJson(line);
  return JSON.stringify({ ...json, Actor: { Attributes: json.Actor.Attributes } });
}

/** The stack's first create event (docs, 1.1 s into the capture). wwis-plain's comes before it, without Compose labels. */
const FIRST_CREATE_MS = msOf(lineOf('create', 'wwis-demo-docs-1'));

// ---- Fixture sets changed in memory (the files are never edited) ---------------------------------------------------

/** One item of `docker inspect`: the fields these tests read or change. */
interface InspectJson {
  Id: string;
  Name: string;
  Created?: string;
  State: { Status: string; Running: boolean; OOMKilled: boolean; ExitCode: number; Error: string; FinishedAt: string };
  Config: { Labels: Record<string, string> };
}

const itemsOf = (set: FixtureSet): InspectJson[] => JSON.parse(set.inspect) as InspectJson[];
const copyOf = (item: InspectJson): InspectJson => JSON.parse(JSON.stringify(item)) as InspectJson;

function itemNamed(items: InspectJson[], name: string): InspectJson {
  const item = items.find((candidate) => candidate.Name === `/${name}`);
  if (item === undefined) throw new Error(`the capture has no container named ${name}`);
  return item;
}

/** The set with these events added at the end of events.jsonl. */
function withEventLines(set: FixtureSet, ...lines: string[]): FixtureSet {
  return { ...set, events: `${set.events.trimEnd()}\n${lines.join('\n')}\n` };
}

/** The set without the events of this container (by name). */
function withoutEventsOf(set: FixtureSet, container: string): FixtureSet {
  const kept = eventLines.filter((line) => eventJson(line).Actor.Attributes.name !== container);
  return { ...set, events: `${kept.join('\n')}\n` };
}

/** The set with these inspect items, and these ids added to ids.txt. */
function withItems(set: FixtureSet, items: InspectJson[], ...newIds: string[]): FixtureSet {
  return { ...set, ids: [set.ids.trimEnd(), ...newIds].join('\n') + '\n', inspect: JSON.stringify(items) };
}

/** The set with a second project, wwis-other: a copy of cache with that project label. */
function withOtherProject(set: FixtureSet): FixtureSet {
  const items = itemsOf(set);
  const other = copyOf(itemNamed(items, 'wwis-demo-cache-1'));
  other.Id = OTHER_ID;
  other.Name = '/wwis-other-cache-1';
  other.Config.Labels['com.docker.compose.project'] = OTHER;
  return withItems(set, [...items, other], OTHER_ID);
}

// ---- Storage, streams and the store under test ---------------------------------------------------------------------

function memoryStorage(saved?: string): ProjectStoreStorage & { items: Map<string, string> } {
  const items = new Map<string, string>(saved === undefined ? [] : [[SAVED_KEY, saved]]);
  return {
    items,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      items.set(key, value);
    },
  };
}

/** localStorage in a private window or with a full quota: every call throws. */
const brokenStorage: ProjectStoreStorage = {
  getItem: () => {
    throw new DOMException('The operation is insecure.', 'SecurityError');
  },
  setItem: () => {
    throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
  },
};

/** A stream the store opened: its filter, when it opened and ended, and its close(). */
interface OpenedStream {
  filter: LiveEventsFilter;
  atMs: number;
  endedMs?: number;
  close: Mock<() => void>;
}

interface StreamLog {
  opened: OpenedStream[];
  /** How many of the next project streams fail as soon as they open, as when Docker is down. */
  failProjectStreams: number;
}

/** Records every stream the store opens through the gateway, which still answers as the fake does. */
function recordStreams(gateway: FakeDockerGateway, now: () => number): StreamLog {
  const log: StreamLog = { opened: [], failProjectStreams: 0 };
  const liveEvents = gateway.liveEvents.bind(gateway);
  vi.spyOn(gateway, 'liveEvents').mockImplementation((filter, handlers) => {
    if (filter.project !== undefined && log.failProjectStreams > 0) {
      log.failProjectStreams -= 1;
      gateway.failNext('events', DOCKER_DOWN);
    }
    const opened: OpenedStream = { filter, atMs: now(), close: vi.fn() };
    const stream = liveEvents(filter, {
      onLine: (line) => handlers.onLine(line),
      onEnd: (reason, detail) => {
        opened.endedMs = now();
        handlers.onEnd(reason, detail);
      },
    });
    opened.close.mockImplementation(() => stream.close());
    log.opened.push(opened);
    return { close: opened.close };
  });
  return log;
}

/**
 * Holds the answers of the gateway's next `count` logs reads, which still answer as the fake does: the n-th read
 * answers once the n-th function returned is called, whether before or after the read began.
 */
function holdLogs(gateway: FakeDockerGateway, count: number): (() => void)[] {
  const gates = Array.from({ length: count }, () => {
    let open = (): void => undefined;
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { open, opened };
  });
  const logs = gateway.logs.bind(gateway);
  let reads = 0;
  vi.spyOn(gateway, 'logs').mockImplementation(async (id, tail) => {
    const gate = gates[reads];
    reads += 1;
    if (gate !== undefined) await gate.opened;
    return logs(id, tail);
  });
  return gates.map(({ open }) => open);
}

const projectStreams = (log: StreamLog, project = PROJECT): OpenedStream[] =>
  log.opened.filter(({ filter }) => filter.project === project);
const listStreams = (log: StreamLog): OpenedStream[] => log.opened.filter(({ filter }) => filter.projectListOnly === true);

const stores = new Set<ProjectStore>();

/**
 * A store on a fake gateway with the wwis-demo set (or `fixtures`), and a clock that reads `startMs` now, the end of
 * the capture unless given, and moves with the fake timers. Date.now reads another time, so the store must use the
 * clock it is given.
 */
async function demoStore({
  startMs = END_MS,
  fixtures,
  storage = memoryStorage(),
}: { startMs?: number; fixtures?: FixtureSet; storage?: ProjectStoreStorage } = {}) {
  const set = fixtures ?? (await loadFixtureSet('wwis-demo'));
  const startedAt = Date.now();
  const now = (): number => startMs + (Date.now() - startedAt);
  const gateway = new FakeDockerGateway(set, { now });
  const streams = recordStreams(gateway, now);
  const store = createProjectStore({ gateway, now, storage });
  stores.add(store);
  return { store, gateway, streams, now };
}

// ---- Reading the snapshot ------------------------------------------------------------------------------------------

function timelineOf(snapshot: ProjectStoreSnapshot, service: string): ContainerTimeline {
  const timeline = snapshot.timelines.find(({ containerId }) => containerId === demo(service).id);
  if (timeline === undefined) throw new Error(`the snapshot has no timeline for ${service}`);
  return timeline;
}

function containerOf(snapshot: ProjectStoreSnapshot, service: string): ContainerInfo {
  const container = snapshot.project?.services.find(({ name }) => name === service)?.containers[0];
  if (container === undefined) throw new Error(`the snapshot has no container for ${service}`);
  return container;
}

/** Every demo container's timeline from its events up to `ms`, as the store builds it (FR-T5, FR-T6). */
const timelinesUntil = (ms: number): ContainerTimeline[] =>
  demoContainers.map((container) => backfillTimeline(container, demoEvents.filter(({ timeMs }) => timeMs <= ms)));

const DEMO_SUMMARY = { name: PROJECT, services: 9, status: 'error' };

describe('createProjectStore', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    for (const store of stores) store.dispose();
    stores.clear();
    vi.useRealTimers();
  });

  it('[§8] getSnapshot() keeps the same object until something changes, and each listener hears of each new one', async () => {
    const { store } = await demoStore();
    const first = store.getSnapshot();
    expect(store.getSnapshot()).toBe(first);
    expect(first).toEqual({
      timelines: [],
      findings: [],
      connection: 'live',
      errors: [],
      skipped: { eventLines: 0, inspectItems: 0, dependencies: 0, statsLines: 0 },
    });

    const seen: ProjectStoreSnapshot[] = [];
    const unsubscribe = store.subscribe(() => seen.push(store.getSnapshot()));
    await store.start();
    expect(seen.length).toBeGreaterThan(0);
    // A new snapshot for each call, never the same one twice; the last one is the current one.
    expect(new Set([first, ...seen]).size).toBe(seen.length + 1);
    expect(seen.at(-1)).toBe(store.getSnapshot());

    unsubscribe();
    const heard = seen.length;
    await store.select(PROJECT);
    expect(store.getSnapshot()).not.toBe(seen.at(-1));
    expect(seen).toHaveLength(heard);
  });

  it('[FR-P1] start() loads the projects', async () => {
    const { store, gateway, streams } = await demoStore({ fixtures: withOtherProject(await loadFixtureSet('wwis-demo')) });
    const ps = vi.spyOn(gateway, 'listContainerIds');
    // Not read yet: the UI can tell "loading" from "no projects" (FR-P4).
    expect(store.getSnapshot().projects).toBeUndefined();

    await store.start();
    // By name, with the number of services and the worst status (FR-P1). wwis-demo has 9 services: the one-off
    // container isn't one (FR-P2), and its errors come from inspect alone until it is selected (FR-D1 for worker by
    // its RestartCount, FR-D2 for db). The copy of cache in wwis-other is healthy.
    expect(store.getSnapshot().projects).toEqual([DEMO_SUMMARY, { name: OTHER, services: 1, status: 'ok' }]);
    // Nothing was saved, so nothing is selected (FR-P3).
    expect(store.getSnapshot().selected).toBeUndefined();
    expect(store.getSnapshot().project).toBeUndefined();

    // The project-list stream opens before the list is read, so no change is missed in between (FR-P5).
    expect(listStreams(streams)).toHaveLength(1);
    expect(listStreams(streams)[0].close).not.toHaveBeenCalled();
    const liveEvents = vi.mocked(gateway.liveEvents);
    expect(liveEvents.mock.invocationCallOrder[0]).toBeLessThan(ps.mock.invocationCallOrder[0]);

    // Without Compose containers, the list is empty (FR-P4).
    const { store: empty } = await demoStore({ fixtures: await loadFixtureSet('empty') });
    await empty.start();
    expect(empty.getSnapshot().projects).toEqual([]);
  });

  it('[FR-P3] restores the saved project when it still exists; ignores storage errors', async () => {
    // Saved, and still there: selected again, with its history.
    const { store } = await demoStore({ storage: memoryStorage(PROJECT) });
    await store.start();
    expect(store.getSnapshot().selected).toBe(PROJECT);
    expect(store.getSnapshot().timelines).toEqual(demoTimelines);

    // Saved, but gone: nothing is selected. Choosing a project saves it.
    const storage = memoryStorage('wwis-gone');
    const { store: gone } = await demoStore({ storage });
    await gone.start();
    expect(gone.getSnapshot().selected).toBeUndefined();
    await gone.select(PROJECT);
    expect(storage.items.get(SAVED_KEY)).toBe(PROJECT);

    // A storage that throws changes nothing else and shows no error.
    const { store: broken } = await demoStore({ storage: brokenStorage });
    await expect(broken.start()).resolves.toBeUndefined();
    expect(broken.getSnapshot().projects).toEqual([DEMO_SUMMARY]);
    expect(broken.getSnapshot().selected).toBeUndefined();
    await expect(broken.select(PROJECT)).resolves.toBeUndefined();
    expect(broken.getSnapshot().selected).toBe(PROJECT);
    expect(broken.getSnapshot().timelines).toEqual(demoTimelines);
    expect(broken.getSnapshot().errors).toEqual([]);
  });

  it('[FR-T5] select() backfills: past events plus inspect, then timelines and findings are in the snapshot', async () => {
    const { store, gateway, streams } = await demoStore(); // at the end of the capture
    await store.start();
    const pastEvents = vi.spyOn(gateway, 'pastEvents');
    const inspect = vi.spyOn(gateway, 'inspect');

    const selecting = store.select(PROJECT);
    // Selected at once; the history comes with the backfill, and the live stream after it.
    expect(store.getSnapshot()).toMatchObject({ selected: PROJECT, timelines: [], findings: [] });
    expect(projectStreams(streams)).toEqual([]);
    await selecting;

    // Past events from the earliest creation of the project's containers to the time of the call, in seconds.
    const earliestMs = Math.min(...demoContainers.map(({ createdMs }) => createdMs));
    expect(pastEvents).toHaveBeenCalledOnce();
    expect(pastEvents).toHaveBeenCalledWith(PROJECT, earliestMs / 1000, UNTIL_SEC);
    // inspect of the project's containers, for their latest details.
    expect(inspect).toHaveBeenCalledOnce();
    expect([...inspect.mock.calls[0][0]].sort()).toEqual(demoContainers.map(({ id }) => id).sort());
    // Then the live stream, from the end of the backfill.
    expect(projectStreams(streams).map(({ filter }) => filter)).toEqual([{ project: PROJECT, sinceSec: UNTIL_SEC }]);

    // Every event of the capture is in the window: each timeline is its container's whole history.
    const snapshot = store.getSnapshot();
    expect(snapshot.project).toEqual(demoProject);
    expect(snapshot.timelines).toEqual(demoTimelines);
    expect(snapshot.findings).toEqual(sortFindings(runRules(demoProject, demoTimelines, END_MS)));
    expect(ordered(snapshot.findings)).toEqual(GOLDEN);
    expect(snapshot.projects).toEqual([DEMO_SUMMARY]);
    expect(snapshot.connection).toBe('live');
  });

  it('[FR-T5] where the daemon has lost the early events, inspect gives the phases before the first one', async () => {
    // The daemon keeps only its last 256 events (§13 A4): here it has lost the first 10 s of the capture.
    const cutMs = START_MS + 10_000;
    const set = await loadFixtureSet('wwis-demo');
    const kept = eventLines.filter((line) => msOf(line) >= cutMs);
    const { store } = await demoStore({ fixtures: { ...set, events: `${kept.join('\n')}\n` } });
    await store.start();
    await store.select(PROJECT);

    const timelines = demoContainers.map((container) =>
      backfillTimeline(container, demoEvents.filter(({ timeMs }) => timeMs >= cutMs)),
    );
    expect(store.getSnapshot().timelines).toEqual(timelines);
    // db's first event left is its failing healthcheck: its created and starting phases come from inspect.
    const db = timelineOf(store.getSnapshot(), 'db');
    expect(db.spans.map(({ phase, approximate }) => `${phase}${approximate ? ' (approximate)' : ''}`)).toEqual([
      'created (approximate)',
      'starting (approximate)',
      'unhealthy',
    ]);
    expect(store.getSnapshot().findings).toEqual(sortFindings(runRules(demoProject, timelines, END_MS)));
  });

  it('[FR-T6] live events update timelines and findings', async () => {
    // Docker sends docs' healthy event a second time after newer ones, as an overlap or a resumed stream can.
    const docsHealthy = lineOf('health_status: healthy', 'wwis-demo-docs-1');
    const set = withEventLines(await loadFixtureSet('wwis-demo'), docsHealthy);
    // 30 s into the capture: db is already unhealthy, docs is still starting (§10 S2, S3).
    const { store, now } = await demoStore({ startMs: START_MS + 30_000, fixtures: set });
    await store.start();
    await store.select(PROJECT);
    expect(store.getSnapshot().timelines).toEqual(timelinesUntil(now()));
    expect(timelineOf(store.getSnapshot(), 'docs').spans.at(-1)?.phase).toBe('starting');
    const before = store.getSnapshot().findings;
    expect(ordered(before)).not.toContain('FR-D8 docs');

    // docs turns healthy 44 s into the capture: the snapshot has it as soon as the event comes, and its slow start.
    await vi.advanceTimersByTimeAsync(msOf(docsHealthy) - now());
    expect(timelineOf(store.getSnapshot(), 'docs').spans.at(-1)).toMatchObject({
      phase: 'healthy',
      fromMs: msOf(docsHealthy),
    });
    expect(store.getSnapshot().findings).toEqual(
      diffFindings(before, sortFindings(runRules(demoProject, timelinesUntil(now()), now())), now()),
    );
    expect(store.getSnapshot().findings.find(({ ruleId }) => ruleId === 'FR-D8')).toMatchObject({
      service: 'docs',
      title: 'docs took 40 s to become healthy',
    });

    // The same event again, after newer ones, changes nothing: by the end of the capture, each timeline is the whole
    // history once.
    await vi.advanceTimersByTimeAsync(END_MS - now());
    expect(store.getSnapshot().timelines).toEqual(demoTimelines);
    expect(ordered(store.getSnapshot().findings)).toEqual(GOLDEN);
  });

  it('[FR-P5] a create or destroy event on any project refreshes the project list within 2 s', async () => {
    // Before the stack is up: ps finds no Compose container, then the stack's containers are created.
    const { store, gateway, now } = await demoStore({ startMs: START_MS });
    vi.spyOn(gateway, 'listContainerIds').mockResolvedValueOnce([]);
    await store.start();
    expect(store.getSnapshot().projects).toEqual([]);
    await vi.advanceTimersByTimeAsync(FIRST_CREATE_MS + 2000 - now());
    expect(store.getSnapshot().projects).toEqual([DEMO_SUMMARY]);

    // oneshot is removed by hand 1 s after the capture (it has no destroy event), with wwis-demo selected.
    const oneshot = demo('oneshot').id;
    const oneshotDie = lineOf('die', 'wwis-demo-oneshot-1');
    const destroyLine = laterLine(oneshotDie, 'destroy', END_MS + 1000 - msOf(oneshotDie));
    const destroyMs = msOf(destroyLine);
    const removed = await demoStore({ fixtures: withEventLines(await loadFixtureSet('wwis-demo'), destroyLine) });
    await removed.store.start();
    await removed.store.select(PROJECT);
    const ids = await removed.gateway.listContainerIds();
    vi.spyOn(removed.gateway, 'listContainerIds').mockResolvedValue(ids.filter((id) => id !== oneshot));

    await vi.advanceTimersByTimeAsync(destroyMs + 2000 - removed.now());
    const snapshot = removed.store.getSnapshot();
    expect(snapshot.projects).toEqual([{ ...DEMO_SUMMARY, services: 8 }]);
    // It leaves the selected project with its timeline, and its finding is resolved (FR-D11).
    expect(snapshot.project?.services.map(({ name }) => name)).not.toContain('oneshot');
    expect(snapshot.timelines.map(({ containerId }) => containerId)).not.toContain(oneshot);
    expect(ordered(snapshot.findings)).toEqual([
      ...GOLDEN.filter((finding) => finding !== 'FR-D7 oneshot'),
      'FR-D7 oneshot (resolved)',
    ]);
    const resolvedMs = snapshot.findings.at(-1)?.resolvedMs;
    expect(resolvedMs).toBeGreaterThanOrEqual(destroyMs);
    expect(resolvedMs).toBeLessThanOrEqual(destroyMs + 2000);
  });

  it('[FR-C2] selecting another project closes the previous live stream', async () => {
    const set = withOtherProject(await loadFixtureSet('wwis-demo'));
    // 30 s into the capture: docs turns healthy later, in wwis-demo.
    const { store, streams, now } = await demoStore({ startMs: START_MS + 30_000, fixtures: set });
    await store.start();
    await store.select(PROJECT);
    const [demoStream] = projectStreams(streams);
    expect(demoStream.close).not.toHaveBeenCalled();

    await store.select(OTHER);
    expect(demoStream.close).toHaveBeenCalledOnce();
    expect(projectStreams(streams, OTHER)).toHaveLength(1);
    expect(projectStreams(streams, OTHER)[0].close).not.toHaveBeenCalled();
    // The project-list stream stays open.
    expect(listStreams(streams).map(({ close }) => close.mock.calls.length)).toEqual([0]);

    // Only wwis-other is in the snapshot, and nothing of wwis-demo reaches it any more.
    const otherOnly = (): void => {
      const snapshot = store.getSnapshot();
      expect(snapshot.selected).toBe(OTHER);
      expect(snapshot.project?.services.map(({ name }) => name)).toEqual(['cache']);
      expect(snapshot.timelines.map(({ containerId }) => containerId)).toEqual([OTHER_ID]);
      expect(snapshot.findings).toEqual([]);
    };
    otherOnly();
    await vi.advanceTimersByTimeAsync(END_MS - now());
    otherOnly();

    // Selecting it again does nothing.
    const opened = streams.opened.length;
    await store.select(OTHER);
    expect(streams.opened).toHaveLength(opened);
    expect(projectStreams(streams, OTHER)[0].close).not.toHaveBeenCalled();

    // A selection overtaken by another one leaves nothing behind: no stream, no history.
    const racing = await demoStore({ fixtures: set });
    await racing.store.start();
    const first = racing.store.select(PROJECT);
    await racing.store.select(OTHER);
    await first;
    expect(racing.store.getSnapshot().selected).toBe(OTHER);
    expect(racing.store.getSnapshot().timelines.map(({ containerId }) => containerId)).toEqual([OTHER_ID]);
    expect(projectStreams(racing.streams).filter(({ close }) => close.mock.calls.length === 0)).toEqual([]);
    expect(projectStreams(racing.streams, OTHER)).toHaveLength(1);
  });

  it('[FR-C1] when the stream ends, connection becomes "reconnecting"; the stream resumes from the last event time; connection returns to "live"', async () => {
    const { store, gateway, streams, now } = await demoStore(); // at the end of the capture
    await store.start();
    await store.select(PROJECT);
    const before = store.getSnapshot();
    const ps = vi.spyOn(gateway, 'listContainerIds');
    const opened = streams.opened.length;

    // Docker stops: both streams end.
    gateway.endStream();
    const endedMs = now();
    expect(store.getSnapshot().connection).toBe('reconnecting');

    // 1 s later both open again; the project's from its latest event (docs turning healthy), in seconds.
    await vi.advanceTimersByTimeAsync(999);
    expect(streams.opened).toHaveLength(opened);
    await vi.advanceTimersByTimeAsync(1);
    const latestMs = Math.max(...demoEvents.map(({ timeMs }) => timeMs));
    expect(streams.opened.slice(opened).map(({ filter, atMs }) => ({ filter, after: atMs - endedMs }))).toEqual(
      expect.arrayContaining([
        { filter: { project: PROJECT, sinceSec: latestMs / 1000 }, after: 1000 },
        { filter: { projectListOnly: true }, after: 1000 },
      ]),
    );
    expect(streams.opened).toHaveLength(opened + 2);

    // The project's stream sends the events of that second again, so it is back at once. The project-list stream
    // sends nothing, so it is back once it has stayed open for 2 s: then connection is "live" again, and the list is
    // read again, since that stream doesn't resume.
    await vi.advanceTimersByTimeAsync(1999);
    expect(store.getSnapshot().connection).toBe('reconnecting');
    expect(ps).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(store.getSnapshot().connection).toBe('live');
    expect(ps).toHaveBeenCalledOnce();

    // The events sent again changed nothing (FR-T6), and an ended stream isn't an error (FR-C3).
    expect(store.getSnapshot().timelines).toEqual(before.timelines);
    expect(store.getSnapshot().findings).toEqual(before.findings);
    expect(store.getSnapshot().errors).toEqual([]);
  });

  it('[FR-C1] retries after 1, 2, 4 … s, at most 30 s, and from 1 s again once the stream is back', async () => {
    const { store, gateway, streams, now } = await demoStore();
    await store.start();
    await store.select(PROJECT);
    /** The delay before each reopening of the project's stream: from the end of the stream before it. */
    const delays = (): number[] =>
      projectStreams(streams)
        .slice(1)
        .map(({ atMs }, i) => atMs - (projectStreams(streams)[i].endedMs ?? Number.NaN));

    // Docker stops, and the next 7 attempts to open the project's stream fail.
    streams.failProjectStreams = 7;
    gateway.endStream();
    const endedMs = now();
    const backMs = endedMs + 1000 + 2000 + 4000 + 8000 + 16000 + 30000 + 30000 + 30000;
    await vi.advanceTimersByTimeAsync(backMs - 1 - now());
    expect(store.getSnapshot().connection).toBe('reconnecting');
    expect(store.getSnapshot().errors).toEqual([]);
    await vi.advanceTimersByTimeAsync(10);
    expect(delays()).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
    expect(store.getSnapshot().connection).toBe('live');

    // Back: the next time, the delays start again from 1 s.
    streams.failProjectStreams = 1;
    gateway.endStream();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(delays().slice(-2)).toEqual([1000, 2000]);
    expect(store.getSnapshot().connection).toBe('live');
  });

  it('[FR-C3] a failing command adds an error with the command name and stderr; the rest of the snapshot stays usable', async () => {
    const noSuchObject = `Error response from daemon: No such object: ${demo('worker').id}`;

    // inspect fails while selecting: the details read with the list are kept, and the past events give the history.
    const { store, gateway } = await demoStore();
    await store.start();
    gateway.failNext('inspect', noSuchObject);
    await store.select(PROJECT);
    expect(store.getSnapshot().errors).toEqual([{ command: 'inspect', stderr: noSuchObject, atMs: END_MS }]);
    expect(store.getSnapshot().project).toEqual(demoProject);
    expect(store.getSnapshot().timelines).toEqual(demoTimelines);
    expect(ordered(store.getSnapshot().findings)).toEqual(GOLDEN);
    expect(store.getSnapshot().connection).toBe('live');
    // The next inspect that succeeds removes the error: here, the list read again once Docker is back (FR-C1).
    gateway.endStream();
    await vi.advanceTimersByTimeAsync(3000);
    expect(store.getSnapshot().errors).toEqual([]);

    // The past events fail: the timelines come from inspect alone, and the live stream still opens.
    const pastFails = await demoStore();
    await pastFails.store.start();
    pastFails.gateway.failNext('events', DOCKER_DOWN);
    await pastFails.store.select(PROJECT);
    const fromInspect = demoContainers.map((container) => backfillTimeline(container, []));
    expect(pastFails.store.getSnapshot().errors).toEqual([{ command: 'events', stderr: DOCKER_DOWN, atMs: END_MS }]);
    expect(pastFails.store.getSnapshot().timelines).toEqual(fromInspect);
    expect(pastFails.store.getSnapshot().findings).toEqual(sortFindings(runRules(demoProject, fromInspect, END_MS)));
    expect(projectStreams(pastFails.streams).map(({ filter }) => filter)).toEqual([
      { project: PROJECT, sinceSec: UNTIL_SEC },
    ]);

    // ps fails at start, then again: one error, the latest; the list stays empty until a read succeeds.
    const psFails = await demoStore({ startMs: START_MS });
    psFails.gateway.failNext('ps', DOCKER_DOWN);
    psFails.gateway.failNext('ps', 'error during connect: the engine is starting');
    await expect(psFails.store.start()).resolves.toBeUndefined();
    expect(psFails.store.getSnapshot().projects).toEqual([]);
    expect(psFails.store.getSnapshot().errors).toEqual([{ command: 'ps', stderr: DOCKER_DOWN, atMs: START_MS }]);
    // The stack's first create reads the list again, which fails; the next create's read succeeds.
    await vi.advanceTimersByTimeAsync(FIRST_CREATE_MS - psFails.now());
    expect(psFails.store.getSnapshot().errors).toEqual([
      { command: 'ps', stderr: 'error during connect: the engine is starting', atMs: FIRST_CREATE_MS },
    ]);
    expect(psFails.store.getSnapshot().projects).toEqual([]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(psFails.store.getSnapshot().projects).toEqual([DEMO_SUMMARY]);
    expect(psFails.store.getSnapshot().errors).toEqual([]);
  });

  it('[NFR-7] skipped-line counts are exposed for the debug panel', async () => {
    const set = await loadFixtureSet('wwis-demo');
    // A bad event line in the past window and another one live, 1 s after the capture.
    const workerStart = lineOf('start', 'wwis-demo-worker-1');
    const badPast = withoutActorId(workerStart);
    const badLive = withoutActorId(laterLine(workerStart, 'start', END_MS + 1000 - msOf(workerStart)));
    // An inspect item of the project without Created, and a depends_on entry with an unknown condition on api.
    const items = itemsOf(set);
    const broken = copyOf(itemNamed(items, 'wwis-demo-cache-1'));
    broken.Id = BROKEN_ID;
    broken.Name = '/wwis-demo-broken-1';
    delete broken.Created;
    itemNamed(items, 'wwis-demo-api-1').Config.Labels['com.docker.compose.depends_on'] =
      'db:service_healthy:false,cache:service_sometimes:false';
    const fixtures = withEventLines(withItems(set, [...items, broken], BROKEN_ID), badPast, badLive);
    const { store, now } = await demoStore({ fixtures });

    await store.start();
    expect(store.getSnapshot().skipped).toEqual({ eventLines: 0, inspectItems: 1, dependencies: 1, statsLines: 0 });
    await store.select(PROJECT);
    expect(store.getSnapshot().skipped).toEqual({ eventLines: 1, inspectItems: 1, dependencies: 1, statsLines: 0 });
    await vi.advanceTimersByTimeAsync(END_MS + 1000 - now());
    expect(store.getSnapshot().skipped).toEqual({ eventLines: 2, inspectItems: 1, dependencies: 1, statsLines: 0 });

    // The rest is read as usual: 9 services, and api still waits for db.
    expect(store.getSnapshot().projects).toEqual([DEMO_SUMMARY]);
    expect(store.getSnapshot().timelines).toEqual(demoTimelines);
    expect(store.getSnapshot().findings.find(({ ruleId }) => ruleId === 'FR-D5')).toMatchObject({
      service: 'api',
      blockedBy: 'db',
    });
  });

  it('[§8] inspect is refreshed for a container after its create, start, die and health events', async () => {
    // 1 s into the capture, before the stack's first event: every event comes live. The fake gives the details of the
    // end of the capture, so until hog's die event, inspect shows hog as it was before the kernel killed it.
    const { store, gateway, now } = await demoStore({ startMs: START_MS + 1000 });
    const hogDieMs = msOf(lineOf('die', 'wwis-demo-hog-1'));
    const inspectAtEnd = gateway.inspect.bind(gateway);
    const inspect = vi.spyOn(gateway, 'inspect').mockImplementation(async (ids) => {
      const items = (await inspectAtEnd(ids)) as InspectJson[];
      if (now() >= hogDieMs) return items;
      return items.map((item) =>
        item.Name === '/wwis-demo-hog-1'
          ? {
              ...item,
              State: {
                ...item.State,
                Status: 'running',
                Running: true,
                OOMKilled: false,
                ExitCode: 0,
                FinishedAt: '0001-01-01T00:00:00Z',
              },
            }
          : item,
      );
    });
    await store.start();
    await store.select(PROJECT);
    expect(containerOf(store.getSnapshot(), 'hog')).toMatchObject({ status: 'running', oomKilled: false });

    const events: [action: string, service: string][] = [
      ['create', 'api'],
      ['start', 'hog'],
      ['die', 'oneshot'],
      ['health_status: unhealthy', 'db'],
    ];
    for (const [action, service] of events) {
      // Only the inspects asked for in the millisecond of the event: oneshot's start, before its die, asks for one too.
      const atMs = msOf(lineOf(action, `wwis-demo-${service}-1`));
      await vi.advanceTimersByTimeAsync(atMs - 1 - now());
      inspect.mockClear();
      await vi.advanceTimersByTimeAsync(1);
      expect(inspect.mock.calls.flatMap(([ids]) => ids), `${action} of ${service}`).toContain(demo(service).id);
    }

    // After hog's die event, its details are Docker's again: the kernel killed it (FR-D4).
    expect(containerOf(store.getSnapshot(), 'hog')).toMatchObject({ status: 'exited', oomKilled: true, exitCode: 137 });
  });

  it("[FR-D11] a container that Docker couldn't start gets its finding within 2 s, though no event comes", async () => {
    // web loses port 18080 to admin (§10 S7): Docker sends its create event and nothing else (§13 A7).
    const webActions = eventLines
      .filter((line) => eventJson(line).Actor.Attributes.name === 'wwis-demo-web-1')
      .map((line) => eventJson(line).Action);
    expect(webActions).toEqual(['create']);
    // Compose starts web once admin is healthy; here the start fails half a second later. The fake gives the details
    // of the end of the capture, so until then inspect shows web as it was before: created, exit code 0, no error.
    const failedMs = msOf(lineOf('health_status: healthy', 'wwis-demo-admin-1')) + 500;
    // Without the one-off container, which the capture script ran 1.6 s after admin turned healthy: its create event
    // reads the list again, which would inspect web by chance.
    const set = withoutEventsOf(await loadFixtureSet('wwis-demo'), 'wwis-oneoff');
    // 1 s into the capture, before the stack's first event: every event comes live.
    const { store, gateway, now } = await demoStore({ startMs: START_MS + 1000, fixtures: set });
    const inspectAtEnd = gateway.inspect.bind(gateway);
    vi.spyOn(gateway, 'inspect').mockImplementation(async (ids) => {
      const items = (await inspectAtEnd(ids)) as InspectJson[];
      if (now() >= failedMs) return items;
      return items.map((item) =>
        item.Name === '/wwis-demo-web-1' ? { ...item, State: { ...item.State, ExitCode: 0, Error: '' } } : item,
      );
    });
    await store.start();
    await store.select(PROJECT);
    const portConflict = (): Finding | undefined =>
      store.getSnapshot().findings.find(({ ruleId, resolvedMs }) => ruleId === 'FR-D3' && resolvedMs === undefined);

    // Just before the failed start: web is created, and nothing says it can't start.
    await vi.advanceTimersByTimeAsync(failedMs - 1 - now());
    expect(containerOf(store.getSnapshot(), 'web')).toMatchObject({ status: 'created', exitCode: 0 });
    expect(containerOf(store.getSnapshot(), 'web').error).toBeUndefined();
    expect(portConflict()).toBeUndefined();

    // Within 2 s of it, with no event of web in between, its port conflict is there (FR-D3).
    await vi.advanceTimersByTimeAsync(failedMs + 2000 - now());
    expect(containerOf(store.getSnapshot(), 'web')).toMatchObject({ status: 'created', exitCode: 128 });
    expect(portConflict()).toMatchObject({ service: 'web', title: "web can't use port 18080" });
  });

  it('[§8] rechecks only the containers that are created, every 2 s, in one inspect; none when no container is created', async () => {
    // At the end of the capture, api (blocked by db) and web (lost its port) are the project's created containers.
    const created = [demo('api').id, demo('web').id].sort();
    expect(demoContainers.filter(({ status }) => status === 'created').map(({ id }) => id).sort()).toEqual(created);
    const set = withOtherProject(await loadFixtureSet('wwis-demo'));
    const { store, gateway } = await demoStore({ fixtures: set });
    await store.start();
    await store.select(PROJECT);
    const inspect = vi.spyOn(gateway, 'inspect');
    const inspected = (): string[][] => inspect.mock.calls.map(([ids]) => [...ids].sort());

    // No event comes after the capture, so every inspect is a recheck: 2 s after the backfill, then every 2 s.
    await vi.advanceTimersByTimeAsync(1999);
    expect(inspected()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(inspected()).toEqual([created]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(inspected()).toEqual([created, created]);

    // wwis-other's only container runs: no command.
    const other = await demoStore({ fixtures: set });
    await other.store.start();
    await other.store.select(OTHER);
    const otherInspect = vi.spyOn(other.gateway, 'inspect');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(otherInspect).not.toHaveBeenCalled();
  });

  it('[§8] a recheck that gives the same details changes nothing', async () => {
    const { store, gateway } = await demoStore(); // at the end of the capture
    await store.start();
    await store.select(PROJECT);
    const inspect = vi.spyOn(gateway, 'inspect');
    const before = store.getSnapshot();
    const listener = vi.fn();
    store.subscribe(listener);

    // 6 min of rechecks. Meanwhile worker's exits leave FR-D1's 5-minute window, so rebuilding the findings would
    // change their evidence: they change only when something does (FR-D11).
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(inspect).toHaveBeenCalledTimes(180);
    expect(store.getSnapshot()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
  });

  it('[§8] a recheck due while an inspect refresh runs is skipped (a 3 s inspect skips a tick)', async () => {
    // db fails its healthcheck again 1.5 s after the capture, which asks for an inspect of db.
    const dbUnhealthy = lineOf('health_status: unhealthy', 'wwis-demo-db-1');
    const again = laterLine(dbUnhealthy, 'health_status: unhealthy', END_MS + 1500 - msOf(dbUnhealthy));
    const { store, gateway, now } = await demoStore({
      fixtures: withEventLines(await loadFixtureSet('wwis-demo'), again),
    });
    await store.start();
    await store.select(PROJECT);
    // From now on, Docker takes 3 s to answer each inspect.
    const inspectAtEnd = gateway.inspect.bind(gateway);
    const started: { afterMs: number; ids: string[] }[] = [];
    let running = 0;
    let mostRunning = 0;
    vi.spyOn(gateway, 'inspect').mockImplementation(async (ids) => {
      started.push({ afterMs: now() - END_MS, ids: [...ids].sort() });
      running += 1;
      mostRunning = Math.max(mostRunning, running);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      running -= 1;
      return inspectAtEnd(ids);
    });

    // db's refresh runs from 1.5 s to 4.5 s, so the rechecks due at 2 s and 4 s are skipped. The one at 6 s runs
    // until 9 s, so the one at 8 s is skipped too.
    await vi.advanceTimersByTimeAsync(11_000);
    const created = [demo('api').id, demo('web').id].sort();
    expect(started).toEqual([
      { afterMs: msOf(again) - END_MS, ids: [demo('db').id] },
      { afterMs: 6000, ids: created },
      { afterMs: 10_000, ids: created },
    ]);
    expect(mostRunning).toBe(1);
  });

  it('[FR-C2] selecting another project and dispose() stop the rechecks', async () => {
    const set = withOtherProject(await loadFixtureSet('wwis-demo'));
    const created = [demo('api').id, demo('web').id];
    const { store, gateway } = await demoStore({ fixtures: set });
    await store.start();
    await store.select(PROJECT);
    const inspect = vi.spyOn(gateway, 'inspect');
    const rechecked = (): boolean => inspect.mock.calls.some(([ids]) => ids.some((id) => created.includes(id)));
    await vi.advanceTimersByTimeAsync(2000);
    expect(rechecked()).toBe(true);

    // Another project is selected: wwis-demo's containers aren't inspected any more.
    await store.select(OTHER);
    inspect.mockClear();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(rechecked()).toBe(false);

    // Disposed: no command at all.
    const disposed = await demoStore({ fixtures: set });
    await disposed.store.start();
    await disposed.store.select(PROJECT);
    const disposedInspect = vi.spyOn(disposed.gateway, 'inspect');
    await vi.advanceTimersByTimeAsync(2000);
    expect(disposedInspect).toHaveBeenCalled();
    disposed.store.dispose();
    stores.delete(disposed.store);
    disposedInspect.mockClear();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(disposedInspect).not.toHaveBeenCalled();
  });

  it("[FR-L1] showLogs() reads the container's last 50 lines, once each time; hideLogs() closes the peek", async () => {
    const { store, gateway } = await demoStore();
    await store.start();
    await store.select(PROJECT);
    const logs = vi.spyOn(gateway, 'logs');
    const worker = demo('worker');
    const api = demo('api');

    // The peek opens at once, while its lines are read.
    const showing = store.showLogs(worker.id);
    expect(store.getSnapshot().logs).toEqual({ containerId: worker.id });
    await expect(showing).resolves.toBeUndefined();
    expect(logs).toHaveBeenCalledExactlyOnceWith(worker.id, 50);

    // The lines as Docker writes them, without their line breaks: worker's six, each starting with its time in UTC
    // (--timestamps), stdout and stderr merged.
    const lines = store.getSnapshot().logs?.lines ?? [];
    expect(store.getSnapshot().logs).toEqual({ containerId: worker.id, lines });
    expect(lines).toHaveLength(6);
    for (const line of lines) expect(line).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{9}Z worker: REDIS_URL is not set$/);
    expect(lines.map((line) => `${line}\n`).join('')).toBe(workerLogsRaw);

    // A container without output (api never started) has no lines.
    await store.showLogs(api.id);
    expect(store.getSnapshot().logs).toEqual({ containerId: api.id, lines: [] });

    // Each showLogs reads again, also for the container already shown: the peek doesn't follow the logs.
    await store.showLogs(api.id);
    expect(logs.mock.calls).toEqual([
      [worker.id, 50],
      [api.id, 50],
      [api.id, 50],
    ]);

    store.hideLogs();
    expect(store.getSnapshot().logs).toBeUndefined();
    expect(store.getSnapshot().errors).toEqual([]);
  });

  it('[FR-C3] a failed logs command gives the peek its stderr and leaves errors alone', async () => {
    const { store, gateway } = await demoStore();
    await store.start();
    await store.select(PROJECT);
    const worker = demo('worker');
    const noSuchContainer = `Error response from daemon: No such container: ${worker.id}`;

    gateway.failNext('logs', noSuchContainer);
    await expect(store.showLogs(worker.id)).resolves.toBeUndefined();
    // No lines: the drawer shows the error instead (FR-L1). The store's errors are those of its own commands.
    expect(store.getSnapshot().logs).toEqual({ containerId: worker.id, error: noSuchContainer });
    expect(store.getSnapshot().errors).toEqual([]);

    // The next opening reads again, and gets the lines.
    await store.showLogs(worker.id);
    expect(store.getSnapshot().logs?.error).toBeUndefined();
    expect(store.getSnapshot().logs?.lines).toHaveLength(6);
  });

  it('[FR-L1] a read that ends after hideLogs(), another showLogs(), select() or dispose() is dropped', async () => {
    const { store, gateway } = await demoStore({ fixtures: withOtherProject(await loadFixtureSet('wwis-demo')) });
    await store.start();
    await store.select(PROJECT);
    const [hiddenRead, overtakenRead, laterRead, selectedAwayRead, disposedRead] = holdLogs(gateway, 5);
    const worker = demo('worker');
    const cache = demo('cache');

    // Hidden before its lines come: the peek stays closed.
    const hidden = store.showLogs(worker.id);
    store.hideLogs();
    hiddenRead();
    await hidden;
    expect(store.getSnapshot().logs).toBeUndefined();

    // Overtaken by another showLogs: the later peek keeps its lines, though the earlier read ends last.
    const overtaken = store.showLogs(worker.id);
    const later = store.showLogs(cache.id);
    laterRead();
    await later;
    const cachePeek = store.getSnapshot().logs;
    expect(cachePeek?.containerId).toBe(cache.id);
    expect(cachePeek?.lines).toHaveLength(7);
    overtakenRead();
    await overtaken;
    expect(store.getSnapshot().logs).toEqual(cachePeek);

    // Another project chosen while the lines are read: the peek is hidden, and its lines don't bring it back.
    const selectedAway = store.showLogs(worker.id);
    await store.select(OTHER);
    expect(store.getSnapshot().logs).toBeUndefined();
    selectedAwayRead();
    await selectedAway;
    expect(store.getSnapshot().logs).toBeUndefined();

    // Disposed while the lines are read: nothing reaches the store.
    await store.select(PROJECT);
    const disposing = store.showLogs(worker.id);
    const last = store.getSnapshot();
    const listener = vi.fn();
    store.subscribe(listener);
    store.dispose();
    stores.delete(store);
    disposedRead();
    await expect(disposing).resolves.toBeUndefined();
    expect(listener).not.toHaveBeenCalled();
    expect(store.getSnapshot()).toBe(last);
  });

  it("[FR-L1] showLogs() of a container that isn't in the project does nothing; selecting another project hides the peek", async () => {
    const { store, gateway } = await demoStore({ fixtures: withOtherProject(await loadFixtureSet('wwis-demo')) });
    await store.start();
    const logs = vi.spyOn(gateway, 'logs');
    const worker = demo('worker');

    // No project is chosen yet.
    const unselected = store.getSnapshot();
    await store.showLogs(worker.id);
    expect(store.getSnapshot()).toBe(unselected);

    // wwis-other's copy of cache isn't in wwis-demo.
    await store.select(PROJECT);
    const selected = store.getSnapshot();
    await store.showLogs(OTHER_ID);
    expect(store.getSnapshot()).toBe(selected);
    expect(logs).not.toHaveBeenCalled();

    // A peek open when another project is chosen closes (FR-C2).
    await store.showLogs(worker.id);
    expect(store.getSnapshot().logs?.containerId).toBe(worker.id);
    await store.select(OTHER);
    expect(store.getSnapshot().logs).toBeUndefined();
  });

  it('[§8] dispose() closes the streams and stops every update', async () => {
    const { store, streams, now } = await demoStore({ startMs: START_MS + 30_000 });
    await store.start();
    await store.select(PROJECT);
    const last = store.getSnapshot();
    const listener = vi.fn();
    store.subscribe(listener);
    const opened = streams.opened.length;

    store.dispose();
    stores.delete(store);
    expect(streams.opened.map(({ close }) => close.mock.calls.length)).toEqual(streams.opened.map(() => 1));
    // docs turns healthy 14 s later: nothing reaches the store, and nothing opens again.
    await vi.advanceTimersByTimeAsync(END_MS + 60_000 - now());
    expect(listener).not.toHaveBeenCalled();
    expect(store.getSnapshot()).toBe(last);
    expect(streams.opened).toHaveLength(opened);

    // A selection on its way when the store is disposed leaves nothing either.
    const pending = await demoStore();
    await pending.store.start();
    const selecting = pending.store.select(PROJECT);
    const pendingListener = vi.fn();
    pending.store.subscribe(pendingListener);
    pending.store.dispose();
    stores.delete(pending.store);
    await selecting;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(pendingListener).not.toHaveBeenCalled();
    expect(projectStreams(pending.streams).filter(({ close }) => close.mock.calls.length === 0)).toEqual([]);
  });

  it('[§8] useProjectStore gives a component the snapshot, and renders again when it changes', async () => {
    const { store } = await demoStore();
    const { result } = renderHook(() => useProjectStore(store));
    expect(result.current).toBe(store.getSnapshot());

    await act(async () => {
      await store.start();
    });
    expect(result.current).toBe(store.getSnapshot());
    expect(result.current.projects).toEqual([DEMO_SUMMARY]);
  });
});
