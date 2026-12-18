// Where the 3D map is seen from (FR-M10; spec §7, "3D camera"): mapCamera3d is pure, so these tests give it the 3D
// layouts of the recorded sets (read as the app reads them, src/test/recordedProject.ts), of a generated project, and
// of a project without services, and check the views it gives against the numbers the spec works out.
//
// Views are in map units ("Axes"): y up, x from left to right and z from the front to the back, as the first view
// sees them. Angles are in degrees. Screen points are in CSS pixels from the view's top left corner.
import { describe, expect, it } from 'vitest';
import { layoutProject3d } from '../domain/layout3d';
import { groupProjects } from '../domain/projects';
import type { ContainerInfo, MapLayout3d, Project } from '../domain/types';
import { demo } from '../test/demoStack';
import { readRecordedProject } from '../test/recordedProject';
import {
  MAP3D_FOV,
  MAP3D_MOVE_MS,
  cameraPosition,
  canMove,
  firstView,
  moveView,
  screenPoint,
  stepView,
  still,
  viewAt,
  type CameraView,
  type ViewMove,
} from './mapCamera3d';
import type { Point3d } from './mapScene3d';

// Spec §7, "3D camera".
const FOV = 35;
const MOVE_MS = 300;
const FLOOR_GAP = 160;
const CELL = 160;

/** How close two numbers worked out in different ways must be. */
const CLOSE = 1e-9;

const MOVES: ViewMove[] = ['zoomIn', 'zoomOut', 'rotateLeft', 'rotateRight', 'tiltUp', 'tiltDown', 'reset'];

/** A view 800 × 600 CSS pixels, 4:3 as the view is in most areas (FR-M10), and one narrower and one wider. */
const VIEW = { width: 800, height: 600 };
const NARROW = { width: 300, height: 360 };
const WIDE = { width: 1200, height: 640 };
const aspectOf = ({ width, height }: { width: number; height: number }): number => width / height;

// ---- Layouts -------------------------------------------------------------------------------------------------------

async function recordedLayout(name: string): Promise<MapLayout3d> {
  return layoutProject3d((await readRecordedProject(name)).project);
}

/** 50 services on 4 networks, some on two or three, and a few on none: 4 floors and one without a network. */
function generatedLayout(): MapLayout3d {
  const networks = ['net-a', 'net-b', 'net-c', 'net-d'];
  const containers: ContainerInfo[] = Array.from({ length: 50 }, (_, index) => {
    const service = `svc-${String(index).padStart(2, '0')}`;
    return {
      ...demo('cache'),
      id: `${service}-1`,
      name: `wwis-gen-${service}-1`,
      project: 'wwis-gen',
      service,
      number: 1,
      networks:
        index % 11 === 10
          ? []
          : [networks[index % 4], ...(index % 3 === 0 ? [networks[(index + 1) % 4]] : []), ...(index % 7 === 0 ? [networks[(index + 2) % 4]] : [])],
      dependsOn: [],
    };
  });
  const [project]: Project[] = groupProjects(containers);
  return layoutProject3d(project);
}

/** The corners of every floor's plate, at its height. */
function floorCorners(layout: MapLayout3d): Point3d[] {
  return layout.floors.flatMap(({ x, z, width, depth, level }) => {
    const y = level * FLOOR_GAP;
    return [
      { x, y, z },
      { x: x + width, y, z },
      { x, y, z: z + depth },
      { x: x + width, y, z: z + depth },
    ];
  });
}

// ---- Views ---------------------------------------------------------------------------------------------------------

const radians = (degrees: number): number => (degrees * Math.PI) / 180;
const degrees = (angle: number): number => (angle * 180) / Math.PI;

/** The same angle within a turn, from 0 to 360. */
const withinTurn = (angle: number): number => ((angle % 360) + 360) % 360;

function expectClose(actual: number, expected: number, what: string, tolerance = CLOSE): void {
  expect(Math.abs(actual - expected), `${what}: ${actual}, not ${expected}`).toBeLessThanOrEqual(tolerance);
}

function expectPoint(actual: Point3d, expected: Point3d, what: string, tolerance = CLOSE): void {
  for (const axis of ['x', 'y', 'z'] as const) expectClose(actual[axis], expected[axis], `${what}: ${axis}`, tolerance);
}

