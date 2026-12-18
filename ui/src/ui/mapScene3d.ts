// What the 3D map shows (FR-M8, FR-M9; ADR-0013): its floors, a block per service with its label, pillar, pads and
// pulse, and an arrow per dependency, in map units with y up, z from the front to the back (spec §7, "Axes"). A pure
// function of what the 2D map is drawn from (mapScene.ts), the project's 3D layout (layoutProject3d) and the time, so
// both views say the same; a renderer turns it into objects (threeRenderer.ts; ADR-0013, ADR-0014).
import { MAP3D_FLOOR_GAP } from '../domain/layout3d';
import type { MapBlock, MapFloor, MapLayout3d, MapLink, Phase } from '../domain/types';
import { nodeContent, type MapInput } from './mapScene';

/** FR-M8: a block's side, its height while its first container runs, and while it doesn't. */
export const MAP3D_BLOCK = 112;
export const MAP3D_BLOCK_HEIGHT = 64;
export const MAP3D_DOWN_HEIGHT = 8;
/** FR-M9: how far an arc rises above the higher of its ends. */
export const MAP3D_ARC_HEIGHT = 48;

export interface Point3d {
  x: number;
  y: number;
  z: number;
}

/** A box standing on a floor: the centre of its base, and its size. */
export interface Box3d extends Point3d {
  width: number;
  depth: number;
  height: number;
}

/** A floor (FR-M8): its plate, at its height, and its network's name, written at the plate's front left corner. */
export interface SceneFloor {
  level: number;
  /** Its network's name; `no network` for the floor without one. */
  title: string;
  /** The plate's left and front edges and its height, and its width and depth. */
  x: number;
  y: number;
  z: number;
  width: number;
  depth: number;
}

/** A service's block (FR-M8). */
export interface SceneBlock {
  service: string;
  /** MAP3D_BLOCK square, centred on its cell, on its floor; standing while its first container runs, flat otherwise. */
  box: Box3d;
  /** Its label: its 2D node's lines (FR-M3). */
  lines: string[];
  /** The phase of its first container, which gives its colour; left out when its timeline has no spans. */
  phase?: Phase;
  /** The selected service (FR-M5): outlined in the primary colour. */
  selected: boolean;
  /** Under the pointer, or its list button has focus (FR-M11): outlined in the text colour. */
  highlighted: boolean;
  /** How far its pulse ring reaches beyond the block's edge, 0 for none (FR-M3). */
  pulseWidth: number;
  /** For a service on several networks: from the top of its block up to its highest floor. */
  pillar?: { bottom: Point3d; top: Point3d };
  /** The centre of its pad on each of its other floors, from the bottom. */
  pads: Point3d[];
}

/** A dependency's arrow (FR-M9). */
export interface SceneArrow {
  /** The service that depends. */
  from: string;
  /** The service it depends on: the arrow's head is there. */
  to: string;
  /**
   * The points its line passes through, from the service's end to the dependency's: the arc's ends and its top, or
   * the two ends of a straight line.
   */
  points: Point3d[];
  /** Its condition, and the fact that its services share no network when they don't. */
  label: string;
  /** Where its label is written: the top of the arc, or the middle of the line. */
  labelAt: Point3d;
  dashed: boolean;
  /** Its services share no floor: a straight line in the error colour. */
  noSharedNetwork: boolean;
}

/** What a frame of the 3D map draws. */
export interface MapScene3d {
  floors: SceneFloor[];
  blocks: SceneBlock[];
  arrows: SceneArrow[];
  /** The size of the layout's box, whose centre the first view looks at (spec §7, "3D camera"). */
  size: { width: number; depth: number; height: number };
  /** The user prefers reduced motion: the camera's moves and drags don't ease (FR-M10). */
  reducedMotion: boolean;
}

/** What the 3D map is drawn from: what the 2D map is, and the services the pointer and the focus are on (FR-M11). */
export interface MapInput3d extends MapInput {
  /** The service whose block, or list button, is under the pointer. */
  hoveredService?: string;
  /** The service whose list button has focus. */
  focusedService?: string;
}

