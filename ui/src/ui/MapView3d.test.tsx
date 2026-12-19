// The map in 3D (FR-M7, FR-M10–FR-M12, FR-M4, NFR-4; ADR-0013, ADR-0014): the "Map view" switch above the map, the 3D
// view's code loaded the first time 3D is chosen, the services list beside the view, the view's buttons, and the 2D map
// in its place where WebGL can't start or is lost. It reads the real project store on the fake gateway and the wwis-net
// set (src/test/storeOnFixtures.ts): the networks demo, with three floors (spec §10).
//
// jsdom has no WebGL, so, as ADR-0014 says, the map is given a stand-in for Three.js's WebGLRenderer, which records the
// THREE.Scene and camera it is asked to render and touches no GPU, or one that throws, as Three.js's does without a
// WebGL 2 context. Everything else is the real code: the map loads the real 3D renderer with import(), and the tests
// read the real scene it renders, whose objects carry their `part` and `service` in userData (threeRenderer.ts).
//
// Vitest's fake timers move the clock that the store and the map read, and run requestAnimationFrame every 16 ms. The
// 3D view's code arrives by itself: `loaded` waits for the import() that choosing 3D starts. jsdom lays nothing out, so
// the width of the map's area comes from a stand-in ResizeObserver, and where things are is read from the styles the
// page computes. The choice of view is kept in jsdom's localStorage, which is emptied after each test.
import { DockerMuiV6ThemeProvider } from '@docker/docker-mui-theme';
import { decomposeColor, useTheme, type Theme } from '@mui/material/styles';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import App from '../App';
import { layoutProject3d } from '../domain/layout3d';
import type { Phase } from '../domain/types';
import type { ProjectStore } from '../state/projectStore';
import metaRaw from '../test/fixtures/wwis-net/meta.json?raw';
import { disposeStores, memoryStorage, storeOnFixtures } from '../test/storeOnFixtures';
import { firstView } from './mapCamera3d';
import { MapView } from './MapView';
import { phaseColour } from './phaseColour';
import type { WebGLRendererLike } from './threeRenderer';

const PROJECT = 'wwis-net';
/** The end of the wwis-net capture: the store and the fake answer as Docker did then. */
const END_MS = (JSON.parse(metaRaw) as { untilSec: number }).untilSec * 1000;
/** The networks demo's services in the order of the 3D layout's blocks (spec §7, "3D map layout"). */
const ORDER = ['cache', 'api', 'metrics', 'proxy', 'db', 'shop'];
/** Each service's current phase at the end of the capture (spec §10, A13). */
const PHASES: Record<string, Phase> = {
  cache: 'healthy',
  api: 'running',
  metrics: 'running',
  proxy: 'running',
  db: 'healthy',
  shop: 'exited',
};
/** Each service's name on the map (FR-M3), with the capture's stats sample: its 2D button's, and its list button's. */
const NAMES: Record<string, string> = {
  cache: 'cache, healthy, no ports, CPU 0.3 %, memory 10 MiB',
  api: 'api, running, no ports, CPU 0.0 %, memory 816 KiB, also on wwis-net_data, depends on cache (service_healthy) and db (service_healthy)',
  metrics: 'metrics, running, no ports, CPU 0.0 %, memory 1.4 MiB, also on wwis-net_data and wwis-net_edge',
  proxy: 'proxy, running, no ports, CPU 0.0 %, memory 21.3 MiB, also on wwis-net_edge, depends on api (service_started)',
  db: 'db, healthy, no ports, CPU 0.0 %, memory 5.7 MiB',
  shop: 'shop, exited, no ports, no stats, depends on api (service_started)',
};
/** The time between two animation frames under Vitest's fake timers, and between two stats samples (§8, "Stats"). */
const FRAME_MS = 16;
const INTERVAL_MS = 2000;

const LOADING = 'Loading the 3D view…';
const HINT = 'Drag to rotate · Scroll to zoom · Click a block to select it';
/** FR-M6, and what the legend adds under the 3D view (FR-M9). */
const LEGEND = 'Arrows show dependencies, not traffic. Docker reports network use per container, not between containers.';
const FLOORS = 'Each floor is a network. A pillar joins a service to its other networks.';
const NO_WEBGL = "The 3D view needs WebGL, which isn't available here, so the map is shown in 2D.";
/** The view's buttons, in their three groups' order (FR-M10). */
const MOVES = ['Zoom in', 'Zoom out', 'Rotate left', 'Rotate right', 'Tilt up', 'Tilt down', 'Reset view'];

// ---- The store, the clock and the page -----------------------------------------------------------------------------

/** A started store on the fake gateway with wwis-net restored as selected and its history read (FR-P3, FR-T5). */
async function chosenProject() {
  const found = await storeOnFixtures({ fixtures: PROJECT, storage: memoryStorage(PROJECT), startMs: END_MS });
  await found.store.start();
  expect(found.store.getSnapshot().selected).toBe(PROJECT);
  return found;
}

/** Moves the clock, and the timers that read it, `ms` on. */
async function wait(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(Math.max(ms, 0));
  });
}

