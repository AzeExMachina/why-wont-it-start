// Draws the service map's scene (mapScene.ts) on a 2D canvas (FR-M1–FR-M3, FR-M5; ADR-0007), in the theme's colours so
// it follows light and dark mode. The scene is in the layout's CSS pixels; the renderer scales it to the canvas's
// device pixels. The map view makes a renderer for its canvas with a factory, tells it its size, has it draw at each
// animation frame and disposes of it when the canvas goes, so a renderer of another kind, such as a 3D one, can take
// this one's place (ADR-0013).
import { alpha, type Theme } from '@mui/material/styles';
import { MAP_HEADER_HEIGHT } from '../domain/layout';
import type { Box, MapScene, Point, SceneEdge, SceneNode } from './mapScene';
import { phaseColour } from './phaseColour';

/** How the scene meets the screen: CSS pixels for each of the layout's, and device pixels for each CSS pixel. */
export interface MapViewport {
  scale: number;
  pixelRatio: number;
}

/**
 * Draws the map on one canvas, from when it is made for that canvas until it is disposed of (ADR-0013): the 2D map's
 * scene, or another, such as the 3D map's (threeRenderer.ts).
 */
export interface MapRenderer<Scene = MapScene> {
  /** Draws a frame of the scene. */
  draw(scene: Scene, viewport: MapViewport, theme: Theme): void;
  /** The canvas's size: given before the first frame, and before the next frame each time it changes. */
  resize(viewport: MapViewport): void;
  /** The service shown at a point of the canvas, in CSS pixels from its top left corner, if any. */
  pick?(point: Point): string | undefined;
  /** Frees what the renderer holds. It is asked nothing more. */
  dispose(): void;
}

/** Makes a renderer for a canvas. A canvas keeps the first kind of context it gives, so it gets one renderer only. */
export type MapRendererFactory<Scene = MapScene> = (canvas: HTMLCanvasElement) => MapRenderer<Scene>;

/** Room around a group's columns, inside the layout's margin. */
const GROUP_PADDING = 8;
const NODE_RADIUS = 6;
const NODE_PADDING = 10;
const LINE_HEIGHT = 15;
const SELECTED_BORDER = 3;
const ARROW_WIDTH = 1.5;
const ARROW_DASH = [6, 4];
const HEAD_LENGTH = 9;
const HEAD_HALF_WIDTH = 4.5;

const fontOf = (theme: Theme, sizePx: number, weight = 400): string =>
  `${weight} ${sizePx}px ${theme.typography.fontFamily ?? 'sans-serif'}`;

function roundBox(ctx: CanvasRenderingContext2D, { x, y, width, height }: Box, radius: number): void {
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, radius);
}

function drawGroups(ctx: CanvasRenderingContext2D, scene: MapScene, theme: Theme): void {
  for (const { box, title } of scene.groups) {
    roundBox(
      ctx,
      {
        x: box.x - GROUP_PADDING,
        y: box.y - GROUP_PADDING,
        width: box.width + 2 * GROUP_PADDING,
        height: box.height + 2 * GROUP_PADDING,
      },
      NODE_RADIUS + GROUP_PADDING,
    );
    ctx.fillStyle = alpha(theme.palette.text.primary, 0.03);
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = theme.palette.divider;
    ctx.stroke();
    // The network's name, in the band at the top of the group.
    ctx.font = fontOf(theme, 12, 600);
    ctx.fillStyle = theme.palette.text.secondary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(title, box.x, box.y + MAP_HEADER_HEIGHT / 2, box.width);
  }
}

