import { beforeAll, describe, expect, it } from 'vitest';
import { demo, demoProject } from '../test/demoStack';
import { readRecordedProject } from '../test/recordedProject';
import { layoutProject } from './layout';
import { MAP3D_CELL, MAP3D_FLOOR_GAP, layoutProject3d } from './layout3d';
import { groupProjects } from './projects';
import type {
  ContainerInfo,
  Dependency,
  DependencyCondition,
  MapBlock,
  MapFloor,
  MapLayout3d,
  MapLink,
  Project,
} from './types';

// Spec §7, "3D map layout": the geometry of the 3D map, in map units.
const CELL = 160;
const FLOOR_GAP = 160;

function dependency(service: string, condition: DependencyCondition = 'service_started'): Dependency {
  return { service, condition, restart: false };
}

/** A hand-written container of `service`: a copy of cache's, on these networks, with these dependencies. */
function container(service: string, networks: string[], dependsOn: Dependency[] = [], number = 1): ContainerInfo {
  return {
    ...demo('cache'),
    id: `${service}-${number}`,
    name: `wwis-demo-${service}-${number}`,
    service,
    number,
    networks,
    dependsOn,
  };
}

/** The project of these containers, grouped the way the app groups them (FR-P1). */
function projectOf(...containers: ContainerInfo[]): Project {
  const projects = groupProjects(containers);
  if (projects.length !== 1) throw new Error('the containers should give one project');
  return projects[0];
}

/** The services of the layout's blocks, in their order. */
function servicesOf(layout: MapLayout3d): string[] {
  return layout.blocks.map(({ service }) => service);
}

/** Each floor's network and level, from the bottom. */
function floorsOf(layout: MapLayout3d): [network: string | undefined, level: number][] {
  return layout.floors.map(({ network, level }) => [network, level]);
}

/** Each service's floor and levels. */
function levelsOf(layout: MapLayout3d): Record<string, Pick<MapBlock, 'level' | 'levels'>> {
  return Object.fromEntries(layout.blocks.map(({ service, level, levels }) => [service, { level, levels }]));
}

/** The ground plan, the height. */
function sizeOf({ width, depth, height }: MapLayout3d): [width: number, depth: number, height: number] {
  return [width, depth, height];
}

type Placed = Pick<MapBlock, 'service' | 'x' | 'z'>;

/** Where a block stands on the ground plan. */
function placed({ service, x, z }: MapBlock): Placed {
  return { service, x, z };
}

/** A service in place `place` (from 0) of a grid of `columns` columns: at the centre of its cell. */
function at(service: string, place: number, columns: number): Placed {
  return { service, x: ((place % columns) + 0.5) * CELL, z: (Math.floor(place / columns) + 0.5) * CELL };
}

/** A rectangle on the ground plan: its left and front edges, its width and depth. */
interface Rect {
  x: number;
  z: number;
  width: number;
  depth: number;
}

function rectOf({ x, z, width, depth }: MapFloor): Rect {
  return { x, z, width, depth };
}

/** The cell a block stands in. */
function cellOf({ x, z }: MapBlock): Rect {
  return { x: x - CELL / 2, z: z - CELL / 2, width: CELL, depth: CELL };
}

/** The smallest rectangle around these. */
function boundingBox(rects: Rect[]): Rect {
  const left = Math.min(...rects.map(({ x }) => x));
  const front = Math.min(...rects.map(({ z }) => z));
  const right = Math.max(...rects.map(({ x, width }) => x + width));
  const back = Math.max(...rects.map(({ z, depth }) => z + depth));
  return { x: left, z: front, width: right - left, depth: back - front };
}

function inside(inner: Rect, outer: Rect): boolean {
  return (
    inner.x >= outer.x &&
    inner.z >= outer.z &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.z + inner.depth <= outer.z + outer.depth
  );
}

function floorName({ network }: MapFloor): string {
  return network ?? 'no network';
}

/**
 * The same project listed in another order: services, each service's containers, and each container's
 * networks and dependencies reversed.
 */
