// The Three.js renderer of the 3D map (FR-M8, FR-M9, FR-M12, NFR-3, NFR-4; ADR-0013, ADR-0014): it turns the 3D scene
// (mapScene3d) into Three.js objects and has a WebGLRenderer draw them. jsdom has no WebGL, so, as ADR-0014 says, the
// renderer is given a stand-in for its WebGLRenderer that records the scenes and cameras it is asked to render and
// touches no GPU. Everything else is the real Three.js: the tests read the real THREE.Scene that the renderer renders.
//
// The scenes are mapScene3d's on the recorded sets, read as the app reads them (src/test/recordedProject.ts), with the
// set's stats sample (§8, "Stats"). A test that needs something else changes the scene's plain data.
//
// How the tests read what the renderer draws:
// - Each object it draws carries in `userData` its `part`, and what it belongs to: a floor's `plate` and `floorName`
//   its `level`; a service's `block`, `outline`, `label`, `pillar`, `pad` and `pulse` its `service`; a dependency's
//   `arrow` (its line), `arrowHead` and `arrowLabel` its `from` and `to`. An object is drawn when it and its parents are
//   visible.
// - Positions and sizes are read in the world, from the vertices of each object's own geometry. The scene's point
//   (x, y, z) is at (x, y, −z) in the world: Three.js's z runs towards the viewer, the ground plan's z towards the back
//   (spec §7, "Axes").
// - Colours are the theme's, as Three.js holds them: without their alpha. Text is read from the canvas of its texture,
//   which vitest-canvas-mock records: the fillText calls made on it since the test last cleared it, each with the fill
//   colour in force then.
// - The camera is the one the stand-in was last asked to render with. Its views are compared with those that spec §7,
//   "3D camera", works out, and points are put on screen with it. The pointer's events are dispatched on a canvas put
//   in the page and laid out there as a browser would, since the pointer capture needs one in the page.
import type {} from '@docker/docker-mui-theme';
import { createTheme, decomposeColor, type Theme } from '@mui/material/styles';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadFixtureSet } from '../docker/fakeGateway';
import { layoutProject } from '../domain/layout';
import { layoutProject3d } from '../domain/layout3d';
import { parseStatsLine } from '../domain/stats';
import type { MapLayout3d, Phase, PhaseSpan, Project } from '../domain/types';
import type { StatsPair } from '../state/projectStore';
import { readRecordedProject } from '../test/recordedProject';
import type { MapViewport } from './mapRenderer';
import {
  mapScene3d,
  type Box3d,
  type MapInput3d,
  type MapScene3d,
  type Point3d,
  type SceneArrow,
  type SceneBlock,
} from './mapScene3d';
import { phaseColour } from './phaseColour';
import { threeRenderer } from './threeRenderer';

// FR-M8: a block's side, and its height lying flat.
const BLOCK = 112;
const DOWN_HEIGHT = 8;
/** How far above its floor a flat thing (a name, a pad, a pulse ring) may lie, so the plate doesn't cover it. */
const FLAT_LIFT = 1;
/** How close, in map units, a curve passes to the points it is drawn through, and an arrow's head to its end. */
const NEAR = 0.5;

/** The theme the app gets in light and in dark mode: the stand-in options (ADR-0010) as DockerMuiV6ThemeProvider reads them. */
const LIGHT = createTheme(globalThis.__ddMuiV6Themes.light);
const DARK = createTheme(globalThis.__ddMuiV6Themes.dark);

const VIEWPORT: MapViewport = { scale: 1, pixelRatio: 1 };

// ---- The scenes ----------------------------------------------------------------------------------------------------

/** What the map view gives the 3D scene for a recorded set, its 3D layout, and the scene at the end of the capture. */
interface Recorded {
  input: MapInput3d;
  layout: MapLayout3d;
  nowMs: number;
  scene: MapScene3d;
}

/** The recorded set `name`, read as the app reads it, with its stats sample as the latest of each container. */
async function recorded(name: string): Promise<Recorded> {
  const { project, timelines, nowMs } = await readRecordedProject(name);
  const { stats: statsLines } = await loadFixtureSet(name);
  const stats: Record<string, StatsPair> = {};
  for (const line of statsLines.split('\n')) {
    const latest = parseStatsLine(line, nowMs);
    if (latest !== null) stats[latest.containerId] = { latest };
  }
  const input: MapInput3d = { project, layout: layoutProject(project), timelines, stats, reducedMotion: false };
  const layout = layoutProject3d(project);
  return { input, layout, nowMs, scene: mapScene3d(input, layout, nowMs) };
}

function blockOf(scene: MapScene3d, service: string): SceneBlock {
  const found = scene.blocks.find((block) => block.service === service);
  if (found === undefined) throw new Error(`the scene has no block for ${service}`);
  return found;
}

/** The scene with the block of `service` changed. */
function withBlock(scene: MapScene3d, service: string, change: Partial<SceneBlock>): MapScene3d {
  blockOf(scene, service);
  return { ...scene, blocks: scene.blocks.map((block) => (block.service === service ? { ...block, ...change } : block)) };
}

/** The scene with every block changed. */
const withEveryBlock = (scene: MapScene3d, change: Partial<SceneBlock>): MapScene3d => ({
  ...scene,
  blocks: scene.blocks.map((block) => ({ ...block, ...change })),
});

/** The input with the containers of `service` in `phase` since a second before `nowMs`. */
function withPhase(input: MapInput3d, service: string, phase: Phase, nowMs: number): MapInput3d {
  const ids = new Set(input.project.services.find(({ name }) => name === service)?.containers.map(({ id }) => id));
  if (ids.size === 0) throw new Error(`the project has no containers of ${service}`);
  const spans: PhaseSpan[] = [{ phase, fromMs: nowMs - 1000 }];
  return { ...input, timelines: input.timelines.map((timeline) => (ids.has(timeline.containerId) ? { ...timeline, spans } : timeline)) };
}

/** The scene at the end of the capture when the user prefers reduced motion. */
const reducedScene = ({ input, layout, nowMs }: Recorded): MapScene3d =>
  mapScene3d({ ...input, reducedMotion: true }, layout, nowMs);

/** The scene of the recorded project with only the services `names`. */
function sceneWithOnly({ input, nowMs }: Recorded, names: string[]): MapScene3d {
  const project: Project = { ...input.project, services: input.project.services.filter(({ name }) => names.includes(name)) };
  return mapScene3d({ ...input, project, layout: layoutProject(project) }, layoutProject3d(project), nowMs);
}

// ---- The renderer --------------------------------------------------------------------------------------------------

/**
 * Stands in for Three.js's WebGLRenderer, which needs a GPU (ADR-0014): it records what it is asked to render, and sizes
 * the canvas as Three.js's does.
 */
