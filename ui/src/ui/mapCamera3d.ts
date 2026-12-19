// Where the 3D map is seen from (FR-M10; spec §7, "3D camera"): the camera's position from its target, angles and
// distance, the first view, the view's buttons' steps and limits, the easing of their moves, and where a point of the
// map is on screen. Pure, in map units ("Axes") with angles in degrees, so the renderer (threeRenderer.ts) and the
// browser tests put things on screen with the same functions (ADR-0014).
import { MAP3D_CELL } from '../domain/layout3d';
import type { MapLayout3d } from '../domain/types';
import type { Point3d } from './mapScene3d';

/** The height of the camera's field of view, in degrees. */
export const MAP3D_FOV = 35;
/** How long a button's move takes. */
export const MAP3D_MOVE_MS = 300;
/** A press and release closer than this, in CSS pixels, is a click (FR-M11). */
export const MAP3D_CLICK_PX = 4;
/** The camera's angle above the floors stays between these, in degrees. */
export const MAP3D_ELEVATION_MIN = 15;
export const MAP3D_ELEVATION_MAX = 80;
/** Its distance stays between these times the first view's. */
export const MAP3D_ZOOM_MIN = 0.5;
export const MAP3D_ZOOM_MAX = 4;

const FIRST_AZIMUTH = 45;
const FIRST_ELEVATION = 35;
const ROTATE_STEP = 45;
const TILT_STEP = 15;
const ZOOM_STEP = 1.25;
/** How near a limit a view counts as at it: views read back from the camera are off by rounding. */
const AT_LIMIT = 1e-9;

/** Where the camera is: what it looks at, from which angles (in degrees) and how far. */
export interface CameraView {
  target: Point3d;
  /** The camera's angle to the right of the front: 0 straight in front of the target, 90 to its right. */
  azimuth: number;
  /** Its angle above the floors. */
  elevation: number;
  distance: number;
}

/** What the view's buttons do (FR-M10). */
export type ViewMove = 'zoomIn' | 'zoomOut' | 'rotateLeft' | 'rotateRight' | 'tiltUp' | 'tiltDown' | 'reset';

/** Every move, in the order of the view's buttons (FR-M10). */
export const VIEW_MOVES: readonly ViewMove[] = ['zoomIn', 'zoomOut', 'rotateLeft', 'rotateRight', 'tiltUp', 'tiltDown', 'reset'];

/** The size of a layout's box, which the first view is worked out from. */
export type LayoutBox = Pick<MapLayout3d, 'width' | 'depth' | 'height'>;

/** A button's move: from one view to another, starting at a time (FR-M10). */
export interface CameraMotion {
  from: CameraView;
  to: CameraView;
  startMs: number;
  durationMs: number;
}

const radians = (degrees: number): number => (degrees * Math.PI) / 180;

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** A size in CSS pixels. */
interface Size {
  width: number;
  height: number;
}

/** Half the narrower of the field of view's two angles, in radians, in a view of `aspect` (width over height). */
function narrowerHalfAngle(aspect: number): number {
  const half = radians(MAP3D_FOV / 2);
  return aspect > 0 ? Math.min(half, Math.atan(Math.tan(half) * aspect)) : half;
}

/**
 * The first view of a layout, or of the size of its box, in a view of `aspect`: the centre of the box, seen from 45°
 * right of the front and 35° up, from where the ball around the box just fits the view. A layout without services is
 * seen as a single cell.
 */
export function firstView(layout: MapLayout3d | LayoutBox, aspect: number): CameraView {
  const { width, depth, height } = layout.width > 0 && layout.depth > 0 ? layout : { width: MAP3D_CELL, depth: MAP3D_CELL, height: 0 };
  const radius = Math.hypot(width, height, depth) / 2;
  return {
    target: { x: width / 2, y: height / 2, z: depth / 2 },
    azimuth: FIRST_AZIMUTH,
    elevation: FIRST_ELEVATION,
    distance: radius / Math.sin(narrowerHalfAngle(aspect)),
  };
}

/** Where the camera stands for a view. */
export function cameraPosition({ target, azimuth, elevation, distance }: CameraView): Point3d {
  const across = distance * Math.cos(radians(elevation));
  return {
    x: target.x + across * Math.sin(radians(azimuth)),
    y: target.y + distance * Math.sin(radians(elevation)),
    z: target.z - across * Math.cos(radians(azimuth)),
  };
}

/** The azimuth of `first` that is the shorter way round from `azimuth`, to the left (smaller) when both are as long. */
function nearestTurn(first: number, azimuth: number): number {
  return first + 360 * Math.ceil((azimuth - first - 180) / 360);
}