/** The phases in which a container runs: its block stands (FR-M8). */
const RUNNING: ReadonlySet<Phase | undefined> = new Set<Phase>(['starting', 'running', 'healthy', 'unhealthy']);

/** The height of the floor at `level`. */
const heightOf = (level: number): number => level * MAP3D_FLOOR_GAP;

/** The centre of the top of a block. */
const topOf = ({ x, y, z, height }: Box3d): Point3d => ({ x, y: y + height, z });

const middleOf = (a: Point3d, b: Point3d): Point3d => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 });

/** A service's block on its floor, with its label, pulse, marks, and its pillar and pads when it has other floors. */
function sceneBlock(input: MapInput3d, block: MapBlock, floors: readonly MapFloor[], nowMs: number): SceneBlock {
  const { service, level, levels, x, z } = block;
  const others = levels.slice(1);
  const otherNetworks = others.flatMap((other) => {
    const network = floors.find((floor) => floor.level === other)?.network;
    return network === undefined ? [] : [network];
  });
  const { lines, phase, pulseWidth } = nodeContent(input, service, otherNetworks, nowMs);
  const box: Box3d = {
    x,
    y: heightOf(level),
    z,
    width: MAP3D_BLOCK,
    depth: MAP3D_BLOCK,
    height: RUNNING.has(phase) ? MAP3D_BLOCK_HEIGHT : MAP3D_DOWN_HEIGHT,
  };
  const highest = others.at(-1);
  return {
    service,
    box,
    lines,
    ...(phase === undefined ? {} : { phase }),
    selected: service === input.selectedService,
    highlighted: service === input.hoveredService || service === input.focusedService,
    pulseWidth,
    ...(highest === undefined ? {} : { pillar: { bottom: topOf(box), top: { x, y: heightOf(highest), z } } }),
    pads: others.map((other) => ({ x, y: heightOf(other), z })),
  };
}

/**
 * Where a service is on the floor at `level`, one of its floors (FR-M9): the centre of the top of its block on the
 * floor it stands on, the centre of its pad on another.
 */
function endOn({ box }: SceneBlock, level: number): Point3d {
  const y = heightOf(level);
  return y === box.y ? topOf(box) : { x: box.x, y, z: box.z };
}

/** A dependency's arrow between the blocks of its two services (FR-M9). */
function sceneArrow({ from, to, condition, dashed, level }: MapLink, fromBlock: SceneBlock, toBlock: SceneBlock): SceneArrow {
  if (level === undefined) {
    // They share no floor: a straight line between the tops of their blocks, labelled at its middle.
    const start = topOf(fromBlock.box);
    const end = topOf(toBlock.box);
    return {
      from,
      to,
      points: [start, end],
      label: `${condition} · no shared network`,
      labelAt: middleOf(start, end),
      dashed,
      noSharedNetwork: true,
    };
  }
  // An arc on the lowest floor they share, its top midway between its ends and above the higher one.
  const start = endOn(fromBlock, level);
  const end = endOn(toBlock, level);
  const top = { ...middleOf(start, end), y: Math.max(start.y, end.y) + MAP3D_ARC_HEIGHT };
  return { from, to, points: [start, top, end], label: condition, labelAt: top, dashed, noSharedNetwork: false };
}

/** What the 3D map draws at `nowMs`. */
export function mapScene3d(input: MapInput3d, layout: MapLayout3d, nowMs: number): MapScene3d {
  const blocks = layout.blocks.map((block) => sceneBlock(input, block, layout.floors, nowMs));
  const blockOf = new Map(blocks.map((block) => [block.service, block]));
  return {
    floors: layout.floors.map(({ network, level, x, z, width, depth }) => ({
      level,
      title: network ?? 'no network',
      x,
      y: heightOf(level),
      z,
      width,
      depth,
    })),
    blocks,
    arrows: layout.links.flatMap((link) => {
      const fromBlock = blockOf.get(link.from);
      const toBlock = blockOf.get(link.to);
      return fromBlock === undefined || toBlock === undefined ? [] : [sceneArrow(link, fromBlock, toBlock)];
    }),
    size: { width: layout.width, depth: layout.depth, height: layout.height },
    reducedMotion: input.reducedMotion,
  };
}