class StandInWebGLRenderer {
  readonly renders: { scene: THREE.Object3D; camera: THREE.Camera }[] = [];
  disposed = 0;
  private readonly canvas: HTMLCanvasElement;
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
    this.renders.push({ scene, camera });
  }

  /** As Three.js's: keeps the size, and gives the canvas that many device pixels, and that CSS size unless told not to. */
  setSize(width: number, height: number, updateStyle = true): void {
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

/** Where an attached canvas is laid out in the page, in CSS pixels. */
const OFFSET = { x: 100, y: 50 };
/** The canvases put in the page, taken out after each test. */
const attachedCanvases: HTMLCanvasElement[] = [];

afterEach(() => {
  for (const canvas of attachedCanvases.splice(0)) canvas.remove();
});

/**
 * Puts the canvas in the page and lays it out at OFFSET with its CSS size, as a browser would: jsdom lays nothing out,
 * and the pointer's events need a canvas in the page.
 */
function attach(canvas: HTMLCanvasElement, pixelRatio: number): void {
  document.body.append(canvas);
  attachedCanvases.push(canvas);
  const cssWidth = () => canvas.width / pixelRatio;
  const cssHeight = () => canvas.height / pixelRatio;
  Object.defineProperties(canvas, {
    clientWidth: { configurable: true, get: cssWidth },
    clientHeight: { configurable: true, get: cssHeight },
  });
  canvas.getBoundingClientRect = () => new DOMRect(OFFSET.x, OFFSET.y, cssWidth(), cssHeight());
}

interface RendererOptions {
  /** The canvas's size in CSS pixels, and the device pixels for each. */
  width?: number;
  height?: number;
  pixelRatio?: number;
  /** In the page, for the pointer's events. */
  attached?: boolean;
  onSelectService?: (service: string) => void;
}

/**
 * A renderer for a new canvas with a stand-in WebGLRenderer, told its size as the map view tells it before its first
 * frame; `draw`, which has it draw a frame and gives the THREE.Scene it rendered; and `resize`, which gives the canvas
 * another CSS size and tells the renderer.
 */
function makeRenderer({ width = 800, height = 600, pixelRatio = 1, attached = false, onSelectService }: RendererOptions = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = width * pixelRatio;
  canvas.height = height * pixelRatio;
  if (attached) attach(canvas, pixelRatio);
  const viewport: MapViewport = { ...VIEWPORT, pixelRatio };
  const webgl = new StandInWebGLRenderer(canvas);
  const givenCanvases: HTMLCanvasElement[] = [];
  const renderer = threeRenderer(canvas, {
    createWebGLRenderer: (given: HTMLCanvasElement) => {
      givenCanvases.push(given);
      return webgl;
    },
    ...(onSelectService === undefined ? {} : { onSelectService }),
  });
  renderer.resize(viewport);
  const draw = (scene: MapScene3d, theme: Theme = LIGHT): THREE.Scene => {
    const before = webgl.renders.length;
    renderer.draw(scene, viewport, theme);
    expect(webgl.renders.length - before, 'scenes rendered in a frame').toBe(1);
    const rendered = webgl.renders[before];
    expect(rendered.camera).toBeInstanceOf(THREE.Camera);
    expect(rendered.scene).toBeInstanceOf(THREE.Scene);
    return rendered.scene as THREE.Scene;
  };
  const resize = (cssWidth: number, cssHeight: number): void => {
    canvas.width = cssWidth * pixelRatio;
    canvas.height = cssHeight * pixelRatio;
    renderer.resize(viewport);
  };
  return { canvas, webgl, renderer, draw, resize, givenCanvases };
}

// ---- Finding what it draws -----------------------------------------------------------------------------------------

type PartName =
  | 'plate'
  | 'floorName'
  | 'block'
  | 'outline'
  | 'label'
  | 'pillar'
  | 'pad'
  | 'pulse'
  | 'arrow'
  | 'arrowHead'
  | 'arrowLabel';

interface PartData {
  part?: PartName;
  level?: number;
  service?: string;
  from?: string;
  to?: string;
}

const dataOf = (object: THREE.Object3D): PartData => object.userData as PartData;

/** The drawn objects of a part whose userData has the values in `of`. */
function drawn(root: THREE.Object3D, part: PartName, of: Omit<PartData, 'part'> = {}): THREE.Object3D[] {
  const found: THREE.Object3D[] = [];
  root.traverseVisible((object) => {
    const data = dataOf(object);
    if (data.part === part && Object.entries(of).every(([key, value]) => data[key as keyof PartData] === value)) {
      found.push(object);
    }
  });
  return found;
}

/** The one drawn object of a part whose userData has the values in `of`. */
function the(root: THREE.Object3D, part: PartName, of: Omit<PartData, 'part'> = {}): THREE.Object3D {
  const found = drawn(root, part, of);
  if (found.length !== 1) throw new Error(`${found.length} drawn ${part} objects for ${JSON.stringify(of)}, not 1`);
  return found[0];
}

/** Every object under `root`, drawn or not, in the order Three.js goes through them. */
function everyObject(root: THREE.Object3D): THREE.Object3D[] {
  const found: THREE.Object3D[] = [];
  root.traverse((object) => found.push(object));
  return found;
}

/** An object's own material: the renderer gives each object one. */
function materialOf(object: THREE.Object3D): THREE.Material {
  const { material } = object as Partial<THREE.Mesh>;
  if (!(material instanceof THREE.Material)) throw new Error(`the ${dataOf(object).part} has no single material`);
  return material;
}

/** An object's colour, as Three.js holds it, in hex. */
function colourOf(object: THREE.Object3D): string {
  const { color } = materialOf(object) as THREE.Material & { color?: unknown };
  if (!(color instanceof THREE.Color)) throw new Error(`the ${dataOf(object).part}'s material has no colour`);
  return color.getHexString();
}

/** A theme's CSS colour as Three.js holds it once set: its red, green and blue, without its alpha, in hex. */
function threeColour(css: string): string {
  const { type, values } = decomposeColor(css);
  if (!type.startsWith('rgb')) throw new Error(`a theme colour that isn't RGB: ${css}`);
  return new THREE.Color().setRGB(values[0] / 255, values[1] / 255, values[2] / 255, THREE.SRGBColorSpace).getHexString();
}

/** The colour of a block's phase, as its 2D node has it: the disabled text colour for a block without one. */
const blockColour = (theme: Theme, phase: Phase | undefined): string =>
  threeColour(phase === undefined ? theme.palette.text.disabled : phaseColour(theme, phase));

// ---- Where it draws ------------------------------------------------------------------------------------------------

/** Where a point of the scene is in the world (spec §7, "Axes"). */
const world = ({ x, y, z }: Point3d): THREE.Vector3 => new THREE.Vector3(x, y, -z);

/** The world box of a box of the scene, whose base is centred on its point. */
const worldBoxOf = ({ x, y, z, width, depth, height }: Box3d): THREE.Box3 =>
  new THREE.Box3(new THREE.Vector3(x - width / 2, y, -z - depth / 2), new THREE.Vector3(x + width / 2, y + height, -z + depth / 2));

/** The world positions of the vertices of an object's own geometry that it draws (its draw range). */
function verticesOf(object: THREE.Object3D): THREE.Vector3[] {
  const { geometry } = object as Partial<THREE.Mesh>;
  if (!(geometry instanceof THREE.BufferGeometry)) throw new Error(`the ${dataOf(object).part} has no geometry`);
  const position = geometry.getAttribute('position');
  const indexed = geometry.getIndex() !== null;
  const start = indexed ? 0 : geometry.drawRange.start;
  const end = indexed ? position.count : Math.min(position.count, geometry.drawRange.start + geometry.drawRange.count);
  object.updateWorldMatrix(true, false);
  const vertices: THREE.Vector3[] = [];
  for (let i = start; i < end; i += 1) vertices.push(new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(object.matrixWorld));
  return vertices;
}

/** The world box of an object's own vertices, without its children. */
const boxOf = (object: THREE.Object3D): THREE.Box3 => new THREE.Box3().setFromPoints(verticesOf(object));

const show = (v: THREE.Vector3): string => `(${v.toArray().map((n) => +n.toFixed(2)).join(', ')})`;
const boxText = (box: THREE.Box3): string => `${show(box.min)}–${show(box.max)}`;

function expectBox(actual: THREE.Box3, expected: THREE.Box3, what: string, tolerance = 1e-6): void {
  const a = [...actual.min.toArray(), ...actual.max.toArray()];
  const b = [...expected.min.toArray(), ...expected.max.toArray()];
  const off = Math.max(...a.map((value, i) => Math.abs(value - b[i])));
  expect(off, `${what}: ${boxText(actual)}, not ${boxText(expected)}`).toBeLessThanOrEqual(tolerance);
}

function expectNear(actual: THREE.Vector3, expected: THREE.Vector3, what: string, tolerance = NEAR): void {
  expect(actual.distanceTo(expected), `${what}: ${show(actual)}, not ${show(expected)}`).toBeLessThanOrEqual(tolerance);
}

/** A flat thing lying on its floor at height `y`: on it or just above it (FLAT_LIFT), and no thicker than that. */
function expectFlatAt(box: THREE.Box3, y: number, what: string): void {
  expect(box.min.y, `${what}: bottom ${box.min.y}, on the floor at ${y}`).toBeGreaterThanOrEqual(y - 1e-6);
  expect(box.max.y, `${what}: top ${box.max.y}, on the floor at ${y}`).toBeLessThanOrEqual(y + FLAT_LIFT);
}

/** The ground plan's square of a flat thing `size` wide, centred under a point of the scene, at the box's own heights. */
function squareUnder(at: Point3d, size: number, box: THREE.Box3): THREE.Box3 {
  const centre = world(at);
  return new THREE.Box3(
    new THREE.Vector3(centre.x - size / 2, box.min.y, centre.z - size / 2),
    new THREE.Vector3(centre.x + size / 2, box.max.y, centre.z + size / 2),
  );
}

/** The shortest distance from a point to a line through `vertices`. */
function distanceToLine(point: THREE.Vector3, vertices: THREE.Vector3[]): number {
  if (vertices.length === 1) return point.distanceTo(vertices[0]);
  const segment = new THREE.Line3();
  const closest = new THREE.Vector3();
  let distance = Infinity;
  for (let i = 1; i < vertices.length; i += 1) {
    segment.set(vertices[i - 1], vertices[i]).closestPointToPoint(point, true, closest);
    distance = Math.min(distance, closest.distanceTo(point));
  }
  return distance;
}

/** A cone's tip, its vertex nearest `end`, and the way it points: from the middle of its base to its tip. */
function coneOf(head: THREE.Object3D, end: THREE.Vector3): { tip: THREE.Vector3; axis: THREE.Vector3 } {
  const vertices = verticesOf(head);
  const tip = vertices.reduce((nearest, vertex) => (vertex.distanceTo(end) < nearest.distanceTo(end) ? vertex : nearest));
  // The base's points, each once: its rim and its centre, whose middle is on the cone's axis.
  const base = new Map<string, THREE.Vector3>();
  for (const vertex of vertices) {
    if (vertex.distanceTo(tip) > 1e-6) base.set(vertex.toArray().map((n) => n.toFixed(4)).join(), vertex);
  }
  const middle = [...base.values()].reduce((sum, vertex) => sum.add(vertex), new THREE.Vector3()).divideScalar(base.size);
  return { tip, axis: tip.clone().sub(middle).normalize() };
}

/** The world directions in which a flat mesh's texture runs: across (u) and up (v), from its first triangle. */
function textureDirections(mesh: THREE.Mesh): { across: THREE.Vector3; up: THREE.Vector3 } {
  const { geometry } = mesh;
  const position = geometry.getAttribute('position');
  const uv = geometry.getAttribute('uv');
  const index = geometry.getIndex();
  const corners = [0, 1, 2].map((i) => (index === null ? i : index.getX(i)));
  mesh.updateWorldMatrix(true, false);
  const [p0, p1, p2] = corners.map((i) => new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld));
  const [t0, t1, t2] = corners.map((i) => new THREE.Vector2().fromBufferAttribute(uv as THREE.BufferAttribute, i));
  const e1 = p1.clone().sub(p0);
  const e2 = p2.clone().sub(p0);
  const d1 = t1.clone().sub(t0);
  const d2 = t2.clone().sub(t0);
  const r = 1 / (d1.x * d2.y - d2.x * d1.y);
  return {
    across: e1.clone().multiplyScalar(d2.y).sub(e2.clone().multiplyScalar(d1.y)).multiplyScalar(r).normalize(),
    up: e2.clone().multiplyScalar(d1.x).sub(e1.clone().multiplyScalar(d2.x)).multiplyScalar(r).normalize(),
  };
}