/** Lets the 3D view's code arrive: waits for the import() that choosing 3D starts, and what the map does with it. */
async function loaded(): Promise<void> {
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}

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
    resize(next) {
      areaWidth = next;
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

/** The user's preferences, as the page's media queries read them: dark mode, reduced motion. */
function stubPreferences({ dark = false, reducedMotion = false }: { dark?: boolean; reducedMotion?: boolean }): void {
  vi.stubGlobal(
    'matchMedia',
    (query: string): MediaQueryList =>
      ({
        matches:
          (dark && query.includes('prefers-color-scheme') && query.includes('dark')) ||
          (reducedMotion && query.includes('prefers-reduced-motion') && query.includes('reduce')),
        media: query,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }) as MediaQueryList,
  );
}

// ---- WebGL -----------------------------------------------------------------------------------------------------------

/**
 * Stands in for Three.js's WebGLRenderer, which needs a GPU (ADR-0014): it records what it is asked to do, and sizes the
 * canvas as Three.js's does.
 */
class StandInWebGLRenderer {
  readonly renders: { scene: THREE.Scene; camera: THREE.PerspectiveCamera }[] = [];
  /** The drawing buffer's sizes it was given, in device pixels. */
  readonly sizes: [number, number][] = [];
  disposed = 0;
  /** The canvas it was made for. */
  readonly canvas: HTMLCanvasElement;
  /** The size it keeps, and its pixel ratio, as Three.js's does: the canvas's size when it was made, and 1. */
  private size: [number, number];
  private pixelRatio = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.size = [canvas.width, canvas.height];
  }

  render(scene: THREE.Object3D, camera: THREE.Camera): void {
    // What WebGLRenderer does first: it brings the world matrices of the scene, and of a camera outside it, up to date.
    if (scene.matrixWorldAutoUpdate) scene.updateMatrixWorld();
    if (camera.parent === null && camera.matrixWorldAutoUpdate) camera.updateMatrixWorld();
    if (!(scene instanceof THREE.Scene) || !(camera instanceof THREE.PerspectiveCamera)) {
      throw new Error('the 3D view renders a THREE.Scene with a perspective camera');
    }
    this.renders.push({ scene, camera });
  }

  /** As Three.js's: keeps the size, and gives the canvas that many device pixels, and that CSS size unless told not to. */
  setSize(width: number, height: number, updateStyle = true): void {
    this.sizes.push([width, height]);
    this.size = [width, height];
    this.canvas.width = Math.floor(width * this.pixelRatio);
    this.canvas.height = Math.floor(height * this.pixelRatio);
    if (updateStyle) {
      this.canvas.style.width = `${width}px`;
      this.canvas.style.height = `${height}px`;
    }
  }

  /** As Three.js's: sizes the canvas again, from the size it keeps. */
  setPixelRatio(value: number): void {
    this.pixelRatio = value;
    this.setSize(...this.size, false);
  }

  dispose(): void {
    this.disposed += 1;
  }
}

/** Makes a stand-in WebGLRenderer for each canvas it is given, and keeps them, in order. */
function standInWebGL() {
  const made: StandInWebGLRenderer[] = [];
  return {
    made,
    create: (canvas: HTMLCanvasElement): WebGLRendererLike => {
      const renderer = new StandInWebGLRenderer(canvas);
      made.push(renderer);
      return renderer;
    },
  };
}

/** Three.js's WebGLRenderer where no WebGL 2 context can be had: it throws. */
const noWebGL = (): WebGLRendererLike => {
  throw new Error('THREE.WebGLRenderer: Error creating WebGL context.');
};

// ---- Rendering -----------------------------------------------------------------------------------------------------

interface MapOptions {
  /** The Map tab is shown: true unless said otherwise. */
  active?: boolean;
  /** The service selected at first. */
  selected?: string;
  createWebGLRenderer?: (canvas: HTMLCanvasElement) => WebGLRendererLike;
}

/**
 * The map of the store's project in the page, which keeps the service selected on it as the app does (FR-M5); `show`
 * shows or hides its tab, and `theme` is the theme it is drawn with.
 */
function renderMap(store: ProjectStore, now: () => number, { active = true, selected, createWebGLRenderer }: MapOptions = {}) {
  let theme: Theme | undefined;
  function SelectingMap({ shown }: { shown: boolean }) {
    theme = useTheme();
    const [selectedService, selectService] = useState(selected);
    return (
      <MapView
        store={store}
        now={now}
        active={shown}
        selectedService={selectedService}
        onSelectService={selectService}
        createWebGLRenderer={createWebGLRenderer}
      />
    );
  }
  const ui = (shown: boolean) => (
    <DockerMuiV6ThemeProvider>
      <SelectingMap shown={shown} />
    </DockerMuiV6ThemeProvider>
  );
  const view = render(ui(active));
  return {
    ...view,
    show: (shown: boolean) => view.rerender(ui(shown)),
    theme: (): Theme => {
      if (theme === undefined) throw new Error('the map was drawn without a theme');
      return theme;
    },
  };
}

const viewSwitch = (): HTMLElement => screen.getByRole('group', { name: 'Map view' });
const viewButton = (name: '2D' | '3D'): HTMLElement => within(viewSwitch()).getByRole('button', { name });
const serviceList = (): HTMLElement => screen.getByRole('list', { name: 'Services on the map' });
/** The buttons of the services on the map: over the nodes in 2D, in the list in 3D. */
const serviceButtons = (): HTMLElement[] => within(serviceList()).getAllByRole('button');
/** A service's button: its name starts with the service's. */
const serviceButton = (service: string): HTMLElement =>
  within(serviceList()).getByRole('button', { name: new RegExp(`^${service}, `) });
const moveButton = (name: string): HTMLElement => screen.getByRole('button', { name });

/** Chooses 3D, lets its code arrive, and lets the view draw its first frames. */
async function choose3d(): Promise<void> {
  fireEvent.click(viewButton('3D'));
  await loaded();
  await wait(2 * FRAME_MS);
}

/** Whether `b` comes after `a` in the page. */
const follows = (a: Node, b: Node): boolean => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

/** The nearest element that holds both. */
function commonParent(a: Element, b: Element): HTMLElement {
  let parent = a.parentElement;
  while (parent !== null && !parent.contains(b)) parent = parent.parentElement;
  if (parent === null) throw new Error('the two elements share no parent');
  return parent;
}

