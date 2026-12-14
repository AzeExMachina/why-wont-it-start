import { describe, expect, it } from 'vitest';
import { demo, demoProject } from '../test/demoStack';
import { layoutProject } from './layout';
import { groupProjects } from './projects';
import type { ContainerInfo, Dependency, DependencyCondition, MapGroup, MapLayout, MapNode, Project } from './types';

// Spec §7, "Map layout": the geometry of the map, in CSS pixels.
const MARGIN = 16;
const HEADER_HEIGHT = 32;
const NODE_WIDTH = 200;
const NODE_HEIGHT = 88;
const COLUMN_GAP = 64;
const ROW_GAP = 24;

type Box = Pick<MapNode, 'x' | 'y' | 'width' | 'height'>;

/** The box of the node in column `column` and row `row`, both from 0. */
function cell(column: number, row: number): Box {
  return {
    x: MARGIN + column * (NODE_WIDTH + COLUMN_GAP),
    y: MARGIN + HEADER_HEIGHT + row * (NODE_HEIGHT + ROW_GAP),
    width: NODE_WIDTH,
    height: NODE_HEIGHT,
  };
}

/** The box of a group that starts at column `firstColumn`, with `columns` columns and `rows` services in its first. */
function groupBox(firstColumn: number, columns: number, rows: number): Box {
  return {
    x: MARGIN + firstColumn * (NODE_WIDTH + COLUMN_GAP),
    y: MARGIN,
    width: columns * NODE_WIDTH + (columns - 1) * COLUMN_GAP,
    height: HEADER_HEIGHT + rows * NODE_HEIGHT + (rows - 1) * ROW_GAP,
  };
}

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

function nodeOf(layout: MapLayout, service: string): MapNode {
  const found = layout.nodes.find((node) => node.service === service);
  if (found === undefined) throw new Error(`the layout has no node for ${service}`);
  return found;
}

/** The services of the layout's nodes, in their order. */
function servicesOf(layout: MapLayout): string[] {
  return layout.nodes.map(({ service }) => service);
}

type Placed = Pick<MapNode, 'service' | 'network' | 'x' | 'y'>;

/** Where a node is, with its service and group. */
function placed({ service, network, x, y }: MapNode): Placed {
  return { service, network, x, y };
}

/** A service of this group placed in column `column` and row `row`; `undefined` for the group without a network. */
function at(service: string, network: string | undefined, column: number, row: number): Placed {
  const { x, y } = cell(column, row);
  return { service, network, x, y };
}

