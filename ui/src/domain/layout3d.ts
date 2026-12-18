import { byName, edgesOf, mapService, placementOrder, type MapService } from './layout';
import type { MapBlock, MapFloor, MapLayout3d, MapLink, Project } from './types';

// Spec §7, "3D map layout": the geometry of the 3D map, in map units.
export const MAP3D_CELL = 160;
export const MAP3D_FLOOR_GAP = 160;

/** A service with the levels of its floors, from the bottom. */
interface LevelledService {
  service: MapService;
  levels: number[];
}

/** Levels compared one at a time from the bottom; a list comes before the longer ones it starts. */
function byLevels(a: number[], b: number[]): number {
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return a.length - b.length;
}

/**
 * The services in the order of their places: by levels, so services on the same networks stay together, and those
 * with the same levels as a 2D group places them, dependencies first.
 */
function orderByLevels(services: MapService[], levelsOf: (service: MapService) => number[]): LevelledService[] {
  const sameLevels = new Map<string, LevelledService[]>();
  for (const service of services) {
    const levels = levelsOf(service);
    const key = levels.join(',');
    const members = sameLevels.get(key);
    if (members === undefined) sameLevels.set(key, [{ service, levels }]);
    else members.push({ service, levels });
  }
  return [...sameLevels.values()]
    .sort(([a], [b]) => byLevels(a.levels, b.levels))
    .flatMap((members) => {
      const { levels } = members[0];
      return placementOrder(members.map(({ service }) => service)).map((service) => ({ service, levels }));
    });
}

/** The smallest plate that holds the cells of these blocks. */
function plateAround(blocks: MapBlock[]): Pick<MapFloor, 'x' | 'z' | 'width' | 'depth'> {
  const half = MAP3D_CELL / 2;
  const left = Math.min(...blocks.map(({ x }) => x)) - half;
  const front = Math.min(...blocks.map(({ z }) => z)) - half;
  const right = Math.max(...blocks.map(({ x }) => x)) + half;
  const back = Math.max(...blocks.map(({ z }) => z)) + half;
  return { x: left, z: front, width: right - left, depth: back - front };
}

/**
 * The 3D map of `project` (FR-M8, FR-M9): a floor for each network, by name from the bottom, and one on top for the
 * services without a network; each service's block on one grid shared by every floor; and the floor each arrow runs
 * on (spec §7, "3D map layout").
 */
export function layoutProject3d(project: Project): MapLayout3d {
  const services = project.services.map(mapService);
  if (services.length === 0) return { floors: [], blocks: [], links: [], width: 0, depth: 0, height: 0 };

  const networks = [...new Set(services.flatMap(({ networks: own }) => own))].sort(byName);
  const withoutNetwork = services.some(({ networks: own }) => own.length === 0);
  // A service's networks are sorted by name, as the floors are, so its levels come from the bottom.
  const levelsOf = ({ networks: own }: MapService): number[] =>
    own.length === 0 ? [networks.length] : own.map((network) => networks.indexOf(network));

  const order = orderByLevels(services, levelsOf);
  const columns = Math.ceil(Math.sqrt(order.length));
  const rows = Math.ceil(order.length / columns);
  const blocks: MapBlock[] = order.map(({ service, levels }, place) => ({
    service: service.name,
    level: levels[0],
    levels,
    x: ((place % columns) + 0.5) * MAP3D_CELL,
    z: (Math.floor(place / columns) + 0.5) * MAP3D_CELL,
  }));

  const floorNetworks: (string | undefined)[] = withoutNetwork ? [...networks, undefined] : networks;
  const floors: MapFloor[] = floorNetworks.map((network, level) => ({
    ...(network === undefined ? {} : { network }),
    level,
    ...plateAround(blocks.filter(({ levels }) => levels.includes(level))),
  }));

  const levelsByService = new Map(blocks.map(({ service, levels }) => [service, levels]));
  const links: MapLink[] = edgesOf(order.map(({ service }) => service)).map((edge) => {
    const theirs = levelsByService.get(edge.to) ?? [];
    const level = levelsByService.get(edge.from)?.find((candidate) => theirs.includes(candidate));
    return level === undefined ? edge : { ...edge, level };
  });

  return {
    floors,
    blocks,
    links,
    width: columns * MAP3D_CELL,
    depth: rows * MAP3D_CELL,
    height: (floors.length - 1) * MAP3D_FLOOR_GAP,
  };
}
