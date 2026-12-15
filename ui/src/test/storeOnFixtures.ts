// The real project store (spec §8, "Project store") on the fake gateway and a recorded fixture set, for the component
// tests. Its clock reads the end of the wwis-demo capture at first and moves with real time, so the store and the fake
// answer as Docker did then; Testing Library's async queries need real timers.
import metaRaw from './fixtures/wwis-demo/meta.json?raw';
import { FakeDockerGateway, loadFixtureSet, type FixtureSet } from '../docker/fakeGateway';
import { createProjectStore, type ProjectStore, type ProjectStoreStorage } from '../state/projectStore';

/** The end of the wwis-demo capture window: the fake answers ps and inspect as Docker did then. */
const END_MS = (JSON.parse(metaRaw) as { untilSec: number }).untilSec * 1000;

/** The project that withOtherProject adds: a copy of wwis-demo's cache, which is healthy. */
export const OTHER_PROJECT = 'wwis-other';
const OTHER_ID = '0f'.repeat(32);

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

/** One item of `docker inspect`: the fields withOtherProject changes. */
interface InspectJson {
  Id: string;
  Name: string;
  Config: { Labels: Record<string, string> };
}

/** The wwis-demo set with a second project, wwis-other: a copy of cache with that project label (in memory only). */
export async function withOtherProject(): Promise<FixtureSet> {
  const set = await loadFixtureSet('wwis-demo');
  const items = JSON.parse(set.inspect) as InspectJson[];
  const cache = items.find((item) => item.Name === '/wwis-demo-cache-1');
  if (cache === undefined) throw new Error('the capture has no container named wwis-demo-cache-1');
  const other = JSON.parse(JSON.stringify(cache)) as InspectJson;
  other.Id = OTHER_ID;
  other.Name = '/wwis-other-cache-1';
  other.Config.Labels['com.docker.compose.project'] = OTHER_PROJECT;
  return { ...set, ids: `${set.ids.trimEnd()}\n${OTHER_ID}\n`, inspect: JSON.stringify([...items, other]) };
}

const stores = new Set<ProjectStore>();

/**
 * A project store on a fake gateway with the fixture set `fixtures` (a set's name or a set changed in memory),
 * wwis-demo unless given, and storage in memory unless given. It isn't started.
 */
export async function storeOnFixtures({
  fixtures = 'wwis-demo',
  storage = memoryStorage(),
}: { fixtures?: string | FixtureSet; storage?: ProjectStoreStorage } = {}): Promise<{ store: ProjectStore }> {
  const set = typeof fixtures === 'string' ? await loadFixtureSet(fixtures) : fixtures;
  const startedAt = Date.now();
  const now = (): number => END_MS + (Date.now() - startedAt);
  const store = createProjectStore({ gateway: new FakeDockerGateway(set, { now }), now, storage });
  stores.add(store);
  return { store };
}

/** Disposes every store storeOnFixtures made: call it after each test. */
export function disposeStores(): void {
  for (const store of stores) store.dispose();
  stores.clear();
}
