// The service map (FR-M1–FR-M6, NFR-3, NFR-4; ADR-0007): the chosen project's layout (layoutProject) drawn on a canvas,
// a node per service with its phase, ports, CPU and memory, an arrow per dependency, and a transparent button over each
// node for the mouse, the keyboard and screen readers. It reads the real project store, on the fake gateway and the
// recorded fixtures (src/test/storeOnFixtures.ts), and has it sample stats while it is shown (§8, "Stats").
//
// The canvas is vitest-canvas-mock's, which records each call made on it with the transform in force. The tests read
// the calls of one animation frame and map them back to the layout's CSS pixels, whatever transform the map draws with.
// Vitest's fake timers move the clock that the store and the map read, and run requestAnimationFrame every 16 ms.
// jsdom lays nothing out, so the width of the map's area comes from a stand-in ResizeObserver.
//
// The map makes its renderer with the factory it is given, the 2D one (canvasRenderer) by default (ADR-0013). To see
// the renderer's lifecycle, a test gives it a factory that makes the real 2D renderer and records what it is asked.
import { DockerMuiV6ThemeProvider } from '@docker/docker-mui-theme';
import { useTheme, type Theme } from '@mui/material/styles';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import type { CanvasRenderingContext2DEvent } from 'vitest-canvas-mock';
import App from '../App';
import type { FakeDockerGateway, FixtureSet } from '../docker/fakeGateway';
import { layoutProject, MAP_HEADER_HEIGHT } from '../domain/layout';
import type { MapGroup, MapNode, Phase } from '../domain/types';
import type { ProjectStore } from '../state/projectStore';
import statsRaw from '../test/fixtures/wwis-demo/stats.jsonl?raw';
import { demo, demoProject } from '../test/demoStack';
import {
  disposeStores,
  memoryStorage,
  OTHER_PROJECT,
  storeOnFixtures,
  withOtherProject,
  withSecondCache,
} from '../test/storeOnFixtures';
import { canvasRenderer, type MapRenderer, type MapViewport } from './mapRenderer';
import { MapView } from './MapView';
import { phaseColour } from './phaseColour';

const PROJECT = 'wwis-demo';
/** Where the map draws the demo (spec §7, "Map layout"): 9 nodes in two columns, 496 × 600 CSS pixels. */
const LAYOUT = layoutProject(demoProject);
/** STATS_INTERVAL_MS (§8, "Stats"). */
const INTERVAL_MS = 2000;
/** MAP_PULSE_MS and MAP_PULSE_MAX_PX (FR-M3). */
const PULSE_MS = 2000;
const PULSE_MAX_PX = 8;
/** The time between two animation frames under Vitest's fake timers. */
const FRAME_MS = 16;
const CONDITIONS = ['service_started', 'service_healthy', 'service_completed_successfully'];
const LEGEND = 'Arrows show dependencies, not traffic. Docker reports network use per container, not between containers.';

/** Each demo service's current phase at the end of the capture, as the timeline shows it. */
const PHASES: Record<string, Phase> = {
  admin: 'healthy',
  api: 'created',
  cache: 'healthy',
  db: 'unhealthy',
  docs: 'healthy',
  hog: 'oom-killed',
  oneshot: 'exited',
  web: 'created',
  worker: 'exited',
};

const nodeOf = (service: string): MapNode => {
  const node = LAYOUT.nodes.find((candidate) => candidate.service === service);
  if (node === undefined) throw new Error(`the demo's layout has no node for ${service}`);
  return node;
};

// ---- The store ---------------------------------------------------------------------------------------------------

/** A started store on the fake gateway with wwis-demo restored as selected and its history read (FR-P3, FR-T5). */
async function chosenProject(fixtures?: FixtureSet) {
  const found = await storeOnFixtures({ fixtures, storage: memoryStorage(PROJECT) });
  await found.store.start();
  expect(found.store.getSnapshot().selected).toBe(PROJECT);
  return found;
}

const statsLines = statsRaw.split('\n').filter((line) => line !== '');

/**
 * A line of `docker stats --format json`: the captured line of the container `id`, or of cache's for a container the
 * capture has none of, with that id and the fields in `change`.
 */
function statsLine(id: string, change: Record<string, string> = {}): string {
  const lines = statsLines.map((line) => JSON.parse(line) as Record<string, string>);
  const base = lines.find(({ Container }) => Container === id) ?? lines.find(({ Container }) => Container === demo('cache').id);
  return JSON.stringify({ ...base, Container: id, ...change });
}

/** The answer with the line of the container `id` changed (statsLine). */
const changeLine = (lines: string[], id: string, change: Record<string, string>): string[] =>
  lines.map((line) => (line.includes(id) ? statsLine(id, change) : line));

/** Docker answers each `stats` with `answer`: given the fake's own answer, the call's number from 0 and the ids. */
function answerStats(gateway: FakeDockerGateway, answer: (lines: string[], call: number, ids: string[]) => string[]) {
  const own = gateway.stats.bind(gateway);
  let calls = 0;
  return vi.spyOn(gateway, 'stats').mockImplementation(async (ids) => answer(await own(ids), calls++, ids));
}

/** One item of `docker inspect`: the fields these tests change. */
interface InspectJson {
  Id: string;
  Name: string;
  State: { Status: string; Running: boolean; ExitCode: number; StartedAt: string; FinishedAt: string };
  NetworkSettings: { Ports: Record<string, { HostIp: string; HostPort: string }[] | null> };
}

/** The wwis-demo set with cache scaled to two containers (withSecondCache), each changed by `change` (in memory). */
async function withScaledCache(change: (first: InspectJson, second: InspectJson) => void): Promise<FixtureSet> {
  const set = await withSecondCache();
  const items = JSON.parse(set.inspect) as InspectJson[];
  const first = items.find(({ Name }) => Name === '/wwis-demo-cache-1');
  const second = items.find(({ Name }) => Name === '/wwis-demo-cache-2');
  if (first === undefined || second === undefined) throw new Error('withSecondCache gives no cache #1 and #2');
  change(first, second);
  return { ...set, inspect: JSON.stringify(items) };
}