/** Two views are the same: the same target, angles and distance. */
function expectView(actual: CameraView, expected: CameraView, what: string): void {
  expectPoint(actual.target, expected.target, `${what}: target`);
  expectClose(actual.azimuth, expected.azimuth, `${what}: azimuth`);
  expectClose(actual.elevation, expected.elevation, `${what}: elevation`);
  expectClose(actual.distance, expected.distance, `${what}: distance`);
}

/** Two views show the same: the same target, elevation and distance, and the same azimuth up to whole turns. */
function expectSameSight(actual: CameraView, expected: CameraView, what: string): void {
  expectView({ ...actual, azimuth: withinTurn(actual.azimuth) }, { ...expected, azimuth: withinTurn(expected.azimuth) }, what);
  expectPoint(cameraPosition(actual), cameraPosition(expected), `${what}: camera`, 1e-6);
}

/** The views that `moves` give one after the other from `view`. */
function stepsFrom(view: CameraView, moves: ViewMove[], first: CameraView): CameraView {
  return moves.reduce((current, move) => stepView(current, move, first), view);
}

const repeat = (move: ViewMove, times: number): ViewMove[] => Array.from({ length: times }, () => move);

/** The moves that are available from a view. */
const available = (view: CameraView, first: CameraView): ViewMove[] => MOVES.filter((move) => canMove(view, move, first));

/**
 * Every floor's corners are in a view of `size`, in front of the camera. The box's corners are on the ball that just
 * fits the view, so one can be on the view's edge: a millionth of a pixel past it is still in.
 */
function expectFloorsInView(layout: MapLayout3d, view: CameraView, size: { width: number; height: number }, what: string): void {
  const camera = cameraPosition(view);
  const toTarget = { x: view.target.x - camera.x, y: view.target.y - camera.y, z: view.target.z - camera.z };
  const edge = 1e-6;
  for (const corner of floorCorners(layout)) {
    const { x, y } = screenPoint(view, corner, size);
    const where = `${what}: the corner (${corner.x}, ${corner.y}, ${corner.z}) at (${x.toFixed(1)}, ${y.toFixed(1)})`;
    expect(x, where).toBeGreaterThanOrEqual(-edge);
    expect(x, where).toBeLessThanOrEqual(size.width + edge);
    expect(y, where).toBeGreaterThanOrEqual(-edge);
    expect(y, where).toBeLessThanOrEqual(size.height + edge);
    const ahead = (corner.x - camera.x) * toTarget.x + (corner.y - camera.y) * toTarget.y + (corner.z - camera.z) * toTarget.z;
    expect(ahead, `${where} is in front of the camera`).toBeGreaterThan(0);
  }
}

// ---- The camera ----------------------------------------------------------------------------------------------------