/** A CSS colour as the page computes it. */
function computedColour(css: string): string {
  const probe = document.createElement('div');
  probe.style.backgroundColor = css;
  document.body.append(probe);
  const { backgroundColor } = getComputedStyle(probe);
  probe.remove();
  return backgroundColor;
}

/** The background colours of an element's descendants, as the page computes them. */
const backgroundsIn = (element: HTMLElement): string[] =>
  Array.from(element.querySelectorAll('*'), (child) => getComputedStyle(child).backgroundColor);

/** The text of the tooltip an element shows while the pointer is over it, which goes once the pointer leaves. */
async function tooltipOf(element: HTMLElement): Promise<string | null> {
  fireEvent.mouseEnter(element);
  await wait(500);
  const text = screen.queryByRole('tooltip')?.textContent ?? null;
  fireEvent.mouseLeave(element);
  // The tooltip closes after the leave is rendered, which act() does once it ends; then it fades out.
  await wait(0);
  await wait(1000);
  expect(screen.queryByRole('tooltip'), 'the tooltip goes once the pointer leaves').not.toBeInTheDocument();
  return text;
}

/** The texts the 2D map draws in its next frame: the map's one canvas, with a 2D context. */
async function textsOfNext2dFrame(): Promise<string[]> {
  const canvases = document.querySelectorAll('canvas');
  expect(canvases, 'the map has one canvas').toHaveLength(1);
  const ctx = canvases[0].getContext('2d');
  if (ctx === null) throw new Error("the 2D map's canvas has no 2D context");
  ctx.__clearEvents();
  await wait(FRAME_MS);
  return ctx.__getEvents().flatMap(({ type, props }) => (type === 'fillText' ? [String(props.text)] : []));
}

/** The 2D map is shown: its buttons lie over its nodes, and its canvas draws each service. */
async function expect2dMap(): Promise<void> {
  expect(serviceButtons()).toHaveLength(ORDER.length);
  for (const button of serviceButtons()) expect(button).toHaveStyle({ position: 'absolute' });
  expect(await textsOfNext2dFrame()).toEqual(expect.arrayContaining(ORDER));
  expect(screen.queryByText(HINT)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Zoom in' })).not.toBeInTheDocument();
}

// ---- The 3D scene ----------------------------------------------------------------------------------------------------

interface Frame {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
}

/** The last frame a stand-in was asked to render, its camera's matrices up to date. */
function lastFrame(webgl: StandInWebGLRenderer): Frame {
  const frame = webgl.renders.at(-1);
  if (frame === undefined) throw new Error('the 3D view has rendered no frame');
  frame.camera.updateMatrixWorld();
  return frame;
}

/** The drawn objects of a part of the scene (threeRenderer.ts tags each with its part and its service). */
function drawnParts(scene: THREE.Object3D, part: string): THREE.Object3D[] {
  const found: THREE.Object3D[] = [];
  scene.traverseVisible((object) => {
    if ((object.userData as { part?: string }).part === part) found.push(object);
  });
  return found;
}

const serviceOf = (object: THREE.Object3D): string => (object.userData as { service: string }).service;

/** The services drawn as blocks, by name. */
const blocksOf = (scene: THREE.Scene): string[] => drawnParts(scene, 'block').map(serviceOf).sort();

/** The blocks outlined, each with its outline's colour as Three.js holds it, in hex. */
function outlinesOf(scene: THREE.Scene): { service: string; colour: string }[] {
  return drawnParts(scene, 'outline').map((outline) => ({
    service: serviceOf(outline),
    colour: ((outline as THREE.Mesh).material as THREE.MeshBasicMaterial).color.getHexString(),
  }));
}

/** A theme's CSS colour as Three.js holds it once set: its red, green and blue, without its alpha, in hex. */
function threeColour(css: string): string {
  const { type, values } = decomposeColor(css);
  if (!type.startsWith('rgb')) throw new Error(`a theme colour that isn't RGB: ${css}`);
  return new THREE.Color().setRGB(values[0] / 255, values[1] / 255, values[2] / 255, THREE.SRGBColorSpace).getHexString();
}

/** A canvas's size in CSS pixels, from its style. */
const cssSizeOf = (canvas: HTMLCanvasElement): { width: number; height: number } => ({
  width: parseFloat(canvas.style.width),
  height: parseFloat(canvas.style.height),
});

/** Where the centre of the top of a service's block is in the view, in CSS pixels from the canvas's top left corner. */
function blockTopOnScreen({ scene, camera }: Frame, service: string, canvas: HTMLCanvasElement): { x: number; y: number } {
  const block = drawnParts(scene, 'block').find((object) => serviceOf(object) === service);
  if (block === undefined) throw new Error(`no block is drawn for ${service}`);
  const box = new THREE.Box3().setFromObject(block);
  const top = new THREE.Vector3((box.min.x + box.max.x) / 2, box.max.y, (box.min.z + box.max.z) / 2).project(camera);
  const { width, height } = cssSizeOf(canvas);
  return { x: ((top.x + 1) / 2) * width, y: ((1 - top.y) / 2) * height };
}

/** Dispatches a mouse's pointer event on the canvas, at a point of the view. */
function pointer(canvas: HTMLCanvasElement, type: string, at: { x: number; y: number }, init: PointerEventInit = {}): void {
  const { left, top } = canvas.getBoundingClientRect();
  act(() => {
    canvas.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true,
        clientX: left + at.x,
        clientY: top + at.y,
        button: 0,
        buttons: 0,
        ...init,
      }),
    );
  });
}

const degrees =(angle: number): number => (angle * 180) / Math.PI;