function reordered(project: Project): Project {
  return {
    ...project,
    services: [...project.services].reverse().map((service) => ({
      ...service,
      containers: [...service.containers].reverse().map((candidate) => ({
        ...candidate,
        networks: [...candidate.networks].reverse(),
        dependsOn: [...candidate.dependsOn].reverse(),
      })),
    })),
  };
}

// A project bigger than the demos: services svc-00 to svc-49 on four networks, some on two or three and some on
// none, each depending on one or two others, conditions mixed, a few dependencies pointing ahead and closing cycles.
const GENERATED_NETWORKS = ['net-a', 'net-b', 'net-c', 'net-d'];
const CONDITIONS: DependencyCondition[] = ['service_started', 'service_healthy', 'service_completed_successfully'];

function generatedProject(count: number): Project {
  const name = (index: number) => `svc-${String(index).padStart(2, '0')}`;
  const containers = Array.from({ length: count }, (_, index) => {
    const networks =
      index % 11 === 10
        ? []
        : [
            GENERATED_NETWORKS[index % 4],
            ...(index % 3 === 0 ? [GENERATED_NETWORKS[(index + 1) % 4]] : []),
            ...(index % 7 === 0 ? [GENERATED_NETWORKS[(index + 2) % 4]] : []),
          ];
    const dependsOn = [
      ...(index > 0 ? [dependency(name(Math.floor(index / 2)), CONDITIONS[index % 3])] : []),
      ...(index % 5 === 0 ? [dependency(name((index + 13) % count), CONDITIONS[(index + 1) % 3])] : []),
    ];
    return container(name(index), networks, dependsOn);
  });
  return projectOf(...containers);
}

