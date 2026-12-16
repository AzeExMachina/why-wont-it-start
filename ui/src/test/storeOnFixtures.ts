// The real project store (spec §8, "Project store") on the fake gateway and a recorded fixture set, for the component
// tests. Its clock reads the end of the wwis-demo capture at first and moves with Date.now, so the store and the fake
// answer as Docker did then: with real time, since Testing Library's async queries need real timers, or with Vitest's
// fake timers in a test that controls the clock.
import metaRaw from './fixtures/wwis-demo/meta.json?raw';
import { FakeDockerGateway, loadFixtureSet, type FixtureSet } from '../docker/fakeGateway';
import { createProjectStore, type ProjectStore, type ProjectStoreStorage } from '../state/projectStore';

/** The end of the wwis-demo capture window: the fake answers ps and inspect as Docker did then. */
const END_MS = (JSON.parse(metaRaw) as { untilSec: number }).untilSec * 1000;

/** The project that withOtherProject adds: a copy of wwis-demo's cache, which is healthy. */
export const OTHER_PROJECT = 'wwis-other';
const OTHER_ID = '0f'.repeat(32);
/** The id of the container that withSecondCache adds. */
const SECOND_CACHE_ID = '0d'.repeat(32);

export interface MemoryStorage extends ProjectStoreStorage {
  items: Map<string, string>;
}

/** Storage in memory, with `saved` as the saved project (FR-P3) when given. */
export function memoryStorage(saved?: string): MemoryStorage {
  const items = new Map<string, string>(saved === undefined ? [] : [['wwis.selectedProject', saved]]);
  return {
    items,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      items.set(key, value);
    },
  };
}

/** One item of `docker inspect`: the fields the sets below change. */
interface InspectJson {
  Id: string;
  Name: string;
  Config: { Labels: Record<string, string> };
}

/**
 * The wwis-demo set with one more container: a copy of wwis-demo-cache-1 with the id `id` and the name `name`, which
 * `change` may change further (in memory only). It has no events, as for a container whose events the daemon has lost.
 */
async function withCopyOfCache(id: string, name: string, change: (copy: InspectJson) => void): Promise<FixtureSet> {
  const set = await loadFixtureSet('wwis-demo');
  const items = JSON.parse(set.inspect) as InspectJson[];
  const cache = items.find((item) => item.Name === '/wwis-demo-cache-1');
  if (cache === undefined) throw new Error('the capture has no container named wwis-demo-cache-1');
  const copy = JSON.parse(JSON.stringify(cache)) as InspectJson;
  copy.Id = id;
  copy.Name = `/${name}`;
  change(copy);
  return { ...set, ids: `${set.ids.trimEnd()}\n${id}\n`, inspect: JSON.stringify([...items, copy]) };
}

/** The wwis-demo set with a second project, wwis-other: a copy of cache with that project label (in memory only). */
export function withOtherProject(): Promise<FixtureSet> {
  return withCopyOfCache(OTHER_ID, 'wwis-other-cache-1', (copy) => {
    copy.Config.Labels['com.docker.compose.project'] = OTHER_PROJECT;
  });
}

/** The wwis-demo set with cache scaled to two containers: a copy of cache as container number 2 (in memory only). */
export function withSecondCache(): Promise<FixtureSet> {
  return withCopyOfCache(SECOND_CACHE_ID, 'wwis-demo-cache-2', (copy) => {
    copy.Config.Labels['com.docker.compose.container-number'] = '2';
  });
}

/** One line of `docker events --format {{json .}}` (spec §13 A9): the fields withCacheScaledTo changes. */
interface EventLineJson {
  Actor: { ID: string; Attributes: Record<string, string> };
  timeNano: number;
}

/**
 * The wwis-demo set with cache scaled to `count` containers, for the performance checks (NFR-3): copies of
 * wwis-demo-cache-1 numbered 2 to `count`, each with a copy of its events, at the same times (in memory only).
 */
export async function withCacheScaledTo(count: number): Promise<FixtureSet> {
  const set = await loadFixtureSet('wwis-demo');
  const items = JSON.parse(set.inspect) as InspectJson[];
  const cache = items.find((item) => item.Name === '/wwis-demo-cache-1');
  if (cache === undefined) throw new Error('the capture has no container named wwis-demo-cache-1');
  const lines = set.events.split('\n').filter((line) => line !== '');
  const cacheLines = lines.filter((line) => (JSON.parse(line) as EventLineJson).Actor.ID === cache.Id);

  const ids: string[] = [];
  const copies: InspectJson[] = [];
  const copiedLines: string[] = [];
  for (let number = 2; number <= count; number++) {
    const id = '0c'.repeat(31) + number.toString(16).padStart(2, '0');
    const name = `wwis-demo-cache-${number}`;
    const copy = JSON.parse(JSON.stringify(cache)) as InspectJson;
    copy.Id = id;
    copy.Name = `/${name}`;
    copy.Config.Labels['com.docker.compose.container-number'] = String(number);
    ids.push(id);
    copies.push(copy);
    for (const line of cacheLines) {
      const event = JSON.parse(line) as EventLineJson;
      event.Actor.ID = id;
      event.Actor.Attributes.name = name;
      event.Actor.Attributes['com.docker.compose.container-number'] = String(number);
      copiedLines.push(JSON.stringify(event));
    }
  }
  // Docker writes events in time order; the copies keep that order (a stable sort keeps the capture's own order).
  const events = [...lines, ...copiedLines].sort(
    (a, b) => (JSON.parse(a) as EventLineJson).timeNano - (JSON.parse(b) as EventLineJson).timeNano,
  );
  return {
    ...set,
    ids: `${set.ids.trimEnd()}\n${ids.join('\n')}\n`,
    inspect: JSON.stringify([...items, ...copies]),
    events: `${events.join('\n')}\n`,
  };
}

