import type { ContainerInfo, Dependency, MapEdge, MapGroup, MapLayout, MapNode, Project, Service } from './types';

// Spec §7, "Map layout": the geometry of the map, in CSS pixels.
export const MAP_ROWS = 5;
export const MAP_MARGIN = 16;
export const MAP_HEADER_HEIGHT = 32;
export const MAP_NODE_WIDTH = 200;
export const MAP_NODE_HEIGHT = 88;
export const MAP_COLUMN_GAP = 64;
export const MAP_ROW_GAP = 24;

/** A service as the map reads it: its name, and the networks and dependencies of its first container, by name. */
export interface MapService {
  name: string;
  networks: string[];
  dependsOn: Dependency[];
}

export function byName(a: string, b: string): number {
  return a === b ? 0 : a < b ? -1 : 1;
}

/** The service's container with the lowest number, whatever order they are listed in. */
function firstContainer({ containers }: Service): ContainerInfo | undefined {
  return containers.reduce<ContainerInfo | undefined>(
    (first, candidate) => (first === undefined || candidate.number < first.number ? candidate : first),
    undefined,
  );
}

export function mapService(service: Service): MapService {
  const first = firstContainer(service);
  return {
    name: service.name,
    networks: [...(first?.networks ?? [])].sort(byName),
    dependsOn: [...(first?.dependsOn ?? [])].sort((a, b) => byName(a.service, b.service)),
  };
}

/** The services of each group, by network name, with the group of services without a network last. */
function groupsOf(services: MapService[]): [network: string | undefined, services: MapService[]][] {
  const groups = new Map<string | undefined, MapService[]>();
  for (const service of services) {
    const network = service.networks[0];
    const members = groups.get(network);
    if (members === undefined) groups.set(network, [service]);
    else members.push(service);
  }
  return [...groups].sort(([a], [b]) => (a === undefined ? 1 : b === undefined ? -1 : byName(a, b)));
}

/**
 * The group's services in the order they are placed: each time, the first by name whose dependencies in the group
 * are all placed, or the first by name when none is (a dependency cycle, NFR-7).
 */
export function placementOrder(services: MapService[]): MapService[] {
  const inGroup = new Set(services.map(({ name }) => name));
  const placed = new Set<string>();
  const remaining = [...services].sort((a, b) => byName(a.name, b.name));
  const order: MapService[] = [];
  while (remaining.length > 0) {
    const ready = remaining.findIndex(({ dependsOn }) =>
      dependsOn.every(({ service }) => !inGroup.has(service) || placed.has(service)),
    );
    const [next] = remaining.splice(Math.max(ready, 0), 1);
    placed.add(next.name);
    order.push(next);
  }
  return order;
}

function columnX(column: number): number {
  return MAP_MARGIN + column * (MAP_NODE_WIDTH + MAP_COLUMN_GAP);
}

function rowY(row: number): number {
  return MAP_MARGIN + MAP_HEADER_HEIGHT + row * (MAP_NODE_HEIGHT + MAP_ROW_GAP);
}

/** The width of `columns` columns side by side. */
function columnsWidth(columns: number): number {
  return columns * MAP_NODE_WIDTH + (columns - 1) * MAP_COLUMN_GAP;
}

/** The height of a column of `rows` services under its header. */
function columnHeight(rows: number): number {
  return MAP_HEADER_HEIGHT + rows * MAP_NODE_HEIGHT + (rows - 1) * MAP_ROW_GAP;
}

/** One edge per dependency of each service, in the order of the nodes, to services that have a node (FR-M2). */
export function edgesOf(services: MapService[]): MapEdge[] {
  const names = new Set(services.map(({ name }) => name));
  return services.flatMap(({ name, dependsOn }) =>
    dependsOn
      .filter(({ service }) => service !== name && names.has(service))
      .map(({ service, condition }) => ({ from: name, to: service, condition, dashed: condition === 'service_started' })),
  );
}

/**
 * Where the map draws each network group and service of `project`, and its arrows (FR-M1, FR-M2): groups by network
 * name, each filling columns of `MAP_ROWS` services with dependencies first (spec §7, "Map layout").
 */
export function layoutProject(project: Project): MapLayout {
  const groups: MapGroup[] = [];
  const nodes: MapNode[] = [];
  const inNodeOrder: MapService[] = [];
  let column = 0;
  for (const [network, members] of groupsOf(project.services.map(mapService))) {
    const order = placementOrder(members);
    const columns = Math.ceil(order.length / MAP_ROWS);
    const inNetwork = network === undefined ? {} : { network };
    groups.push({
      ...inNetwork,
      x: columnX(column),
      y: MAP_MARGIN,
      width: columnsWidth(columns),
      height: columnHeight(Math.min(order.length, MAP_ROWS)),
    });
    order.forEach((service, index) => {
      nodes.push({
        service: service.name,
        ...inNetwork,
        otherNetworks: service.networks.slice(1),
        x: columnX(column + Math.floor(index / MAP_ROWS)),
        y: rowY(index % MAP_ROWS),
        width: MAP_NODE_WIDTH,
        height: MAP_NODE_HEIGHT,
      });
    });
    inNodeOrder.push(...order);
    column += columns;
  }
  if (groups.length === 0) return { groups, nodes, edges: [], width: 0, height: 0 };
  return {
    groups,
    nodes,
    edges: edgesOf(inNodeOrder),
    width: 2 * MAP_MARGIN + columnsWidth(column),
    height: 2 * MAP_MARGIN + Math.max(...groups.map(({ height }) => height)),
  };
}
