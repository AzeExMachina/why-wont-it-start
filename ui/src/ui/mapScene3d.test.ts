// What the 3D map shows (FR-M8, FR-M9): mapScene3d is pure, so these tests give it what the map view gives it, read as
// MapView.test.tsx reads it: the real project store on the fake gateway and a recorded fixture set
// (src/test/storeOnFixtures.ts), with the set's project restored as selected, its history read and one stats sample
// taken (§8, "Stats"). The expected values are worked out from the spec, in map units with y up: the 3D layout puts
// the cells (spec §7, "3D map layout"; layout3d.test.ts), and FR-M8 and FR-M9 say what stands on them.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadFixtureSet, type FixtureSet } from '../docker/fakeGateway';
import { layoutProject } from '../domain/layout';
import { layoutProject3d } from '../domain/layout3d';
import type { ContainerTimeline, MapLayout3d, Phase, PhaseSpan, Project, StatsSample } from '../domain/types';
import type { StatsPair } from '../state/projectStore';
import { disposeStores, memoryStorage, storeOnFixtures, withSecondCache } from '../test/storeOnFixtures';
import { MAP_PULSE_MAX_PX, MAP_PULSE_MS, mapScene } from './mapScene';
import {
  MAP3D_ARC_HEIGHT,
  MAP3D_BLOCK,
  MAP3D_BLOCK_HEIGHT,
  MAP3D_DOWN_HEIGHT,
  mapScene3d,
  type MapInput3d,
  type MapScene3d,
  type Point3d,
  type SceneArrow,
  type SceneBlock,
} from './mapScene3d';

// FR-M8, FR-M9 and spec §7: the sizes of the 3D map, in map units.
const BLOCK = 112;
const BLOCK_HEIGHT = 64;
const DOWN_HEIGHT = 8;
const ARC_HEIGHT = 48;
const FLOOR_GAP = 160;
// FR-M3: the pulse.
const PULSE_MS = 2000;
const PULSE_MAX = 8;

/** The phases in which a container runs (FR-M8), and the others. */
const RUNNING: Phase[] = ['starting', 'running', 'healthy', 'unhealthy'];
const NOT_RUNNING: Phase[] = ['created', 'exited', 'oom-killed', 'removed'];

// ---- The store -----------------------------------------------------------------------------------------------------

/** What the map view gives the 3D scene for a fixture set, and the set's 3D layout. */
interface Recorded {
  input: MapInput3d;
  layout: MapLayout3d;
  /** The clock's time once the stats sample is in. */
  nowMs: number;
}

/**
 * The store on the fixture set `fixtures` (a set's name or a set changed in memory), its clock at the end of the
 * set's capture, with the set's project `project` restored as selected (FR-P3), its history read (FR-T5) and one
 * stats sample taken (§8, "Stats"), and what the map view would give mapScene3d from its snapshot.
 */
async function recorded(fixtures: string | FixtureSet, project = fixtures as string): Promise<Recorded> {
  const set = typeof fixtures === 'string' ? await loadFixtureSet(fixtures) : fixtures;
  if (set.meta === undefined) throw new Error('the fixture set has no meta.json');
  const startMs = (JSON.parse(set.meta) as { untilSec: number }).untilSec * 1000;
  const { store, now } = await storeOnFixtures({ fixtures: set, storage: memoryStorage(project), startMs });
  await store.start();
  store.startStats();
  await vi.waitFor(() => {
    if (store.getSnapshot().stats === undefined) throw new Error('no stats sample yet');
  });
  const snapshot = store.getSnapshot();
  if (snapshot.selected !== project || snapshot.project === undefined) throw new Error(`${project} isn't selected`);
  return {
    input: {
      project: snapshot.project,
      layout: layoutProject(snapshot.project),
      timelines: snapshot.timelines,
      stats: snapshot.stats,
      reducedMotion: false,
    },
    layout: layoutProject3d(snapshot.project),
    nowMs: now(),
  };
}

// ---- Changing what the store gave ----------------------------------------------------------------------------------

/** The ids of a service's containers, by number. */
function idsOf({ input }: Recorded, service: string): string[] {
  const found = input.project.services.find(({ name }) => name === service);
  if (found === undefined) throw new Error(`the project has no service ${service}`);
  return found.containers.map(({ id }) => id);
}