/** Moves the clock, and the timers that read it, `ms` on. */
async function wait(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(Math.max(ms, 0));
  });
}

// ---- The map's area and screen -------------------------------------------------------------------------------------

/** The width of the map's area, as a ResizeObserver reports it; `resize` reports a new one to every observer. */
function stubMapArea(width: number): { resize(width: number): void } {
  let areaWidth = width;
  const observers = new Set<AreaObserver>();
  class AreaObserver {
    private readonly targets = new Set<Element>();
    private readonly callback: ResizeObserverCallback;
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
    }
    observe(target: Element): void {
      this.targets.add(target);
      observers.add(this);
      this.report();
    }
    unobserve(target: Element): void {
      this.targets.delete(target);
    }
    disconnect(): void {
      this.targets.clear();
      observers.delete(this);
    }
    report(): void {
      const size = [{ inlineSize: areaWidth, blockSize: 0 }];
      const entries = [...this.targets].map(
        (target) =>
          ({
            target,
            contentRect: { x: 0, y: 0, top: 0, left: 0, width: areaWidth, height: 0, right: areaWidth, bottom: 0 },
            contentBoxSize: size,
            borderBoxSize: size,
            devicePixelContentBoxSize: size,
          }) as unknown as ResizeObserverEntry,
      );
      if (entries.length > 0) this.callback(entries, this as unknown as ResizeObserver);
    }
  }
  vi.stubGlobal('ResizeObserver', AreaObserver);
  return {
    resize(width) {
      areaWidth = width;
      act(() => {
        for (const observer of observers) observer.report();
      });
    },
  };
}

/** A screen with `ratio` device pixels for each CSS pixel. */
const stubDevicePixelRatio = (ratio: number): void => {
  vi.stubGlobal('devicePixelRatio', ratio);
};

// ---- Rendering -----------------------------------------------------------------------------------------------------

interface MapProps {
  active?: boolean;
  selectedService?: string;
  onSelectService?: (service: string) => void;
  createRenderer?: (canvas: HTMLCanvasElement) => MapRenderer;
}

/** The map of the store's project, `active` unless said otherwise, and the theme it is drawn with. */
function renderMap(store: ProjectStore, now: () => number, props: MapProps = {}) {
  let theme: Theme | undefined;
  function ThemeProbe() {
    theme = useTheme();
    return null;
  }
  const ui = ({ active = true, selectedService, onSelectService, createRenderer }: MapProps) => (
    <DockerMuiV6ThemeProvider>
      <ThemeProbe />
      <MapView
        store={store}
        now={now}
        active={active}
        selectedService={selectedService}
        onSelectService={onSelectService}
        createRenderer={createRenderer}
      />
    </DockerMuiV6ThemeProvider>
  );
  const view = render(ui(props));
  return {
    ...view,
    rerender: (next: MapProps) => view.rerender(ui(next)),
    theme: (): Theme => {
      if (theme === undefined) throw new Error('the map was drawn without a theme');
      return theme;
    },
  };
}

const nodeList = (): HTMLElement => screen.getByRole('list', { name: 'Services on the map' });
/** The buttons over the nodes, in the order of the list. */
const nodeButtons = (): HTMLElement[] => within(nodeList()).getAllByRole('button');
/** The button over a service's node: its name starts with the service's. */
const nodeButton = (service: string): HTMLElement =>
  within(nodeList()).getByRole('button', { name: new RegExp(`^${service}, `) });

// ---- The map's renderers -------------------------------------------------------------------------------------------

/** A renderer the map made: the canvas it was made for, what it was asked to do in order, and the sizes it was given. */
interface MadeRenderer {
  canvas: HTMLCanvasElement;
  calls: ('draw' | 'resize' | 'dispose')[];
  resizedTo: MapViewport[];
}

/** A renderer factory that makes the real 2D renderer (canvasRenderer) and records each renderer it makes. */
function recordingRenderers() {
  const made: MadeRenderer[] = [];
  const createRenderer = (canvas: HTMLCanvasElement): MapRenderer => {
    const renderer = canvasRenderer(canvas);
    const record: MadeRenderer = { canvas, calls: [], resizedTo: [] };
    made.push(record);
    return {
      draw(scene, viewport, theme) {
        record.calls.push('draw');
        renderer.draw(scene, viewport, theme);
      },
      resize(viewport) {
        record.calls.push('resize');
        record.resizedTo.push(viewport);
        renderer.resize(viewport);
      },
      dispose() {
        record.calls.push('dispose');
        renderer.dispose();
      },
    };
  };
  return { createRenderer, made };
}

/** How many times a renderer was asked to `call`. */
const countOf = ({ calls }: MadeRenderer, call: MadeRenderer['calls'][number]): number =>
  calls.filter((made) => made === call).length;

// ---- Reading the canvas --------------------------------------------------------------------------------------------