// ---- What it holds -------------------------------------------------------------------------------------------------

interface Resources {
  geometries: Set<THREE.BufferGeometry>;
  materials: Set<THREE.Material>;
  textures: Set<THREE.Texture>;
  attributes: Set<THREE.BufferAttribute | THREE.InterleavedBufferAttribute>;
}

/**
 * The geometries, materials and textures of `objects`, and the geometries' attributes. A sprite's geometry is left
 * out: Three.js makes one for every sprite and keeps it.
 */
function resourcesOf(objects: Iterable<THREE.Object3D>): Resources {
  const found: Resources = { geometries: new Set(), materials: new Set(), textures: new Set(), attributes: new Set() };
  for (const object of objects) {
    const { geometry, material } = object as Partial<THREE.Mesh>;
    if (geometry instanceof THREE.BufferGeometry && !(object instanceof THREE.Sprite)) {
      found.geometries.add(geometry);
      for (const attribute of Object.values(geometry.attributes)) found.attributes.add(attribute);
    }
    for (const each of material === undefined ? [] : Array.isArray(material) ? material : [material]) {
      found.materials.add(each);
      for (const value of Object.values(each)) if (value instanceof THREE.Texture) found.textures.add(value);
    }
  }
  return found;
}

/** Each of `items` not in `kept`. */
const without = <T>(items: ReadonlySet<T>, kept: ReadonlySet<T>): T[] => [...items].filter((item) => !kept.has(item));

/** Listens for the `dispose` event of each geometry, material and texture: the set of those disposed of so far. */
function watchDisposal(resources: Iterable<THREE.BufferGeometry | THREE.Material | THREE.Texture>): Set<unknown> {
  const disposed = new Set<unknown>();
  for (const resource of resources) {
    (resource as THREE.EventDispatcher<{ dispose: object }>).addEventListener('dispose', () => disposed.add(resource));
  }
  return disposed;
}

/** The ids Three.js gives the next geometry, material and texture: it numbers each kind in the order they are made. */
function nextIds(): { geometries: number; materials: number; textures: number } {
  const geometry = new THREE.BufferGeometry();
  const material = new THREE.MeshBasicMaterial();
  const texture = new THREE.Texture();
  const ids = { geometries: geometry.id, materials: material.id, textures: texture.id };
  geometry.dispose();
  material.dispose();
  texture.dispose();
  return ids;
}

/** How many geometries, materials and textures were made between two calls of nextIds, besides its own. */
const madeBetween = (before: ReturnType<typeof nextIds>, after: ReturnType<typeof nextIds>) => ({
  geometries: after.geometries - before.geometries - 1,
  materials: after.materials - before.materials - 1,
  textures: after.textures - before.textures - 1,
});

// ---- Text on canvases ----------------------------------------------------------------------------------------------

/** The canvas a part's texture is drawn on. */
function canvasOf(object: THREE.Object3D): HTMLCanvasElement {
  const { map } = materialOf(object) as THREE.Material & { map?: unknown };
  if (!(map instanceof THREE.Texture) || !(map.image instanceof HTMLCanvasElement)) {
    throw new Error(`the ${dataOf(object).part} has no texture drawn on a canvas`);
  }
  return map.image;
}

/** The texture of a part, drawn on its canvas. */
const textureOf = (object: THREE.Object3D): THREE.Texture => (materialOf(object) as THREE.SpriteMaterial).map as THREE.Texture;

function contextOf(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('a canvas without a 2D context');
  return context;
}

/** The texts written on a canvas since the test last cleared it, each with the fill colour in force then. */
function writtenOn(canvas: HTMLCanvasElement): { text: string; colour: string }[] {
  let colour = '#000000';
  const saved: string[] = [];
  const written: { text: string; colour: string }[] = [];
  for (const { type, props } of contextOf(canvas).__getEvents()) {
    if (type === 'save') saved.push(colour);
    if (type === 'restore') colour = saved.pop() ?? colour;
    if (type === 'fillStyle') colour = String(props.value);
    if (type === 'fillText') written.push({ text: String(props.text), colour });
  }
  return written;
}

const textsOn = (canvas: HTMLCanvasElement): string[] => writtenOn(canvas).map(({ text: written }) => written);

/** Every canvas a texture of the scene is drawn on. */
function canvasesOf(root: THREE.Object3D): HTMLCanvasElement[] {
  return [...resourcesOf(everyObject(root)).textures].flatMap(({ image }) => (image instanceof HTMLCanvasElement ? [image] : []));
}

/** Forgets what was written on every canvas of the scene so far. */
function clearCanvases(root: THREE.Object3D): void {
  for (const canvas of canvasesOf(root)) contextOf(canvas).__clearEvents();
}

/** A CSS colour as a canvas gives it back once set: how the recorded calls write colours. */
function canvasColour(css: string): string {
  const scratch = contextOf(document.createElement('canvas'));
  scratch.fillStyle = css;
  return String(scratch.fillStyle);
}

// ---- The renderer --------------------------------------------------------------------------------------------------

// ---- The camera ----------------------------------------------------------------------------------------------------

/** MAP3D_FOV: the height of the camera's field of view, in degrees (spec §7, "3D camera"). */
const FOV = 35;

const radians = (angle: number): number => (angle * Math.PI) / 180;
const degrees = (angle: number): number => (angle * 180) / Math.PI;

/** The camera of the last frame, its matrices up to date. */
function cameraOf(webgl: StandInWebGLRenderer): THREE.PerspectiveCamera {
  const camera = webgl.renders.at(-1)?.camera;
  if (!(camera instanceof THREE.PerspectiveCamera)) throw new Error('no frame was rendered with a perspective camera');
  camera.updateMatrixWorld();
  return camera;
}

/**
 * The first view of a layout in a view of `aspect` (width over height), as spec §7, "3D camera", works it out: its
 * target, the centre of the layout's box, in the world, and its distance, at which the ball around the box fits the
 * narrower of the field of view's angles.
 */
function firstViewOf({ width, height, depth }: MapLayout3d, aspect: number): { target: THREE.Vector3; distance: number } {
  const half = Math.min(radians(FOV / 2), Math.atan(Math.tan(radians(FOV / 2)) * aspect));
  return {
    target: world({ x: width / 2, y: height / 2, z: depth / 2 }),
    distance: Math.hypot(width, height, depth) / 2 / Math.sin(half),
  };
}

interface Angles {
  /** To the right of the front, in degrees. */
  azimuth: number;
  /** Above the floors, in degrees. */
  elevation: number;
  distance: number;
}

/** Where the camera is seen from a target in the world: its angles and its distance. */
function viewAround(camera: THREE.Camera, target: THREE.Vector3): Angles {
  // The front is the world's +z (spec §7, "Axes"): at azimuth 0 the camera is straight in front, at 90° to the right.
  const offset = camera.getWorldPosition(new THREE.Vector3()).sub(target);
  return {
    azimuth: degrees(Math.atan2(offset.x, offset.z)),
    elevation: degrees(Math.atan2(offset.y, Math.hypot(offset.x, offset.z))),
    distance: offset.length(),
  };
}