/** The view a button gives from `view`, a step that would pass a limit stopping at it. */
export function stepView(view: CameraView, move: ViewMove, first: CameraView): CameraView {
  const nearest = first.distance * MAP3D_ZOOM_MIN;
  const farthest = first.distance * MAP3D_ZOOM_MAX;
  switch (move) {
    case 'zoomIn':
      return { ...view, distance: clamp(view.distance / ZOOM_STEP, nearest, farthest) };
    case 'zoomOut':
      return { ...view, distance: clamp(view.distance * ZOOM_STEP, nearest, farthest) };
    case 'rotateLeft':
      return { ...view, azimuth: view.azimuth - ROTATE_STEP };
    case 'rotateRight':
      return { ...view, azimuth: view.azimuth + ROTATE_STEP };
    case 'tiltUp':
      return { ...view, elevation: clamp(view.elevation + TILT_STEP, MAP3D_ELEVATION_MIN, MAP3D_ELEVATION_MAX) };
    case 'tiltDown':
      return { ...view, elevation: clamp(view.elevation - TILT_STEP, MAP3D_ELEVATION_MIN, MAP3D_ELEVATION_MAX) };
    case 'reset':
      return { ...first, azimuth: nearestTurn(first.azimuth, view.azimuth) };
  }
}

/** Whether a button's move is available from `view`: it isn't at the move's limit. */
export function canMove(view: CameraView, move: ViewMove, first: CameraView): boolean {
  switch (move) {
    case 'zoomIn':
      return view.distance > first.distance * MAP3D_ZOOM_MIN * (1 + AT_LIMIT);
    case 'zoomOut':
      return view.distance < first.distance * MAP3D_ZOOM_MAX * (1 - AT_LIMIT);
    case 'tiltUp':
      return view.elevation < MAP3D_ELEVATION_MAX - AT_LIMIT;
    case 'tiltDown':
      return view.elevation > MAP3D_ELEVATION_MIN + AT_LIMIT;
    case 'rotateLeft':
    case 'rotateRight':
    case 'reset':
      return true;
  }
}

/** A view that stays where it is. */
export const still = (view: CameraView): CameraMotion => ({ from: view, to: view, startMs: 0, durationMs: 0 });

/** Slow at both ends: s² (3 − 2s). */
const ease = (s: number): number => s * s * (3 - 2 * s);

const between = (from: number, to: number, e: number): number => from + (to - from) * e;

/** Where a motion has the camera at `nowMs`. */
export function viewAt({ from, to, startMs, durationMs }: CameraMotion, nowMs: number): CameraView {
  const elapsed = nowMs - startMs;
  if (!(elapsed < durationMs)) return to;
  if (!(elapsed > 0)) return from;
  const e = ease(elapsed / durationMs);
  return {
    target: { x: between(from.target.x, to.target.x, e), y: between(from.target.y, to.target.y, e), z: between(from.target.z, to.target.z, e) },
    azimuth: between(from.azimuth, to.azimuth, e),
    elevation: between(from.elevation, to.elevation, e),
    distance: between(from.distance, to.distance, e),
  };
}

/**
 * A button pressed at `nowMs` during `motion`: a move from where the camera is then to the step from the view the
 * motion is going to, so presses add up. Reset turns the shorter way round from where the camera is. With reduced
 * motion, the camera is there at once.
 */
export function moveView(motion: CameraMotion, move: ViewMove, first: CameraView, nowMs: number, reducedMotion: boolean): CameraMotion {
  const from = viewAt(motion, nowMs);
  const to = stepView(move === 'reset' ? from : motion.to, move, first);
  return reducedMotion ? { from: to, to, startMs: nowMs, durationMs: 0 } : { from, to, startMs: nowMs, durationMs: MAP3D_MOVE_MS };
}

/** Where a point of the map is in a view of `size` CSS pixels seen from `view`, from the view's top left corner. */
export function screenPoint(view: CameraView, point: Point3d, size: Size): { x: number; y: number } {
  const camera = cameraPosition(view);
  // The camera's axes, in map units: forward to the target, right along the floors, and up.
  const forward = normalized({ x: view.target.x - camera.x, y: view.target.y - camera.y, z: view.target.z - camera.z });
  // Map units run z towards the back, so right is up × forward here, where Three.js's world has forward × up.
  const right = normalized({ x: forward.z, y: 0, z: -forward.x });
  const up = cross(forward, right);
  const offset = { x: point.x - camera.x, y: point.y - camera.y, z: point.z - camera.z };
  const ahead = dot(offset, forward);
  const tan = Math.tan(radians(MAP3D_FOV / 2));
  const ndcX = dot(offset, right) / (ahead * tan * (size.width / size.height));
  const ndcY = dot(offset, up) / (ahead * tan);
  return { x: ((ndcX + 1) / 2) * size.width, y: ((1 - ndcY) / 2) * size.height };
}

const dot = (a: Point3d, b: Point3d): number => a.x * b.x + a.y * b.y + a.z * b.z;

const cross = (a: Point3d, b: Point3d): Point3d => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});

function normalized(v: Point3d): Point3d {
  const length = Math.hypot(v.x, v.y, v.z);
  return { x: v.x / length, y: v.y / length, z: v.z / length };
}