/** Where the camera is seen from a point of the world: its angles in degrees and its distance (spec §7, "3D camera"). */
function viewAround(camera: THREE.Camera, target: THREE.Vector3): { azimuth: number; elevation: number; distance: number } {
  const offset = camera.getWorldPosition(new THREE.Vector3()).sub(target);
  return {
    azimuth: degrees(Math.atan2(offset.x, offset.z)),
    elevation: degrees(Math.atan2(offset.y, Math.hypot(offset.x, offset.z))),
    distance: offset.length(),
  };
}

/** FR-M10: the view is ¾ as high as it is wide, between 360 and 640 px. */
const heightFor = (width: number): number => Math.min(640, Math.max(360, (3 / 4) * width));

// ---- The map in 3D -------------------------------------------------------------------------------------------------

describe('MapView in 3D', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    disposeStores();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  // The first test of the file to choose 3D: until it does, the 3D view's code isn't loaded.
  it('[FR-M7] choosing 3D shows "Loading the 3D view…" as a status, then the 3D view; the choice is remembered, and storage errors are ignored', async () => {
    stubMapArea(1000);
    stubDevicePixelRatio(1);
    const { store, now } = await chosenProject();
    const webgl = standInWebGL();
    const first = renderMap(store, now, { createWebGLRenderer: webgl.create });
    await wait(0);
    expect(viewButton('2D')).toHaveAttribute('aria-pressed', 'true');

    // 3D is chosen at once; until its code is there, a spinner and the text say so, as a status, and no view is made.
    fireEvent.click(viewButton('3D'));
    expect(viewButton('3D')).toHaveAttribute('aria-pressed', 'true');
    expect(viewButton('2D')).toHaveAttribute('aria-pressed', 'false');
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent(LOADING);
    expect(within(status).getByRole('progressbar', { hidden: true })).toBeInTheDocument();
    expect(webgl.made).toHaveLength(0);

    // Then the 3D view: a canvas of its own, hidden from assistive technology, on which the project's blocks are
    // rendered at each frame; the services list, the view's buttons and the hint.
    await loaded();
    await wait(10 * FRAME_MS);
    expect(screen.queryByText(LOADING)).not.toBeInTheDocument();
    expect(webgl.made).toHaveLength(1);
    const [made] = webgl.made;
    expect(document.querySelectorAll('canvas')).toHaveLength(1);
    expect(made.canvas).toBeInTheDocument();
    expect(made.canvas).toHaveAttribute('aria-hidden', 'true');
    expect(made.renders.length).toBeGreaterThanOrEqual(10);
    expect(blocksOf(lastFrame(made).scene)).toEqual([...ORDER].sort());
    expect(serviceButtons()).toHaveLength(ORDER.length);
    for (const name of MOVES) expect(moveButton(name)).toBeVisible();
    expect(screen.getByText(HINT)).toBeVisible();

    // The code is loaded once: 2D, then 3D again, makes a new view at once.
    fireEvent.click(viewButton('2D'));
    fireEvent.click(viewButton('3D'));
    expect(screen.queryByText(LOADING)).not.toBeInTheDocument();
    expect(webgl.made).toHaveLength(2);
    first.unmount();

    // The next visit's map starts in 3D.
    const again = standInWebGL();
    const second = renderMap(store, now, { createWebGLRenderer: again.create });
    await loaded();
    await wait(10 * FRAME_MS);
    expect(viewButton('3D')).toHaveAttribute('aria-pressed', 'true');
    expect(again.made).toHaveLength(1);
    expect(again.made[0].renders.length).toBeGreaterThan(0);

    // 2D is remembered as well.
    fireEvent.click(viewButton('2D'));
    second.unmount();
    const third = renderMap(store, now, { createWebGLRenderer: again.create });
    await wait(10 * FRAME_MS);
    expect(viewButton('2D')).toHaveAttribute('aria-pressed', 'true');
    expect(again.made).toHaveLength(1);
    // 3D is the choice kept from here.
    fireEvent.click(viewButton('3D'));
    third.unmount();

    // Storage that fails to read and to store: the map starts in 2D, and 3D can be chosen; nothing is stored, so the
    // next map, with storage that works again, starts with the choice kept before, 3D.
    const insecure = () => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    };
    const reads = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(insecure);
    const writes = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(insecure);
    const failing = standInWebGL();
    const fourth = renderMap(store, now, { createWebGLRenderer: failing.create });
    await wait(0);
    expect(viewButton('2D')).toHaveAttribute('aria-pressed', 'true');
    await choose3d();
    expect(failing.made).toHaveLength(1);
    expect(failing.made[0].renders.length).toBeGreaterThan(0);
    fireEvent.click(viewButton('2D'));
    await wait(FRAME_MS);
    expect(reads).toHaveBeenCalled();
    expect(writes).toHaveBeenCalled();
    fourth.unmount();
    reads.mockRestore();
    writes.mockRestore();
    const fifth = renderMap(store, now, { createWebGLRenderer: failing.create });
    await wait(0);
    expect(viewButton('3D')).toHaveAttribute('aria-pressed', 'true');
    fifth.unmount();

    // A page where even reaching localStorage throws: the same.
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(insecure);
    const sandboxed = standInWebGL();
    renderMap(store, now, { createWebGLRenderer: sandboxed.create });
    await wait(0);
    expect(viewButton('2D')).toHaveAttribute('aria-pressed', 'true');
    await choose3d();
    expect(sandboxed.made).toHaveLength(1);
    expect(sandboxed.made[0].renders.length).toBeGreaterThan(0);
  });

  it('[FR-M7] switching keeps the selected service, and the Selected row and the legend stay', async () => {
    stubMapArea(1000);
    stubDevicePixelRatio(1);
    const { store, now } = await chosenProject();
    const webgl = standInWebGL();
    const view = renderMap(store, now, { selected: 'api', createWebGLRenderer: webgl.create });
    await wait(0);

    /** api is selected, and under the map's canvas are its Selected row with its Logs button, and the legend. */
    const expectApiSelected = (): void => {
      for (const service of ORDER) {
        expect(serviceButton(service), service).toHaveAttribute('aria-pressed', String(service === 'api'));
      }
      const canvas = document.querySelector('canvas');
      if (canvas === null) throw new Error('the map has no canvas');
      const row = screen.getByText('Selected: api');
      expect(row).toBeVisible();
      expect(follows(canvas, row)).toBe(true);
      expect(screen.getByRole('button', { name: 'Logs of api' })).toBeVisible();
      const legend = screen.getByText(LEGEND, { exact: false });
      expect(legend).toBeVisible();
      expect(follows(canvas, legend)).toBe(true);
    };

    // In 2D.
    expectApiSelected();
    expect(screen.queryByText(FLOORS, { exact: false })).not.toBeInTheDocument();

    // In 3D: the same, the legend says what the floors and pillars are, and api's block is outlined in the primary
    // colour.
    await choose3d();
    expectApiSelected();
    const floors = screen.getByText(FLOORS, { exact: false });
    expect(floors).toBeVisible();
    expect(follows(webgl.made[0].canvas, floors)).toBe(true);
    expect(outlinesOf(lastFrame(webgl.made[0]).scene)).toEqual([
      { service: 'api', colour: threeColour(view.theme().palette.primary.main) },
    ]);

    // Back in 2D.
    fireEvent.click(viewButton('2D'));
    await wait(FRAME_MS);
    expectApiSelected();
    expect(screen.queryByText(FLOORS, { exact: false })).not.toBeInTheDocument();
  });

  it("[FR-M11] the list \"Services on the map\" has a button per service in the 3D layout's order, named as FR-M3 says, pressed for the selected one; activating one selects it", async () => {
    stubMapArea(1000);
    stubDevicePixelRatio(1);
    const { store, now } = await chosenProject();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const webgl = standInWebGL();
    const view = renderMap(store, now, { createWebGLRenderer: webgl.create });
    await wait(0);

    // In 2D, the button over each node has the service's name (FR-M3).
    for (const service of ORDER) expect(serviceButton(service)).toHaveAccessibleName(NAMES[service]);

    // In 3D, a visible list with a button for each service, in the 3D layout's order, with the same name; none pressed.
    await choose3d();
    const buttons = serviceButtons();
    expect(buttons).toHaveLength(ORDER.length);
    buttons.forEach((button, i) => {
      expect(button).toHaveAccessibleName(NAMES[ORDER[i]]);
      expect(button).toHaveAttribute('aria-pressed', 'false');
    });
    // Each shows the service's name and, under it, its phase in words, beside a dot in the phase's colour.
    const theme = view.theme();
    for (const service of ORDER) {
      const button = serviceButton(service);
      const name = within(button).getByText(service);
      const phase = within(button).getByText(PHASES[service]);
      expect(name).toBeVisible();
      expect(phase).toBeVisible();
      expect(follows(name, phase), `${service}'s phase is under its name`).toBe(true);
      expect(backgroundsIn(button), `${service}'s dot`).toContain(computedColour(phaseColour(theme, PHASES[service])));
    }

    /** Only `selected`'s button is pressed, and its Selected row and Logs button are under the map (FR-M5). */
    const expectSelected = (selected: string): void => {
      for (const service of ORDER) {
        expect(serviceButton(service), service).toHaveAttribute('aria-pressed', String(service === selected));
      }
      expect(screen.getByText(`Selected: ${selected}`)).toBeVisible();
      expect(screen.getByRole('button', { name: `Logs of ${selected}` })).toBeVisible();
    };

    // A click on api's button selects api.
    await user.click(serviceButton('api'));
    expectSelected('api');
    // Enter on db's selects db, and Space keeps it.
    act(() => serviceButton('db').focus());
    await user.keyboard('{Enter}');
    expectSelected('db');
    await user.keyboard(' ');
    expectSelected('db');

    // A click on shop's block selects shop too, whose block is then outlined in the primary colour.
    await wait(FRAME_MS);
    const [made] = webgl.made;
    const shop = blockTopOnScreen(lastFrame(made), 'shop', made.canvas);
    pointer(made.canvas, 'pointerdown', shop, { buttons: 1 });
    pointer(made.canvas, 'pointerup', shop);
    expectSelected('shop');
    await wait(FRAME_MS);
    expect(outlinesOf(lastFrame(made).scene)).toContainEqual({ service: 'shop', colour: threeColour(theme.palette.primary.main) });
  });

  it('[FR-M11] the list sits beside the view, and above it in an area narrower than 600 px', async () => {
    const area = stubMapArea(1000);
    stubDevicePixelRatio(2);
    const { store, now } = await chosenProject();
    const webgl = standInWebGL();
    renderMap(store, now, { createWebGLRenderer: webgl.create });
    await choose3d();
    const [made] = webgl.made;

    /** The list and the view in an area `width` px wide: on its left or above it, and the view's size. */
    const expectLayout = async (width: number, where: 'beside' | 'above'): Promise<void> => {
      const what = `in ${width} px, ${where}`;
      area.resize(width);
      await wait(FRAME_MS);
      // The same view, told its new size.
      expect(webgl.made, what).toHaveLength(1);
      const { canvas } = made;
      expect(made.sizes.at(-1), `${what}: the drawing buffer`).toEqual([canvas.width, canvas.height]);

      const list = serviceList();
      expect(getComputedStyle(commonParent(list, canvas)).flexDirection, what).toBe(where === 'beside' ? 'row' : 'column');
      expect(follows(list, canvas), `${what}: the list comes first`).toBe(true);
      // The view is as wide as its area beside the list, ¾ as high as wide, between 360 and 640 px, at 2 device pixels
      // for each CSS pixel.
      const size = cssSizeOf(canvas);
      if (where === 'beside') {
        expect(size.width, `${what}: the view's width`).toBeLessThan(width);
        expect(size.width, `${what}: the view's width`).toBeGreaterThan(0);
      } else {
        expect(size.width, `${what}: the view's width`).toBe(width);
      }
      expect(size.height, `${what}: the view's height`).toBeCloseTo(heightFor(size.width), 6);
      expect(canvas.width, `${what}: device pixels across`).toBe(Math.round(2 * size.width));
      expect(canvas.height, `${what}: device pixels down`).toBe(Math.round(2 * size.height));
      // The list scrolls when it is taller than the view.
      expect(parseFloat(getComputedStyle(list).maxHeight), `${what}: the list's height`).toBeCloseTo(size.height, 6);
      expect(getComputedStyle(list).overflowY, `${what}: the list scrolls`).toBe('auto');
    };

    await expectLayout(1000, 'beside');
    await expectLayout(2000, 'beside');
    await expectLayout(600, 'beside');
    await expectLayout(599, 'above');
    await expectLayout(480, 'above');
    await expectLayout(400, 'above');
    await expectLayout(1000, 'beside');
  });

  it('[FR-M7] 3D remembered, made before its area is measured, draws at the size the area then gives it', async () => {
    // 3D is remembered, and the map's tab is hidden: its area is 0 px wide, as a hidden element's is.
    window.localStorage.setItem('wwis.mapView', '3d');
    const area = stubMapArea(0);
    stubDevicePixelRatio(2);
    const { store, now } = await chosenProject();
    const webgl = standInWebGL();
    const view = renderMap(store, now, { active: false, createWebGLRenderer: webgl.create });

    // The tab is shown, and the 3D view's code arrives before the area is measured: the view is made 0 px wide.
    view.show(true);
    await loaded();
    await wait(2 * FRAME_MS);
    const [made] = webgl.made;
    expect(made.canvas.width, 'device pixels across before the area is measured').toBe(0);

    // Once the area is measured, the view draws at its size, 2 device pixels for each CSS pixel.
    area.resize(1000);
    await wait(2 * FRAME_MS);
    const size = cssSizeOf(made.canvas);
    expect(size.width).toBeGreaterThan(0);
    expect(made.canvas.width, 'device pixels across').toBe(Math.round(2 * size.width));
    expect(made.canvas.height, 'device pixels down').toBe(Math.round(2 * size.height));
    expect(made.sizes.at(-1), 'the drawing buffer').toEqual([made.canvas.width, made.canvas.height]);
    expect(lastFrame(made).camera.aspect).toBeCloseTo(size.width / size.height, 6);
  });

  it('[FR-M11] focus on a list button outlines its block; the pointer over a block highlights its button', async () => {
    stubMapArea(1000);
    stubDevicePixelRatio(2);
    const { store, now } = await chosenProject();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const webgl = standInWebGL();
    const view = renderMap(store, now, { createWebGLRenderer: webgl.create });
    await choose3d();
    const [made] = webgl.made;
    const textColour = threeColour(view.theme().palette.text.primary);
    const outlinedNext = async () => {
      await wait(FRAME_MS);
      return outlinesOf(lastFrame(made).scene);
    };
    expect(await outlinedNext()).toEqual([]);

    // Focus on db's button outlines db's block, in the text colour; on proxy's, proxy's instead; elsewhere, none.
    act(() => serviceButton('db').focus());
    expect(await outlinedNext()).toEqual([{ service: 'db', colour: textColour }]);
    act(() => serviceButton('proxy').focus());
    expect(await outlinedNext()).toEqual([{ service: 'proxy', colour: textColour }]);
    act(() => viewButton('3D').focus());
    expect(await outlinedNext()).toEqual([]);
    act(() => viewButton('3D').blur());

    // So does the pointer over a button, until it leaves.
    await user.hover(serviceButton('cache'));
    expect(await outlinedNext()).toEqual([{ service: 'cache', colour: textColour }]);
    await user.unhover(serviceButton('cache'));
    expect(await outlinedNext()).toEqual([]);

    // The pointer over db's block: the block is outlined, and db's button looks highlighted, unlike shop's, which it
    // looked like before; off the blocks, neither.
    const background = (service: string): string => getComputedStyle(serviceButton(service)).backgroundColor;
    expect(background('db')).toBe(background('shop'));
    pointer(made.canvas, 'pointermove', blockTopOnScreen(lastFrame(made), 'db', made.canvas), { button: -1 });
    expect(await outlinedNext()).toEqual([{ service: 'db', colour: textColour }]);
    expect(background('db')).not.toBe(background('shop'));
    pointer(made.canvas, 'pointermove', { x: 1, y: 1 }, { button: -1 });
    expect(await outlinedNext()).toEqual([]);
    expect(background('db')).toBe(background('shop'));
  });

  it("[FR-M10] the view's buttons have names and tooltips, and Zoom in is disabled at the closest zoom", async () => {
    stubMapArea(1000);
    stubDevicePixelRatio(1);
    // Moves happen at once.
    stubPreferences({ reducedMotion: true });
    const { store, now } = await chosenProject();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const webgl = standInWebGL();
    renderMap(store, now, { createWebGLRenderer: webgl.create });
    await choose3d();
    const [made] = webgl.made;

    // Seven icon buttons, in their groups' order, each named and with its name as tooltip, each available at first.
    const buttons = MOVES.map(moveButton);
    for (const [i, button] of buttons.entries()) {
      expect(button.querySelector('svg'), `${MOVES[i]}'s icon`).toHaveAttribute('aria-hidden', 'true');
      expect(button, MOVES[i]).toBeEnabled();
      expect(await tooltipOf(button)).toBe(MOVES[i]);
      if (i > 0) expect(follows(buttons[i - 1], button), `${MOVES[i]} after ${MOVES[i - 1]}`).toBe(true);
    }

    // The camera, from the layout's first view (spec §7, "3D camera").
    const project = store.getSnapshot().project;
    if (project === undefined) throw new Error('no project is selected');
    const first = firstView(layoutProject3d(project), made.canvas.width / made.canvas.height);
    const target = new THREE.Vector3(first.target.x, first.target.y, -first.target.z);
    const nextView = async () => {
      await wait(FRAME_MS);
      return viewAround(lastFrame(made).camera, target);
    };
    const start = await nextView();
    expect(start.distance / first.distance).toBeCloseTo(1, 9);

    // Zoom in: 1.25 times closer each time, down to half the first distance, where Zoom in is disabled, still with its
    // tooltip, and Zoom out isn't.
    const [zoomIn, zoomOut, rotateLeft, rotateRight, tiltUp, tiltDown, reset] = buttons;
    for (const ratio of [0.8, 0.64, 0.512]) {
      await user.click(zoomIn);
      expect((await nextView()).distance / first.distance).toBeCloseTo(ratio, 9);
      expect(zoomIn).toBeEnabled();
    }
    await user.click(zoomIn);
    expect((await nextView()).distance / first.distance).toBeCloseTo(0.5, 9);
    expect(zoomIn).toBeDisabled();
    expect(await tooltipOf(zoomIn)).toBe('Zoom in');
    expect(zoomOut).toBeEnabled();
    await user.click(zoomOut);
    expect((await nextView()).distance / first.distance).toBeCloseTo(0.625, 9);
    expect(zoomIn).toBeEnabled();

    // Tilt down: 20°, then 15°, where it is disabled. Rotate right turns 45°. The rotations are always available.
    await user.click(tiltDown);
    expect((await nextView()).elevation).toBeCloseTo(20, 6);
    await user.click(tiltDown);
    expect((await nextView()).elevation).toBeCloseTo(15, 6);
    expect(tiltDown).toBeDisabled();
    expect(tiltUp).toBeEnabled();
    await user.click(rotateRight);
    expect((await nextView()).azimuth).toBeCloseTo(90, 6);
    expect(rotateLeft).toBeEnabled();
    expect(rotateRight).toBeEnabled();

    // Reset view: the first view again, and every move available.
    await user.click(reset);
    const back = await nextView();
    expect(back.azimuth).toBeCloseTo(45, 6);
    expect(back.elevation).toBeCloseTo(35, 6);
    expect(back.distance / first.distance).toBeCloseTo(1, 9);
    for (const [i, button] of buttons.entries()) expect(button, MOVES[i]).toBeEnabled();
  });

  it("[FR-M12] when WebGL can't start, the 2D map shows with the explanation, and 3D is disabled with it as tooltip", async () => {
    stubMapArea(1000);
    stubDevicePixelRatio(1);
    const { store, now } = await chosenProject();
    const view = renderMap(store, now, { createWebGLRenderer: noWebGL });
    await choose3d();
    await wait(10 * FRAME_MS);

    // The explanation, in an alert above the 2D map.
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(NO_WEBGL);
    expect(follows(alert, serviceList())).toBe(true);
    await expect2dMap();

    // 2D is pressed; 3D is disabled, with the explanation as its tooltip.
    expect(viewButton('2D')).toHaveAttribute('aria-pressed', 'true');
    expect(viewButton('3D')).toHaveAttribute('aria-pressed', 'false');
    expect(viewButton('3D')).toBeDisabled();
    expect(await tooltipOf(viewButton('3D'))).toBe(NO_WEBGL);

    // The remembered choice is still 3D: where WebGL works, the next visit's map shows the 3D view.
    view.unmount();
    const webgl = standInWebGL();
    renderMap(store, now, { createWebGLRenderer: webgl.create });
    await loaded();
    await wait(10 * FRAME_MS);
    expect(viewButton('3D')).toHaveAttribute('aria-pressed', 'true');
    expect(viewButton('3D')).toBeEnabled();
    expect(webgl.made).toHaveLength(1);
    expect(webgl.made[0].renders.length).toBeGreaterThan(0);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('[FR-M12] a lost WebGL context falls back the same way', async () => {
    stubMapArea(1000);
    stubDevicePixelRatio(1);
    const { store, now } = await chosenProject();
    const webgl = standInWebGL();
    const view = renderMap(store, now, { createWebGLRenderer: webgl.create });
    await choose3d();
    await wait(10 * FRAME_MS);
    const [made] = webgl.made;
    expect(made.renders.length).toBeGreaterThanOrEqual(10);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // The browser takes the context back.
    act(() => {
      made.canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    });
    await wait(10 * FRAME_MS);

    // The 3D view goes, its WebGL renderer disposed of and asked to render nothing more; the 2D map with the
    // explanation takes its place, and 3D is disabled with it as tooltip.
    expect(made.disposed).toBe(1);
    expect(made.canvas).not.toBeInTheDocument();
    const rendered = made.renders.length;
    expect(screen.getByRole('alert')).toHaveTextContent(NO_WEBGL);
    expect(follows(screen.getByRole('alert'), serviceList())).toBe(true);
    await expect2dMap();
    expect(made.renders).toHaveLength(rendered);
    expect(viewButton('2D')).toHaveAttribute('aria-pressed', 'true');
    expect(viewButton('3D')).toBeDisabled();
    expect(await tooltipOf(viewButton('3D'))).toBe(NO_WEBGL);

    // The remembered choice is still 3D.
    view.unmount();
    const next = standInWebGL();
    renderMap(store, now, { createWebGLRenderer: next.create });
    await loaded();
    await wait(10 * FRAME_MS);
    expect(viewButton('3D')).toHaveAttribute('aria-pressed', 'true');
    expect(next.made).toHaveLength(1);
    expect(next.made[0].renders.length).toBeGreaterThan(0);
  });

  it('[FR-M4] the 3D view draws only while the tab is shown, and going back to 2D disposes of it', async () => {
    stubMapArea(1000);
    stubDevicePixelRatio(1);
    const { store, now, gateway } = await chosenProject();
    const sampled = vi.spyOn(gateway, 'stats');
    const webgl = standInWebGL();
    const view = renderMap(store, now, { createWebGLRenderer: webgl.create });
    await choose3d();
    await wait(10 * FRAME_MS);
    const [made] = webgl.made;
    expect(made.renders.length).toBeGreaterThanOrEqual(10);
    expect(sampled).toHaveBeenCalled();

    // The tab is hidden: no frame is rendered and no stats are sampled.
    view.show(false);
    const rendered = made.renders.length;
    const samples = sampled.mock.calls.length;
    await wait(3 * INTERVAL_MS);
    expect(made.renders).toHaveLength(rendered);
    expect(sampled).toHaveBeenCalledTimes(samples);

    // Shown again: the same view renders again; it isn't made again.
    view.show(true);
    await wait(10 * FRAME_MS);
    expect(made.renders.length).toBeGreaterThanOrEqual(rendered + 10);
    expect(sampled.mock.calls.length).toBeGreaterThan(samples);
    expect(webgl.made).toHaveLength(1);
    expect(made.disposed).toBe(0);

    // Back to 2D: the 3D view goes with its canvas, its WebGL renderer disposed of once and asked nothing more, and the
    // 2D map draws on a canvas of its own.
    fireEvent.click(viewButton('2D'));
    await wait(FRAME_MS);
    expect(made.disposed).toBe(1);
    expect(made.canvas).not.toBeInTheDocument();
    const before2d = made.renders.length;
    expect(await textsOfNext2dFrame()).toEqual(expect.arrayContaining(ORDER));
    await wait(10 * FRAME_MS);
    expect(made.renders).toHaveLength(before2d);

    // 3D again: a new view on a new canvas, disposed of when the map goes.
    await choose3d();
    expect(webgl.made).toHaveLength(2);
    const second = webgl.made[1];
    expect(second.canvas).not.toBe(made.canvas);
    expect(second.renders.length).toBeGreaterThan(0);
    view.unmount();
    expect(second.disposed).toBe(1);

    // A map made while its tab is hidden, with 3D remembered, makes no 3D view until the tab is shown (FR-M7).
    const later = standInWebGL();
    const hidden = renderMap(store, now, { active: false, createWebGLRenderer: later.create });
    await loaded();
    await wait(1000);
    expect(viewButton('3D')).toHaveAttribute('aria-pressed', 'true');
    expect(later.made).toHaveLength(0);
    hidden.show(true);
    await loaded();
    await wait(10 * FRAME_MS);
    expect(later.made).toHaveLength(1);
    expect(later.made[0].renders.length).toBeGreaterThanOrEqual(10);
  });
});