/** The camera looks at the target, upright, from these angles and distance. */
function expectView(camera: THREE.PerspectiveCamera, target: THREE.Vector3, expected: Angles, what: string, tolerance = 1e-6): void {
  const actual = viewAround(camera, target);
  for (const key of ['azimuth', 'elevation', 'distance'] as const) {
    expect(Math.abs(actual[key] - expected[key]), `${what}: ${key} ${actual[key]}, not ${expected[key]}`).toBeLessThanOrEqual(tolerance);
  }
  const position = camera.getWorldPosition(new THREE.Vector3());
  expectNear(camera.getWorldDirection(new THREE.Vector3()), target.clone().sub(position).normalize(), `${what}: looks at the target`, 1e-6);
  const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
  expect(Math.abs(right.y), `${what}: upright`).toBeLessThanOrEqual(1e-6);
}

/** Every corner of every floor's plate is in the camera's view: inside its sides, and between its near and far planes. */
function expectFloorsInView(camera: THREE.Camera, scene: MapScene3d, what: string): void {
  for (const floor of scene.floors) {
    for (const [across, back] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const corner = world({ x: floor.x + across * floor.width, y: floor.y, z: floor.z + back * floor.depth });
      const { x, y, z } = corner.clone().project(camera);
      expect(Math.max(Math.abs(x), Math.abs(y), Math.abs(z)), `${what}: ${floor.title}'s corner ${show(corner)}`).toBeLessThanOrEqual(1 + 1e-6);
    }
  }
}

/** A point of the view, in CSS pixels from its top left corner. */
interface ViewPoint {
  x: number;
  y: number;
}

/** Where the camera shows a point of the world in a view of the given CSS size. */
function screenOf(camera: THREE.Camera, at: THREE.Vector3, { width, height } = { width: 800, height: 600 }): ViewPoint {
  camera.updateMatrixWorld();
  const { x, y } = at.clone().project(camera);
  return { x: ((x + 1) / 2) * width, y: ((1 - y) / 2) * height };
}

/** The centre of the top of a block, in the world. */
const topOf = ({ x, y, z, height }: Box3d): THREE.Vector3 => world({ x, y: y + height, z });

// ---- The pointer ---------------------------------------------------------------------------------------------------

/** Dispatches a mouse's pointer event on an attached canvas, at a point of the view. */
function pointerEvent(canvas: HTMLCanvasElement, type: string, at: ViewPoint, init: PointerEventInit = {}): void {
  canvas.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      // jsdom has one mouse, whose pointer is 1.
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
      clientX: OFFSET.x + at.x,
      clientY: OFFSET.y + at.y,
      button: 0,
      buttons: 0,
      ...init,
    }),
  );
}

/** Presses a button: the main one (0) unless given. */
const press = (canvas: HTMLCanvasElement, at: ViewPoint, init: PointerEventInit = {}): void =>
  pointerEvent(canvas, 'pointerdown', at, { button: 0, buttons: init.button === 2 ? 2 : 1, ...init });

/** Moves the pointer, with the main button pressed or none. */
const moveTo = (canvas: HTMLCanvasElement, at: ViewPoint, pressed: boolean, init: PointerEventInit = {}): void =>
  pointerEvent(canvas, 'pointermove', at, { button: -1, buttons: pressed ? 1 : 0, ...init });

const release = (canvas: HTMLCanvasElement, at: ViewPoint, init: PointerEventInit = {}): void =>
  pointerEvent(canvas, 'pointerup', at, { button: 0, buttons: 0, ...init });

/** Presses at a point and releases at another, without moving in between. */
function click(canvas: HTMLCanvasElement, at: ViewPoint, releasedAt: ViewPoint = at, init: PointerEventInit = {}): void {
  press(canvas, at, init);
  release(canvas, releasedAt, init);
}

/** Presses at a point, moves to another, and releases there. */
function drag(canvas: HTMLCanvasElement, from: ViewPoint, to: ViewPoint, init: PointerEventInit = {}): void {
  press(canvas, from, init);
  moveTo(canvas, to, true, init);
  release(canvas, to, init);
}

/** Turns the mouse wheel over a point: a negative delta away from the user, which zooms in. */
function wheel(canvas: HTMLCanvasElement, at: ViewPoint, deltaY: number): void {
  canvas.dispatchEvent(
    new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY,
      deltaMode: WheelEvent.DOM_DELTA_PIXEL,
      clientX: OFFSET.x + at.x,
      clientY: OFFSET.y + at.y,
    }),
  );
}

const offsetBy = ({ x, y }: ViewPoint, dx: number, dy: number): ViewPoint => ({ x: x + dx, y: y + dy });