/** The input with the container `id`'s timeline ending in these spans, as though its phases were these. */
function withSpans(input: MapInput3d, id: string, spans: PhaseSpan[]): MapInput3d {
  const timelines: ContainerTimeline[] = input.timelines.map((timeline) =>
    timeline.containerId === id ? { ...timeline, spans } : timeline,
  );
  return { ...input, timelines };
}

/** A container whose current phase is `phase`, since a second before `nowMs`. */
const nowIn = (phase: Phase, nowMs: number): PhaseSpan[] => [{ phase, fromMs: nowMs - 1000 }];

/** The input with the container `id`'s stats sample `latest` changed, and `previous` in place of its own. */
function withSample(
  input: MapInput3d,
  id: string,
  latest: Partial<StatsSample>,
  previous?: Partial<StatsSample>,
): MapInput3d {
  const own = input.stats?.[id];
  if (own === undefined) throw new Error(`the store has no stats sample of ${id}`);
  const pair: StatsPair = {
    latest: { ...own.latest, ...latest },
    ...(previous === undefined ? {} : { previous: { ...own.latest, ...previous } }),
  };
  return { ...input, stats: { ...input.stats, [id]: pair } };
}

/** The project with the service's containers on these networks, and its 2D and 3D layouts again. */
function withNetworks({ input }: Recorded, service: string, networks: string[]): Pick<Recorded, 'input' | 'layout'> {
  const project: Project = {
    ...input.project,
    services: input.project.services.map((candidate) =>
      candidate.name === service
        ? { ...candidate, containers: candidate.containers.map((container) => ({ ...container, networks })) }
        : candidate,
    ),
  };
  return { input: { ...input, project, layout: layoutProject(project) }, layout: layoutProject3d(project) };
}

// ---- Reading the scene ---------------------------------------------------------------------------------------------

function blockOf(scene: MapScene3d, service: string): SceneBlock {
  const found = scene.blocks.find((block) => block.service === service);
  if (found === undefined) throw new Error(`the scene has no block for ${service}`);
  return found;
}

function arrowOf(scene: MapScene3d, from: string, to: string): SceneArrow {
  const found = scene.arrows.find((arrow) => arrow.from === from && arrow.to === to);
  if (found === undefined) throw new Error(`the scene has no arrow from ${from} to ${to}`);
  return found;
}

/** Something of each block, by service. */
function byService<T>(scene: MapScene3d, read: (block: SceneBlock) => T): Record<string, T> {
  return Object.fromEntries(scene.blocks.map((block) => [block.service, read(block)]));
}

const point = (x: number, y: number, z: number): Point3d => ({ x, y, z });

/** Where a block stands: the centre of its base. */
const baseOf = ({ box: { x, y, z } }: SceneBlock): Point3d => ({ x, y, z });

/** The arc between two ends (FR-M9): its top midway between them, ARC_HEIGHT above the higher. */
const arc = (from: Point3d, to: Point3d): Point3d[] => [
  from,
  point((from.x + to.x) / 2, Math.max(from.y, to.y) + ARC_HEIGHT, (from.z + to.z) / 2),
  to,
];

/** The first time from `fromMs` at which the pulse is at the start of its period: where its cosine is 1. */
const periodStart = (fromMs: number): number => Math.ceil(fromMs / PULSE_MS) * PULSE_MS;

// ---- The scene -----------------------------------------------------------------------------------------------------