/**
 * The wwis-demo set as a daemon gives it once it has lost the events before `fromMs` (spec §13 A4): the lines of
 * events.jsonl from that time on (in memory only).
 */
export async function withEventsLostBefore(fromMs: number): Promise<FixtureSet> {
  const set = await loadFixtureSet('wwis-demo');
  const kept = set.events
    .split('\n')
    .filter((line) => line !== '' && Math.floor((JSON.parse(line) as { timeNano: number }).timeNano / 1e6) >= fromMs);
  return { ...set, events: `${kept.join('\n')}\n` };
}

/** The id of the inspect item that withBadInput adds. */
const BROKEN_ID = '0e'.repeat(32);

/** One line of `docker events --format {{json .}}` (spec §13 A9): the fields withBadInput reads or changes. */
interface EventJson {
  Action: string;
  Actor: { ID?: string; Attributes: Record<string, string> };
  time: number;
  timeNano: number;
}

/**
 * The wwis-demo set with input the store skips and counts (NFR-7), in memory only: worker's start event without the
 * Actor.ID that parseEventLine needs, at its own time (a past line) and again 1 s after the capture (a live line); an
 * inspect item of the project without Created, which gives no ContainerInfo; and on api a depends_on entry with an
 * unknown condition. The fake still replays the lines, since they keep their labels and times.
 */
export async function withBadInput(): Promise<FixtureSet> {
  const set = await loadFixtureSet('wwis-demo');
  const workerStart = set.events
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as EventJson)
    .find(({ Action, Actor }) => Action === 'start' && Actor.Attributes.name === 'wwis-demo-worker-1');
  if (workerStart === undefined) throw new Error('the capture has no start event of wwis-demo-worker-1');
  const withoutId = (event: EventJson): string => JSON.stringify({ ...event, Actor: { Attributes: event.Actor.Attributes } });
  const liveNano = (END_MS + 1000) * 1e6;
  const badPast = withoutId(workerStart);
  const badLive = withoutId({ ...workerStart, timeNano: liveNano, time: Math.floor(liveNano / 1e9) });

  const items = JSON.parse(set.inspect) as (InspectJson & { Created?: string })[];
  const cache = items.find((item) => item.Name === '/wwis-demo-cache-1');
  const api = items.find((item) => item.Name === '/wwis-demo-api-1');
  if (cache === undefined || api === undefined) throw new Error('the capture has no cache or api container');
  const broken = JSON.parse(JSON.stringify(cache)) as InspectJson & { Created?: string };
  broken.Id = BROKEN_ID;
  broken.Name = '/wwis-demo-broken-1';
  delete broken.Created;
  api.Config.Labels['com.docker.compose.depends_on'] = 'db:service_healthy:false,cache:service_sometimes:false';

  return {
    ...set,
    ids: `${set.ids.trimEnd()}\n${BROKEN_ID}\n`,
    inspect: JSON.stringify([...items, broken]),
    events: `${set.events.trimEnd()}\n${badPast}\n${badLive}\n`,
  };
}

const stores = new Set<ProjectStore>();

/**
 * A project store on a fake gateway with the fixture set `fixtures` (a set's name or a set changed in memory),
 * wwis-demo unless given, and storage in memory unless given. It isn't started. `now` is the clock that the store and
 * the fake read, for the views that show time: it reads `startMs` at first, the end of the capture unless given, so
 * the fake replays the events that come after it as the clock moves. `gateway` is the fake the store reads, for the
 * tests that watch or fail its commands.
 */
export async function storeOnFixtures({
  fixtures = 'wwis-demo',
  storage = memoryStorage(),
  startMs = END_MS,
}: { fixtures?: string | FixtureSet; storage?: ProjectStoreStorage; startMs?: number } = {}): Promise<{
  store: ProjectStore;
  now: () => number;
  gateway: FakeDockerGateway;
}> {
  const set = typeof fixtures === 'string' ? await loadFixtureSet(fixtures) : fixtures;
  const startedAt = Date.now();
  const now = (): number => startMs + (Date.now() - startedAt);
  const gateway = new FakeDockerGateway(set, { now });
  const store = createProjectStore({ gateway, now, storage });
  stores.add(store);
  return { store, now, gateway };
}

/** Disposes every store storeOnFixtures made: call it after each test. */
export function disposeStores(): void {
  for (const store of stores) store.dispose();
  stores.clear();
}