describe('threeRenderer', () => {
  it("[FR-M8] a translucent plate per floor with its network's name, and a block per service where the scene puts it, in its phase's colour from the theme", async () => {
    for (const name of ['wwis-net', 'wwis-demo']) {
      const { scene } = await recorded(name);
      const { draw, givenCanvases, canvas } = makeRenderer();
      const root = draw(scene);
      // One WebGLRenderer, on the map's canvas; nothing painted behind the scene, so the canvas stays transparent.
      expect(givenCanvases.length, name).toBe(1);
      expect(givenCanvases[0], name).toBe(canvas);
      expect(root.background, name).toBeNull();

      expect(drawn(root, 'plate').length, `${name}: plates`).toBe(scene.floors.length);
      for (const floor of scene.floors) {
        const what = `${name}: the plate of ${floor.title}`;
        const plate = the(root, 'plate', { level: floor.level });
        // Its top at the floor's height, thinner than a block lying flat, over the floor's cells.
        const box = boxOf(plate);
        expectBox(
          box,
          new THREE.Box3(
            new THREE.Vector3(floor.x, box.min.y, -(floor.z + floor.depth)),
            new THREE.Vector3(floor.x + floor.width, floor.y, -floor.z),
          ),
          what,
        );
        expect(box.max.y - box.min.y, `${what}: thickness`).toBeLessThan(DOWN_HEIGHT);
        // Translucent, in the theme's text colour.
        const material = materialOf(plate);
        expect(material.transparent, `${what}: transparent`).toBe(true);
        expect(material.opacity, `${what}: opacity`).toBeGreaterThan(0);
        expect(material.opacity, `${what}: opacity`).toBeLessThan(1);
        expect(colourOf(plate), `${what}: colour`).toBe(threeColour(LIGHT.palette.text.primary));

        // Its network's name, written on the plate at its front left corner, read from the front: left to right
        // along x, its top towards the back.
        const label = the(root, 'floorName', { level: floor.level });
        expect(textsOn(canvasOf(label)), `${what}: its name`).toEqual([floor.title]);
        expect(label, `${what}: its name lies on the plate`).toBeInstanceOf(THREE.Mesh);
        const nameBox = boxOf(label);
        expectFlatAt(nameBox, floor.y, `${what}: its name`);
        expect(nameBox.min.x, `${what}: its name's left`).toBeGreaterThanOrEqual(floor.x);
        expect(nameBox.max.z, `${what}: its name's front`).toBeLessThanOrEqual(-floor.z);
        const centre = nameBox.getCenter(new THREE.Vector3());
        expect(centre.x, `${what}: its name, on the left`).toBeLessThan(floor.x + floor.width / 2);
        expect(centre.z, `${what}: its name, at the front`).toBeGreaterThan(-(floor.z + floor.depth / 2));
        const { across, up } = textureDirections(label as THREE.Mesh);
        expectNear(across, new THREE.Vector3(1, 0, 0), `${what}: its name runs`, 1e-6);
        const textUp = textureOf(label).flipY ? up : up.clone().negate();
        expectNear(textUp, new THREE.Vector3(0, 0, -1), `${what}: its name's top points`, 1e-6);
      }

      // A block per service, the scene's box, in its phase's colour.
      expect(drawn(root, 'block').map((block) => dataOf(block).service).sort(), name).toEqual(
        scene.blocks.map(({ service }) => service).sort(),
      );
      for (const { service, box, phase } of scene.blocks) {
        const block = the(root, 'block', { service });
        expectBox(boxOf(block), worldBoxOf(box), `${name}: ${service}'s block`);
        expect(colourOf(block), `${name}: ${service}'s colour (${phase})`).toBe(blockColour(LIGHT, phase));
      }
    }

    // A block whose first container has no spans: the disabled text colour, as its 2D node.
    const { scene } = await recorded('wwis-net');
    const root = makeRenderer().draw(withBlock(scene, 'cache', { phase: undefined }));
    expect(colourOf(the(root, 'block', { service: 'cache' }))).toBe(threeColour(LIGHT.palette.text.disabled));
  });

  it('[FR-M8] labels face the camera and are drawn over the scene; their canvas shows the node\'s lines', async () => {
    const { scene } = await recorded('wwis-net');
    const root = makeRenderer().draw(scene);
    expect(drawn(root, 'label').length).toBe(scene.blocks.length);
    // Every other part, which the labels are drawn over.
    const others = everyObject(root).filter(({ userData }) => {
      const { part } = userData as PartData;
      return part !== undefined && part !== 'label' && part !== 'arrowLabel';
    });
    expect(others.length).toBeGreaterThan(0);
    const highest = Math.max(...others.map(({ renderOrder }) => renderOrder));

    for (const { service, box, lines } of scene.blocks) {
      const label = the(root, 'label', { service });
      // A sprite always faces the camera.
      expect(label, service).toBeInstanceOf(THREE.Sprite);
      // Above its block.
      const at = label.getWorldPosition(new THREE.Vector3());
      const top = world({ x: box.x, y: box.y + box.height, z: box.z });
      expectNear(new THREE.Vector3(at.x, top.y, at.z), top, `${service}'s label over its block`, 1e-6);
      expect(at.y, `${service}'s label above its block's top`).toBeGreaterThanOrEqual(top.y);
      // Over everything else: no floor or block hides it.
      const material = materialOf(label);
      expect(material.depthTest, `${service}'s label is hidden by nothing`).toBe(false);
      expect(material.depthWrite, `${service}'s label hides nothing behind it`).toBe(false);
      expect(label.renderOrder, `${service}'s label is drawn last`).toBeGreaterThan(highest);
      // Its 2D node's lines, in order (FR-M3).
      expect(textsOn(canvasOf(label)), `${service}'s label`).toEqual(lines);
    }
  });

  it('[FR-M8] pillars and pads where the scene puts them; the selected block outlined in the primary colour, the hovered one in the text colour', async () => {
    const { scene } = await recorded('wwis-net');
    const { draw } = makeRenderer();
    let root = draw(scene);

    for (const { service, box, pillar, pads } of scene.blocks) {
      // A pillar from the top of its block to its highest floor, thinner than the block.
      if (pillar === undefined) {
        expect(drawn(root, 'pillar', { service }), `${service}'s pillar`).toEqual([]);
      } else {
        const pillarBox = boxOf(the(root, 'pillar', { service }));
        const centre = pillarBox.getCenter(new THREE.Vector3());
        const what = `${service}'s pillar`;
        expectNear(new THREE.Vector3(centre.x, pillar.bottom.y, centre.z), world(pillar.bottom), `${what} stands on`, 1e-6);
        expect(Math.abs(pillarBox.min.y - pillar.bottom.y), `${what}'s bottom: ${pillarBox.min.y}`).toBeLessThanOrEqual(1e-6);
        expect(Math.abs(pillarBox.max.y - pillar.top.y), `${what}'s top: ${pillarBox.max.y}`).toBeLessThanOrEqual(1e-6);
        expect(pillarBox.max.x - pillarBox.min.x, `${what}'s width`).toBeLessThan(box.width);
        expect(pillarBox.max.z - pillarBox.min.z, `${what}'s depth`).toBeLessThan(box.depth);
      }
      // A pad as wide as the block, flat on each of its other floors.
      const padBoxes = drawn(root, 'pad', { service })
        .map(boxOf)
        .sort((a, b) => a.min.y - b.min.y);
      expect(padBoxes.length, `${service}'s pads`).toBe(pads.length);
      pads.forEach((pad, i) => {
        const what = `${service}'s pad at ${pad.y}`;
        expectFlatAt(padBoxes[i], pad.y, what);
        expectBox(padBoxes[i], squareUnder(pad, BLOCK, padBoxes[i]), what);
      });
    }

    // No outlines while nothing is selected, under the pointer or focused.
    expect(drawn(root, 'outline')).toEqual([]);

    // db selected, api under the pointer: each outlined around its block.
    root = draw(withBlock(withBlock(scene, 'db', { selected: true }), 'api', { highlighted: true }));
    expect(drawn(root, 'outline').map((outline) => dataOf(outline).service).sort()).toEqual(['api', 'db']);
    const outlines = { db: LIGHT.palette.primary.main, api: LIGHT.palette.text.primary };
    for (const [service, colour] of Object.entries(outlines)) {
      const outline = the(root, 'outline', { service });
      expect(colourOf(outline), `${service}'s outline`).toBe(threeColour(colour));
      // Around its block: holding it, no more than 4 units beyond it on any side.
      const outlineBox = boxOf(outline);
      const blockBox = worldBoxOf(blockOf(scene, service).box);
      expect(outlineBox.containsBox(blockBox), `${service}'s outline ${boxText(outlineBox)} holds ${boxText(blockBox)}`).toBe(true);
      expect(blockBox.clone().expandByScalar(4).containsBox(outlineBox), `${service}'s outline hugs its block`).toBe(true);
    }

    // Selected and under the pointer: the selection's colour.
    root = draw(withBlock(scene, 'shop', { selected: true, highlighted: true }));
    expect(colourOf(the(root, 'outline', { service: 'shop' }))).toBe(threeColour(LIGHT.palette.primary.main));

    // Nothing marked any more: no outlines.
    root = draw(scene);
    expect(drawn(root, 'outline')).toEqual([]);
  });

  it('[FR-M8] a pulse ring on its floor around the block, as wide beyond its edge as the scene says; none at 0', async () => {
    const { scene } = await recorded('wwis-net');
    const { draw } = makeRenderer();
    const still = withEveryBlock(scene, { pulseWidth: 0 });

    // cache's pulse reaches 4 units beyond its block, flat on its floor, in its colour, translucent.
    let root = draw(withBlock(still, 'cache', { pulseWidth: 4 }));
    expect(drawn(root, 'pulse').map((ring) => dataOf(ring).service)).toEqual(['cache']);
    const cache = blockOf(scene, 'cache');
    const ring = the(root, 'pulse', { service: 'cache' });
    const ringBox = boxOf(ring);
    expectFlatAt(ringBox, cache.box.y, "cache's pulse");
    expectBox(ringBox, squareUnder(cache.box, BLOCK + 2 * 4, ringBox), "cache's pulse");
    expect(colourOf(ring)).toBe(blockColour(LIGHT, cache.phase));
    expect(materialOf(ring).transparent).toBe(true);
    expect(materialOf(ring).opacity).toBeLessThan(1);

    // It follows the scene from frame to frame.
    root = draw(withBlock(still, 'cache', { pulseWidth: 1.5 }));
    const smaller = boxOf(the(root, 'pulse', { service: 'cache' }));
    expectFlatAt(smaller, cache.box.y, "cache's smaller pulse");
    expectBox(smaller, squareUnder(cache.box, BLOCK + 2 * 1.5, smaller), "cache's smaller pulse");

    // None at 0.
    root = draw(still);
    expect(drawn(root, 'pulse')).toEqual([]);
  });

  it("[FR-M9] each arrow's curve passes through the scene's points, dashed for service_started, with a cone at the dependency; the no-shared-network line in the error colour", async () => {
    for (const name of ['wwis-net', 'wwis-demo']) {
      const { scene } = await recorded(name);
      const root = makeRenderer().draw(scene);
      expect(drawn(root, 'arrow').length, `${name}: arrows`).toBe(scene.arrows.length);

      for (const arrow of scene.arrows) {
        const { from, to, points, dashed, noSharedNetwork } = arrow;
        const what = `${name}: ${from} → ${to}`;
        const colour = threeColour(noSharedNetwork ? LIGHT.palette.error.main : LIGHT.palette.text.secondary);

        // Its line, from the service's end to the dependency's, through each of the scene's points.
        const line = the(root, 'arrow', { from, to });
        expect(line, what).toBeInstanceOf(THREE.Line);
        const vertices = verticesOf(line);
        expectNear(vertices[0], world(points[0]), `${what}: its start`);
        expectNear(vertices[vertices.length - 1], world(points[points.length - 1]), `${what}: its end`);
        for (const point of points) {
          expect(distanceToLine(world(point), vertices), `${what}: passes ${show(world(point))}`).toBeLessThanOrEqual(NEAR);
        }
        expect(colourOf(line), `${what}: colour`).toBe(colour);

        // Dashed for service_started, with the distances along it that dashes are drawn from.
        const material = materialOf(line);
        expect(material, what).toBeInstanceOf(THREE.LineBasicMaterial);
        expect(material instanceof THREE.LineDashedMaterial, `${what}: dashed`).toBe(dashed);
        if (dashed) {
          const distances = (line as THREE.Line).geometry.getAttribute('lineDistance');
          expect(distances, `${what}: distances along it`).toBeDefined();
          const length = vertices.slice(1).reduce((sum, vertex, i) => sum + vertex.distanceTo(vertices[i]), 0);
          expect(distances.getX(distances.count - 1), `${what}: its length`).toBeCloseTo(length, 3);
        }

        // Its head, a cone whose tip is at the dependency's end, pointing the way the line ends.
        const head = the(root, 'arrowHead', { from, to });
        expect(head, what).toBeInstanceOf(THREE.Mesh);
        expect((head as THREE.Mesh).geometry, what).toBeInstanceOf(THREE.ConeGeometry);
        const { tip, axis } = coneOf(head, world(points[points.length - 1]));
        expectNear(tip, world(points[points.length - 1]), `${what}: its head's tip`);
        const ending = vertices[vertices.length - 1].clone().sub(vertices[vertices.length - 2]).normalize();
        expect(axis.dot(ending), `${what}: its head points along it`).toBeGreaterThan(0.99);
        expect(colourOf(head), `${what}: its head's colour`).toBe(colour);

        // Its label, where the scene writes it.
        const label = the(root, 'arrowLabel', { from, to });
        expectNear(label.getWorldPosition(new THREE.Vector3()), world(arrow.labelAt), `${what}: its label`);
        expect(textsOn(canvasOf(label)), `${what}: its label`).toEqual([arrow.label]);
      }
    }

    // In the networks demo, shop → api is the line between floors, and the only one in the error colour.
    const { scene } = await recorded('wwis-net');
    const root = makeRenderer().draw(scene);
    const errorColour = threeColour(LIGHT.palette.error.main);
    const inError = (arrow: SceneArrow) => colourOf(the(root, 'arrow', { from: arrow.from, to: arrow.to })) === errorColour;
    expect(scene.arrows.filter(inError).map(({ from, to }) => `${from} → ${to}`)).toEqual(['shop → api']);
  });

  it('[NFR-3] the next frame of the same scene updates the same objects: no geometry, material or texture is created', async () => {
    const net = await recorded('wwis-net');
    const { draw } = makeRenderer();
    const root = draw(net.scene);
    // The first frame draws the scene: a block, a label and a plate for each, and each arrow.
    expect(drawn(root, 'block').length).toBe(net.scene.blocks.length);
    expect(drawn(root, 'label').length).toBe(net.scene.blocks.length);
    expect(drawn(root, 'plate').length).toBe(net.scene.floors.length);
    expect(drawn(root, 'arrow').length).toBe(net.scene.arrows.length);
    const objects = everyObject(root);
    const resources = resourcesOf(objects);

    const metrics = blockOf(net.scene, 'metrics');
    const frames: [string, MapScene3d][] = [
      ['16 ms later, as the pulses move', mapScene3d(net.input, net.layout, net.nowMs + 16)],
      [
        'cache has exited: its block lies flat, in another colour, and the arrow to it moves',
        mapScene3d(withPhase(net.input, 'cache', 'exited', net.nowMs), net.layout, net.nowMs),
      ],
      [
        'db selected, api under the pointer, cache pulsing',
        withBlock(withBlock(withBlock(net.scene, 'db', { selected: true }), 'api', { highlighted: true }), 'cache', {
          pulseWidth: 3,
        }),
      ],
      ["metrics's lines change", withBlock(net.scene, 'metrics', { lines: [...metrics.lines.slice(0, 2), 'CPU 99.9 % · 1.9 GiB'] })],
      ['the first frame again', net.scene],
    ];
    for (const [what, scene] of frames) {
      const before = nextIds();
      expect(draw(scene), what).toBe(root);
      const after = nextIds();
      expect(madeBetween(before, after), `${what}: made`).toEqual({ geometries: 0, materials: 0, textures: 0 });
      // The same objects, with the same geometries, attributes, materials and textures.
      const again = everyObject(root);
      expect(again.length, what).toBe(objects.length);
      expect(without(new Set(again), new Set(objects)).map(dataOf), `${what}: new objects`).toEqual([]);
      const now = resourcesOf(again);
      for (const kind of ['geometries', 'attributes', 'materials', 'textures'] as const) {
        expect(now[kind].size, `${what}: ${kind}`).toBe(resources[kind].size);
        expect(without<unknown>(now[kind], resources[kind]), `${what}: new ${kind}`).toEqual([]);
      }
    }
  });

  it("[NFR-3] a label's texture is redrawn only when its lines change", async () => {
    const net = await recorded('wwis-net');
    const { draw } = makeRenderer();
    const root = draw(net.scene);
    const versions = () =>
      Object.fromEntries(net.scene.blocks.map(({ service }) => [service, textureOf(the(root, 'label', { service })).version]));
    const first = versions();

    // 16 ms later the pulses move, and no label, floor name or arrow label changes: nothing is written again.
    clearCanvases(root);
    draw(mapScene3d(net.input, net.layout, net.nowMs + 16));
    for (const canvas of canvasesOf(root)) expect(textsOn(canvas)).toEqual([]);
    expect(versions()).toEqual(first);

    // cache's CPU changes: its label is written again with its new lines, and only its label.
    const lines = ['cache', 'healthy', 'CPU 12.5 % · 10 MiB'];
    draw(withBlock(net.scene, 'cache', { lines }));
    const cacheCanvas = canvasOf(the(root, 'label', { service: 'cache' }));
    expect(textsOn(cacheCanvas)).toEqual(lines);
    for (const canvas of canvasesOf(root)) if (canvas !== cacheCanvas) expect(textsOn(canvas)).toEqual([]);
    const second = versions();
    expect(second.cache).toBeGreaterThan(first.cache);
    expect({ ...second, cache: first.cache }).toEqual(first);
  });

  it('[NFR-3] a scene with fewer services removes and disposes of what it no longer draws', async () => {
    const net = await recorded('wwis-net');
    const { draw } = makeRenderer();
    const root = draw(net.scene);

    // Only cache, api and db: no metrics, proxy or shop, no wwis-net_edge (level 2), no arrows from proxy or shop.
    const fewer = sceneWithOnly(net, ['cache', 'api', 'db']);
    expect(fewer.floors.map(({ title }) => title)).toEqual(['wwis-net_app', 'wwis-net_data']);
    const isGone = (object: THREE.Object3D): boolean => {
      const { service, level, from } = dataOf(object);
      return ['metrics', 'proxy', 'shop'].includes(service ?? '') || level === 2 || ['proxy', 'shop'].includes(from ?? '');
    };
    const objects = everyObject(root);
    const gone = objects.filter(isGone);
    const kept = objects.filter((object) => !isGone(object));
    const goneParts = new Set(gone.map((object) => dataOf(object).part));
    for (const part of ['plate', 'floorName', 'block', 'label', 'pillar', 'pad', 'arrow', 'arrowHead', 'arrowLabel'] as const) {
      expect(goneParts.has(part), `a ${part} to remove`).toBe(true);
    }
    const goneResources = resourcesOf(gone);
    const keptResources = resourcesOf(kept);
    const goneOnly = [
      ...without(goneResources.geometries, keptResources.geometries),
      ...without(goneResources.materials, keptResources.materials),
      ...without(goneResources.textures, keptResources.textures),
    ];
    expect(goneOnly.length).toBeGreaterThan(0);
    const stillUsed = [...keptResources.geometries, ...keptResources.materials, ...keptResources.textures];
    const disposed = watchDisposal([...goneOnly, ...stillUsed]);

    expect(draw(fewer)).toBe(root);
    // Nothing of what went is left in the scene, drawn or not, and all it alone held is disposed of.
    expect(everyObject(root).filter(isGone).map((object) => dataOf(object))).toEqual([]);
    expect(goneOnly.filter((resource) => !disposed.has(resource))).toEqual([]);
    // What is still drawn keeps its own.
    expect(stillUsed.filter((resource) => disposed.has(resource))).toEqual([]);
    expect(drawn(root, 'block').map((block) => dataOf(block).service).sort()).toEqual(['api', 'cache', 'db']);
    expect(drawn(root, 'plate').length).toBe(2);
    expect(drawn(root, 'arrow').map((arrow) => `${dataOf(arrow).from} → ${dataOf(arrow).to}`).sort()).toEqual([
      'api → cache',
      'api → db',
    ]);
  });

  it('[NFR-4] a theme in the other mode recolours the plates, blocks, labels and arrows', async () => {
    const { scene } = await recorded('wwis-net');
    // The colours the 3D view of wwis-net uses differ between the two modes, so a view that kept its colours shows.
    const used: ((theme: Theme) => string)[] = [
      (theme) => theme.palette.text.primary,
      (theme) => theme.palette.text.secondary,
      (theme) => theme.palette.error.main,
      ...['healthy', 'running', 'exited'].map((phase) => (theme: Theme) => phaseColour(theme, phase as Phase)),
    ];
    for (const colour of used) expect(threeColour(colour(DARK))).not.toBe(threeColour(colour(LIGHT)));

    /** The view's colours are those of `theme`; its texts are written in its text and error colours. */
    const expectColoursOf = (root: THREE.Scene, theme: Theme, mode: string) => {
      const { text: textColours, error } = theme.palette;
      for (const floor of scene.floors) {
        expect(colourOf(the(root, 'plate', { level: floor.level })), `${mode}: ${floor.title}'s plate`).toBe(threeColour(textColours.primary));
      }
      for (const { service, phase } of scene.blocks) {
        expect(colourOf(the(root, 'block', { service })), `${mode}: ${service}'s block`).toBe(blockColour(theme, phase));
      }
      for (const { from, to, noSharedNetwork } of scene.arrows) {
        const colour = threeColour(noSharedNetwork ? error.main : textColours.secondary);
        expect(colourOf(the(root, 'arrow', { from, to })), `${mode}: ${from} → ${to}`).toBe(colour);
        expect(colourOf(the(root, 'arrowHead', { from, to })), `${mode}: ${from} → ${to}'s head`).toBe(colour);
      }
      const textColour = new Set([textColours.primary, textColours.secondary, error.main].map(canvasColour));
      const texts = [...drawn(root, 'label'), ...drawn(root, 'floorName'), ...drawn(root, 'arrowLabel')];
      expect(texts.length).toBe(scene.blocks.length + scene.floors.length + scene.arrows.length);
      for (const object of texts) {
        const written = writtenOn(canvasOf(object));
        const what = `${mode}: ${JSON.stringify(dataOf(object))}`;
        expect(written.length, `${what} is written`).toBeGreaterThan(0);
        for (const { text: line, colour } of written) expect(textColour.has(colour), `${what}: "${line}" in ${colour}`).toBe(true);
      }
    };

    const { draw } = makeRenderer();
    const root = draw(scene, LIGHT);
    expectColoursOf(root, LIGHT, 'light');
    clearCanvases(root);
    expect(draw(scene, DARK)).toBe(root);
    expectColoursOf(root, DARK, 'dark');
  });

  it('[FR-M12] dispose() frees every geometry, material and texture, and the WebGL renderer', async () => {
    const { scene } = await recorded('wwis-net');
    const { draw, renderer, webgl } = makeRenderer();
    // Every part drawn at least once, outlines and a pulse included.
    const root = draw(withBlock(withBlock(scene, 'db', { selected: true }), 'api', { highlighted: true, pulseWidth: 2 }));
    const { geometries, materials, textures } = resourcesOf(everyObject(root));
    expect([geometries.size, materials.size, textures.size].every((size) => size > 0)).toBe(true);
    const held = [...geometries, ...materials, ...textures];
    const disposed = watchDisposal(held);

    renderer.dispose();
    expect(held.filter((resource) => !disposed.has(resource))).toEqual([]);
    expect(webgl.disposed).toBe(1);
  });
});