describe('mapScene3d', () => {
  afterEach(() => {
    disposeStores();
  });

  it('[FR-M8] a block per service, MAP3D_BLOCK square, centred on its cell, at its floor\'s height', async () => {
    expect(MAP3D_BLOCK).toBe(BLOCK);
    for (const name of ['wwis-demo', 'wwis-net']) {
      const { input, layout, nowMs } = await recorded(name);
      const scene = mapScene3d(input, layout, nowMs);
      // One block for each of the layout's, in its order.
      expect(scene.blocks.map(({ service }) => service)).toEqual(layout.blocks.map(({ service }) => service));
      scene.blocks.forEach(({ service, box }, i) => {
        const { x, z, level } = layout.blocks[i];
        expect({ x: box.x, y: box.y, z: box.z, width: box.width, depth: box.depth }, service).toEqual({
          x,
          y: level * FLOOR_GAP,
          z,
          width: BLOCK,
          depth: BLOCK,
        });
      });
    }

    // wwis-net, in a 3 × 2 grid of 160-unit cells: db stands on wwis-net_data (level 1), shop on wwis-net_edge (2).
    const { input, layout, nowMs } = await recorded('wwis-net');
    expect(byService(mapScene3d(input, layout, nowMs), baseOf)).toEqual({
      cache: point(80, 0, 80),
      api: point(240, 0, 80),
      metrics: point(400, 0, 80),
      proxy: point(80, 0, 240),
      db: point(240, 160, 240),
      shop: point(400, 320, 240),
    });
  });

  it('[FR-M8] a block stands while its first container runs and lies flat otherwise (wwis-demo: admin, cache, db and docs stand)', async () => {
    expect(MAP3D_BLOCK_HEIGHT).toBe(BLOCK_HEIGHT);
    expect(MAP3D_DOWN_HEIGHT).toBe(DOWN_HEIGHT);
    const heightOf = (scene: MapScene3d) => byService(scene, ({ box }) => box.height);

    const demo = await recorded('wwis-demo');
    expect(heightOf(mapScene3d(demo.input, demo.layout, demo.nowMs))).toEqual({
      admin: BLOCK_HEIGHT, // healthy
      cache: BLOCK_HEIGHT, // healthy
      db: BLOCK_HEIGHT, // unhealthy: it runs
      api: DOWN_HEIGHT, // created
      docs: BLOCK_HEIGHT, // healthy
      hog: DOWN_HEIGHT, // oom-killed
      oneshot: DOWN_HEIGHT, // exited
      web: DOWN_HEIGHT, // created
      worker: DOWN_HEIGHT, // exited
    });
    const net = await recorded('wwis-net');
    expect(heightOf(mapScene3d(net.input, net.layout, net.nowMs))).toEqual({
      cache: BLOCK_HEIGHT,
      api: BLOCK_HEIGHT,
      metrics: BLOCK_HEIGHT,
      proxy: BLOCK_HEIGHT,
      db: BLOCK_HEIGHT,
      shop: DOWN_HEIGHT, // exited with code 1
    });

    // cache in each phase: standing in the four in which it runs, flat in the others, and without spans.
    const [cache] = idsOf(demo, 'cache');
    for (const phase of [...RUNNING, ...NOT_RUNNING]) {
      const scene = mapScene3d(withSpans(demo.input, cache, nowIn(phase, demo.nowMs)), demo.layout, demo.nowMs);
      expect(blockOf(scene, 'cache').box.height, phase).toBe(RUNNING.includes(phase) ? BLOCK_HEIGHT : DOWN_HEIGHT);
    }
    const unknown = mapScene3d(withSpans(demo.input, cache, []), demo.layout, demo.nowMs);
    expect(blockOf(unknown, 'cache').box.height).toBe(DOWN_HEIGHT);

    // A scaled service: its first container by number decides.
    const scaled = await recorded(await withSecondCache(), 'wwis-demo');
    const [first, second] = idsOf(scaled, 'cache');
    const secondDown = withSpans(scaled.input, second, nowIn('exited', scaled.nowMs));
    expect(blockOf(mapScene3d(secondDown, scaled.layout, scaled.nowMs), 'cache').box.height).toBe(BLOCK_HEIGHT);
    const firstDown = withSpans(scaled.input, first, nowIn('exited', scaled.nowMs));
    expect(blockOf(mapScene3d(firstDown, scaled.layout, scaled.nowMs), 'cache').box.height).toBe(DOWN_HEIGHT);
  });

  it('[FR-M8] a block\'s label is its 2D node\'s lines (FR-M3), and its phase gives its colour', async () => {
    const net = await recorded('wwis-net');
    const scene = mapScene3d(net.input, net.layout, net.nowMs);
    expect(byService(scene, ({ lines }) => lines)).toEqual({
      cache: ['cache', 'healthy', 'CPU 0.3 % · 10 MiB'],
      api: ['api', 'running', 'CPU 0.0 % · 816 KiB', 'also on wwis-net_data'],
      metrics: ['metrics', 'running', 'CPU 0.0 % · 1.4 MiB', 'also on wwis-net_data, wwis-net_edge'],
      proxy: ['proxy', 'running', 'CPU 0.0 % · 21.3 MiB', 'also on wwis-net_edge'],
      db: ['db', 'healthy', 'CPU 0.0 % · 5.7 MiB'],
      shop: ['shop', 'exited'],
    });
    expect(byService(scene, ({ phase }) => phase)).toEqual({
      cache: 'healthy',
      api: 'running',
      metrics: 'running',
      proxy: 'running',
      db: 'healthy',
      shop: 'exited',
    });

    // On both sets, halfway between two samples, so the CPU and memory move (FR-M4): the lines and phase of the
    // service's 2D node at the same time.
    for (const name of ['wwis-demo', 'wwis-net']) {
      const { input, layout, nowMs } = await recorded(name);
      const moving = Object.entries(input.stats ?? {}).reduce(
        (changed, [id, { latest }]) =>
          withSample(
            changed,
            id,
            { cpuPercent: latest.cpuPercent + 30, memBytes: latest.memBytes * 2 },
            { atMs: latest.atMs - 2000 },
          ),
        input,
      );
      const atMs = nowMs + 1000;
      const { nodes } = mapScene(moving, atMs);
      const scene3d = mapScene3d(moving, layout, atMs);
      expect(scene3d.blocks).toHaveLength(nodes.length);
      for (const node of nodes) {
        const block = blockOf(scene3d, node.service);
        expect({ lines: block.lines, phase: block.phase }, node.service).toEqual({ lines: node.lines, phase: node.phase });
      }
    }
  });

  it('[FR-M8] a pillar from the top of the block to its highest floor, and a pad on each of its other floors (metrics: pads on wwis-net_data and wwis-net_edge)', async () => {
    const net = await recorded('wwis-net');
    const scene = mapScene3d(net.input, net.layout, net.nowMs);
    // metrics stands on wwis-net_app (0) and is on wwis-net_data (160) and wwis-net_edge (320); api on app and data;
    // proxy on app and edge, so its pillar passes wwis-net_data without a pad.
    expect(byService(scene, ({ pillar }) => pillar)).toEqual({
      cache: undefined,
      api: { bottom: point(240, BLOCK_HEIGHT, 80), top: point(240, 160, 80) },
      metrics: { bottom: point(400, BLOCK_HEIGHT, 80), top: point(400, 320, 80) },
      proxy: { bottom: point(80, BLOCK_HEIGHT, 240), top: point(80, 320, 240) },
      db: undefined,
      shop: undefined,
    });
    expect(byService(scene, ({ pads }) => pads)).toEqual({
      cache: [],
      api: [point(240, 160, 80)],
      metrics: [point(400, 160, 80), point(400, 320, 80)],
      proxy: [point(80, 320, 240)],
      db: [],
      shop: [],
    });

    // A block lying flat: the pillar starts at its top.
    const [metrics] = idsOf(net, 'metrics');
    const down = mapScene3d(withSpans(net.input, metrics, nowIn('exited', net.nowMs)), net.layout, net.nowMs);
    expect(blockOf(down, 'metrics').pillar).toEqual({ bottom: point(400, DOWN_HEIGHT, 80), top: point(400, 320, 80) });

    // wwis-demo is on one network: no pillars, no pads.
    const demo = await recorded('wwis-demo');
    for (const block of mapScene3d(demo.input, demo.layout, demo.nowMs).blocks) {
      expect({ pillar: block.pillar, pads: block.pads }, block.service).toEqual({ pillar: undefined, pads: [] });
    }
  });

  it('[FR-M8] the pulse ring follows FR-M3\'s formula; none without stats, at 0 % or with reduced motion', async () => {
    expect(MAP_PULSE_MS).toBe(PULSE_MS);
    expect(MAP_PULSE_MAX_PX).toBe(PULSE_MAX);
    const net = await recorded('wwis-net');
    const [cache] = idsOf(net, 'cache');
    const pulseAt = (input: MapInput3d, service: string, atMs: number): number =>
      blockOf(mapScene3d(input, net.layout, atMs), service).pulseWidth;

    // cache at 50 %: MAP_PULSE_MAX_PX × 0.5 × (1 − cos(2π × now / MAP_PULSE_MS)) / 2, over one period.
    const start = periodStart(net.nowMs);
    const half = withSample(net.input, cache, { cpuPercent: 50 });
    expect(pulseAt(half, 'cache', start)).toBeCloseTo(0, 6);
    expect(pulseAt(half, 'cache', start + PULSE_MS / 4)).toBeCloseTo(PULSE_MAX * 0.5 * 0.5, 6);
    expect(pulseAt(half, 'cache', start + PULSE_MS / 2)).toBeCloseTo(PULSE_MAX * 0.5, 6);
    expect(pulseAt(half, 'cache', start + (PULSE_MS * 3) / 4)).toBeCloseTo(PULSE_MAX * 0.5 * 0.5, 6);
    // CPU counts up to 100 %: 250 % (several CPUs) pulses as 100 %.
    const busy = withSample(net.input, cache, { cpuPercent: 250 });
    expect(pulseAt(busy, 'cache', start + PULSE_MS / 2)).toBeCloseTo(PULSE_MAX, 6);
    // The CPU the label shows (FR-M4), halfway from the previous sample (20 %) to the latest (60 %): 40 %.
    const moving = withSample(net.input, cache, { cpuPercent: 60, atMs: start }, { cpuPercent: 20, atMs: start - 2000 });
    expect(pulseAt(moving, 'cache', start + PULSE_MS / 2)).toBeCloseTo(PULSE_MAX * 0.4, 6);

    // None at 0 % (api), without stats (shop, which has exited), or with reduced motion.
    expect(pulseAt(half, 'api', start + PULSE_MS / 2)).toBe(0);
    expect(pulseAt(half, 'shop', start + PULSE_MS / 2)).toBe(0);
    const still = mapScene3d({ ...busy, reducedMotion: true }, net.layout, start + PULSE_MS / 2);
    expect(byService(still, ({ pulseWidth }) => pulseWidth)).toEqual({
      cache: 0,
      api: 0,
      metrics: 0,
      proxy: 0,
      db: 0,
      shop: 0,
    });
  });

  it('[FR-M8] the selected block is marked, and the hovered or focused one', async () => {
    const { input, layout, nowMs } = await recorded('wwis-net');
    // Each block's marks: 'selected', 'highlighted', both, or none ('').
    const marks = (change: Partial<MapInput3d>) =>
      byService(mapScene3d({ ...input, ...change }, layout, nowMs), ({ selected, highlighted }) =>
        `${selected ? 'selected' : ''} ${highlighted ? 'highlighted' : ''}`.trim(),
      );
    const none = { cache: '', api: '', metrics: '', proxy: '', db: '', shop: '' };

    expect(marks({})).toEqual(none);
    expect(marks({ selectedService: 'db' })).toEqual({ ...none, db: 'selected' });
    // The pointer on a block or its list button, and the focus on a list button, each mark one block.
    expect(marks({ hoveredService: 'api' })).toEqual({ ...none, api: 'highlighted' });
    expect(marks({ focusedService: 'cache' })).toEqual({ ...none, cache: 'highlighted' });
    expect(marks({ selectedService: 'db', hoveredService: 'api', focusedService: 'cache' })).toEqual({
      ...none,
      db: 'selected',
      api: 'highlighted',
      cache: 'highlighted',
    });
    expect(marks({ selectedService: 'shop', hoveredService: 'shop' })).toEqual({ ...none, shop: 'selected highlighted' });
  });

  it('[FR-M9] an arc on the shared floor from the service\'s block top or pad to the dependency\'s, MAP3D_ARC_HEIGHT above the higher end, its condition at the top, its head at the dependency, dashed for service_started', async () => {
    expect(MAP3D_ARC_HEIGHT).toBe(ARC_HEIGHT);
    const net = await recorded('wwis-net');
    const scene = mapScene3d(net.input, net.layout, net.nowMs);
    // One arrow for each of the layout's links, in its order.
    expect(scene.arrows.map(({ from, to }) => [from, to])).toEqual(net.layout.links.map(({ from, to }) => [from, to]));

    // Each arc runs from the service's end to the dependency's, where its head is, over its top, where its condition is.
    const arcs = {
      // On wwis-net_app (0), from the top of api's block to the top of cache's.
      'api → cache': [arc(point(240, BLOCK_HEIGHT, 80), point(80, BLOCK_HEIGHT, 80)), 'service_healthy', false],
      // On wwis-net_data (160), from api's pad there to the top of db's block, which stands on it.
      'api → db': [arc(point(240, 160, 80), point(240, 160 + BLOCK_HEIGHT, 240)), 'service_healthy', false],
      // On wwis-net_app, dashed: proxy waits only for api to start.
      'proxy → api': [arc(point(80, BLOCK_HEIGHT, 240), point(240, BLOCK_HEIGHT, 80)), 'service_started', true],
    } as const;
    for (const [name, [points, condition, dashed]] of Object.entries(arcs)) {
      const [from, to] = name.split(' → ');
      expect(arrowOf(scene, from, to), name).toEqual({
        from,
        to,
        points,
        label: condition,
        labelAt: points[1],
        dashed,
        noSharedNetwork: false,
      });
    }
    // api → db: its top is ARC_HEIGHT above db's end, the higher one, midway between the two.
    expect(arrowOf(scene, 'api', 'db').labelAt).toEqual(point(240, 160 + BLOCK_HEIGHT + ARC_HEIGHT, 160));

    // wwis-demo, on one floor: the ends are at the top of each block, standing or flat.
    const demo = await recorded('wwis-demo');
    const flat = mapScene3d(demo.input, demo.layout, demo.nowMs);
    expect(flat.arrows.map(({ from, to, points, label, dashed }) => ({ from, to, points, label, dashed }))).toEqual([
      // api (created, flat) waits for db (unhealthy, standing).
      { from: 'api', to: 'db', points: arc(point(80, DOWN_HEIGHT, 240), point(400, BLOCK_HEIGHT, 80)), label: 'service_healthy', dashed: false },
      // web (created, flat) waits for admin (healthy) and cache (healthy).
      { from: 'web', to: 'admin', points: arc(point(240, DOWN_HEIGHT, 400), point(80, BLOCK_HEIGHT, 80)), label: 'service_healthy', dashed: false },
      { from: 'web', to: 'cache', points: arc(point(240, DOWN_HEIGHT, 400), point(240, BLOCK_HEIGHT, 80)), label: 'service_started', dashed: true },
    ]);
  });

  it('[FR-M9] shop → api: a straight line from block top to block top, marked as sharing no network, labelled "service_started · no shared network"', async () => {
    const net = await recorded('wwis-net');
    const scene = mapScene3d(net.input, net.layout, net.nowMs);
    // shop lies flat on wwis-net_edge (320); api stands on wwis-net_app (0). The label is at the line's middle.
    const from = point(400, 320 + DOWN_HEIGHT, 240);
    const to = point(240, BLOCK_HEIGHT, 80);
    expect(arrowOf(scene, 'shop', 'api')).toEqual({
      from: 'shop',
      to: 'api',
      points: [from, to],
      label: 'service_started · no shared network',
      labelAt: point(320, (320 + DOWN_HEIGHT + BLOCK_HEIGHT) / 2, 160),
      dashed: true,
      noSharedNetwork: true,
    });
  });

  it('[FR-M8] a plate per floor at its height, named by its network, and "no network" for the floor without one', async () => {
    const net = await recorded('wwis-net');
    // The plates of the layout (spec §7, "Plates"), each at its level × MAP3D_FLOOR_GAP.
    expect(mapScene3d(net.input, net.layout, net.nowMs).floors).toEqual([
      { level: 0, title: 'wwis-net_app', x: 0, y: 0, z: 0, width: 480, depth: 320 },
      { level: 1, title: 'wwis-net_data', x: 160, y: 160, z: 0, width: 320, depth: 320 },
      { level: 2, title: 'wwis-net_edge', x: 0, y: 320, z: 0, width: 480, depth: 320 },
    ]);

    // shop on no network: a last floor on top, without one.
    const { input, layout } = withNetworks(net, 'shop', []);
    const floors = mapScene3d(input, layout, net.nowMs).floors;
    expect(floors.map(({ title, y }) => [title, y])).toEqual([
      ['wwis-net_app', 0],
      ['wwis-net_data', 160],
      ['wwis-net_edge', 320],
      ['no network', 480],
    ]);
  });
});