describe('mapCamera3d', () => {
  it("[FR-M10] the first view looks at the layout's centre from 45° right of the front and 35° up, with every floor in view", async () => {
    expect(MAP3D_FOV).toBe(FOV);
    const net = await recordedLayout('wwis-net');
    const demoLayout = await recordedLayout('wwis-demo');
    const generated = generatedLayout();
    expect([generated.blocks.length, generated.floors.length]).toEqual([50, 5]);

    // The centre of the layout's box; the distance at which the ball around the box fits the narrower of the field
    // of view's angles: 35° high in a 4:3 or wider view, 29.443° wide in a 300 × 360 view.
    const cases: [string, MapLayout3d, { width: number; height: number }, Point3d, number][] = [
      ['wwis-net, 4:3', net, VIEW, { x: 240, y: 160, z: 160 }, 1096.914],
      ['wwis-net, wide', net, WIDE, { x: 240, y: 160, z: 160 }, 1096.914],
      ['wwis-net, narrow', net, NARROW, { x: 240, y: 160, z: 160 }, 1297.985],
      ['wwis-demo, 4:3', demoLayout, VIEW, { x: 240, y: 0, z: 240 }, 1128.715],
    ];
    for (const [what, layout, size, target, distance] of cases) {
      const first = firstView(layout, aspectOf(size));
      expectPoint(first.target, target, what);
      expect(first.azimuth, what).toBe(45);
      expect(first.elevation, what).toBe(35);
      expectClose(first.distance, distance, `${what}: distance`, 1e-3);
    }

    // A generated layout: the centre of its box, and the radius of the ball around it.
    const box = firstView(generated, aspectOf(VIEW));
    expectPoint(box.target, { x: generated.width / 2, y: generated.height / 2, z: generated.depth / 2 }, 'generated');
    expectClose(box.distance, Math.hypot(generated.width, generated.height, generated.depth) / 2 / Math.sin(radians(FOV / 2)), 'generated');

    // A layout without services is seen as one of a single cell, CELL × 0 × CELL.
    const empty = firstView({ ...net, floors: [], blocks: [], links: [], width: 0, depth: 0, height: 0 }, aspectOf(VIEW));
    expectPoint(empty.target, { x: CELL / 2, y: 0, z: CELL / 2 }, 'empty');
    expectClose(empty.distance, 376.238, 'empty: distance', 1e-3);

    for (const [what, layout] of [['wwis-net', net], ['wwis-demo', demoLayout], ['generated', generated]] as const) {
      const first = firstView(layout, aspectOf(VIEW));
      // The camera is right of the front and in front of the target as far, 35° above it, at the distance.
      const camera = cameraPosition(first);
      const offset = { x: camera.x - first.target.x, y: camera.y - first.target.y, z: camera.z - first.target.z };
      expect(offset.x, `${what}: to the right`).toBeGreaterThan(0);
      expect(offset.z, `${what}: in front`).toBeLessThan(0);
      expectClose(offset.x, -offset.z, `${what}: 45° right of the front`, 1e-6);
      expectClose(degrees(Math.atan2(offset.y, Math.hypot(offset.x, offset.z))), 35, `${what}: 35° up`, 1e-9);
      expectClose(Math.hypot(offset.x, offset.y, offset.z), first.distance, `${what}: distance`, 1e-6);

      // It looks at the target, upright: the target in the middle of the view, a point above it straight above.
      const middle = screenPoint(first, first.target, VIEW);
      expectClose(middle.x, VIEW.width / 2, `${what}: the target's x`, 1e-6);
      expectClose(middle.y, VIEW.height / 2, `${what}: the target's y`, 1e-6);
      const above = screenPoint(first, { ...first.target, y: first.target.y + 100 }, VIEW);
      expectClose(above.x, VIEW.width / 2, `${what}: a point above the target`, 1e-6);
      expect(above.y, `${what}: a point above the target is higher`).toBeLessThan(VIEW.height / 2);
      // The right of the layout is on the right of the view, its front lower than its back.
      expect(screenPoint(first, { ...first.target, x: first.target.x + 100 }, VIEW).x, what).toBeGreaterThan(VIEW.width / 2);
      expect(screenPoint(first, { ...first.target, z: first.target.z - 100 }, VIEW).y, what).toBeGreaterThan(VIEW.height / 2);
    }

    // Every floor in view, in views of each shape, at any azimuth and elevation the first distance is seen from.
    for (const [what, layout] of [['wwis-net', net], ['wwis-demo', demoLayout], ['generated', generated]] as const) {
      for (const size of [VIEW, NARROW, WIDE]) {
        const first = firstView(layout, aspectOf(size));
        expectFloorsInView(layout, first, size, `${what} in ${size.width} × ${size.height}`);
        for (let azimuth = 0; azimuth < 360; azimuth += 45) {
          for (const elevation of [15, 35, 50, 65, 80]) {
            expectFloorsInView(layout, { ...first, azimuth, elevation }, size, `${what} in ${size.width} × ${size.height} at ${azimuth}°, ${elevation}°`);
          }
        }
      }
    }
  });

  it('[FR-M10] rotate turns by 45°, tilt by 15° between 15° and 80°, zoom by 1.25 times between half and four times the first distance; a move at its limit is reported unavailable; reset returns to the first view', async () => {
    const first = firstView(await recordedLayout('wwis-net'), aspectOf(VIEW));
    const d = first.distance;
    expect(available(first, first)).toEqual(MOVES);

    // Rotations turn the camera round the target, 45° at a time, with no limit, and the azimuth isn't brought back
    // within a turn. At 90° the camera is straight to the right of the target.
    expectView(stepView(first, 'rotateRight', first), { ...first, azimuth: 90 }, 'rotate right');
    expectView(stepView(first, 'rotateLeft', first), { ...first, azimuth: 0 }, 'rotate left');
    const right = cameraPosition(stepView(first, 'rotateRight', first));
    expectClose(right.z, first.target.z, 'at 90°, level with the target from the front', 1e-6);
    expect(right.x, 'at 90°, right of the target').toBeGreaterThan(first.target.x);
    const turned = stepsFrom(first, repeat('rotateRight', 8), first);
    expectView(turned, { ...first, azimuth: 405 }, 'eight rotations right');
    expectPoint(cameraPosition(turned), cameraPosition(first), 'eight rotations right: the camera', 1e-6);
    expectView(stepsFrom(first, repeat('rotateLeft', 9), first), { ...first, azimuth: -360 }, 'nine rotations left');
    expect(available(turned, first)).toEqual(MOVES);

    // Tilt: 35° up to 80°, where Tilt up is no longer available and changes nothing.
    const tilts = [1, 2, 3].map((times) => stepsFrom(first, repeat('tiltUp', times), first).elevation);
    expect(tilts).toEqual([50, 65, 80]);
    const top = stepsFrom(first, repeat('tiltUp', 3), first);
    expect(canMove(top, 'tiltUp', first)).toBe(false);
    expect(available(top, first)).toEqual(MOVES.filter((move) => move !== 'tiltUp'));
    expectView(stepView(top, 'tiltUp', first), top, 'tilt up at 80°');
    // Down to 15°: a step that would pass the limit stops at it.
    const down = stepView(first, 'tiltDown', first);
    expect(down.elevation).toBe(20);
    expect(canMove(down, 'tiltDown', first)).toBe(true);
    const bottom = stepView(down, 'tiltDown', first);
    expectView(bottom, { ...first, elevation: 15 }, 'tilt down from 20°');
    expect(available(bottom, first)).toEqual(MOVES.filter((move) => move !== 'tiltDown'));
    expectView(stepView(bottom, 'tiltDown', first), bottom, 'tilt down at 15°');

    // Zoom in: the distance divided by 1.25 each time, down to half the first distance.
    const ins = [1, 2, 3, 4].map((times) => stepsFrom(first, repeat('zoomIn', times), first).distance);
    [d / 1.25, d / 1.25 ** 2, d / 1.25 ** 3, d / 2].forEach((expected, i) => expectClose(ins[i], expected, `zoom in ×${i + 1}`));
    const closest = stepsFrom(first, repeat('zoomIn', 4), first);
    expect(available(closest, first)).toEqual(MOVES.filter((move) => move !== 'zoomIn'));
    expectView(stepView(closest, 'zoomIn', first), closest, 'zoom in at half the first distance');
    // Zoom out: multiplied by 1.25 each time, up to four times the first distance.
    const outs = [6, 7].map((times) => stepsFrom(first, repeat('zoomOut', times), first).distance);
    expectClose(outs[0], d * 1.25 ** 6, 'zoom out ×6');
    expectClose(outs[1], d * 4, 'zoom out ×7');
    const farthest = stepsFrom(first, repeat('zoomOut', 7), first);
    expect(available(farthest, first)).toEqual(MOVES.filter((move) => move !== 'zoomOut'));
    expectView(stepView(farthest, 'zoomOut', first), farthest, 'zoom out at four times the first distance');
    // Zoom and tilt don't turn, rotations don't tilt or zoom.
    expect(stepView(first, 'zoomIn', first).azimuth).toBe(45);
    expect(stepView(first, 'tiltUp', first).distance).toBe(d);
    expect(stepView(first, 'rotateRight', first).elevation).toBe(35);

    // Reset view gives the first view, from anywhere, and is always available.
    const wandered = stepsFrom(first, ['rotateRight', 'rotateRight', 'tiltUp', 'zoomIn', 'zoomIn'], first);
    expect(available(wandered, first)).toEqual(MOVES);
    expectSameSight(stepView(wandered, 'reset', first), first, 'reset');
    expectSameSight(stepView(farthest, 'reset', first), first, 'reset from the farthest');
    expectSameSight(stepView(bottom, 'reset', first), first, 'reset from the lowest');
    expect(canMove(first, 'reset', first)).toBe(true);
    // The shorter way round: from 270° to 405°, from -90° to 45°; from 225°, both as long, to the left, to 45°.
    expect(stepView(stepsFrom(first, repeat('rotateRight', 5), first), 'reset', first).azimuth).toBe(405);
    expect(stepView(stepsFrom(first, repeat('rotateLeft', 3), first), 'reset', first).azimuth).toBe(45);
    expect(stepView(stepsFrom(first, repeat('rotateRight', 4), first), 'reset', first).azimuth).toBe(45);
  });

  it('[FR-M10] a move eases over 300 ms; with reduced motion it is immediate', async () => {
    expect(MAP3D_MOVE_MS).toBe(MOVE_MS);
    const first = firstView(await recordedLayout('wwis-net'), aspectOf(VIEW));
    const d = first.distance;
    const start = 10_000;

    // Rotate right, pressed at `start`: the azimuth goes from 45° to 90° along e(s) = s² (3 − 2s), slow at both ends.
    const rotating = moveView(still(first), 'rotateRight', first, start, false);
    const eased: [number, number][] = [
      [0, 0],
      [30, 0.028],
      [75, 0.15625],
      [150, 0.5],
      [225, 0.84375],
      [270, 0.972],
      [300, 1],
      [1000, 1],
    ];
    for (const [after, e] of eased) {
      const view = viewAt(rotating, start + after);
      expectView(view, { ...first, azimuth: 45 + 45 * e }, `rotate right, ${after} ms in`);
    }
    // Before the move, a still view stays where it is.
    expectView(viewAt(still(first), start), first, 'still');
    expectView(viewAt(still(first), start + 5000), first, 'still, later');

    // Zoom in eases the distance, tilt up the elevation.
    expectClose(viewAt(moveView(still(first), 'zoomIn', first, start, false), start + 150).distance, d - (d - d / 1.25) / 2, 'zoom in, halfway');
    expectClose(viewAt(moveView(still(first), 'tiltUp', first, start, false), start + 75).elevation, 35 + 15 * 0.15625, 'tilt up, 75 ms in');

    // A press during a move steps from that move's view, and starts from where the camera is then: two quick presses
    // of Rotate right turn 90°.
    const again = moveView(rotating, 'rotateRight', first, start + 150, false);
    expectView(viewAt(again, start + 150), { ...first, azimuth: 67.5 }, 'the second press starts where the camera is');
    expectView(viewAt(again, start + 150 + 150), { ...first, azimuth: 67.5 + (135 - 67.5) * 0.5 }, 'halfway through the second move');
    expectView(viewAt(again, start + 150 + 300), { ...first, azimuth: 135 }, 'the end of the second move');
    // Five quick presses turn the way of the button, all 225°, not the shorter way round.
    let presses = still(first);
    for (let i = 0; i < 5; i += 1) presses = moveView(presses, 'rotateRight', first, start + 10 * i, false);
    expect(viewAt(presses, start + 40 + 300).azimuth).toBe(270);
    for (const at of [100, 200, 300]) expect(viewAt(presses, start + 40 + at).azimuth, `${at} ms in`).toBeGreaterThan(viewAt(presses, start + 40 + at - 100).azimuth);
    // Limits are judged on the move's view: three quick Tilt ups reach 80°, a fourth changes nothing.
    let tilting = still(first);
    for (let i = 0; i < 4; i += 1) tilting = moveView(tilting, 'tiltUp', first, start + 10 * i, false);
    expect(viewAt(tilting, start + 1000).elevation).toBe(80);

    // Reset eases back to the first view, the shorter way round: from 270°, on to 405°.
    const away = still({ ...first, azimuth: 270, elevation: 65, distance: d / 2 });
    const resetting = moveView(away, 'reset', first, start, false);
    expectView(viewAt(resetting, start + 150), { ...first, azimuth: 337.5, elevation: 50, distance: d / 2 + (d - d / 2) / 2 }, 'reset, halfway');
    expectSameSight(viewAt(resetting, start + 300), first, 'reset, done');

    // With reduced motion, a move gives its view at once.
    for (const move of MOVES) {
      const at = moveView(still(first), move, first, start, true);
      expectView(viewAt(at, start), stepView(first, move, first), `${move} with reduced motion`);
      expectView(viewAt(at, start + 1), stepView(first, move, first), `${move} with reduced motion, later`);
    }
    // Also from a move in flight: from where it was going.
    const cut = moveView(rotating, 'rotateRight', first, start + 150, true);
    expectView(viewAt(cut, start + 150), { ...first, azimuth: 135 }, 'reduced motion during a move');
  });
});
