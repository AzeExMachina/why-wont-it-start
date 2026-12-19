// Draws the 3D map's scene (mapScene3d.ts) with Three.js on a WebGL canvas (FR-M8, FR-M9; ADR-0013), in the theme's
// colours so it follows light and dark mode (NFR-4): a translucent plate per floor with its network's name, a block per
// service with its label, outline, pillar, pads and pulse, and an arrow per dependency with its head and label.
//
// The objects are made the first time the scene has them, kept by floor, service or dependency, and updated in place at
// each frame; what the scene no longer has is removed and disposed of (NFR-3). A label's canvas is written again only
// when what it shows changes. Its WebGLRenderer comes from a factory, so the tests give it a stand-in that needs no GPU
// (ADR-0014).
//
// The scene's point (x, y, z) is drawn at (x, y, −z): the ground plan's z runs towards the back, Three.js's towards the
// viewer (spec §7, "Axes").
//
// The camera starts at the layout's first view (mapCamera3d.ts) and goes back to it when the layout's box changes size;
// OrbitControls turn it and zoom it within the limits as the pointer drags and the wheel turns, without panning, and
// without inertia when the user prefers reduced motion (FR-M10). The view's buttons move it too (`move`), easing over
// MAP3D_MOVE_MS, and the renderer says which of them are available as that changes. A click on a block, a release
// less than MAP3D_CLICK_PX from its press, selects its service, which a Raycaster picks, and the renderer says which
// block the pointer is over (FR-M11). When the browser takes the WebGL context back, it says so (FR-M12).
import { decomposeColor, hslToRgb, type Theme } from '@mui/material/styles';
import {
  AmbientLight,
  BackSide,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  DynamicDrawUsage,
  Line,
  LineBasicMaterial,
  LineDashedMaterial,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Raycaster,
  RingGeometry,
  Scene,
  SpriteMaterial,
  Sprite,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
  type Object3D,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { Phase } from '../domain/types';
import type { Point } from './mapScene';
import {
  MAP3D_CLICK_PX,
  MAP3D_ELEVATION_MAX,
  MAP3D_ELEVATION_MIN,
  MAP3D_FOV,
  MAP3D_ZOOM_MAX,
  MAP3D_ZOOM_MIN,
  VIEW_MOVES,
  cameraPosition,
  canMove,
  firstView,
  moveView,
  still,
  viewAt,
  type CameraMotion,
  type CameraView,
  type LayoutBox,
  type ViewMove,
} from './mapCamera3d';
import type { MapRenderer } from './mapRenderer';
import type { MapScene3d, Point3d, SceneArrow, SceneBlock, SceneFloor } from './mapScene3d';
import { phaseColour } from './phaseColour';

/** What the renderer asks of its WebGLRenderer. */
export type WebGLRendererLike = Pick<WebGLRenderer, 'render' | 'setSize' | 'setPixelRatio' | 'dispose'>;

export interface ThreeRendererOptions {
  /** Makes the WebGLRenderer that draws on the canvas: one on a transparent WebGL 2 context unless given. */
  createWebGLRenderer?: (canvas: HTMLCanvasElement) => WebGLRendererLike;
  /** A block was clicked: its service is to be selected (FR-M11). */
  onSelectService?: (service: string) => void;
  /** The pointer came over a block, or left the blocks: the service under it, if any (FR-M11). */
  onHoverService?: (service: string | undefined) => void;
  /** The moves that are available changed, as the view's buttons show them (FR-M10; spec §7, "Limits"). */
  onMovesChange?: (available: ReadonlySet<ViewMove>) => void;
  /** The browser took the WebGL context back: the renderer is to be disposed of (FR-M12). */
  onContextLost?: () => void;
  /** The time in milliseconds, which a button's move eases by: the page's clock unless given. */
  now?: () => number;
}

/** The 3D map's renderer, which the view's buttons move (FR-M10). */
export interface ThreeMapRenderer extends MapRenderer<MapScene3d> {
  /** A view's button was pressed: the camera makes its move, from the next frame on. */
  move(move: ViewMove): void;
}

// ---- Sizes, in map units -------------------------------------------------------------------------------------------

/** A plate's thickness: thinner than a block lying flat, so a service that is down still shows above its floor. */
const PLATE_THICKNESS = 2;
const PLATE_OPACITY = 0.08;
/** How far above its floor a flat thing lies, so the plate doesn't cover it. */
const FLOOR_NAME_LIFT = 0.5;
const PAD_LIFT = 0.5;
const PULSE_LIFT = 0.25;
/** Room between a plate's front left corner and its network's name. */
const FLOOR_NAME_MARGIN = 8;
/** How far an outline stands out around its block. */
const OUTLINE_WIDTH = 3;
const PILLAR_RADIUS = 6;
/** A pad: a ring as wide as its block, this share of it open in the middle. */
const PAD_OPENING = 0.72;
const PULSE_OPACITY = 0.3;
/** The room between the top of a block and its label. */
const LABEL_GAP = 8;
/** The points an arrow's line is drawn through, from its start to its end. */
const ARROW_SAMPLES = 32;
const ARROW_DASH = { dashSize: 6, gapSize: 4 };
const HEAD_LENGTH = 12;
const HEAD_RADIUS = 5;
/** Labels are drawn after everything else. */
const LABEL_ORDER = 2;

// ---- Text ----------------------------------------------------------------------------------------------------------

/** Canvas pixels for each map unit in the canvases text is written on. */
const TEXT_PX = 2;
/** Canvases grow in steps of this many pixels, so a slightly longer text doesn't need a new size. */
const CANVAS_STEP = 64;
const LINE_HEIGHT = 15;
const LABEL_PADDING = 6;

/** A line of text: its size in map units, its weight, and its colour. */
interface TextLine {
  text: string;
  size: number;
  weight: number;
  colour: string;
}

/** How a canvas's text is laid out: in a box of the background colour, and where in the canvas. */
interface TextStyle {
  fontFamily: string;
  background?: { fill: string; border: string };
  /** Where the text sits in its canvas, which may be larger: the sprite or plane it is on is anchored there. */
  anchor: 'centre' | 'bottom' | 'bottom left';
}

/** A canvas that text is written on, and the texture that shows it; its size in map units. */
interface TextCanvas {
  readonly texture: CanvasTexture;
  readonly width: number;
  readonly height: number;
  /** Writes the lines, unless they and their style are those written last (NFR-3). */
  write(lines: readonly TextLine[], style: TextStyle): void;
}

const fontOf = ({ size, weight }: TextLine, fontFamily: string): string => `${weight} ${size * TEXT_PX}px ${fontFamily}`;

function textCanvas(): TextCanvas {
  const canvas = document.createElement('canvas');
  canvas.width = CANVAS_STEP;
  canvas.height = CANVAS_STEP;
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  let written: string | undefined;
  return {
    texture,
    get width() {
      return canvas.width / TEXT_PX;
    },
    get height() {
      return canvas.height / TEXT_PX;
    },
    write(lines, style) {
      const key = JSON.stringify([lines, style]);
      if (key === written) return;
      const ctx = canvas.getContext('2d');
      if (ctx === null) return;
      const padding = style.background === undefined ? 0 : LABEL_PADDING * TEXT_PX;
      const textWidth = Math.max(
        0,
        ...lines.map((line) => {
          ctx.font = fontOf(line, style.fontFamily);
          return ctx.measureText(line.text).width;
        }),
      );
      const boxWidth = Math.ceil(textWidth + 2 * padding);
      const boxHeight = Math.ceil(lines.length * LINE_HEIGHT * TEXT_PX + 2 * padding);
      if (boxWidth > canvas.width || boxHeight > canvas.height) {
        canvas.width = Math.max(canvas.width, Math.ceil(boxWidth / CANVAS_STEP) * CANVAS_STEP);
        canvas.height = Math.max(canvas.height, Math.ceil(boxHeight / CANVAS_STEP) * CANVAS_STEP);
        // The texture was made for the old size: the GPU makes it again, at the new one.
        if (written !== undefined) texture.dispose();
      }
      written = key;

      const left = style.anchor === 'bottom left' ? 0 : (canvas.width - boxWidth) / 2;
      const top = style.anchor === 'centre' ? (canvas.height - boxHeight) / 2 : canvas.height - boxHeight;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (style.background !== undefined) {
        ctx.beginPath();
        ctx.roundRect(left + 0.5, top + 0.5, boxWidth - 1, boxHeight - 1, 4 * TEXT_PX);
        ctx.fillStyle = style.background.fill;
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = style.background.border;
        ctx.stroke();
      }
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      lines.forEach((line, i) => {
        ctx.font = fontOf(line, style.fontFamily);
        ctx.fillStyle = line.colour;
        ctx.fillText(line.text, left + padding, top + padding + (i + 0.5) * LINE_HEIGHT * TEXT_PX);
      });
      texture.needsUpdate = true;
    },
  };
}

// ---- Colours -------------------------------------------------------------------------------------------------------

/** A CSS colour of the theme as a Three.js colour: its red, green and blue, without its alpha. */
function threeColour(css: string): Color {
  const { type, values } = decomposeColor(css.startsWith('hsl') ? hslToRgb(css) : css);
  if (!type.startsWith('rgb')) return new Color(css);
  return new Color().setRGB(values[0] / 255, values[1] / 255, values[2] / 255, SRGBColorSpace);
}

/** The theme's colours, as the scene's objects and canvases use them. */
interface Palette {
  /** A block's colour: its phase's, as the timeline gives it (FR-T2), or the disabled text colour without one. */
  block(phase: Phase | undefined): Color;
  plate: Color;
  arrow: Color;
  error: Color;
  selected: Color;
  highlighted: Color;
  /** The colours text is written in, as CSS. */
  css: { primary: string; secondary: string; error: string; paper: string; divider: string; fontFamily: string };
}

const palettes = new WeakMap<Theme, Palette>();

/** The colours of `theme`, worked out once for each theme. */
function paletteOf(theme: Theme): Palette {
  const known = palettes.get(theme);
  if (known !== undefined) return known;
  const { text, error, primary, background, divider } = theme.palette;
  const phases = new Map<Phase, Color>();
  const unknown = threeColour(text.disabled);
  const palette: Palette = {
    block(phase) {
      if (phase === undefined) return unknown;
      let colour = phases.get(phase);
      if (colour === undefined) {
        colour = threeColour(phaseColour(theme, phase));
        phases.set(phase, colour);
      }
      return colour;
    },
    plate: threeColour(text.primary),
    arrow: threeColour(text.secondary),
    error: threeColour(error.main),
    selected: threeColour(primary.main),
    highlighted: threeColour(text.primary),
    css: {
      primary: text.primary,
      secondary: text.secondary,
      error: error.main,
      paper: background.paper,
      divider,
      fontFamily: theme.typography.fontFamily ?? 'sans-serif',
    },
  };
  palettes.set(theme, palette);
  return palette;
}

// ---- Shapes --------------------------------------------------------------------------------------------------------

/** The geometries every object of one kind shares, each sized by its object's scale. */
function sharedGeometries() {
  return {
    /** A unit box standing on its base's centre: blocks and their outlines. */
    box: new BoxGeometry(1, 1, 1).translate(0, 0.5, 0),
    /** A unit box hanging from its top's front left corner: plates. */
    plate: new BoxGeometry(1, 1, 1).translate(0.5, -0.5, -0.5),
    /** A unit square from its bottom left corner, which the floor's name is written on. */
    sign: new PlaneGeometry(1, 1).translate(0.5, 0.5, 0),
    /** A flat unit square around its centre: pulses. */
    square: new PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    /** A flat ring as wide as a unit, open in the middle: pads. */
    ring: new RingGeometry(PAD_OPENING / 2, 0.5, 32).rotateX(-Math.PI / 2),
    /** A unit cylinder standing on its base's centre: pillars. */
    pillar: new CylinderGeometry(1, 1, 1, 12).translate(0, 0.5, 0),
    /** A cone with its tip at the origin, pointing up: arrow heads. */
    cone: new ConeGeometry(HEAD_RADIUS, HEAD_LENGTH, 12).translate(0, -HEAD_LENGTH / 2, 0),
  };
}

type Shared = ReturnType<typeof sharedGeometries>;

/** Where the scene's point is in the world (spec §7, "Axes"). */
const place = (object: Object3D, { x, y, z }: Point3d, lift = 0): void => {
  object.position.set(x, y + lift, -z);
};

/** Marks an object with what it shows, for picking (FR-M11) and for the tests. */
function tagged<T extends Object3D>(object: T, data: Record<string, string | number>): T {
  object.userData = data;
  return object;
}

// ---- Floors --------------------------------------------------------------------------------------------------------

interface FloorView {
  plate: Mesh<BoxGeometry, MeshBasicMaterial>;
  name: Mesh<PlaneGeometry, MeshBasicMaterial>;
  nameText: TextCanvas;
}

function makeFloor(shared: Shared, { level }: SceneFloor): FloorView {
  const plate = tagged(
    new Mesh(shared.plate, new MeshBasicMaterial({ transparent: true, opacity: PLATE_OPACITY, depthWrite: false })),
    { part: 'plate', level },
  );
  const nameText = textCanvas();
  const name = tagged(
    new Mesh(shared.sign, new MeshBasicMaterial({ map: nameText.texture, transparent: true, depthWrite: false })),
    { part: 'floorName', level },
  );
  // Lying on the plate, read from the front: its top towards the back.
  name.rotation.x = -Math.PI / 2;
  return { plate, name, nameText };
}

function updateFloor({ plate, name, nameText }: FloorView, floor: SceneFloor, palette: Palette): void {
  plate.position.set(floor.x, floor.y, -floor.z);
  plate.scale.set(floor.width, PLATE_THICKNESS, floor.depth);
  plate.material.color.copy(palette.plate);

  // Its network's name, at the plate's front left corner, made smaller when it is wider than the plate.
  nameText.write([{ text: floor.title, size: 12, weight: 600, colour: palette.css.secondary }], {
    fontFamily: palette.css.fontFamily,
    anchor: 'bottom left',
  });
  const fit = Math.min(1, Math.max(floor.width - 2 * FLOOR_NAME_MARGIN, 0) / nameText.width);
  name.position.set(floor.x + FLOOR_NAME_MARGIN, floor.y + FLOOR_NAME_LIFT, -(floor.z + FLOOR_NAME_MARGIN));
  name.scale.set(nameText.width * fit, nameText.height * fit, 1);
}

function disposeFloor({ plate, name, nameText }: FloorView): void {
  plate.removeFromParent();
  name.removeFromParent();
  plate.material.dispose();
  name.material.dispose();
  nameText.texture.dispose();
}

// ---- Blocks --------------------------------------------------------------------------------------------------------

interface BlockView {
  block: Mesh<BoxGeometry, MeshLambertMaterial>;
  outline: Mesh<BoxGeometry, MeshBasicMaterial>;
  label: Sprite;
  labelText: TextCanvas;
  pillar: Mesh<CylinderGeometry, MeshLambertMaterial>;
  pads: Mesh<RingGeometry, MeshLambertMaterial>[];
  pulse: Mesh<PlaneGeometry, MeshBasicMaterial>;
}

function makeBlock(shared: Shared, { service }: SceneBlock): BlockView {
  const labelText = textCanvas();
  const labelMaterial = new SpriteMaterial({
    map: labelText.texture,
    transparent: true,
    // Over everything else, so no floor or block hides it (FR-M8).
    depthTest: false,
    depthWrite: false,
  });
  const label = tagged(new Sprite(labelMaterial), { part: 'label', service });
  label.center.set(0.5, 0);
  label.renderOrder = LABEL_ORDER;
  return {
    block: tagged(new Mesh(shared.box, new MeshLambertMaterial()), { part: 'block', service }),
    // A box a little larger than the block, seen from inside: a border around the block from any side.
    outline: tagged(new Mesh(shared.box, new MeshBasicMaterial({ side: BackSide })), { part: 'outline', service }),
    label,
    labelText,
    pillar: tagged(new Mesh(shared.pillar, new MeshLambertMaterial()), { part: 'pillar', service }),
    pads: [],
    pulse: tagged(
      new Mesh(shared.square, new MeshBasicMaterial({ transparent: true, opacity: PULSE_OPACITY, depthWrite: false })),
      { part: 'pulse', service },
    ),
  };
}

function updateBlock(view: BlockView, scene: Scene, shared: Shared, block: SceneBlock, palette: Palette): void {
  const { box } = block;
  const colour = palette.block(block.phase);

  place(view.block, box);
  view.block.scale.set(box.width, box.height, box.depth);
  view.block.material.color.copy(colour);

  view.outline.visible = block.selected || block.highlighted;
  place(view.outline, box, -OUTLINE_WIDTH);
  view.outline.scale.set(box.width + 2 * OUTLINE_WIDTH, box.height + 2 * OUTLINE_WIDTH, box.depth + 2 * OUTLINE_WIDTH);
  view.outline.material.color.copy(block.selected ? palette.selected : palette.highlighted);

  // Its 2D node's lines (FR-M3), above the block: the name and the phase in the text colour, the rest quieter.
  view.labelText.write(
    block.lines.map((text, i) => ({
      text,
      size: i === 0 ? 13 : 12,
      weight: i === 0 ? 600 : 400,
      colour: i < 2 ? palette.css.primary : palette.css.secondary,
    })),
    { fontFamily: palette.css.fontFamily, background: { fill: palette.css.paper, border: palette.css.divider }, anchor: 'bottom' },
  );
  place(view.label, box, box.height + LABEL_GAP);
  view.label.scale.set(view.labelText.width, view.labelText.height, 1);

  const { pillar } = block;
  view.pillar.visible = pillar !== undefined;
  if (pillar !== undefined) {
    place(view.pillar, pillar.bottom);
    view.pillar.scale.set(PILLAR_RADIUS, pillar.top.y - pillar.bottom.y, PILLAR_RADIUS);
  }
  view.pillar.material.color.copy(colour);

  // A pad for each of its other floors: made or let go as their number changes.
  while (view.pads.length > block.pads.length) disposeObject(view.pads.pop());
  while (view.pads.length < block.pads.length) {
    const pad = tagged(new Mesh(shared.ring, new MeshLambertMaterial({ side: DoubleSide })), {
      part: 'pad',
      service: block.service,
    });
    view.pads.push(pad);
    scene.add(pad);
  }
  block.pads.forEach((at, i) => {
    const pad = view.pads[i];
    place(pad, at, PAD_LIFT);
    pad.scale.set(box.width, 1, box.depth);
    pad.material.color.copy(colour);
  });

  // The pulse, a band on the floor around the block (FR-M3), which the block covers in the middle.
  view.pulse.visible = block.pulseWidth > 0;
  place(view.pulse, box, PULSE_LIFT);
  view.pulse.scale.set(box.width + 2 * block.pulseWidth, 1, box.depth + 2 * block.pulseWidth);
  view.pulse.material.color.copy(colour);
}

/** Removes an object from the scene and disposes of its material; geometries are shared, or let go by their owner. */
function disposeObject(object: Mesh | Sprite | undefined): void {
  if (object === undefined) return;
  object.removeFromParent();
  const { material } = object;
  for (const each of Array.isArray(material) ? material : [material]) each.dispose();
}

function blockObjects(view: BlockView): (Mesh | Sprite)[] {
  return [view.block, view.outline, view.label, view.pillar, view.pulse, ...view.pads];
}

function disposeBlock(view: BlockView): void {
  for (const object of blockObjects(view)) disposeObject(object);
  view.labelText.texture.dispose();
}

// ---- Arrows --------------------------------------------------------------------------------------------------------

interface ArrowView {
  line: Line<BufferGeometry, LineBasicMaterial>;
  positions: BufferAttribute;
  distances: BufferAttribute;
  head: Mesh<ConeGeometry, MeshBasicMaterial>;
  label: Sprite;
  labelText: TextCanvas;
}

const lineMaterial = (dashed: boolean): LineBasicMaterial =>
  dashed ? new LineDashedMaterial(ARROW_DASH) : new LineBasicMaterial();

function makeArrow(shared: Shared, { from, to, dashed }: SceneArrow): ArrowView {
  const positions = new BufferAttribute(new Float32Array((ARROW_SAMPLES + 1) * 3), 3).setUsage(DynamicDrawUsage);
  const distances = new BufferAttribute(new Float32Array(ARROW_SAMPLES + 1), 1).setUsage(DynamicDrawUsage);
  const geometry = new BufferGeometry().setAttribute('position', positions).setAttribute('lineDistance', distances);
  const labelText = textCanvas();
  return {
    line: tagged(new Line(geometry, lineMaterial(dashed)), { part: 'arrow', from, to }),
    positions,
    distances,
    head: tagged(new Mesh(shared.cone, new MeshBasicMaterial()), { part: 'arrowHead', from, to }),
    label: tagged(new Sprite(new SpriteMaterial({ map: labelText.texture, transparent: true, depthWrite: false })), {
      part: 'arrowLabel',
      from,
      to,
    }),
    labelText,
  };
}

const UP = new Vector3(0, 1, 0);
// Scratch vectors, so a frame allocates none.
const start = new Vector3();
const control = new Vector3();
const end = new Vector3();
const point = new Vector3();
const previous = new Vector3();
const direction = new Vector3();

/**
 * The arrow's line through the scene's points (FR-M9), in the world: a straight line between two, or the curve from the
 * first to the last that passes through the middle one halfway; and the distance along it at each point, for dashes.
 */
function updateArrowLine({ positions, distances }: ArrowView, { points }: SceneArrow): void {
  const first = points[0];
  const last = points[points.length - 1];
  const middle = points.length > 2 ? points[Math.floor(points.length / 2)] : undefined;
  start.set(first.x, first.y, -first.z);
  end.set(last.x, last.y, -last.z);
  // A quadratic Bézier whose control point puts its middle, at t = ½, on the scene's middle point.
  if (middle !== undefined) control.set(middle.x, middle.y, -middle.z).multiplyScalar(2).addScaledVector(start, -0.5).addScaledVector(end, -0.5);
  const values = positions.array as Float32Array;
  const along = distances.array as Float32Array;
  for (let i = 0; i <= ARROW_SAMPLES; i += 1) {
    const t = i / ARROW_SAMPLES;
    if (middle === undefined) point.lerpVectors(start, end, t);
    else point.copy(start).multiplyScalar((1 - t) * (1 - t)).addScaledVector(control, 2 * t * (1 - t)).addScaledVector(end, t * t);
    point.toArray(values, 3 * i);
    // Distances along the points as stored, so the dashes follow the line that is drawn.
    point.fromArray(values, 3 * i);
    along[i] = i === 0 ? 0 : along[i - 1] + point.distanceTo(previous);
    previous.copy(point);
  }
  positions.needsUpdate = true;
  distances.needsUpdate = true;
}

function updateArrow(view: ArrowView, arrow: SceneArrow, palette: Palette): void {
  const { line, head } = view;
  if (line.material instanceof LineDashedMaterial !== arrow.dashed) {
    line.material.dispose();
    line.material = lineMaterial(arrow.dashed);
  }
  updateArrowLine(view, arrow);
  line.geometry.computeBoundingSphere();
  // Between services that share no network: in the error colour (FR-M9).
  const colour = arrow.noSharedNetwork ? palette.error : palette.arrow;
  line.material.color.copy(colour);

  // Its head at the dependency, pointing the way the line ends.
  const values = view.positions.array as Float32Array;
  point.fromArray(values, 3 * ARROW_SAMPLES);
  previous.fromArray(values, 3 * (ARROW_SAMPLES - 1));
  head.position.copy(point);
  head.quaternion.setFromUnitVectors(UP, direction.subVectors(point, previous).normalize());
  head.material.color.copy(colour);

  view.labelText.write(
    [{ text: arrow.label, size: 11, weight: 400, colour: arrow.noSharedNetwork ? palette.css.error : palette.css.secondary }],
    { fontFamily: palette.css.fontFamily, background: { fill: palette.css.paper, border: palette.css.divider }, anchor: 'centre' },
  );
  place(view.label, arrow.labelAt);
  view.label.scale.set(view.labelText.width, view.labelText.height, 1);
}

function disposeArrow(view: ArrowView): void {
  for (const object of [view.line, view.head, view.label]) {
    object.removeFromParent();
    object.material.dispose();
  }
  view.line.geometry.dispose();
  view.labelText.texture.dispose();
}

// ---- The camera ----------------------------------------------------------------------------------------------------

const radians = (angle: number): number => (angle * Math.PI) / 180;
const degrees = (angle: number): number => (angle * 180) / Math.PI;

const sameBox = (a: LayoutBox, b: LayoutBox): boolean => a.width === b.width && a.depth === b.depth && a.height === b.height;

/**
 * The camera, which OrbitControls on the canvas turn and zoom (FR-M10): at the layout's first view when the layout's box
 * changes size, within the limits of that view, and never panned. A button's move takes it from where it is to the
 * move's view over MAP3D_MOVE_MS, by `now`; a drag or the wheel stops it there.
 */
function cameraRig(canvas: HTMLCanvasElement, now: () => number) {
  const camera = new PerspectiveCamera(MAP3D_FOV, 4 / 3, 1, 20000);
  const controls = new OrbitControls(camera, canvas);
  controls.enablePan = false;
  // Polar angles run down from straight above: the elevation's limits, the other way round.
  controls.minPolarAngle = radians(90 - MAP3D_ELEVATION_MAX);
  controls.maxPolarAngle = radians(90 - MAP3D_ELEVATION_MIN);
  /** The layout's box the camera was last placed for, and its first view in the view's shape. */
  let shown: { box: LayoutBox; first: CameraView } | undefined;
  /** The button's move the camera is making, until it is at the move's view. */
  let motion: CameraMotion | undefined;
  let reducedMotion = false;
  const offset = new Vector3();
  const stop = (): void => {
    motion = undefined;
  };
  controls.addEventListener('start', stop);

  /** Puts the camera at a view, within the limits of the first view it belongs to. */
  function standAt(view: CameraView, first: CameraView): void {
    // What a drag still had to turn is let go first, so the camera stays where it is put.
    const damping = controls.enableDamping;
    controls.enableDamping = false;
    controls.update();
    controls.enableDamping = damping;
    controls.minDistance = first.distance * MAP3D_ZOOM_MIN;
    controls.maxDistance = first.distance * MAP3D_ZOOM_MAX;
    // Far enough to hold the ball around the layout at the farthest zoom.
    camera.far = first.distance * (MAP3D_ZOOM_MAX + 1);
    camera.updateProjectionMatrix();
    const { target } = view;
    const position = cameraPosition(view);
    controls.target.set(target.x, target.y, -target.z);
    camera.position.set(position.x, position.y, -position.z);
    controls.update();
  }

  /** The view the camera is at. */
  function currentView(): CameraView {
    const { target } = controls;
    offset.subVectors(camera.position, target);
    return {
      target: { x: target.x, y: target.y, z: -target.z },
      azimuth: degrees(Math.atan2(offset.x, offset.z)),
      elevation: degrees(Math.atan2(offset.y, Math.hypot(offset.x, offset.z))),
      distance: offset.length(),
    };
  }

  return {
    camera,
    /**
     * Before a frame of a layout's box: its first view if the camera was placed for another, else where the button's
     * move has it now; then the drag's move.
     */
    update(box: LayoutBox, reduced: boolean): void {
      reducedMotion = reduced;
      // With reduced motion a drag stops as soon as the pointer stops; otherwise it slows to a stop.
      controls.enableDamping = !reduced;
      if (shown === undefined || !sameBox(shown.box, box)) {
        const first = firstView(box, camera.aspect);
        shown = { box: { ...box }, first };
        motion = undefined;
        standAt(first, first);
      } else if (motion !== undefined) {
        const nowMs = now();
        standAt(viewAt(motion, nowMs), shown.first);
        if (!(nowMs - motion.startMs < motion.durationMs)) motion = undefined;
      }
      controls.update();
    },
    /** A button's move, from the view the camera is at or the one the move it is making goes to (spec §7, "Easing"). */
    move(move: ViewMove): void {
      if (shown === undefined) return;
      motion = moveView(motion ?? still(currentView()), move, shown.first, now(), reducedMotion);
    },
    /**
     * The moves available (spec §7, "Limits"): from the view the button's move goes to, during one; otherwise from the
     * view the camera is at.
     */
    available(): Set<ViewMove> {
      const at = shown;
      if (at === undefined) return new Set(VIEW_MOVES);
      const view = motion?.to ?? currentView();
      return new Set(VIEW_MOVES.filter((move) => canMove(view, move, at.first)));
    },
    /** The view's shape, its width over its height: the same angles, and the distance's ratio to the first view's. */
    setAspect(aspect: number): void {
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
      if (shown === undefined) return;
      const view = currentView();
      const first = firstView(shown.box, aspect);
      const ratio = first.distance / shown.first.distance;
      standAt({ ...view, distance: view.distance * ratio }, first);
      // A move under way keeps its views' ratios to the first view's distance as well.
      if (motion !== undefined) {
        const { from, to } = motion;
        motion = { ...motion, from: { ...from, distance: from.distance * ratio }, to: { ...to, distance: to.distance * ratio } };
      }
      shown = { box: shown.box, first };
    },
    dispose(): void {
      controls.removeEventListener('start', stop);
      controls.dispose();
    },
  };
}

// ---- The pointer ---------------------------------------------------------------------------------------------------

/**
 * The pointer over the canvas: a release of the main button on a block less than MAP3D_CLICK_PX from its press selects
 * the block's service, the block it is over is told as it changes (FR-M11), and the cursor is an open hand, a closed
 * one from a press to its release, and a pointing hand over a block (FR-M10). OrbitControls turn the view on the same
 * events.
 */
function pointerOn(
  canvas: HTMLCanvasElement,
  pick: (point: Point) => string | undefined,
  { onSelectService, onHoverService }: Pick<ThreeRendererOptions, 'onSelectService' | 'onHoverService'>,
): { dispose(): void } {
  const document = canvas.ownerDocument;
  /** The pointers pressed on the canvas. */
  const down = new Set<number>();
  /** The press of the main button, alone, that its release may make a click. */
  let press: { pointerId: number; at: Point } | undefined;

  const pointOf = (event: PointerEvent): Point => {
    const { left, top } = canvas.getBoundingClientRect();
    return { x: event.clientX - left, y: event.clientY - top };
  };
  /** The service whose block the pointer was last over. */
  let hovered: string | undefined;
  const hover = (service: string | undefined): void => {
    if (service === hovered) return;
    hovered = service;
    onHoverService?.(service);
  };
  const hoverAt = (at: Point): void => {
    const service = pick(at);
    canvas.style.cursor = service === undefined ? 'grab' : 'pointer';
    hover(service);
  };

  const onPointerDown = (event: PointerEvent): void => {
    down.add(event.pointerId);
    // A second pointer, as in a pinch, makes no click.
    press = down.size === 1 && event.button === 0 ? { pointerId: event.pointerId, at: pointOf(event) } : undefined;
    canvas.style.cursor = 'grabbing';
  };
  const onPointerMove = (event: PointerEvent): void => {
    if (down.size === 0) hoverAt(pointOf(event));
  };
  // On the page, as OrbitControls listen for it: a release away from the canvas still ends the press.
  const onPointerUp = (event: PointerEvent): void => {
    if (!down.delete(event.pointerId)) return;
    const at = pointOf(event);
    if (press?.pointerId === event.pointerId && event.button === 0) {
      const service = Math.hypot(at.x - press.at.x, at.y - press.at.y) < MAP3D_CLICK_PX ? pick(at) : undefined;
      if (service !== undefined) onSelectService?.(service);
    }
    press = undefined;
    if (down.size === 0) hoverAt(at);
  };
  const onPointerCancel = (event: PointerEvent): void => {
    down.delete(event.pointerId);
    press = undefined;
    if (down.size === 0) canvas.style.cursor = 'grab';
  };
  const onPointerLeave = (): void => {
    if (down.size === 0) hover(undefined);
  };

  canvas.style.cursor = 'grab';
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointercancel', onPointerCancel);
  canvas.addEventListener('pointerleave', onPointerLeave);
  document.addEventListener('pointerup', onPointerUp);
  return {
    dispose() {
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointercancel', onPointerCancel);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      document.removeEventListener('pointerup', onPointerUp);
      canvas.style.cursor = '';
    },
  };
}

// ---- The renderer --------------------------------------------------------------------------------------------------

/** Keeps a view for each item, made the first time it comes, updated each frame, and dropped once it no longer does. */
function syncViews<Item, View>(
  views: Map<string, View>,
  items: readonly Item[],
  keyOf: (item: Item) => string,
  make: (item: Item) => View,
  update: (view: View, item: Item) => void,
  drop: (view: View) => void,
): void {
  const kept = new Set<string>();
  for (const item of items) {
    const key = keyOf(item);
    kept.add(key);
    let view = views.get(key);
    if (view === undefined) {
      view = make(item);
      views.set(key, view);
    }
    update(view, item);
  }
  for (const [key, view] of views) {
    if (!kept.has(key)) {
      drop(view);
      views.delete(key);
    }
  }
}

const defaultWebGLRenderer = (canvas: HTMLCanvasElement): WebGLRendererLike =>
  new WebGLRenderer({ canvas, alpha: true, antialias: true });

const sameMoves = (a: ReadonlySet<ViewMove>, b: ReadonlySet<ViewMove>): boolean =>
  a.size === b.size && [...a].every((move) => b.has(move));

/**
 * A renderer that draws the 3D map's scene on `canvas`, whose size the map view sets. It throws when it can't get a
 * WebGL context, as Three.js's WebGLRenderer does (FR-M12).
 */
export function threeRenderer(canvas: HTMLCanvasElement, options: ThreeRendererOptions = {}): ThreeMapRenderer {
  const { createWebGLRenderer = defaultWebGLRenderer, onMovesChange, onContextLost, now = () => performance.now() } = options;
  const webgl = createWebGLRenderer(canvas);
  // The map view sizes the canvas in device pixels, so the WebGLRenderer counts in them. Set once: its setPixelRatio sizes
  // the canvas again from the size it last kept, which would undo a size the map view has just given the canvas.
  webgl.setPixelRatio(1);
  const scene = new Scene();
  // Where the view is seen from (FR-M10); its shape follows the canvas (resize).
  const rig = cameraRig(canvas, now);
  /** The moves last said to be available: all of them at first. */
  let available: ReadonlySet<ViewMove> = new Set(VIEW_MOVES);
  const tellMoves = (): void => {
    const next = rig.available();
    if (sameMoves(next, available)) return;
    available = next;
    onMovesChange?.(next);
  };
  const { camera } = rig;
  // Light from above, in front and to the right, so a block's faces differ.
  const sun = new DirectionalLight(0xffffff, 1.6);
  sun.position.set(0.6, 1, 0.8);
  scene.add(new AmbientLight(0xffffff, 1.4), sun);

  const shared = sharedGeometries();
  const floors = new Map<string, FloorView>();
  const blocks = new Map<string, BlockView>();
  const arrows = new Map<string, ArrowView>();

  /** Device pixels for each CSS pixel of the canvas, as the map view last said. */
  let pixelRatio = 1;
  const raycaster = new Raycaster();
  const pointer = new Vector2();

  /** The service of the first block on the line from the camera through a point of the view (FR-M11). */
  function pick({ x, y }: Point): string | undefined {
    const width = canvas.width / pixelRatio;
    const height = canvas.height / pixelRatio;
    if (!(x >= 0 && x <= width && y >= 0 && y <= height)) return undefined;
    pointer.set((x / width) * 2 - 1, 1 - (y / height) * 2);
    scene.updateMatrixWorld();
    camera.updateMatrixWorld();
    raycaster.setFromCamera(pointer, camera);
    // Blocks only: plates, pillars, pads, arrows and labels don't stop the line.
    const [hit] = raycaster.intersectObjects([...blocks.values()].map(({ block }) => block), false);
    return hit === undefined ? undefined : (hit.object.userData as { service: string }).service;
  }

  const pointerHandling = pointerOn(canvas, pick, options);
  const onLost = (): void => onContextLost?.();
  canvas.addEventListener('webglcontextlost', onLost);

  return {
    draw(map, _viewport, theme) {
      rig.update(map.size, map.reducedMotion);
      const palette = paletteOf(theme);
      syncViews(
        floors,
        map.floors,
        ({ level }) => String(level),
        (floor) => {
          const view = makeFloor(shared, floor);
          scene.add(view.plate, view.name);
          return view;
        },
        (view, floor) => updateFloor(view, floor, palette),
        disposeFloor,
      );
      syncViews(
        blocks,
        map.blocks,
        ({ service }) => service,
        (block) => {
          const view = makeBlock(shared, block);
          scene.add(...blockObjects(view));
          return view;
        },
        (view, block) => updateBlock(view, scene, shared, block, palette),
        disposeBlock,
      );
      syncViews(
        arrows,
        map.arrows,
        ({ from, to }) => `${from}\n${to}`,
        (arrow) => {
          const view = makeArrow(shared, arrow);
          scene.add(view.line, view.head, view.label);
          return view;
        },
        (view, arrow) => updateArrow(view, arrow, palette),
        disposeArrow,
      );
      webgl.render(scene, camera);
      tellMoves();
    },
    move(move) {
      rig.move(move);
      tellMoves();
    },
    resize(viewport) {
      // The map view sizes the canvas in device pixels: the drawing buffer and the camera follow it.
      if (!(canvas.width > 0 && canvas.height > 0)) return;
      pixelRatio = viewport.pixelRatio > 0 ? viewport.pixelRatio : 1;
      webgl.setSize(canvas.width, canvas.height, false);
      rig.setAspect(canvas.width / canvas.height);
    },
    pick,
    dispose() {
      canvas.removeEventListener('webglcontextlost', onLost);
      pointerHandling.dispose();
      rig.dispose();
      for (const view of floors.values()) disposeFloor(view);
      for (const view of blocks.values()) disposeBlock(view);
      for (const view of arrows.values()) disposeArrow(view);
      floors.clear();
      blocks.clear();
      arrows.clear();
      for (const geometry of Object.values(shared)) geometry.dispose();
      webgl.dispose();
    },
  };
}