function overlap(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function inside(inner: Box, outer: Box): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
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

// A project bigger than the demo: services svc-00 to svc-49 on three networks, some on two and some on none,
// each depending on one or two others, conditions mixed, a few dependencies pointing ahead and closing cycles.
const GENERATED_NETWORKS = ['net-a', 'net-b', 'net-c'];
const CONDITIONS: DependencyCondition[] = ['service_started', 'service_healthy', 'service_completed_successfully'];

function generatedProject(count: number): Project {
  const name = (index: number) => `svc-${String(index).padStart(2, '0')}`;
  const containers = Array.from({ length: count }, (_, index) => {
    const networks =
      index % 9 === 8 ? [] : [GENERATED_NETWORKS[index % 3], ...(index % 4 === 0 ? [GENERATED_NETWORKS[(index + 1) % 3]] : [])];
    const dependsOn = [
      ...(index > 0 ? [dependency(name(Math.floor(index / 2)), CONDITIONS[index % 3])] : []),
      ...(index % 5 === 0 ? [dependency(name((index + 13) % count), CONDITIONS[(index + 1) % 3])] : []),
    ];
    return container(name(index), networks, dependsOn);
  });
  return projectOf(...containers);
}

describe('layoutProject', () => {
  it('[FR-M1] groups services into one column per network, using the first network alphabetically', () => {
    const project = projectOf(
      container('api', ['backend']),
      container('db', ['data', 'backend']),
      container('metrics', ['monitoring']),
      container('proxy', ['frontend']),
      container('sidecar', []), // network_mode: service:api
      container('web', ['frontend', 'backend']),
    );

    const layout = layoutProject(project);

    // Groups are ordered by network name; the group of services without a network comes last.
    expect(layout.groups).toEqual<MapGroup[]>([
      { network: 'backend', ...groupBox(0, 1, 3) },
      { network: 'frontend', ...groupBox(1, 1, 1) },
      { network: 'monitoring', ...groupBox(2, 1, 1) },
      { ...groupBox(3, 1, 1) },
    ]);
    expect(layout.groups[3]).not.toHaveProperty('network');
    expect(layout.nodes.map(placed)).toEqual([
      at('api', 'backend', 0, 0),
      at('db', 'backend', 0, 1),
      at('web', 'backend', 0, 2),
      at('proxy', 'frontend', 1, 0),
      at('metrics', 'monitoring', 2, 0),
      at('sidecar', undefined, 3, 0),
    ]);
    expect(nodeOf(layout, 'sidecar')).not.toHaveProperty('network');
    expect(layout.nodes.every(({ width, height }) => width === NODE_WIDTH && height === NODE_HEIGHT)).toBe(true);
    // Four columns side by side, 2 × 16 + 4 × 200 + 3 × 64 wide; backend's column, 2 × 16 + 32 + 3 × 88 + 2 × 24 high, is the tallest.
    expect([layout.width, layout.height]).toEqual([1024, 376]);
  });

  it('[FR-M1] lists other networks as badges', () => {
    const project = projectOf(
      container('db', ['wwis-demo_default']),
      container('gateway', ['wwis-demo_default', 'public', 'admin_net']),
    );

    const layout = layoutProject(project);

    expect(nodeOf(layout, 'gateway')).toMatchObject({ network: 'admin_net', otherNetworks: ['public', 'wwis-demo_default'] });
    expect(nodeOf(layout, 'db')).toMatchObject({ network: 'wwis-demo_default', otherNetworks: [] });
    // Every demo service is on wwis-demo_default only.
    expect(layoutProject(demoProject).nodes.every(({ otherNetworks }) => otherNetworks.length === 0)).toBe(true);
  });

  it('[FR-M1] places dependencies before dependents (db before api, cache before web)', () => {
    const layout = layoutProject(demoProject);

    // Spec §7, "Map layout": admin, cache, db, api, docs fill column 0; hog, oneshot, web, worker column 1.
    expect(layout.nodes.map(placed)).toEqual([
      at('admin', 'wwis-demo_default', 0, 0),
      at('cache', 'wwis-demo_default', 0, 1),
      at('db', 'wwis-demo_default', 0, 2),
      at('api', 'wwis-demo_default', 0, 3),
      at('docs', 'wwis-demo_default', 0, 4),
      at('hog', 'wwis-demo_default', 1, 0),
      at('oneshot', 'wwis-demo_default', 1, 1),
      at('web', 'wwis-demo_default', 1, 2),
      at('worker', 'wwis-demo_default', 1, 3),
    ]);
    const [db, api, cache, admin, web] = ['db', 'api', 'cache', 'admin', 'web'].map((service) => nodeOf(layout, service));
    // api waits for db: same column, db above.
    expect(db.x).toBe(api.x);
    expect(db.y).toBeLessThan(api.y);
    // web waits for admin and cache: both in the column to its left.
    expect(cache.x).toBeLessThan(web.x);
    expect(admin.x).toBeLessThan(web.x);
  });

  it('[FR-M1] a chain of dependencies is placed in dependency order; dependencies in other groups do not count', () => {
    const project = projectOf(
      container('a', ['one'], [dependency('b')]),
      container('aa', ['one'], [dependency('z')]),
      container('b', ['one'], [dependency('c')]),
      container('c', ['one']),
      container('z', ['two']),
    );

    const layout = layoutProject(project);

    // aa is ready from the start: z is in another group. a waits for b, which waits for c.
    expect(layout.nodes.map(placed)).toEqual([
      at('aa', 'one', 0, 0),
      at('c', 'one', 0, 1),
      at('b', 'one', 0, 2),
      at('a', 'one', 0, 3),
      at('z', 'two', 1, 0),
    ]);
  });

  it('[NFR-7] a dependency cycle does not stop the layout: the first service by name not yet placed comes next', () => {
    const project = projectOf(
      container('a', ['one'], [dependency('b')]),
      container('b', ['one'], [dependency('a')]),
      container('c', ['one'], [dependency('a')]),
      container('d', ['one']),
    );

    const layout = layoutProject(project);

    // d is the only one ready; then a and b wait for each other, so a comes next; then b and c are ready.
    expect(servicesOf(layout)).toEqual(['d', 'a', 'b', 'c']);
    expect(layout.edges.map(({ from, to }) => `${from} → ${to}`)).toEqual(['a → b', 'b → a', 'c → a']);
  });

  it('[FR-M1] a group with more than 5 services wraps into further columns', () => {
    const demoLayout = layoutProject(demoProject);

    // The demo's 9 services: 5 in column 0, 4 in column 1.
    expect(demoLayout.groups).toEqual<MapGroup[]>([{ network: 'wwis-demo_default', ...groupBox(0, 2, 5) }]);
    expect([demoLayout.width, demoLayout.height]).toEqual([496, 600]);

    // 11 services on net-a fill columns 0 to 2 (5, 5 and 1); net-b starts at column 3.
    const names = Array.from({ length: 11 }, (_, index) => `s${String(index + 1).padStart(2, '0')}`);
    const layout = layoutProject(projectOf(...names.map((name) => container(name, ['net-a'])), container('z', ['net-b'])));

    expect(layout.groups).toEqual<MapGroup[]>([
      { network: 'net-a', ...groupBox(0, 3, 5) },
      { network: 'net-b', ...groupBox(3, 1, 1) },
    ]);
    expect(layout.nodes.map(placed)).toEqual([
      ...names.map((name, index) => at(name, 'net-a', Math.floor(index / 5), index % 5)),
      at('z', 'net-b', 3, 0),
    ]);
    // 2 × 16 + 4 × 200 + 3 × 64 wide; 2 × 16 + 32 + 5 × 88 + 4 × 24 high.
    expect([layout.width, layout.height]).toEqual([1024, 600]);
  });

  it('[FR-M1] a service takes the networks and dependencies of its first container by number', () => {
    const first = container('worker', ['jobs'], [dependency('db', 'service_healthy')], 1);
    const second = container('worker', ['other', 'aaa'], [dependency('cache')], 2);
    const project: Project = {
      name: 'wwis-demo',
      services: [
        { name: 'cache', containers: [container('cache', ['jobs'])] },
        { name: 'db', containers: [container('db', ['jobs'])] },
        { name: 'lonely', containers: [] }, // not something groupProjects gives, but the type allows it (NFR-7)
        { name: 'worker', containers: [second, first] },
      ],
    };

    const layout = layoutProject(project);

    // One node per service, scaled or not.
    expect(servicesOf(layout)).toEqual(['cache', 'db', 'worker', 'lonely']);
    expect(nodeOf(layout, 'worker')).toMatchObject({ network: 'jobs', otherNetworks: [] });
    expect(layout.edges).toEqual([{ from: 'worker', to: 'db', condition: 'service_healthy', dashed: false }]);
    // A service without containers has no network and no dependencies.
    expect(nodeOf(layout, 'lonely')).not.toHaveProperty('network');
    expect(nodeOf(layout, 'lonely').otherNetworks).toEqual([]);
  });

  it('[FR-M1] the same project always gives the same positions', () => {
    const project = projectOf(
      container('api', ['backend'], [dependency('db', 'service_healthy')]),
      container('db', ['data', 'backend']),
      container('proxy', ['frontend'], [dependency('web'), dependency('api')]),
      container('web', ['frontend', 'backend'], [dependency('api'), dependency('db', 'service_completed_successfully')]),
      container('worker', ['backend', 'jobs'], [], 1),
      container('worker', ['backend', 'jobs'], [], 2),
    );
    const before = JSON.parse(JSON.stringify(project)) as Project;

    const layout = layoutProject(project);

    expect(layoutProject(project)).toEqual(layout);
    // The order the project lists its services, containers, networks and dependencies in doesn't matter.
    expect(layoutProject(reordered(project))).toEqual(layout);
    expect(layoutProject(reordered(demoProject))).toEqual(layoutProject(demoProject));
    expect(layoutProject(generatedProject(50))).toEqual(layoutProject(reordered(generatedProject(50))));
    // It doesn't change the project.
    expect(project).toEqual(before);
  });

  it('[FR-M1] no two nodes overlap (50 services from a generated project)', () => {
    const project = generatedProject(50);

    const layout = layoutProject(project);

    expect(layout.nodes).toHaveLength(50);
    expect(new Set(servicesOf(layout))).toEqual(new Set(project.services.map(({ name }) => name)));
    for (const [index, a] of layout.nodes.entries()) {
      for (const b of layout.nodes.slice(index + 1)) {
        expect(overlap(a, b), `${a.service} and ${b.service} overlap`).toBe(false);
      }
    }
    // Every node sits in its group, and every group in the layout, inside the margin.
    const content: Box = { x: MARGIN, y: MARGIN, width: layout.width - 2 * MARGIN, height: layout.height - 2 * MARGIN };
    for (const node of layout.nodes) {
      const group = layout.groups.find(({ network }) => network === node.network);
      expect(group, `${node.service} has a group`).toBeDefined();
      expect(inside(node, group as MapGroup), `${node.service} is inside its group`).toBe(true);
    }
    for (const group of layout.groups) {
      expect(inside(group, content), `${group.network ?? 'no network'} is inside the layout`).toBe(true);
    }
    for (const [index, a] of layout.groups.entries()) {
      for (const b of layout.groups.slice(index + 1)) {
        expect(overlap(a, b), `${a.network ?? 'no network'} and ${b.network ?? 'no network'} overlap`).toBe(false);
      }
    }
  });

  it('[FR-M2] returns one edge per dependency with its condition and dashed = true for service_started', () => {
    // Spec §13 A2: api waits for db to be healthy; web for admin to be healthy and for cache to start.
    expect(layoutProject(demoProject).edges).toEqual([
      { from: 'api', to: 'db', condition: 'service_healthy', dashed: false },
      { from: 'web', to: 'admin', condition: 'service_healthy', dashed: false },
      { from: 'web', to: 'cache', condition: 'service_started', dashed: true },
    ]);

    const project = projectOf(
      container('app', ['one'], [dependency('migrate', 'service_completed_successfully'), dependency('cache')]),
      container('cache', ['one']),
      container('migrate', ['one']),
    );
    // Edges in the order of their from node, then by the name of to.
    expect(layoutProject(project).edges).toEqual([
      { from: 'app', to: 'cache', condition: 'service_started', dashed: true },
      { from: 'app', to: 'migrate', condition: 'service_completed_successfully', dashed: false },
    ]);
  });

  it('[FR-M2] gives no edge to the service itself or to a service without containers', () => {
    const project = projectOf(
      container('app', ['one'], [dependency('app'), dependency('db', 'service_healthy'), dependency('ghost')]),
      container('db', ['one']),
    );

    expect(layoutProject(project).edges).toEqual([{ from: 'app', to: 'db', condition: 'service_healthy', dashed: false }]);
  });

  it('[FR-M1] a project without services gives an empty layout of 0 × 0', () => {
    expect(layoutProject({ name: 'wwis-demo', services: [] })).toEqual<MapLayout>({
      groups: [],
      nodes: [],
      edges: [],
      width: 0,
      height: 0,
    });
  });
});