describe('layoutProject3d', () => {
  // The networks demo (spec §10), read from its recorded fixtures the way the app reads them.
  let net: Project;

  beforeAll(async () => {
    ({ project: net } = await readRecordedProject('wwis-net'));
  });

  it('[FR-M8] one floor per network, by name from the bottom, at MAP3D_FLOOR_GAP apart, and a last floor without a network when a service has none', () => {
    expect(MAP3D_FLOOR_GAP).toBe(FLOOR_GAP);

    // The networks demo: three networks, and every service on at least one.
    const netLayout = layoutProject3d(net);
    expect(floorsOf(netLayout)).toEqual([
      ['wwis-net_app', 0],
      ['wwis-net_data', 1],
      ['wwis-net_edge', 2],
    ]);
    // From the lowest floor to the highest: 2 × 160.
    expect(netLayout.height).toBe(2 * FLOOR_GAP);

    // The demo: one network, so one floor and no height.
    const demoLayout = layoutProject3d(demoProject);
    expect(floorsOf(demoLayout)).toEqual([['wwis-demo_default', 0]]);
    expect(demoLayout.height).toBe(0);

    // By network name, whatever order a container lists them in; sidecar has none (network_mode: service:web).
    const layout = layoutProject3d(
      projectOf(container('web', ['zeta', 'alpha']), container('db', ['mid']), container('sidecar', [])),
    );
    expect(floorsOf(layout)).toEqual([
      ['alpha', 0],
      ['mid', 1],
      ['zeta', 2],
      [undefined, 3],
    ]);
    expect(layout.floors[3]).not.toHaveProperty('network');
    expect(layout.height).toBe(3 * FLOOR_GAP);
  });

  it("[FR-M8] a service stands on its first network's floor, and its levels are the floors of all its networks (metrics: 0, 1 and 2)", () => {
    // Floors: wwis-net_app 0, wwis-net_data 1, wwis-net_edge 2.
    expect(levelsOf(layoutProject3d(net))).toEqual({
      cache: { level: 0, levels: [0] },
      api: { level: 0, levels: [0, 1] },
      metrics: { level: 0, levels: [0, 1, 2] },
      proxy: { level: 0, levels: [0, 2] },
      db: { level: 1, levels: [1] },
      shop: { level: 2, levels: [2] },
    });

    // A scaled service has the networks of its first container by number, listed second here: the networks of its
    // other containers get no floor. A service without a network stands on the last floor, the one without one.
    const first = container('worker', ['mid'], [], 1);
    const second = container('worker', ['aaa', 'other'], [], 2);
    const project: Project = {
      name: 'wwis-demo',
      services: [
        { name: 'db', containers: [container('db', ['mid'])] },
        { name: 'sidecar', containers: [container('sidecar', [])] },
        { name: 'web', containers: [container('web', ['zeta', 'alpha'])] },
        { name: 'worker', containers: [second, first] },
      ],
    };

    const layout = layoutProject3d(project);

    expect(floorsOf(layout)).toEqual([
      ['alpha', 0],
      ['mid', 1],
      ['zeta', 2],
      [undefined, 3],
    ]);
    expect(levelsOf(layout)).toEqual({
      web: { level: 0, levels: [0, 2] },
      db: { level: 1, levels: [1] },
      worker: { level: 1, levels: [1] },
      sidecar: { level: 3, levels: [3] },
    });

    // The floor a block stands on is the network of its group in the 2D map (FR-M1).
    for (const candidate of [net, demoProject, generatedProject(50)]) {
      const { nodes } = layoutProject(candidate);
      const { floors, blocks } = layoutProject3d(candidate);
      for (const block of blocks) {
        const floor = floors.find(({ level }) => level === block.level);
        const node = nodes.find(({ service }) => service === block.service);
        expect(floor?.network, `${candidate.name}: ${block.service}`).toBe(node?.network);
      }
    }
  });

  it('[FR-M8] services with the same networks stay together, dependencies first: wwis-demo keeps the 2D order; wwis-net is cache, api, metrics, proxy, db, shop', () => {
    // Every demo service is on wwis-demo_default only, so the blocks come in the order of the 2D map (spec §7).
    const demoOrder = servicesOf(layoutProject3d(demoProject));
    expect(demoOrder).toEqual(['admin', 'cache', 'db', 'api', 'docs', 'hog', 'oneshot', 'web', 'worker']);
    expect(demoOrder).toEqual(layoutProject(demoProject).nodes.map(({ service }) => service));

    // By levels, one level at a time from the bottom, a list before the longer ones it starts:
    // cache [0], api [0, 1], metrics [0, 1, 2], proxy [0, 2], db [1], shop [2].
    expect(servicesOf(layoutProject3d(net))).toEqual(['cache', 'api', 'metrics', 'proxy', 'db', 'shop']);

    // On a (0) and b (1). q, x and y have the levels [0], so they come first, dependencies first: x waits for y.
    // q waits for p, and c for q, but on other levels, so those don't change the order.
    const project = projectOf(
      container('c', ['b'], [dependency('q')]),
      container('p', ['b', 'a']),
      container('q', ['a'], [dependency('p')]),
      container('x', ['a'], [dependency('y', 'service_healthy')]),
      container('y', ['a']),
    );
    expect(servicesOf(layoutProject3d(project))).toEqual(['q', 'y', 'x', 'p', 'c']);
  });

  it('[FR-M8] fills a grid of ⌈√n⌉ columns row by row from the front: wwis-demo is 3 × 3 (480 × 480 × 0), wwis-net 3 × 2 (480 × 320 × 320)', () => {
    expect(MAP3D_CELL).toBe(CELL);

    const demoLayout = layoutProject3d(demoProject);
    expect(demoLayout.blocks.map(placed)).toEqual(
      ['admin', 'cache', 'db', 'api', 'docs', 'hog', 'oneshot', 'web', 'worker'].map((service, place) =>
        at(service, place, 3),
      ),
    );
    expect(sizeOf(demoLayout)).toEqual([480, 480, 0]);

    const netLayout = layoutProject3d(net);
    expect(netLayout.blocks.map(placed)).toEqual([
      { service: 'cache', x: 80, z: 80 },
      { service: 'api', x: 240, z: 80 },
      { service: 'metrics', x: 400, z: 80 },
      { service: 'proxy', x: 80, z: 240 },
      { service: 'db', x: 240, z: 240 },
      { service: 'shop', x: 400, z: 240 },
    ]);
    expect(sizeOf(netLayout)).toEqual([480, 320, 320]);

    // ⌈√n⌉ columns, and as many rows as the services fill.
    for (const [count, columns, rows] of [
      [1, 1, 1],
      [2, 2, 1],
      [4, 2, 2],
      [5, 3, 2],
      [10, 4, 3],
      [50, 8, 7],
    ]) {
      const names = Array.from({ length: count }, (_, index) => `s${String(index).padStart(2, '0')}`);
      const layout = layoutProject3d(projectOf(...names.map((name) => container(name, ['net-a']))));
      expect(layout.blocks.map(placed), `${count} services`).toEqual(
        names.map((name, place) => at(name, place, columns)),
      );
      expect([layout.width, layout.depth], `${count} services`).toEqual([columns * CELL, rows * CELL]);
    }
  });

  it('[FR-M8] each plate holds the cells of the services on its network (wwis-net_data: x 160, z 0, 320 × 320)', () => {
    // wwis-net_app holds cache, api, metrics and proxy; wwis-net_data api, metrics and db, in columns 1 and 2;
    // wwis-net_edge metrics, proxy and shop.
    expect(layoutProject3d(net).floors).toEqual<MapFloor[]>([
      { network: 'wwis-net_app', level: 0, x: 0, z: 0, width: 480, depth: 320 },
      { network: 'wwis-net_data', level: 1, x: 160, z: 0, width: 320, depth: 320 },
      { network: 'wwis-net_edge', level: 2, x: 0, z: 0, width: 480, depth: 320 },
    ]);
    expect(layoutProject3d(demoProject).floors).toEqual<MapFloor[]>([
      { network: 'wwis-demo_default', level: 0, x: 0, z: 0, width: 480, depth: 480 },
    ]);

    // A 2 × 2 grid: a, b and c are on one; c and d, the back row, on two.
    const backRow = layoutProject3d(
      projectOf(
        container('a', ['one']),
        container('b', ['one']),
        container('c', ['one', 'two']),
        container('d', ['two']),
      ),
    );
    expect(servicesOf(backRow)).toEqual(['a', 'b', 'c', 'd']);
    expect(backRow.floors).toEqual<MapFloor[]>([
      { network: 'one', level: 0, x: 0, z: 0, width: 320, depth: 320 },
      { network: 'two', level: 1, x: 0, z: 160, width: 320, depth: 160 },
    ]);

    // A 2 × 2 grid with three services, one on each floor: each plate is one cell, the floor without a network's too.
    const oneEach = layoutProject3d(projectOf(container('a', ['one']), container('b', ['two']), container('c', [])));
    expect(oneEach.floors).toEqual<MapFloor[]>([
      { network: 'one', level: 0, x: 0, z: 0, width: 160, depth: 160 },
      { network: 'two', level: 1, x: 160, z: 0, width: 160, depth: 160 },
      { level: 2, x: 0, z: 160, width: 160, depth: 160 },
    ]);
    expect(oneEach.floors[2]).not.toHaveProperty('network');

    // 50 services: each plate is the smallest rectangle around the cells of the blocks whose levels include its floor.
    const layout = layoutProject3d(generatedProject(50));
    for (const floor of layout.floors) {
      const cells = layout.blocks.filter(({ levels }) => levels.includes(floor.level)).map(cellOf);
      expect(rectOf(floor), floorName(floor)).toEqual(boundingBox(cells));
    }
  });

  it('[FR-M9] a link runs on the lowest floor both services are on; shop → api has no level', () => {
    // api is on app and data: it reaches cache on app (0) and db on data (1); proxy, on edge and app, reaches api on
    // app. shop is on edge only, and api isn't: they share no floor.
    const netLinks = layoutProject3d(net).links;
    expect(netLinks).toEqual<MapLink[]>([
      { from: 'api', to: 'cache', condition: 'service_healthy', dashed: false, level: 0 },
      { from: 'api', to: 'db', condition: 'service_healthy', dashed: false, level: 1 },
      { from: 'proxy', to: 'api', condition: 'service_started', dashed: true, level: 0 },
      { from: 'shop', to: 'api', condition: 'service_started', dashed: true },
    ]);
    expect(netLinks[3]).not.toHaveProperty('level');

    // Spec §13 A2: api waits for db to be healthy; web for admin to be healthy and for cache to start. One floor.
    expect(layoutProject3d(demoProject).links).toEqual<MapLink[]>([
      { from: 'api', to: 'db', condition: 'service_healthy', dashed: false, level: 0 },
      { from: 'web', to: 'admin', condition: 'service_healthy', dashed: false, level: 0 },
      { from: 'web', to: 'cache', condition: 'service_started', dashed: true, level: 0 },
    ]);

    // Floors one (0), three (1) and two (2). app and cache share three and two: the lower, three. web and cache share
    // only two, a floor neither stands on. Links in the order of their from block (jobs, app, web, cache), then by
    // the name of to.
    const project = projectOf(
      container('app', ['one', 'three', 'two'], [dependency('jobs', 'service_completed_successfully'), dependency('cache')]),
      container('cache', ['two', 'three']),
      container('jobs', ['one']),
      container('web', ['two', 'one'], [dependency('cache', 'service_healthy')]),
    );
    expect(layoutProject3d(project).links).toEqual<MapLink[]>([
      { from: 'app', to: 'cache', condition: 'service_started', dashed: true, level: 1 },
      { from: 'app', to: 'jobs', condition: 'service_completed_successfully', dashed: false, level: 0 },
      { from: 'web', to: 'cache', condition: 'service_healthy', dashed: false, level: 2 },
    ]);
  });

  it('[FR-M9] two services without a network share the floor without one, and their link runs on it', () => {
    // sidecar and probe have no network (network_mode: service:api); api is on backend.
    const project = projectOf(
      container('api', ['backend']),
      container('probe', [], [dependency('sidecar'), dependency('api', 'service_healthy')]),
      container('sidecar', [], [dependency('api')]),
    );

    const layout = layoutProject3d(project);

    // backend (0), then the floor without a network (1), where probe waits for sidecar. api shares no floor with
    // either of them.
    expect(servicesOf(layout)).toEqual(['api', 'sidecar', 'probe']);
    expect(layout.links).toEqual<MapLink[]>([
      { from: 'sidecar', to: 'api', condition: 'service_started', dashed: true },
      { from: 'probe', to: 'api', condition: 'service_healthy', dashed: false },
      { from: 'probe', to: 'sidecar', condition: 'service_started', dashed: true, level: 1 },
    ]);
    expect(layout.links[0]).not.toHaveProperty('level');
    expect(layout.links[1]).not.toHaveProperty('level');
  });

  it('[FR-M8] the same project gives the same layout, whatever order its services, containers and networks are listed in', () => {
    const project = projectOf(
      container('api', ['backend'], [dependency('db', 'service_healthy')]),
      container('db', ['data', 'backend']),
      container('proxy', ['frontend'], [dependency('web'), dependency('api')]),
      container('sidecar', [], [dependency('api')]),
      container('web', ['frontend', 'backend'], [dependency('api'), dependency('db', 'service_completed_successfully')]),
      container('worker', ['backend', 'jobs'], [], 1),
      container('worker', ['backend', 'jobs'], [], 2),
    );
    const before = structuredClone(project);

    const layout = layoutProject3d(project);

    expect(layoutProject3d(project)).toEqual(layout);
    expect(layoutProject3d(reordered(project))).toEqual(layout);
    expect(layoutProject3d(reordered(net))).toEqual(layoutProject3d(net));
    expect(layoutProject3d(reordered(demoProject))).toEqual(layoutProject3d(demoProject));
    expect(layoutProject3d(reordered(generatedProject(50)))).toEqual(layoutProject3d(generatedProject(50)));
    // It doesn't change the project.
    expect(project).toEqual(before);
  });

  it("[FR-M8] no two blocks share a cell, and every block is on its floor's plate (50 services on 4 networks, generated)", () => {
    const project = generatedProject(50);

    const layout = layoutProject3d(project);

    // net-a to net-d, then the floor of the services without a network; an 8 × 7 grid.
    expect(floorsOf(layout)).toEqual([
      ['net-a', 0],
      ['net-b', 1],
      ['net-c', 2],
      ['net-d', 3],
      [undefined, 4],
    ]);
    expect(sizeOf(layout)).toEqual([8 * CELL, 7 * CELL, 4 * FLOOR_GAP]);
    expect(layout.blocks).toHaveLength(50);
    expect(new Set(servicesOf(layout))).toEqual(new Set(project.services.map(({ name }) => name)));

    const ground: Rect = { x: 0, z: 0, width: layout.width, depth: layout.depth };
    const cells = new Set<string>();
    for (const block of layout.blocks) {
      const cell = cellOf(block);
      cells.add(`${cell.x},${cell.z}`);
      expect([cell.x % CELL, cell.z % CELL], `${block.service} is in a cell of the grid`).toEqual([0, 0]);
      expect(inside(cell, ground), `${block.service} is on the ground plan`).toBe(true);
      expect(block.level, `${block.service} stands on its lowest level`).toBe(block.levels[0]);
      expect(block.levels, `${block.service}'s levels are from the bottom`).toEqual(
        [...new Set(block.levels)].sort((a, b) => a - b),
      );
      // Its own floor's plate, and those of its other networks, where its pillar has a pad.
      for (const level of block.levels) {
        const floor = layout.floors.find((candidate) => candidate.level === level);
        expect(floor, `${block.service} has a floor at level ${level}`).toBeDefined();
        expect(inside(cell, rectOf(floor as MapFloor)), `${block.service} is on the plate of level ${level}`).toBe(true);
      }
    }
    expect(cells.size, 'cells with a block').toBe(50);
    for (const floor of layout.floors) {
      expect(inside(rectOf(floor), ground), `${floorName(floor)} is on the ground plan`).toBe(true);
    }
  });

  it('[NFR-7] a dependency cycle, a dependency on a missing service, and a service without containers still give a layout', () => {
    const grouped = projectOf(
      container('a', ['one'], [dependency('b')]),
      container('b', ['one'], [dependency('a')]),
      container('c', ['one'], [dependency('a')]),
      container('d', ['one'], [dependency('ghost', 'service_healthy')]),
      container('e', ['one'], [dependency('e')]),
    );
    // A service without containers isn't something groupProjects gives, but the type allows it.
    const project: Project = { ...grouped, services: [...grouped.services, { name: 'lonely', containers: [] }] };

    const layout = layoutProject3d(project);

    // d is the only one ready (ghost isn't in the project); then a and b wait for each other, and e for itself, so a comes
    // next, the first by name; then b and c, which wait for a; then e. lonely has no container, so no network: it
    // stands on the floor without one.
    expect(floorsOf(layout)).toEqual([
      ['one', 0],
      [undefined, 1],
    ]);
    expect(layout.blocks).toEqual<MapBlock[]>([
      { service: 'd', level: 0, levels: [0], x: 80, z: 80 },
      { service: 'a', level: 0, levels: [0], x: 240, z: 80 },
      { service: 'b', level: 0, levels: [0], x: 400, z: 80 },
      { service: 'c', level: 0, levels: [0], x: 80, z: 240 },
      { service: 'e', level: 0, levels: [0], x: 240, z: 240 },
      { service: 'lonely', level: 1, levels: [1], x: 400, z: 240 },
    ]);
    // No link to ghost, which has no block, nor from e to itself.
    expect(layout.links).toEqual<MapLink[]>([
      { from: 'a', to: 'b', condition: 'service_started', dashed: true, level: 0 },
      { from: 'b', to: 'a', condition: 'service_started', dashed: true, level: 0 },
      { from: 'c', to: 'a', condition: 'service_started', dashed: true, level: 0 },
    ]);
    expect(sizeOf(layout)).toEqual([480, 320, 160]);
  });

  it('[FR-M8] a project without services gives an empty layout, 0 × 0 × 0', () => {
    expect(layoutProject3d({ name: 'wwis-demo', services: [] })).toEqual<MapLayout3d>({
      floors: [],
      blocks: [],
      links: [],
      width: 0,
      depth: 0,
      height: 0,
    });
  });
});