interface Point {
  x: number;
  y: number;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What one frame drew, in the layout's CSS pixels; `at` is the call's place in the frame. */
interface Frame {
  /** Every rectangle drawn (fillRect, strokeRect) or added to a path (rect, roundRect). */
  boxes: (Box & { at: number })[];
  /** Every text drawn (fillText), at its anchor. */
  texts: (Point & { text: string; at: number })[];
  /** Every stroked path: its rectangles and straight segments, with the colour, width and dashes in force. */
  strokes: { at: number; boxes: Box[]; segments: [Point, Point][]; colour: string; width: number; dashed: boolean }[];
  /** Every filled path: its rectangles and the ends of its straight segments. */
  fills: { at: number; boxes: Box[]; points: Point[] }[];
}

const canvas = (): HTMLCanvasElement => {
  const found = document.querySelector('canvas');
  if (found === null) throw new Error('the map has no canvas');
  return found;
};

const context = (): CanvasRenderingContext2D => {
  const found = canvas().getContext('2d');
  if (found === null) throw new Error("the map's canvas has no 2D context");
  return found;
};

/** A CSS colour as the canvas gives it back once set: how the recorded calls write colours. */
function canvasColour(css: string): string {
  const scratch = document.createElement('canvas').getContext('2d');
  if (scratch === null) throw new Error('no 2D context');
  scratch.strokeStyle = css;
  return String(scratch.strokeStyle);
}

/** Reads the recorded calls of a frame, drawn with `devicePerCss` device pixels for each of the layout's CSS pixels. */
function readFrame(calls: CanvasRenderingContext2DEvent[], devicePerCss: number): Frame {
  const toCss = ({ transform: [a, b, c, d, e, f] }: CanvasRenderingContext2DEvent, x: number, y: number): Point => ({
    x: (a * x + c * y + e) / devicePerCss,
    y: (b * x + d * y + f) / devicePerCss,
  });
  const boxOf = (call: CanvasRenderingContext2DEvent): Box => {
    const { x, y, width, height } = call.props as Box;
    const from = toCss(call, x, y);
    const to = toCss(call, x + width, y + height);
    return {
      x: Math.min(from.x, to.x),
      y: Math.min(from.y, to.y),
      width: Math.abs(to.x - from.x),
      height: Math.abs(to.y - from.y),
    };
  };
  const pathOf = (path: CanvasRenderingContext2DEvent[]): { boxes: Box[]; segments: [Point, Point][] } => {
    const boxes: Box[] = [];
    const segments: [Point, Point][] = [];
    let start: Point | undefined;
    let current: Point | undefined;
    for (const item of path) {
      const { x, y } = item.props as Point;
      if (item.type === 'moveTo') start = current = toCss(item, x, y);
      if (item.type === 'lineTo') {
        const to = toCss(item, x, y);
        if (current !== undefined) segments.push([current, to]);
        start ??= to;
        current = to;
      }
      if (item.type === 'closePath' && current !== undefined && start !== undefined) {
        segments.push([current, start]);
        current = start;
      }
      if (item.type === 'rect' || item.type === 'roundRect') boxes.push(boxOf(item));
    }
    return { boxes, segments };
  };

  const frame: Frame = { boxes: [], texts: [], strokes: [], fills: [] };
  let state = { colour: '#000000', width: 1, dashed: false };
  const saved: (typeof state)[] = [];
  calls.forEach((call, at) => {
    const { props } = call;
    // A line's width in the layout's pixels: the transform scales it too.
    const scale = Math.hypot(call.transform[0], call.transform[1]) / devicePerCss;
    switch (call.type) {
      case 'save':
        saved.push({ ...state });
        break;
      case 'restore':
        state = saved.pop() ?? state;
        break;
      case 'strokeStyle':
        state = { ...state, colour: String(props.value) };
        break;
      case 'lineWidth':
        state = { ...state, width: Number(props.value) };
        break;
      case 'setLineDash':
        state = { ...state, dashed: (props.segments as number[]).length > 0 };
        break;
      case 'rect':
      case 'roundRect':
      case 'fillRect':
        frame.boxes.push({ ...boxOf(call), at });
        break;
      case 'strokeRect': {
        const box = boxOf(call);
        frame.boxes.push({ ...box, at });
        frame.strokes.push({ at, boxes: [box], segments: [], ...state, width: state.width * scale });
        break;
      }
      case 'fillText':
        frame.texts.push({ ...toCss(call, Number(props.x), Number(props.y)), text: String(props.text), at });
        break;
      case 'stroke':
        frame.strokes.push({ at, ...pathOf(props.path as CanvasRenderingContext2DEvent[]), ...state, width: state.width * scale });
        break;
      case 'fill': {
        const { boxes, segments } = pathOf(props.path as CanvasRenderingContext2DEvent[]);
        frame.fills.push({ at, boxes, points: segments.flat() });
        break;
      }
    }
  });
  return frame;
}

/** Runs the next animation frame and reads what it drew (readFrame). */
async function nextFrame(devicePerCss = 1): Promise<Frame> {
  const ctx = context();
  ctx.__clearEvents();
  await wait(FRAME_MS);
  return readFrame(ctx.__getEvents(), devicePerCss);
}

/** Moves the clock to `atMs`, then reads the frame drawn right after (nextFrame). */
async function frameAt(now: () => number, atMs: number, devicePerCss = 1): Promise<Frame> {
  await wait(atMs - now());
  return nextFrame(devicePerCss);
}

const near = (a: number, b: number, tolerance: number): boolean => Math.abs(a - b) <= tolerance;
const nearPoint = (a: Point, b: Point, tolerance = 0.5): boolean => near(a.x, b.x, tolerance) && near(a.y, b.y, tolerance);
/** The same box, give or take a pixel on each side (a line drawn on a half pixel stays sharp). */
const sameBox = (a: Box, b: Box): boolean =>
  near(a.x, b.x, 1) && near(a.y, b.y, 1) && near(a.width, b.width, 1) && near(a.height, b.height, 1);
const inside = ({ x, y }: Point, box: Box): boolean =>
  x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height;
const centreOf = ({ x, y, width, height }: Box): Point => ({ x: x + width / 2, y: y + height / 2 });

/** The rectangles drawn at a box. */
const boxesAt = (frame: Frame, box: Box): Frame['boxes'] => frame.boxes.filter((drawn) => sameBox(drawn, box));
/** The texts drawn in a box, in the order they were drawn. */
const textsIn = (frame: Frame, box: Box): string[] => frame.texts.filter((text) => inside(text, box)).map(({ text }) => text);

/** A node's border: the last stroke of a path with its box. */
function borderOf(frame: Frame, node: MapNode): { colour: string; width: number } {
  const stroke = frame.strokes.filter(({ boxes }) => boxes.some((box) => sameBox(box, node))).at(-1);
  if (stroke === undefined) throw new Error(`no border is drawn around ${node.service}`);
  return { colour: stroke.colour, width: stroke.width };
}

/** The width of the halo around a node (FR-M3): the most a box centred on it is wider on each side, if any is. */
function haloOf(frame: Frame, node: MapNode): number | undefined {
  const outsets = frame.boxes
    .filter((box) => nearPoint(centreOf(box), centreOf(node)) && box.width > node.width + 0.001)
    .map((box) => (box.width - node.width) / 2);
  return outsets.length === 0 ? undefined : Math.max(...outsets);
}

/** The band at the top of a group, where its network's name goes (MAP_HEADER_HEIGHT, spec §7). */
const headerOf = (group: MapGroup): Box => ({ x: group.x, y: group.y, width: group.width, height: MAP_HEADER_HEIGHT });

/** Where the line between the centres of two nodes crosses the border of each: an arrow's two ends (FR-M2). */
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

// ---- The map view --------------------------------------------------------------------------------------------------

describe('MapView', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    disposeStores();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('[FR-M1] draws one node per service at the positions from layoutProject', async () => {
    stubMapArea(1000);
    stubDevicePixelRatio(2);
    const { store, now } = await chosenProject();
    renderMap(store, now);
    await wait(0);

    // The area is wider than the layout: the map keeps the layout's size, with 2 device pixels for each CSS pixel.
    expect(canvas()).toHaveStyle({ width: '496px', height: '600px' });
    expect([canvas().width, canvas().height]).toEqual([992, 1200]);
    // The buttons say what the canvas shows.
    expect(canvas()).toHaveAttribute('aria-hidden', 'true');

    // Each service: a box at its node's place, with its name first.
    const frame = await nextFrame(2);
    expect(LAYOUT.nodes).toHaveLength(9);
    for (const node of LAYOUT.nodes) {
      expect(boxesAt(frame, node), `${node.service}'s box`).not.toHaveLength(0);
      expect(textsIn(frame, node)[0]).toBe(node.service);
    }
    // The group: its network's name at its top.
    for (const group of LAYOUT.groups) expect(textsIn(frame, headerOf(group))).toEqual([group.network]);

    // A transparent button lies over each node, in the layout's order.
    const buttons = nodeButtons();
    expect(buttons).toHaveLength(LAYOUT.nodes.length);
    buttons.forEach((button, i) => {
      const { service, x, y, width, height } = LAYOUT.nodes[i];
      expect(button).toHaveAccessibleName(new RegExp(`^${service}, `));
      expect(button).toHaveStyle({ position: 'absolute', left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` });
    });
  });

  it('[FR-M1] scales the map down to a narrower area, never up, and keeps it sharp', async () => {
    const area = stubMapArea(248);
    stubDevicePixelRatio(2);
    const { store, now } = await chosenProject();
    renderMap(store, now);
    await wait(0);

    // Half the layout's width: the map is drawn at half its size, still with 2 device pixels for each CSS pixel.
    expect(canvas()).toHaveStyle({ width: '248px', height: '300px' });
    expect([canvas().width, canvas().height]).toEqual([496, 600]);
    const half = await nextFrame(2 * 0.5);
    for (const node of LAYOUT.nodes) expect(boxesAt(half, node), `${node.service}'s box`).not.toHaveLength(0);
    nodeButtons().forEach((button, i) => {
      const { x, y, width, height } = LAYOUT.nodes[i];
      expect(button).toHaveStyle({ left: `${x / 2}px`, top: `${y / 2}px`, width: `${width / 2}px`, height: `${height / 2}px` });
    });

    // A wider area than the layout doesn't enlarge it.
    area.resize(1500);
    expect(canvas()).toHaveStyle({ width: '496px', height: '600px' });
    expect([canvas().width, canvas().height]).toEqual([992, 1200]);
    const whole = await nextFrame(2);
    for (const node of LAYOUT.nodes) expect(boxesAt(whole, node), `${node.service}'s box`).not.toHaveLength(0);
    expect(nodeButton('admin')).toHaveStyle({ left: '16px', top: '48px', width: '200px', height: '88px' });
  });

  it('[FR-M1] says "Reading the history of wwis-demo…" until the history is read', async () => {
    stubMapArea(1000);
    const { store, now, gateway } = await storeOnFixtures({ storage: memoryStorage(PROJECT) });
    // Docker answers the past events only once the test lets it.
    let release = (): void => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pastEvents = gateway.pastEvents.bind(gateway);
    vi.spyOn(gateway, 'pastEvents').mockImplementationOnce(async (...args) => {
      await released;
      return pastEvents(...args);
    });
    const started = store.start();
    await vi.waitFor(() => expect(store.getSnapshot().selected).toBe(PROJECT));

    renderMap(store, now);
    expect(screen.getByText('Reading the history of wwis-demo…')).toBeVisible();
    expect(screen.queryByRole('list', { name: 'Services on the map' })).not.toBeInTheDocument();

    release();
    await act(async () => {
      await started;
    });
    expect(screen.queryByText('Reading the history of wwis-demo…')).not.toBeInTheDocument();
    expect(nodeButtons()).toHaveLength(9);
  });

  it('[FR-M2] draws one edge per dependency, dashed for service_started', async () => {
    stubMapArea(1000);
    stubDevicePixelRatio(1);
    const { store, now } = await chosenProject();
    renderMap(store, now);
    await wait(0);
    const frame = await nextFrame();

    // api → db and web → admin wait for service_healthy, web → cache for service_started.
    expect(LAYOUT.edges.map(({ from, to, condition }) => `${from} → ${to} ${condition}`)).toEqual([
      'api → db service_healthy',
      'web → admin service_healthy',
      'web → cache service_started',
    ]);
    const firstNode = Math.min(...LAYOUT.nodes.flatMap((node) => boxesAt(frame, node).map(({ at }) => at)));
    for (const { from, to, condition } of LAYOUT.edges) {
      const name = `${from} → ${to}`;
      const [start, end] = arrowEnds(nodeOf(from), nodeOf(to));
      // A straight line between the two nodes' centres, cut at their borders.
      const lines = frame.strokes.flatMap(({ at, segments, dashed }) =>
        segments
          .filter(([a, b]) => (nearPoint(a, start) && nearPoint(b, end)) || (nearPoint(a, end) && nearPoint(b, start)))
          .map(() => ({ at, dashed })),
      );
      expect(lines, `${name}'s line`).toHaveLength(1);
      // Dashed for service_started only.
      expect(lines[0].dashed, `${name} is dashed`).toBe(condition === 'service_started');
      // Its head at the dependency's node.
      expect(frame.fills.some(({ points }) => points.some((point) => nearPoint(point, end))), `${name}'s head`).toBe(true);
      // Its condition at its middle.
      const middle = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
      expect(frame.texts.filter(({ text, ...point }) => text === condition && nearPoint(point, middle)), `${name}'s label`).toHaveLength(1);
      // Under the nodes.
      expect(lines[0].at, `${name} is drawn under the nodes`).toBeLessThan(firstNode);
    }
    // One label per arrow, and no other.
    expect(frame.texts.filter(({ text }) => CONDITIONS.includes(text))).toHaveLength(LAYOUT.edges.length);
  });

  it('[FR-M3] each node has an accessible label with name, phase, ports, CPU and memory', async () => {
    stubMapArea(1000);
    stubDevicePixelRatio(1);
    const { store, now } = await chosenProject();
    const view = renderMap(store, now);

    // Before the first sample, no service has stats.
    expect(nodeButton('admin')).toHaveAccessibleName('admin, healthy, port 18080:80, no stats');
    expect(nodeButton('cache')).toHaveAccessibleName('cache, healthy, no ports, no stats');

    // With the capture's sample: admin, cache, db and docs run. Names follow the layout's order.
    await wait(0);
    expect(nodeButtons()).toHaveLength(9);
    const labels = [
      'admin, healthy, port 18080:80, CPU 0.0 %, memory 22.6 MiB',
      'cache, healthy, no ports, CPU 4.5 %, memory 6.9 MiB',
      'db, unhealthy, no ports, CPU 0.0 %, memory 3.5 MiB',
      'api, created, no ports, no stats, depends on db (service_healthy)',
      'docs, healthy, no ports, CPU 0.0 %, memory 3.8 MiB',
      'hog, oom-killed, no ports, no stats',
      'oneshot, exited, no ports, no stats',
      'web, created, port 18080:80, no stats, depends on admin (service_healthy) and cache (service_started)',
      'worker, exited, no ports, no stats',
    ];
    nodeButtons().forEach((button, i) => expect(button).toHaveAccessibleName(labels[i]));

    // The canvas shows the same in a node's lines, each left out when it would be empty.
    const frame = await nextFrame();
    const lines: Record<string, string[]> = {
      admin: ['admin', 'healthy', '18080:80', 'CPU 0.0 % · 22.6 MiB'],
      cache: ['cache', 'healthy', 'CPU 4.5 % · 6.9 MiB'],
      db: ['db', 'unhealthy', 'CPU 0.0 % · 3.5 MiB'],
      api: ['api', 'created'],
      docs: ['docs', 'healthy', 'CPU 0.0 % · 3.8 MiB'],
      hog: ['hog', 'oom-killed'],
      oneshot: ['oneshot', 'exited'],
      web: ['web', 'created', '18080:80'],
      worker: ['worker', 'exited'],
    };
    for (const node of LAYOUT.nodes) {
      expect(textsIn(frame, node), `${node.service}'s lines`).toEqual(lines[node.service]);
      // Its phase in words, and in its colour: the timeline's (FR-T2), on a 1 px border.
      expect(borderOf(frame, node), `${node.service}'s border`).toEqual({
        colour: canvasColour(phaseColour(view.theme(), PHASES[node.service])),
        width: 1,
      });
    }
  });

  it("[FR-M3] a scaled service's node joins its containers' phases, ports and stats", async () => {
    stubMapArea(1000);
    stubDevicePixelRatio(1);
    // cache has two running containers: #1 publishes 16379 and 10053/udp, #2 publishes 16380.
    const running = await withScaledCache((first, second) => {
      first.NetworkSettings.Ports = {
        '6379/tcp': [{ HostIp: '0.0.0.0', HostPort: '16379' }],
        '53/udp': [{ HostIp: '0.0.0.0', HostPort: '10053' }],
      };
      second.NetworkSettings.Ports = { '6379/tcp': [{ HostIp: '0.0.0.0', HostPort: '16380' }] };
    });
    const { store, now, gateway } = await chosenProject(running);
    const secondId = store.getSnapshot().project?.services.find(({ name }) => name === 'cache')?.containers[1]?.id;
    if (secondId === undefined) throw new Error('cache has no second container');
    // Docker samples #2 too: 1.25 % of a CPU and 1 MiB.
    answerStats(gateway, (lines, _call, ids) =>
      ids.includes(secondId) ? [...lines, statsLine(secondId, { CPUPerc: '1.25%', MemUsage: '1MiB / 15.57GiB' })] : lines,
    );
    const first = renderMap(store, now);
    await wait(0);

    // One phase, the ports of both by host port, and the sums of their stats: 4.5 + 1.25 % and 6.941 + 1 MiB.
    expect(nodeButton('cache')).toHaveAccessibleName(
      'cache, healthy, ports 10053:53/udp, 16379:6379 and 16380:6379, CPU 5.7 %, memory 7.9 MiB',
    );
    expect(textsIn(await nextFrame(), nodeOf('cache'))).toEqual([
      'cache',
      'healthy',
      '10053:53/udp, 16379:6379, 16380:6379',
      'CPU 5.7 % · 7.9 MiB',
    ]);
    first.unmount();
    disposeStores();

    // #2 has exited 10 s after it started: both phases, in the order of the containers, and #1's stats only.
    const exited = await withScaledCache((_first, second) => {
      const finishedMs = Date.parse(second.State.StartedAt) + 10_000;
      second.State = { ...second.State, Status: 'exited', Running: false, ExitCode: 0, FinishedAt: new Date(finishedMs).toISOString() };
    });
    const again = await chosenProject(exited);
    const view = renderMap(again.store, again.now);
    await wait(0);
    expect(nodeButton('cache')).toHaveAccessibleName('cache, healthy / exited, no ports, CPU 4.5 %, memory 6.9 MiB');
    const frame = await nextFrame();
    expect(textsIn(frame, nodeOf('cache'))).toEqual(['cache', 'healthy / exited', 'CPU 4.5 % · 6.9 MiB']);
    // The border has the colour of its first container's phase.
    expect(borderOf(frame, nodeOf('cache')).colour).toBe(canvasColour(phaseColour(view.theme(), 'healthy')));
  });

  it('[FR-M3] a node pulses in proportion to its CPU use, up to 100 %; not at 0 %, without stats or with reduced motion', async () => {
    stubMapArea(1000);
    stubDevicePixelRatio(1);
    const { store, now, gateway } = await chosenProject();
    // cache uses half a CPU, admin two and a half; db and docs none.
    answerStats(gateway, (lines) =>
      changeLine(changeLine(lines, demo('cache').id, { CPUPerc: '50.00%' }), demo('admin').id, { CPUPerc: '250.00%' }),
    );
    const first = renderMap(store, now);
    await wait(0);

    // The pulse's top: (1 − cos(π)) / 2 = 1, at a time 1000 ms into a period. cache's halo is 8 × 50 / 100 = 4 px wide,
    // admin's 8 px (its CPU counts up to 100 %).
    const topMs = now() + ((PULSE_MS / 2 - (now() % PULSE_MS) + PULSE_MS) % PULSE_MS);
    const top = await frameAt(now, topMs);
    expect(haloOf(top, nodeOf('cache'))).toBeCloseTo((PULSE_MAX_PX * 50) / 100, 1);
    expect(haloOf(top, nodeOf('admin'))).toBeCloseTo(PULSE_MAX_PX, 1);
    // None at 0 % (db, docs), and none without stats (api, web).
    for (const service of ['db', 'docs', 'api', 'web']) expect(haloOf(top, nodeOf(service)), service).toBeUndefined();

    // Half a period later, the halo has shrunk to nothing.
    const bottom = await frameAt(now, topMs + PULSE_MS / 2);
    expect(haloOf(bottom, nodeOf('cache')) ?? 0).toBeLessThan(0.1);
    expect(haloOf(bottom, nodeOf('admin')) ?? 0).toBeLessThan(0.1);
    first.unmount();
    disposeStores();

    // With reduced motion, no node pulses.
    vi.stubGlobal(
      'matchMedia',
      (query: string): MediaQueryList =>
        ({
          matches: query.includes('prefers-reduced-motion') && query.includes('reduce'),
          media: query,
          onchange: null,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
          addListener: () => undefined,
          removeListener: () => undefined,
          dispatchEvent: () => false,
        }) as MediaQueryList,
    );
    const calm = await chosenProject();
    answerStats(calm.gateway, (lines) => changeLine(lines, demo('cache').id, { CPUPerc: '50.00%' }));
    renderMap(calm.store, calm.now);
    await wait(0);
    const stillMs = calm.now() + ((PULSE_MS / 2 - (calm.now() % PULSE_MS) + PULSE_MS) % PULSE_MS);
    const still = await frameAt(calm.now, stillMs);
    for (const node of LAYOUT.nodes) expect(haloOf(still, node), node.service).toBeUndefined();
  });

  it('[FR-M4] draws CPU and memory between the two latest samples, and names the latest', async () => {
    stubMapArea(1000);
    stubDevicePixelRatio(1);
    const { store, now, gateway } = await chosenProject();
    const startMs = now();
    // cache's first sample: 2 % and 10 MiB; every later one: 3 % and 11 MiB. Only cache is in the answers.
    answerStats(gateway, (_lines, call) => [
      call === 0
        ? statsLine(demo('cache').id, { CPUPerc: '2.00%', MemUsage: '10MiB / 15.57GiB' })
        : statsLine(demo('cache').id, { CPUPerc: '3.00%', MemUsage: '11MiB / 15.57GiB' }),
    ]);
    renderMap(store, now);
    await wait(0);
    const cache = nodeOf('cache');
    const statsLineOf = (frame: Frame): string | undefined => textsIn(frame, cache).find((text) => text.startsWith('CPU'));

    // One sample: its values.
    expect(statsLineOf(await nextFrame())).toBe('CPU 2.0 % · 10 MiB');
    expect(nodeButton('cache')).toHaveAccessibleName('cache, healthy, no ports, CPU 2.0 %, memory 10 MiB');

    // The second arrives at 2 s. A quarter of the interval later, the map has moved a quarter of the way to it, and
    // three quarters later three quarters of the way; the button names the latest all along.
    expect(statsLineOf(await frameAt(now, startMs + INTERVAL_MS + 500))).toBe('CPU 2.2 % · 10.2 MiB');
    expect(nodeButton('cache')).toHaveAccessibleName('cache, healthy, no ports, CPU 3.0 %, memory 11 MiB');
    expect(statsLineOf(await frameAt(now, startMs + INTERVAL_MS + 1500))).toBe('CPU 2.7 % · 10.7 MiB');

    // The third, at 4 s, is the same as the second: the map stays at it.
    expect(statsLineOf(await frameAt(now, startMs + 2 * INTERVAL_MS + 500))).toBe('CPU 3.0 % · 11 MiB');
    expect(statsLineOf(await frameAt(now, startMs + 2 * INTERVAL_MS + 1500))).toBe('CPU 3.0 % · 11 MiB');
  });

  it('[FR-M4] the animation loop runs only while the tab is visible and stops on unmount', async () => {
    stubMapArea(1000);
    stubDevicePixelRatio(1);
    const { store, now, gateway } = await chosenProject();
    const sampled = vi.spyOn(gateway, 'stats');
    const frames = vi.spyOn(globalThis, 'requestAnimationFrame');
    const drawn = (ctx: CanvasRenderingContext2D): string[] =>
      ctx.__getEvents().flatMap(({ type, props }) => (type === 'fillText' ? [String(props.text)] : []));

    // The Map tab is hidden: no frame is asked for or drawn, and no stats are sampled.
    const view = renderMap(store, now, { active: false });
    await wait(1000);
    expect(frames).not.toHaveBeenCalled();
    const hiddenCanvas = document.querySelector('canvas');
    if (hiddenCanvas !== null) expect(drawn(context())).toEqual([]);
    expect(sampled).not.toHaveBeenCalled();

    // It shows: a frame is drawn every 16 ms, and the stats are sampled.
    view.rerender({ active: true });
    await wait(10 * FRAME_MS);
    expect(frames.mock.calls.length).toBeGreaterThanOrEqual(10);
    const ctx = context();
    expect(drawn(ctx)).toContain('admin');
    expect(sampled).toHaveBeenCalledTimes(1);

    // Hidden again: no more frames.
    view.rerender({ active: false });
    const askedWhileShown = frames.mock.calls.length;
    ctx.__clearEvents();
    await wait(1000);
    expect(frames).toHaveBeenCalledTimes(askedWhileShown);
    expect(drawn(ctx)).toEqual([]);

    // Shown again, then the map goes: the frames stop with it.
    view.rerender({ active: true });
    await wait(10 * FRAME_MS);
    expect(frames.mock.calls.length).toBeGreaterThanOrEqual(askedWhileShown + 10);
    const last = context();
    view.unmount();
    const askedBeforeUnmount = frames.mock.calls.length;
    last.__clearEvents();
    await wait(1000);
    expect(frames).toHaveBeenCalledTimes(askedBeforeUnmount);
    expect(drawn(last)).toEqual([]);
  });

  it('[FR-M4] the map creates one renderer for its canvas and disposes of it when the map goes', async () => {
    const area = stubMapArea(1000);
    stubDevicePixelRatio(2);
    const { store, now } = await chosenProject();
    const twoD = recordingRenderers();
    const view = renderMap(store, now, { createRenderer: twoD.createRenderer });
    await wait(10 * FRAME_MS);

    // One renderer, made for the map's canvas: it learns its size, then draws the frames.
    expect(twoD.made).toHaveLength(1);
    const [first] = twoD.made;
    expect(first.canvas).toBe(canvas());
    expect(first.calls[0]).toBe('resize');
    expect(first.resizedTo.at(-1)).toEqual({ scale: 1, pixelRatio: 2 });
    expect(countOf(first, 'draw')).toBeGreaterThanOrEqual(10);

    // The tab is hidden, then shown again: the same renderer stops drawing, then draws again; it is kept, not made again.
    view.rerender({ active: false, createRenderer: twoD.createRenderer });
    const drawnWhileShown = countOf(first, 'draw');
    await wait(1000);
    expect(countOf(first, 'draw')).toBe(drawnWhileShown);
    view.rerender({ active: true, createRenderer: twoD.createRenderer });
    await wait(10 * FRAME_MS);
    expect(countOf(first, 'draw')).toBeGreaterThanOrEqual(drawnWhileShown + 10);
    expect(twoD.made).toHaveLength(1);
    expect(countOf(first, 'dispose')).toBe(0);

    // The area narrows to half the layout's width: the same canvas, and its renderer is resized to it.
    area.resize(248);
    await wait(FRAME_MS);
    expect(canvas()).toBe(first.canvas);
    expect(twoD.made).toHaveLength(1);
    expect(first.resizedTo.at(-1)).toEqual({ scale: 0.5, pixelRatio: 2 });

    // Another factory, as the other view gives: a new canvas, since one canvas can't hold both kinds of context, and a
    // renderer made for it that learns its size; the first renderer goes with its canvas and is asked nothing more.
    const other = recordingRenderers();
    view.rerender({ active: true, createRenderer: other.createRenderer });
    await wait(10 * FRAME_MS);
    expect(first.canvas).not.toBeInTheDocument();
    expect(countOf(first, 'dispose')).toBe(1);
    expect(first.calls.at(-1)).toBe('dispose');
    expect(twoD.made).toHaveLength(1);
    expect(other.made).toHaveLength(1);
    const [second] = other.made;
    expect(second.canvas).toBe(canvas());
    expect(second.calls[0]).toBe('resize');
    expect(second.resizedTo.at(-1)).toEqual({ scale: 0.5, pixelRatio: 2 });
    expect(countOf(second, 'draw')).toBeGreaterThanOrEqual(10);

    // The map goes: its renderer is disposed of, once, and asked nothing more.
    view.unmount();
    await wait(1000);
    expect(countOf(second, 'dispose')).toBe(1);
    expect(second.calls.at(-1)).toBe('dispose');
    expect(other.made).toHaveLength(1);
  });

  it("[FR-M5] the selected service's node has a 3 px border in the primary colour and a pressed button", async () => {
    stubMapArea(1000);
    stubDevicePixelRatio(1);
    const { store, now } = await chosenProject();
    const selections: string[] = [];
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = renderMap(store, now, { selectedService: 'web', onSelectService: (service) => selections.push(service) });
    await wait(0);

    // web is selected: its border is 3 px wide in the theme's primary colour, and its button is pressed.
    const frame = await nextFrame();
    expect(borderOf(frame, nodeOf('web'))).toEqual({ colour: canvasColour(view.theme().palette.primary.main), width: 3 });
    for (const node of LAYOUT.nodes.filter(({ service }) => service !== 'web')) {
      expect(borderOf(frame, node).width, node.service).toBe(1);
      expect(nodeButton(node.service)).toHaveAttribute('aria-pressed', 'false');
    }
    expect(nodeButton('web')).toHaveAttribute('aria-pressed', 'true');

    // A click on api's node, Enter and Space on db's button: each selects its service.
    await user.click(nodeButton('api'));
    act(() => nodeButton('db').focus());
    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    expect(selections).toEqual(['api', 'db', 'db']);
  });

  it('[FR-M6] the legend text is present', async () => {
    stubMapArea(1000);
    const { store, now } = await chosenProject();
    renderMap(store, now);

    // Under the map.
    const legend = screen.getByText(LEGEND);
    expect(legend).toBeVisible();
    expect(canvas().compareDocumentPosition(legend) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('[NFR-4] the Tab key reaches each node in the layout\'s order; no axe violations', async () => {
    stubMapArea(1000);
    const { store, now } = await chosenProject();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { container } = renderMap(store, now, { selectedService: 'api' });
    await wait(0);

    // The "Map view" switch above the map comes first (FR-M7), then each node.
    for (const name of ['2D', '3D']) {
      await user.tab();
      expect(within(screen.getByRole('group', { name: 'Map view' })).getByRole('button', { name })).toHaveFocus();
    }
    for (const node of LAYOUT.nodes) {
      await user.tab();
      expect(nodeButton(node.service)).toHaveFocus();
    }

    // axe waits on real timers.
    vi.useRealTimers();
    expect(await axe(container)).toHaveNoViolations();
  });
});

// ---- On the app's Map tab ------------------------------------------------------------------------------------------

describe('MapView in the app', () => {
  afterEach(() => {
    disposeStores();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('[FR-M5] activating a node (click or keyboard via its accessible button) selects the service and offers the log peek', async () => {
    stubMapArea(1000);
    // cache is scaled to two containers.
    const { store, now } = await storeOnFixtures({ fixtures: await withSecondCache(), storage: memoryStorage(PROJECT) });
    await store.start();
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
    const user = userEvent.setup();
    render(<App store={store} now={now} />);
    await user.click(screen.getByRole('tab', { name: 'Map' }));
    const map = screen.getByRole('tabpanel', { name: 'Map' });

    // Nothing is selected at first.
    for (const button of nodeButtons()) expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(within(map).queryByText(/^Selected:/)).not.toBeInTheDocument();

    // A click on api's node selects api, and offers the log peek of its container.
    await user.click(nodeButton('api'));
    expect(nodeButton('api')).toHaveAttribute('aria-pressed', 'true');
    expect(within(map).getByText('Selected: api')).toBeVisible();
    await user.click(within(map).getByRole('button', { name: 'Logs of api' }));
    const peek = await screen.findByRole('dialog', { name: new RegExp(demo('api').name) });
    expect(await within(peek).findByText('No log lines.')).toBeVisible();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // Enter on web's button selects web instead.
    act(() => nodeButton('web').focus());
    await user.keyboard('{Enter}');
    expect(nodeButton('web')).toHaveAttribute('aria-pressed', 'true');
    expect(nodeButton('api')).toHaveAttribute('aria-pressed', 'false');
    expect(within(map).getByText('Selected: web')).toBeVisible();

    // Space on cache's selects cache, which offers the peek of each of its containers.
    act(() => nodeButton('cache').focus());
    await user.keyboard(' ');
    expect(nodeButton('cache')).toHaveAttribute('aria-pressed', 'true');
    expect(within(map).getByText('Selected: cache')).toBeVisible();
    expect(within(map).getByRole('button', { name: 'Logs of cache #1' })).toBeVisible();
    expect(within(map).getByRole('button', { name: 'Logs of cache #2' })).toBeVisible();
    expect(within(map).queryByRole('button', { name: 'Logs of web' })).not.toBeInTheDocument();

    // In the timeline, cache's entry is the current one, scrolled into view.
    await user.click(screen.getByRole('tab', { name: 'Timeline' }));
    const services = within(screen.getByRole('tabpanel', { name: 'Timeline' })).getByRole('list', { name: 'Services' });
    const entry = (service: string): HTMLElement => within(services).getByRole('listitem', { name: service });
    expect(entry('cache')).toHaveAttribute('aria-current', 'true');
    for (const other of Object.keys(PHASES).filter((service) => service !== 'cache')) {
      expect(entry(other), other).not.toHaveAttribute('aria-current');
    }
    expect(scrolled.mock.contexts).toContain(entry('cache'));
  });

  it('[FR-M5] choosing another project clears the selection', async () => {
    stubMapArea(1000);
    const { store, now } = await storeOnFixtures({ fixtures: await withOtherProject(), storage: memoryStorage(PROJECT) });
    await store.start();
    const user = userEvent.setup();
    render(<App store={store} now={now} />);
    await user.click(screen.getByRole('tab', { name: 'Map' }));
    await user.click(nodeButton('api'));
    expect(nodeButton('api')).toHaveAttribute('aria-pressed', 'true');

    // wwis-other: its one service, not selected.
    await act(async () => {
      await store.select(OTHER_PROJECT);
    });
    const map = screen.getByRole('tabpanel', { name: 'Map' });
    expect(nodeButtons()).toHaveLength(1);
    expect(nodeButton('cache')).toHaveAttribute('aria-pressed', 'false');
    expect(within(map).queryByText(/^Selected:/)).not.toBeInTheDocument();

    // Back to wwis-demo: api isn't selected any more.
    await act(async () => {
      await store.select(PROJECT);
    });
    for (const button of nodeButtons()) expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(within(map).queryByText(/^Selected:/)).not.toBeInTheDocument();
  });
});