describe('threeRenderer: camera and pointer', () => {
  it("[FR-M10] the first view looks at the layout's centre from 45° right of the front and 35° up, with every floor in view", async () => {
    // The numbers of spec §7: wwis-net in a 4:3 view.
    const net = await recorded('wwis-net');
    const netFirst = firstViewOf(net.layout, 4 / 3);
    expect(netFirst.target.toArray()).toEqual([240, 160, -160]);
    expect(netFirst.distance).toBeCloseTo(1096.91, 2);

    for (const name of ['wwis-net', 'wwis-demo']) {
      const { scene, layout } = await recorded(name);
      // 4:3 in CSS pixels at one and two device pixels each, narrower than tall, and wider than 4:3.
      for (const [width, height, pixelRatio] of [[800, 600, 1], [800, 600, 2], [300, 360, 1], [1200, 640, 1]]) {
        const what = `${name} in ${width} × ${height}, ${pixelRatio} device pixels each`;
        const { draw, webgl } = makeRenderer({ width, height, pixelRatio });
        draw(scene);
        const camera = cameraOf(webgl);
        expect(camera.fov, `${what}: field of view`).toBe(FOV);
        expect(camera.aspect, `${what}: aspect`).toBeCloseTo(width / height, 12);
        const first = firstViewOf(layout, width / height);
        expectView(camera, first.target, { azimuth: 45, elevation: 35, distance: first.distance }, what);
        expectFloorsInView(camera, scene, what);
      }
    }
  });

  it('[FR-M10] a layout of another size gets its first view at once; a view of another shape keeps the angles and the zoom', async () => {
    const net = await recorded('wwis-net');
    const demo = await recorded('wwis-demo');
    const { canvas, draw, webgl, resize } = makeRenderer({ attached: true });
    const netFirst = firstViewOf(net.layout, 4 / 3);
    draw(reducedScene(net));

    // Turned 60 px to the right, a tenth of a whole turn for each 60 px of the view's height, and zoomed in.
    drag(canvas, { x: 100, y: 100 }, { x: 160, y: 100 });
    for (let i = 0; i < 5; i += 1) wheel(canvas, { x: 400, y: 300 }, -100);
    draw(reducedScene(net));
    const turned = viewAround(cameraOf(webgl), netFirst.target);
    expect(turned.azimuth).toBeCloseTo(9, 6);
    expect(turned.elevation).toBeCloseTo(35, 6);
    expect(turned.distance).toBeLessThan(netFirst.distance);
    // Later frames of the same layout keep the view.
    draw(mapScene3d({ ...net.input, reducedMotion: true }, net.layout, net.nowMs + 16));
    expectView(cameraOf(webgl), netFirst.target, turned, 'a later frame');

    // Another project, whose layout's box has another size: its first view, at once.
    const demoFirst = firstViewOf(demo.layout, 4 / 3);
    draw(reducedScene(demo));
    expectView(cameraOf(webgl), demoFirst.target, { azimuth: 45, elevation: 35, distance: demoFirst.distance }, 'wwis-demo');

    // Turned, tilted and zoomed out, then narrower than tall: the same target and angles, and the distance keeps its
    // ratio to the first distance, which the narrower view makes longer.
    drag(canvas, { x: 100, y: 100 }, { x: 40, y: 130 });
    for (let i = 0; i < 3; i += 1) wheel(canvas, { x: 400, y: 300 }, 100);
    draw(reducedScene(demo));
    const before = viewAround(cameraOf(webgl), demoFirst.target);
    expect(before.azimuth).toBeCloseTo(81, 6);
    expect(before.elevation).toBeCloseTo(53, 6);
    expect(before.distance).toBeGreaterThan(demoFirst.distance);
    resize(300, 360);
    draw(reducedScene(demo));
    const narrowFirst = firstViewOf(demo.layout, 300 / 360);
    expect(narrowFirst.distance).toBeGreaterThan(demoFirst.distance);
    const camera = cameraOf(webgl);
    expect(camera.aspect).toBeCloseTo(300 / 360, 12);
    expectView(
      camera,
      narrowFirst.target,
      { ...before, distance: (before.distance / demoFirst.distance) * narrowFirst.distance },
      'narrower than tall',
    );
  });

  it("[FR-M11] pick at the screen point of db's block gives db; a point on an empty plate gives nothing", async () => {
    const net = await recorded('wwis-net');
    const { scene } = net;
    for (const pixelRatio of [1, 2]) {
      const what = `${pixelRatio} device pixels each`;
      const { renderer, draw, webgl } = makeRenderer({ pixelRatio });
      expect(renderer.pick, 'the 3D renderer picks').toBeTypeOf('function');
      const pick = (at: ViewPoint): string | undefined => renderer.pick?.(at);
      const root = draw(scene);
      const camera = cameraOf(webgl);
      const on = (point: THREE.Vector3): ViewPoint => screenOf(camera, point);

      // db's block, at the centre of its top and of its front.
      const db = blockOf(scene, 'db');
      expect(pick(on(topOf(db.box))), what).toBe('db');
      expect(pick(on(world({ x: db.box.x, y: db.box.y + db.box.height / 2, z: db.box.z - db.box.depth / 2 }))), what).toBe('db');
      // Every block at the centre of its top.
      for (const { service, box } of scene.blocks) expect(pick(on(topOf(box))), `${what}: ${service}`).toBe(service);

      // A point on the top floor's plate, in the cell in front of db's, where no block stands: nothing.
      const edge = scene.floors.find(({ title }) => title === 'wwis-net_edge');
      if (edge === undefined) throw new Error('wwis-net has no wwis-net_edge floor');
      const empty = { x: 240, y: edge.y, z: 80 };
      expect(empty.x > edge.x && empty.x < edge.x + edge.width && empty.z > edge.z && empty.z < edge.z + edge.depth).toBe(true);
      const standsThere = scene.blocks.filter(
        ({ box }) => box.y === edge.y && Math.abs(box.x - empty.x) < BLOCK / 2 && Math.abs(box.z - empty.z) < BLOCK / 2,
      );
      expect(standsThere).toEqual([]);
      expect(pick(on(world(empty))), `${what}: an empty plate`).toBeUndefined();

      // Pillars, pads and labels don't stop the line: through metrics' pillar and its pad on wwis-net_data, and the
      // top of db's label, it meets no block.
      const metrics = blockOf(scene, 'metrics');
      if (metrics.pillar === undefined) throw new Error('metrics has no pillar');
      const { bottom, top } = metrics.pillar;
      expect(pick(on(world({ ...bottom, y: (bottom.y + top.y) / 2 }))), `${what}: metrics' pillar`).toBeUndefined();
      const pad = metrics.pads[0];
      expect(pick(on(world({ ...pad, x: pad.x + 0.45 * BLOCK }))), `${what}: metrics' pad`).toBeUndefined();
      const label = the(root, 'label', { service: 'db' });
      const labelTop = label.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, label.scale.y - 2, 0));
      expect(pick(on(labelTop)), `${what}: db's label`).toBeUndefined();

      // Off the layout, in the view's corner: nothing.
      expect(pick({ x: 1, y: 1 }), `${what}: the corner`).toBeUndefined();
    }
  });

  it('[FR-M11] a press and release less than 4 px apart on a block selects it; a drag turns the view and selects nothing', async () => {
    const net = await recorded('wwis-net');
    const scene = reducedScene(net);
    const first = firstViewOf(net.layout, 4 / 3);
    const selected = vi.fn<(service: string) => void>();
    const { canvas, renderer, draw, webgl } = makeRenderer({ attached: true, onSelectService: selected });
    draw(scene);
    const db = screenOf(cameraOf(webgl), topOf(blockOf(scene, 'db').box));
    const selections = (): string[] => selected.mock.calls.map(([service]) => service);

    // Released where pressed, 3 px away, or 2.8 px away: db is selected each time.
    click(canvas, db);
    click(canvas, db, offsetBy(db, 3, 0));
    click(canvas, db, offsetBy(db, 2, 2));
    expect(selections()).toEqual(['db', 'db', 'db']);
    // 4 px away is a drag, and selects nothing; nor does a press of another button, or a click off the blocks.
    click(canvas, db, offsetBy(db, 4, 0));
    click(canvas, db, offsetBy(db, 0, -4));
    click(canvas, db, db, { button: 2 });
    click(canvas, { x: 1, y: 1 });
    expect(selections()).toEqual(['db', 'db', 'db']);

    // A drag from db's block, 60 px to the right: the camera goes a tenth of a turn round to its left, and nothing is
    // selected.
    draw(scene);
    const before = viewAround(cameraOf(webgl), first.target);
    drag(canvas, db, offsetBy(db, 60, 0));
    draw(scene);
    const after = viewAround(cameraOf(webgl), first.target);
    expect(after.azimuth).toBeCloseTo(before.azimuth - 36, 6);
    expect(after.elevation).toBeCloseTo(before.elevation, 6);
    expect(after.distance).toBeCloseTo(before.distance, 6);
    expect(selections()).toEqual(['db', 'db', 'db']);

    // In the turned view, a click where db's block now is selects it.
    const moved = screenOf(cameraOf(webgl), topOf(blockOf(scene, 'db').box));
    expect(Math.hypot(moved.x - db.x, moved.y - db.y)).toBeGreaterThan(4);
    click(canvas, moved);
    expect(selections()).toEqual(['db', 'db', 'db', 'db']);

    // Once disposed of, the renderer listens no more.
    renderer.dispose();
    click(canvas, moved);
    expect(selections()).toEqual(['db', 'db', 'db', 'db']);
  });

  it('[FR-M10] the cursor is grab, grabbing while dragging, and pointer over a block', async () => {
    const net = await recorded('wwis-net');
    const scene = reducedScene(net);
    const { canvas, draw, webgl } = makeRenderer({ attached: true });
    draw(scene);
    const db = screenOf(cameraOf(webgl), topOf(blockOf(scene, 'db').box));
    const empty = { x: 1, y: 1 };
    expect(canvas.style.cursor, 'over the view').toBe('grab');

    moveTo(canvas, db, false);
    expect(canvas.style.cursor, 'over db').toBe('pointer');
    moveTo(canvas, empty, false);
    expect(canvas.style.cursor, 'off the blocks').toBe('grab');
    moveTo(canvas, db, false);
    expect(canvas.style.cursor, 'over db again').toBe('pointer');

    // A click on db: grabbing while pressed, then a pointing hand again.
    press(canvas, db);
    expect(canvas.style.cursor, 'pressed on db').toBe('grabbing');
    release(canvas, db);
    expect(canvas.style.cursor, 'released on db').toBe('pointer');

    // A drag from an empty place, over db, to another: grabbing until the release, then an open hand.
    press(canvas, empty);
    expect(canvas.style.cursor, 'pressed off the blocks').toBe('grabbing');
    moveTo(canvas, db, true);
    expect(canvas.style.cursor, 'dragged over db').toBe('grabbing');
    moveTo(canvas, { x: 31, y: 1 }, true);
    expect(canvas.style.cursor, 'dragged off the blocks').toBe('grabbing');
    release(canvas, { x: 31, y: 1 });
    expect(canvas.style.cursor, 'released off the blocks').toBe('grab');
  });

  it('[FR-M10] without reduced motion a drag slows to a stop after the pointer stops; with it, the view stops at once', async () => {
    const net = await recorded('wwis-net');
    const first = firstViewOf(net.layout, 4 / 3);

    // With reduced motion, the view turns with the pointer, and stops when it does.
    {
      const scene = reducedScene(net);
      const { canvas, draw, webgl } = makeRenderer({ attached: true });
      draw(scene);
      press(canvas, { x: 100, y: 100 });
      moveTo(canvas, { x: 160, y: 100 }, true);
      draw(scene);
      expect(viewAround(cameraOf(webgl), first.target).azimuth, 'while dragging').toBeCloseTo(9, 6);
      release(canvas, { x: 160, y: 100 });
      for (let frame = 0; frame < 30; frame += 1) {
        draw(scene);
        expect(viewAround(cameraOf(webgl), first.target).azimuth, `frame ${frame} after the release`).toBeCloseTo(9, 6);
      }
    }

    // Without it, the view goes on turning after the release, less at each frame, until it has turned as far.
    {
      const { scene } = net;
      const { canvas, draw, webgl } = makeRenderer({ attached: true });
      draw(scene);
      drag(canvas, { x: 100, y: 100 }, { x: 160, y: 100 });
      const azimuths: number[] = [];
      for (let frame = 0; frame < 400; frame += 1) {
        draw(scene);
        azimuths.push(viewAround(cameraOf(webgl), first.target).azimuth);
      }
      expect(azimuths[0], 'the first frame after the release').toBeGreaterThan(10);
      const turns = azimuths.slice(1).map((azimuth, i) => azimuth - azimuths[i]);
      for (const [i, turn] of turns.slice(0, 50).entries()) {
        expect(turn, `frame ${i + 1} turns left`).toBeLessThan(0);
        if (i > 0) expect(Math.abs(turn), `frame ${i + 1} turns less`).toBeLessThan(Math.abs(turns[i - 1]));
      }
      expect(azimuths.at(-1), 'once stopped').toBeCloseTo(9, 3);
    }
  });

  it("[FR-M10] drags and the wheel keep the view from 15° to 80° above the floors and from half to four times the first distance, and it doesn't pan", async () => {
    const net = await recorded('wwis-net');
    const scene = reducedScene(net);
    const first = firstViewOf(net.layout, 4 / 3);
    const { canvas, draw, webgl } = makeRenderer({ attached: true });
    draw(scene);
    const view = (): Angles => {
      draw(scene);
      return viewAround(cameraOf(webgl), first.target);
    };
    const middle = { x: 400, y: 300 };

    // A drag up lowers the camera, a drag down raises it: 30 px is 18°, and they stop at 15° and 80°.
    drag(canvas, middle, offsetBy(middle, 0, -30));
    expect(view().elevation).toBeCloseTo(17, 6);
    drag(canvas, middle, offsetBy(middle, 0, -300));
    expect(view().elevation).toBeCloseTo(15, 6);
    drag(canvas, { x: 400, y: 0 }, { x: 400, y: 600 });
    expect(view().elevation).toBeCloseTo(80, 6);
    expect(view().azimuth).toBeCloseTo(45, 6);

    // The wheel zooms in down to half the first distance, and out up to four times it, where every floor is in view.
    for (let i = 0; i < 60; i += 1) wheel(canvas, middle, -100);
    expect(view().distance / first.distance).toBeCloseTo(0.5, 9);
    for (let i = 0; i < 80; i += 1) wheel(canvas, middle, 100);
    expect(view().distance / first.distance).toBeCloseTo(4, 9);
    expectFloorsInView(cameraOf(webgl), scene, 'at four times the first distance');

    // A drag with the right button, or with Shift, Ctrl or Meta held, which would pan: the view doesn't move.
    const still = view();
    const pans: PointerEventInit[] = [{ button: 2 }, { shiftKey: true }, { ctrlKey: true }, { metaKey: true }];
    for (const init of pans) {
      drag(canvas, middle, offsetBy(middle, 80, 50), init);
      draw(scene);
      const camera = cameraOf(webgl);
      expectView(camera, first.target, still, `a drag with ${JSON.stringify(init)}`);
      const centre = screenOf(camera, first.target);
      expect(Math.hypot(centre.x - 400, centre.y - 300), `${JSON.stringify(init)}: the target stays in the middle`).toBeLessThan(1e-6);
    }
  });
});
