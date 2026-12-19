// What the service map shows (FR-M1–FR-M5): its groups, arrows and nodes in the layout's CSS pixels, each node's lines
// of text and the width of its pulse at a given time, and each node's description in words, which names its button.
// Pure functions of the project, its layout (layoutProject), its timelines and stats samples, and the time: a renderer
// (mapRenderer.ts) draws the scene (ADR-0007). The 3D scene (mapScene3d.ts) takes each node's content from here, so
// its blocks say what the nodes say (ADR-0013).
import { formatBytes } from '../domain/bytes';
import { currentPhase } from '../domain/findings/rules/common';
import type { ContainerTimeline, MapLayout, MapNode, Phase, Project, Service, StatsSample } from '../domain/types';
import type { StatsPair } from '../state/projectStore';

/** How long a pulse takes to grow and shrink, and how wide its halo grows at 100 % CPU (FR-M3). */
export const MAP_PULSE_MS = 2000;
export const MAP_PULSE_MAX_PX = 8;

export interface Point {
  x: number;
  y: number;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A network's group: its box from the layout, and the name written at its top (FR-M1). */
export interface SceneGroup {
  box: Box;
  title: string;
}

/** A dependency's arrow (FR-M2): from the border of the service's node to the border of its dependency's. */
export interface SceneEdge {
  from: Point;
  to: Point;
  /** Its condition, written at its middle. */
  label: string;
  dashed: boolean;
}

/** A service's node (FR-M3, FR-M5). */
export interface SceneNode {
  service: string;
  box: Box;
  /** Its lines of text, in order: name, phase, then ports, CPU and memory, other networks when they apply. */
  lines: string[];
  /** The phase of its first container, which gives its colour; left out when its timeline has no spans. */
  phase?: Phase;
  selected: boolean;
  /** The width of its pulse's halo on each side, 0 for none. */
  pulsePx: number;
}

/** What a frame draws, in the layout's CSS pixels: groups, then arrows, then nodes. */
export interface MapScene {
  width: number;
  height: number;
  groups: SceneGroup[];
  edges: SceneEdge[];
  nodes: SceneNode[];
}

/** What the map is drawn from. */
export interface MapInput {
  project: Project;
  layout: MapLayout;
  timelines: readonly ContainerTimeline[];
  /** The two latest samples of each running container, by id (§8, "Stats"). */
  stats?: Readonly<Record<string, StatsPair>>;
  selectedService?: string;
  /** The user prefers reduced motion: nothing pulses. */
  reducedMotion: boolean;
}

/** What a service's containers use together. */
interface Usage {
  cpuPercent: number;
  memBytes: number;
}

// ---- In words ------------------------------------------------------------------------------------------------------

/** "a", "a and b", "a, b and c". */
function listText(items: readonly string[]): string {
  return items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** A CPU use in percent, with one decimal rounded down: "4.5 %". */
function cpuText(cpuPercent: number): string {
  // Rounded to a millionth first, so that a sum such as 0.1 + 0.2 isn't read as just under a tenth.
  const tenths = Math.floor(Math.round(Math.max(cpuPercent, 0) * 1e6) / 1e5);
  return `${Math.floor(tenths / 10)}.${tenths % 10} %`;
}

/** The current phase of each of the service's containers, by number, each phase once (FR-M3). */
function phasesOf(service: Service, timelines: readonly ContainerTimeline[]): (Phase | undefined)[] {
  const phases = service.containers.map((container) => {
    const timeline = timelines.find(({ containerId }) => containerId === container.id);
    return timeline === undefined ? undefined : currentPhase(timeline);
  });
  return [...new Set(phases)];
}

const phaseText = (phases: readonly (Phase | undefined)[]): string =>
  phases.map((phase) => phase ?? 'unknown').join(' / ');

/** The service's published ports, each once, by host port: "18080:80", "10053:53/udp" (FR-M3). */
function portsOf(service: Service): string[] {
  const ports = service.containers
    .flatMap(({ ports: published }) => published)
    .sort((a, b) => a.host - b.host || a.container - b.container || a.protocol.localeCompare(b.protocol))
    .map(({ host, container, protocol }) => `${host}:${container}${protocol === 'tcp' ? '' : `/${protocol}`}`);
  return [...new Set(ports)];
}

// ---- Stats ---------------------------------------------------------------------------------------------------------

const usageOf = ({ cpuPercent, memBytes }: StatsSample): Usage => ({ cpuPercent, memBytes });

/**
 * A container's use at `nowMs` (FR-M4): from its previous sample to its latest over the time between them, starting
 * when the latest arrives; the latest without a previous one, or when the latest isn't later.
 */
function usageAt({ previous, latest }: StatsPair, nowMs: number): Usage {
  if (previous === undefined || latest.atMs <= previous.atMs) return usageOf(latest);
  const f = Math.min(Math.max((nowMs - latest.atMs) / (latest.atMs - previous.atMs), 0), 1);
  return {
    cpuPercent: previous.cpuPercent + (latest.cpuPercent - previous.cpuPercent) * f,
    memBytes: previous.memBytes + (latest.memBytes - previous.memBytes) * f,
  };
}

/** What the service's containers that have stats use together, as `use` reads each; none when none has stats. */
function serviceUsage(
  service: Service,
  stats: MapInput['stats'],
  use: (pair: StatsPair) => Usage,
): Usage | undefined {
  const pairs = service.containers.flatMap(({ id }) => {
    const pair = stats?.[id];
    return pair === undefined ? [] : [pair];
  });
  if (pairs.length === 0) return undefined;
  return pairs.map(use).reduce((sum, usage) => ({
    cpuPercent: sum.cpuPercent + usage.cpuPercent,
    memBytes: sum.memBytes + usage.memBytes,
  }));
}

/** The width of the pulse's halo at `nowMs` (FR-M3): it grows to its largest and back every MAP_PULSE_MS. */
function pulseWidth(cpuPercent: number, nowMs: number): number {
  const share = Math.min(Math.max(cpuPercent, 0), 100) / 100;
  // Within the period first: an epoch time in milliseconds would lose precision as an angle.
  const angle = (2 * Math.PI * (nowMs % MAP_PULSE_MS)) / MAP_PULSE_MS;
  return (MAP_PULSE_MAX_PX * share * (1 - Math.cos(angle))) / 2;
}

// ---- The scene -----------------------------------------------------------------------------------------------------

function serviceOf(project: Project, name: string): Service {
  return project.services.find((service) => service.name === name) ?? { name, containers: [] };
}

const centreOf = ({ x, y, width, height }: Box): Point => ({ x: x + width / 2, y: y + height / 2 });

/** Where the line between the centres of two boxes crosses the border of each (FR-M2). */
function arrowEnds(from: Box, to: Box): [Point, Point] {
  const a = centreOf(from);
  const b = centreOf(to);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const cut = (box: Box): number =>
    Math.min(dx === 0 ? Infinity : box.width / 2 / Math.abs(dx), dy === 0 ? Infinity : box.height / 2 / Math.abs(dy));
  return [
    { x: a.x + dx * cut(from), y: a.y + dy * cut(from) },
    { x: b.x - dx * cut(to), y: b.y - dy * cut(to) },
  ];
}

const boxOf = ({ x, y, width, height }: Box): Box => ({ x, y, width, height });

/** What a service's node shows at `nowMs`, on the 2D map and on its block in 3D (FR-M3, FR-M8). */
export interface NodeContent {
  /** Its lines of text, in order: name, phase, then ports, CPU and memory, other networks when they apply. */
  lines: string[];
  /** The phase of its first container, which gives its colour; left out when its timeline has no spans. */
  phase?: Phase;
  /** The width of its pulse beyond the node's edge, 0 for none. */
  pulseWidth: number;
}

/** What the node of `serviceName`, whose other networks are `otherNetworks`, shows at `nowMs` (FR-M3, FR-M4). */
export function nodeContent(
  input: MapInput,
  serviceName: string,
  otherNetworks: readonly string[],
  nowMs: number,
): NodeContent {
  const service = serviceOf(input.project, serviceName);
  const phases = phasesOf(service, input.timelines);
  const ports = portsOf(service);
  const usage = serviceUsage(service, input.stats, (pair) => usageAt(pair, nowMs));
  const lines = [
    serviceName,
    phaseText(phases),
    ports.join(', '),
    usage === undefined ? '' : `CPU ${cpuText(usage.cpuPercent)} · ${formatBytes(usage.memBytes)}`,
    otherNetworks.length === 0 ? '' : `also on ${otherNetworks.join(', ')}`,
  ].filter((line) => line !== '');
  // The first container's: the first of the phases, which keep the containers' order.
  const phase = phases[0];
  return {
    lines,
    ...(phase === undefined ? {} : { phase }),
    pulseWidth: usage === undefined || input.reducedMotion ? 0 : pulseWidth(usage.cpuPercent, nowMs),
  };
}

function sceneNode(input: MapInput, node: MapNode, nowMs: number): SceneNode {
  const { lines, phase, pulseWidth: pulsePx } = nodeContent(input, node.service, node.otherNetworks, nowMs);
  return {
    service: node.service,
    box: boxOf(node),
    lines,
    ...(phase === undefined ? {} : { phase }),
    selected: node.service === input.selectedService,
    pulsePx,
  };
}

/** What the map draws at `nowMs`. */
export function mapScene(input: MapInput, nowMs: number): MapScene {
  const { layout } = input;
  const nodeBox = new Map(layout.nodes.map((node) => [node.service, boxOf(node)]));
  return {
    width: layout.width,
    height: layout.height,
    groups: layout.groups.map((group) => ({ box: boxOf(group), title: group.network ?? 'no network' })),
    edges: layout.edges.flatMap(({ from, to, condition, dashed }) => {
      const fromBox = nodeBox.get(from);
      const toBox = nodeBox.get(to);
      if (fromBox === undefined || toBox === undefined) return [];
      const [start, end] = arrowEnds(fromBox, toBox);
      return [{ from: start, to: end, label: condition, dashed }];
    }),
    nodes: layout.nodes.map((node) => sceneNode(input, node, nowMs)),
  };
}

/** A service's phase in words, as its node says it, and its first container's phase, which gives its colour (FR-M11). */
export function servicePhase(input: MapInput, serviceName: string): { text: string; phase?: Phase } {
  const phases = phasesOf(serviceOf(input.project, serviceName), input.timelines);
  const phase = phases[0];
  return { text: phaseText(phases), ...(phase === undefined ? {} : { phase }) };
}

/**
 * A node in words, which names its button (FR-M3): `web, created, port 18080:80, no stats, depends on admin
 * (service_healthy) and cache (service_started)`. It reads the latest samples, not the values the canvas moves through.
 */
export function nodeLabel(input: MapInput, node: MapNode): string {
  const service = serviceOf(input.project, node.service);
  const ports = portsOf(service);
  const usage = serviceUsage(service, input.stats, ({ latest }) => usageOf(latest));
  const dependencies = input.layout.edges
    .filter(({ from }) => from === node.service)
    .map(({ to, condition }) => `${to} (${condition})`);
  return [
    node.service,
    phaseText(phasesOf(service, input.timelines)),
    ports.length === 0 ? 'no ports' : `${ports.length === 1 ? 'port' : 'ports'} ${listText(ports)}`,
    usage === undefined ? 'no stats' : `CPU ${cpuText(usage.cpuPercent)}, memory ${formatBytes(usage.memBytes)}`,
    node.otherNetworks.length === 0 ? '' : `also on ${listText(node.otherNetworks)}`,
    dependencies.length === 0 ? '' : `depends on ${listText(dependencies)}`,
  ]
    .filter((part) => part !== '')
    .join(', ');
}