// ---- With real timers: the app's Map tab, and axe --------------------------------------------------------------------

describe('MapView in 3D, on real timers', () => {
  afterEach(() => {
    disposeStores();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('[FR-M7] the Map tab has a "Map view" switch with 2D and 3D, each with icon and text; 2D is pressed at first', async () => {
    stubMapArea(1000);
    const { store, now } = await chosenProject();
    const user = userEvent.setup();
    render(<App store={store} now={now} />);
    await user.click(screen.getByRole('tab', { name: 'Map' }));
    const map = screen.getByRole('tabpanel', { name: 'Map' });

    // Above the map: a group of two toggle buttons, 2D and 3D, each with an icon and its text.
    const views = within(map).getByRole('group', { name: 'Map view' });
    const buttons = within(views).getAllByRole('button');
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toHaveAccessibleName('2D');
    expect(buttons[1]).toHaveAccessibleName('3D');
    for (const button of buttons) {
      expect(button.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
      expect(button).toBeVisible();
    }
    expect(follows(views, within(map).getByRole('list', { name: 'Services on the map' }))).toBe(true);
    expect(follows(views, map.querySelector('canvas') as Node)).toBe(true);

    // 2D is chosen at first, and choosing it again keeps it.
    expect(buttons[0]).toHaveAttribute('aria-pressed', 'true');
    expect(buttons[1]).toHaveAttribute('aria-pressed', 'false');
    await user.click(buttons[0]);
    expect(buttons[0]).toHaveAttribute('aria-pressed', 'true');
    expect(buttons[1]).toHaveAttribute('aria-pressed', 'false');
  });

  it('[NFR-4] no axe violations in 3D, in light and dark mode', async () => {
    stubMapArea(1000);
    for (const mode of ['light', 'dark'] as const) {
      stubPreferences({ dark: mode === 'dark' });
      const { store, now } = await chosenProject();
      const webgl = standInWebGL();
      const view = renderMap(store, now, { selected: 'api', createWebGLRenderer: webgl.create });
      fireEvent.click(viewButton('3D'));
      await loaded();
      expect(await screen.findByText(HINT)).toBeVisible();
      expect(serviceButtons()).toHaveLength(ORDER.length);
      expect(view.theme().palette.mode, mode).toBe(mode);
      expect(await axe(view.container), mode).toHaveNoViolations();
      view.unmount();
      disposeStores();
      window.localStorage.clear();
    }
  });
});