/** An arrow's line, dashed for service_started, and its head where it meets the dependency's node (FR-M2). */
function drawArrow(ctx: CanvasRenderingContext2D, { from, to, dashed }: SceneEdge, theme: Theme): void {
  const colour = theme.palette.text.secondary;
  ctx.save();
  ctx.strokeStyle = colour;
  ctx.lineWidth = ARROW_WIDTH;
  ctx.setLineDash(dashed ? ARROW_DASH : []);
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.stroke();
  ctx.restore();

  const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  const along: Point = { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
  const base: Point = { x: to.x - along.x * HEAD_LENGTH, y: to.y - along.y * HEAD_LENGTH };
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(base.x - along.y * HEAD_HALF_WIDTH, base.y + along.x * HEAD_HALF_WIDTH);
  ctx.lineTo(base.x + along.y * HEAD_HALF_WIDTH, base.y - along.x * HEAD_HALF_WIDTH);
  ctx.closePath();
  ctx.fillStyle = colour;
  ctx.fill();
}

/** An arrow's condition at its middle, edged with the background so it reads over lines and borders (FR-M2). */
function drawArrowLabel(ctx: CanvasRenderingContext2D, { from, to, label }: SceneEdge, theme: Theme): void {
  const middle: Point = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  ctx.save();
  ctx.font = fontOf(theme, 10);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 3;
  ctx.strokeStyle = theme.palette.background.paper;
  ctx.strokeText(label, middle.x, middle.y);
  ctx.fillStyle = theme.palette.text.secondary;
  ctx.fillText(label, middle.x, middle.y);
  ctx.restore();
}

const colourOf = (node: SceneNode, theme: Theme): string =>
  node.phase === undefined ? theme.palette.text.disabled : phaseColour(theme, node.phase);

/** The halo of a node's pulse (FR-M3): a band around its box, as wide as its pulse. */
function drawPulse(ctx: CanvasRenderingContext2D, node: SceneNode, theme: Theme): void {
  if (!(node.pulsePx > 0)) return;
  const { x, y, width, height } = node.box;
  const halo = node.pulsePx;
  roundBox(ctx, { x: x - halo, y: y - halo, width: width + 2 * halo, height: height + 2 * halo }, NODE_RADIUS + halo);
  ctx.fillStyle = alpha(colourOf(node, theme), 0.3);
  ctx.fill();
}

/** A node: its box with a border in its phase's colour, or the primary colour when selected, and its lines (FR-M3). */
function drawNode(ctx: CanvasRenderingContext2D, node: SceneNode, theme: Theme): void {
  const colour = colourOf(node, theme);
  roundBox(ctx, node.box, NODE_RADIUS);
  ctx.fillStyle = theme.palette.background.paper;
  ctx.fill();
  ctx.fillStyle = alpha(colour, 0.08);
  ctx.fill();
  ctx.lineWidth = node.selected ? SELECTED_BORDER : 1;
  ctx.strokeStyle = node.selected ? theme.palette.primary.main : colour;
  ctx.stroke();

  const { x, y, width } = node.box;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  node.lines.forEach((line, i) => {
    const first = i === 0;
    ctx.font = first ? fontOf(theme, 13, 600) : fontOf(theme, 12);
    ctx.fillStyle = i < 2 ? theme.palette.text.primary : theme.palette.text.secondary;
    ctx.fillText(line, x + NODE_PADDING, y + NODE_PADDING + i * LINE_HEIGHT, width - 2 * NODE_PADDING);
  });
}

/** A renderer that draws on `canvas`, whose size the map view sets. */
export function canvasRenderer(canvas: HTMLCanvasElement): MapRenderer {
  return {
    draw(scene, { scale, pixelRatio }, theme) {
      const ctx = canvas.getContext('2d');
      if (ctx === null) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const devicePerCss = scale * pixelRatio;
      if (!(devicePerCss > 0)) return;
      ctx.setTransform(devicePerCss, 0, 0, devicePerCss, 0, 0);
      // Groups, then arrows under the nodes, then the nodes and their pulses, then the arrows' labels over them all.
      drawGroups(ctx, scene, theme);
      for (const edge of scene.edges) drawArrow(ctx, edge, theme);
      for (const node of scene.nodes) drawPulse(ctx, node, theme);
      for (const node of scene.nodes) drawNode(ctx, node, theme);
      for (const edge of scene.edges) drawArrowLabel(ctx, edge, theme);
    },
    resize() {
      // The map view sizes the canvas, and each frame sets its transform from the viewport.
    },
    dispose() {
      // A 2D context holds nothing to free.
    },
  };
}
