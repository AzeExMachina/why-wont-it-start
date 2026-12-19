// The service map (FR-M1–FR-M12, NFR-3, NFR-4; ADR-0007, ADR-0013): the chosen project in 2D or in 3D, as the "Map
// view" switch above it says, with the selected service and the legend under it. While its tab is shown (`active`) it
// has the project store sample stats (§8, "Stats") and draws a frame at each animation frame, moving between the two
// latest samples. The frames are drawn by a renderer made for the map's canvas, and disposed of with it (ADR-0013).
//
// In 2D, the project's layout (layoutProject) is drawn on a canvas by the 2D renderer, unless the map is given another
// factory, and a transparent button lies over each node for the mouse, the keyboard and screen readers. In 3D, its 3D
// layout (layoutProject3d) is drawn with Three.js, whose code is loaded with import() the first time the map is shown
// in 3D (NFR-2, NFR-3); a list of the services beside the view stands for the buttons, and the view's own buttons move
// the camera. Where WebGL can't start, or is lost, the 2D map takes the 3D view's place, with the reason (FR-M12).
// Activating a service's button, or clicking its block, selects it, which the page keeps (FR-M5), and offers its log
// peek.
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import CircularProgress from '@mui/material/CircularProgress';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import { useTheme, type Theme } from '@mui/material/styles';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { layoutProject } from '../domain/layout';
import { layoutProject3d } from '../domain/layout3d';
import type { Service } from '../domain/types';
import type { ProjectStore } from '../state/projectStore';
import { useProjectStore } from '../state/useProjectStore';
import { useStatsSampler } from '../state/useStatsSampler';
import {
  AddIcon,
  ExpandLessIcon,
  ExpandMoreIcon,
  FitScreenIcon,
  GridViewIcon,
  RemoveIcon,
  RotateLeftIcon,
  RotateRightIcon,
  ViewInArIcon,
} from './icons';
import { LogsButton } from './LogsButton';
import { VIEW_MOVES, type ViewMove } from './mapCamera3d';
import { canvasRenderer, type MapRenderer, type MapRendererFactory, type MapViewport } from './mapRenderer';
import { mapScene, nodeLabel, servicePhase, type MapInput } from './mapScene';
import { mapScene3d, type MapInput3d, type MapScene3d } from './mapScene3d';
import { phaseColour } from './phaseColour';
import type { ThreeMapRenderer, WebGLRendererLike } from './threeRenderer';

/** FR-M6. */
const MAP_LEGEND =
  'Arrows show dependencies, not traffic. Docker reports network use per container, not between containers.';
/** What the legend adds under the 3D view (FR-M9). */
const MAP_FLOORS = 'Each floor is a network. A pillar joins a service to its other networks.';
const MAP3D_LOADING = 'Loading the 3D view…';
const MAP3D_HINT = 'Drag to rotate · Scroll to zoom · Click a block to select it';
/** FR-M12. */
const NO_WEBGL = "The 3D view needs WebGL, which isn't available here, so the map is shown in 2D.";

/** Where the choice of view is remembered (FR-M7). */
const MAP_VIEW_KEY = 'wwis.mapView';
/** The services list sits beside the 3D view in an area at least this wide, in CSS pixels, and above it otherwise. */
const MAP3D_BESIDE_PX = 600;
/** The width of the services list beside the view, in CSS pixels. */
const MAP3D_LIST_WIDTH = 240;
/** The 3D view's height: ¾ of its width, within these, in CSS pixels (FR-M10). */
const MAP3D_HEIGHT_MIN = 360;
const MAP3D_HEIGHT_MAX = 640;

export interface MapViewProps {
  store: ProjectStore;
  /** The time in milliseconds: the clock the store reads. */
  now: () => number;
  /** The map's tab is shown: stats are sampled and frames drawn only then (FR-M4). */
  active: boolean;
  /** The service selected on the map (FR-M5). */
  selectedService?: string;
  /** A node was activated: its service is to be selected. */
  onSelectService?: (service: string) => void;
  /** Makes the renderer of the 2D map's canvas: the 2D one by default (ADR-0013). */
  createRenderer?: MapRendererFactory;
  /** Makes the WebGLRenderer the 3D view draws with: Three.js's, on a WebGL 2 context, by default (ADR-0014). */
  createWebGLRenderer?: (canvas: HTMLCanvasElement) => WebGLRendererLike;
}

/** The content width of `element`, as a ResizeObserver reports it; unknown until it does. */
function useWidthOf(element: HTMLElement | null): number | undefined {
  const [width, setWidth] = useState<number>();
  useEffect(() => {
    if (element === null) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries.at(-1);
      if (entry !== undefined) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return width;
}

// ---- The canvas ----------------------------------------------------------------------------------------------------

/** What a frame needs, kept up to date for the animation loop, which runs between renders. */
interface FrameInput<Scene> {
  /** The scene at a time. */
  sceneAt: (nowMs: number) => Scene;
  viewport: MapViewport;
  theme: Theme;
}

/** A canvas's renderer, and the size it was last told: the viewport, and the canvas's size in device pixels. */
interface CanvasRenderer<Scene> {
  renderer: MapRenderer<Scene>;
  size?: { viewport: MapViewport; width: number; height: number };
}

const sameSize = (size: CanvasRenderer<unknown>['size'], viewport: MapViewport, canvas: HTMLCanvasElement): boolean =>
  size !== undefined &&
  size.viewport.scale === viewport.scale &&
  size.viewport.pixelRatio === viewport.pixelRatio &&
  size.width === canvas.width &&
  size.height === canvas.height;

/** A number for each renderer factory, to key the map's canvas on (MapCanvas). */
const canvasKeys = new WeakMap<object, number>();
let canvasCount = 0;
function canvasKeyOf(createRenderer: object): number {
  let key = canvasKeys.get(createRenderer);
  if (key === undefined) {
    key = ++canvasCount;
    canvasKeys.set(createRenderer, key);
  }
  return key;
}

interface MapCanvasProps<Scene> {
  createRenderer: MapRendererFactory<Scene>;
  active: boolean;
  now: () => number;
  frame: FrameInput<Scene>;
  /** The canvas's size in CSS pixels. */
  width: number;
  height: number;
}

/**
 * The map's canvas and its renderer, made with `createRenderer` once the canvas is there and disposed of when it goes
 * (ADR-0013). While `active`, it draws at each animation frame from what `frame` holds then, and tells the renderer
 * its size first when it has changed (FR-M4). Each kind of renderer gets a canvas of its own, since a canvas keeps the
 * first kind of context it gives, 2D or WebGL: the 2D map keys its canvas on its factory, and the 3D view has its own.
 */
function MapCanvas<Scene>({ createRenderer, active, now, frame, width, height }: MapCanvasProps<Scene>) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const made = useRef<CanvasRenderer<Scene>>();
  const latest = useRef(frame);
  useLayoutEffect(() => {
    latest.current = frame;
  });

  useEffect(() => {
    if (canvas.current === null) return;
    const renderer = createRenderer(canvas.current);
    made.current = { renderer };
    return () => {
      made.current = undefined;
      renderer.dispose();
    };
  }, [createRenderer]);

  useEffect(() => {
    if (!active) return;
    let request = requestAnimationFrame(function draw() {
      const { sceneAt, viewport, theme } = latest.current;
      const current = made.current;
      const element = canvas.current;
      if (current !== undefined && element !== null) {
        if (!sameSize(current.size, viewport, element)) {
          current.renderer.resize(viewport);
          current.size = { viewport, width: element.width, height: element.height };
        }
        current.renderer.draw(sceneAt(now()), viewport, theme);
      }
      request = requestAnimationFrame(draw);
    });
    return () => cancelAnimationFrame(request);
  }, [active, now]);

  const { pixelRatio } = frame.viewport;
  return (
    <canvas
      ref={canvas}
      aria-hidden="true"
      width={Math.round(width * pixelRatio)}
      height={Math.round(height * pixelRatio)}
      style={{ display: 'block', width, height }}
    />
  );
}

// ---- The choice of view --------------------------------------------------------------------------------------------

type MapViewChoice = '2d' | '3d';

/** The view chosen on an earlier visit: 2D unless 3D can be read (FR-M7). */
function rememberedChoice(): MapViewChoice {
  try {
    return window.localStorage.getItem(MAP_VIEW_KEY) === '3d' ? '3d' : '2d';
  } catch {
    // Storage that can't be read is silent (FR-M7, as for FR-P3).
    return '2d';
  }
}

function remember(choice: MapViewChoice): void {
  try {
    window.localStorage.setItem(MAP_VIEW_KEY, choice);
  } catch {
    // Storage that can't be written is silent (FR-M7, as for FR-P3).
  }
}

/** The view chosen, remembered for the next visit, and a way to choose another (FR-M7). */
function useMapViewChoice(): [MapViewChoice, (choice: MapViewChoice) => void] {
  const [choice, setChoice] = useState(rememberedChoice);
  const choose = useCallback((next: MapViewChoice) => {
    setChoice(next);
    remember(next);
  }, []);
  return [choice, choose];
}

type ThreeModule = typeof import('./threeRenderer');

/** The 3D view's code, once loaded: it is loaded once for the page. */
let threeModule: ThreeModule | undefined;
let threeLoading: Promise<ThreeModule> | undefined;

/** The 3D view's code, loaded the first time it is `wanted` (FR-M7, NFR-2); none until it is there. */
function useThreeModule(wanted: boolean): ThreeModule | undefined {
  const [loaded, setLoaded] = useState(threeModule);
  const module = loaded ?? threeModule;
  useEffect(() => {
    if (!wanted || module !== undefined) return;
    let current = true;
    threeLoading ??= import('./threeRenderer').then((code) => (threeModule = code));
    void threeLoading.then((code) => {
      if (current) setLoaded(code);
    });
    return () => {
      current = false;
    };
  }, [wanted, module]);
  return module;
}

/** The "Map view" switch, above the map on the right: 2D or 3D, 3D disabled with the reason where WebGL fails (FR-M7). */
function ViewSwitch({
  shown,
  noWebGL,
  onChoose,
}: {
  shown: MapViewChoice;
  noWebGL: boolean;
  onChoose: (choice: MapViewChoice) => void;
}) {
  const threeD = (
    <ToggleButton value="3d" disabled={noWebGL} sx={{ gap: 1 }}>
      <ViewInArIcon fontSize="small" />
      3D
    </ToggleButton>
  );
  return (
    <Stack direction="row" sx={{ justifyContent: 'flex-end' }}>
      <ToggleButtonGroup
        size="small"
        exclusive
        aria-label="Map view"
        value={shown}
        onChange={(_, value: MapViewChoice | null) => {
          if (value !== null) onChoose(value);
        }}
      >
        <ToggleButton value="2d" sx={{ gap: 1 }}>
          <GridViewIcon fontSize="small" />
          2D
        </ToggleButton>
        {noWebGL ? (
          // A disabled button gets no pointer events: the tooltip listens on a span around it.
          <Tooltip title={NO_WEBGL} describeChild>
            <span>{threeD}</span>
          </Tooltip>
        ) : (
          threeD
        )}
      </ToggleButtonGroup>
    </Stack>
  );
}

// ---- The selection -------------------------------------------------------------------------------------------------

/** The selected service and a Logs button for each of its containers (FR-M5, FR-L1). */
function Selection({ service, store }: { service: Service; store: ProjectStore }) {
  const scaled = service.containers.length > 1;
  return (
    <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
      <Typography variant="body2">{`Selected: ${service.name}`}</Typography>
      {service.containers.map((container) => (
        <LogsButton
          key={container.id}
          name={scaled ? `${service.name} #${container.number}` : service.name}
          onClick={() => void store.showLogs(container.id)}
        />
      ))}
    </Stack>
  );
}

// ---- 2D ------------------------------------------------------------------------------------------------------------

interface Map2dProps {
  input: MapInput;
  /** CSS pixels for each of the layout's. */
  scale: number;
  pixelRatio: number;
  active: boolean;
  now: () => number;
  theme: Theme;
  createRenderer: MapRendererFactory;
  onSelectService?: (service: string) => void;
}

/** The 2D map: its canvas, and a transparent button over each node (FR-M1–FR-M5). */
function Map2d({ input, scale, pixelRatio, active, now, theme, createRenderer, onSelectService }: Map2dProps) {
  const width = input.layout.width * scale;
  const height = input.layout.height * scale;
  return (
    <Box sx={{ position: 'relative' }}>
      <MapCanvas
        key={canvasKeyOf(createRenderer)}
        createRenderer={createRenderer}
        active={active}
        now={now}
        frame={{ sceneAt: (nowMs) => mapScene(input, nowMs), viewport: { scale, pixelRatio }, theme }}
        width={width}
        height={height}
      />
      <Box
        component="ul"
        aria-label="Services on the map"
        style={{ width, height }}
        sx={{ position: 'absolute', top: 0, left: 0, m: 0, p: 0, listStyle: 'none' }}
      >
        {input.layout.nodes.map((node) => (
          <li key={node.service}>
            <Box
              component="button"
              type="button"
              aria-label={nodeLabel(input, node)}
              aria-pressed={node.service === input.selectedService}
              onClick={() => onSelectService?.(node.service)}
              style={{ left: node.x * scale, top: node.y * scale, width: node.width * scale, height: node.height * scale }}
              sx={{
                position: 'absolute',
                p: 0,
                border: 0,
                borderRadius: 1.5,
                bgcolor: 'transparent',
                cursor: 'pointer',
                // The focus ring shows around the node under the button (FR-M1).
                '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 2 },
              }}
            />
          </li>
        ))}
      </Box>
    </Box>
  );
}

// ---- 3D ------------------------------------------------------------------------------------------------------------

/** The view's buttons, in their three groups (FR-M10). */
const VIEW_BUTTONS: { move: ViewMove; name: string; Icon: typeof AddIcon }[][] = [
  [
    { move: 'zoomIn', name: 'Zoom in', Icon: AddIcon },
    { move: 'zoomOut', name: 'Zoom out', Icon: RemoveIcon },
  ],
  [
    { move: 'rotateLeft', name: 'Rotate left', Icon: RotateLeftIcon },
    { move: 'rotateRight', name: 'Rotate right', Icon: RotateRightIcon },
    { move: 'tiltUp', name: 'Tilt up', Icon: ExpandLessIcon },
    { move: 'tiltDown', name: 'Tilt down', Icon: ExpandMoreIcon },
  ],
  [{ move: 'reset', name: 'Reset view', Icon: FitScreenIcon }],
];

/** The view's buttons, in its bottom right corner on a raised surface, each disabled at its limit (FR-M10). */
function ViewButtons({ available, onMove }: { available: ReadonlySet<ViewMove>; onMove: (move: ViewMove) => void }) {
  return (
    <Paper elevation={3} sx={{ position: 'absolute', right: 0, bottom: 0, m: 1, p: 0.5, display: 'flex', gap: 0.5 }}>
      {VIEW_BUTTONS.map((group, i) => (
        <Fragment key={group[0].move}>
          {i > 0 && <Divider orientation="vertical" flexItem />}
          {group.map(({ move, name, Icon }) => (
            // A disabled button gets no pointer events: the tooltip listens on a span around it.
            <Tooltip key={move} title={name} describeChild>
              <span>
                <IconButton size="small" aria-label={name} disabled={!available.has(move)} onClick={() => onMove(move)}>
                  <Icon fontSize="small" />
                </IconButton>
              </span>
            </Tooltip>
          ))}
        </Fragment>
      ))}
    </Paper>
  );
}

/** A renderer that draws nothing, in place of the 3D one where WebGL can't start (FR-M12). */
const INERT_RENDERER: MapRenderer<MapScene3d> = { draw() {}, resize() {}, dispose() {} };

const ALL_MOVES: ReadonlySet<ViewMove> = new Set(VIEW_MOVES);

interface Map3dProps {
  three: ThreeModule;
  createWebGLRenderer?: (canvas: HTMLCanvasElement) => WebGLRendererLike;
  input: MapInput;
  /** The map's area's width in CSS pixels. */
  areaWidth: number;
  pixelRatio: number;
  active: boolean;
  now: () => number;
  theme: Theme;
  onSelectService?: (service: string) => void;
  /** WebGL can't start, or was lost: the 2D map is to take this view's place (FR-M12). */
  onNoWebGL: () => void;
}

/**
 * The 3D view (FR-M8–FR-M11): the services list beside it, or above it in a narrow area; its canvas, with its buttons
 * over it; and the hint under it. The list and the scene show the same service under the pointer or the focus.
 */
function Map3d({
  three,
  createWebGLRenderer,
  input,
  areaWidth,
  pixelRatio,
  active,
  now,
  theme,
  onSelectService,
  onNoWebGL,
}: Map3dProps) {
  const layout = useMemo(() => layoutProject3d(input.project), [input.project]);
  /** The services under the pointer, on the view and in the list, and the one whose list button has focus. */
  const [blockHovered, setBlockHovered] = useState<string>();
  const [buttonHovered, setButtonHovered] = useState<string>();
  const [focused, setFocused] = useState<string>();
  const [available, setAvailable] = useState(ALL_MOVES);
  const renderer = useRef<ThreeMapRenderer>();
  // The renderer outlives renders: it calls the latest handlers.
  const handlers = useRef({ onSelectService, onNoWebGL });
  useLayoutEffect(() => {
    handlers.current = { onSelectService, onNoWebGL };
  });

  const createRenderer = useMemo<MapRendererFactory<MapScene3d>>(
    () => (canvas) => {
      let made: ThreeMapRenderer;
      try {
        made = three.threeRenderer(canvas, {
          createWebGLRenderer,
          now,
          onSelectService: (service) => handlers.current.onSelectService?.(service),
          onHoverService: setBlockHovered,
          onMovesChange: setAvailable,
          onContextLost: () => handlers.current.onNoWebGL(),
        });
      } catch {
        handlers.current.onNoWebGL();
        return INERT_RENDERER;
      }
      renderer.current = made;
      return {
        draw: (scene, viewport, frameTheme) => made.draw(scene, viewport, frameTheme),
        resize: (viewport) => made.resize(viewport),
        dispose: () => {
          renderer.current = undefined;
          made.dispose();
        },
      };
    },
    [three, createWebGLRenderer, now],
  );

  const input3d: MapInput3d = { ...input, hoveredService: blockHovered ?? buttonHovered, focusedService: focused };
  const beside = areaWidth >= MAP3D_BESIDE_PX;
  const width = Math.max(0, beside ? areaWidth - MAP3D_LIST_WIDTH - parseFloat(theme.spacing(2)) : areaWidth);
  const height = Math.min(MAP3D_HEIGHT_MAX, Math.max(MAP3D_HEIGHT_MIN, (3 / 4) * width));
  const nodes = new Map(input.layout.nodes.map((node) => [node.service, node]));

  return (
    <Stack spacing={1}>
      <Stack direction={beside ? 'row' : 'column'} spacing={2} useFlexGap>
        <List
          aria-label="Services on the map"
          disablePadding
          style={{ maxHeight: height }}
          sx={{ flex: 'none', width: beside ? MAP3D_LIST_WIDTH : undefined, overflowY: 'auto' }}
        >
          {layout.blocks.map(({ service }) => {
            const node = nodes.get(service);
            const phase = servicePhase(input, service);
            const selected = service === input.selectedService;
            return (
              <ListItem key={service} disablePadding>
                <ListItemButton
                  aria-label={node === undefined ? service : nodeLabel(input, node)}
                  aria-pressed={selected}
                  selected={selected}
                  onClick={() => onSelectService?.(service)}
                  onFocus={() => setFocused(service)}
                  onBlur={() => setFocused(undefined)}
                  onMouseEnter={() => setButtonHovered(service)}
                  onMouseLeave={() => setButtonHovered(undefined)}
                  sx={service === blockHovered ? { bgcolor: 'action.hover' } : undefined}
                >
                  <Stack>
                    <Typography variant="body2" sx={{ fontWeight: 'fontWeightMedium' }}>
                      {service}
                    </Typography>
                    <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                      <Box
                        aria-hidden="true"
                        sx={{
                          width: 8,
                          height: 8,
                          borderRadius: '50%',
                          flex: 'none',
                          bgcolor: phase.phase === undefined ? 'text.disabled' : phaseColour(theme, phase.phase),
                        }}
                      />
                      <Typography variant="body2" color="text.secondary">
                        {phase.text}
                      </Typography>
                    </Stack>
                  </Stack>
                </ListItemButton>
              </ListItem>
            );
          })}
        </List>
        <Box sx={{ position: 'relative', flex: 'none' }}>
          <MapCanvas
            createRenderer={createRenderer}
            active={active}
            now={now}
            frame={{ sceneAt: (nowMs) => mapScene3d(input3d, layout, nowMs), viewport: { scale: 1, pixelRatio }, theme }}
            width={width}
            height={height}
          />
          <ViewButtons available={available} onMove={(move) => renderer.current?.move(move)} />
        </Box>
      </Stack>
      <Typography variant="body2" color="text.secondary">
        {MAP3D_HINT}
      </Typography>
    </Stack>
  );
}

/** The 3D view's code is on its way (FR-M7). */
function Loading3d() {
  return (
    <Stack role="status" direction="row" spacing={1} sx={{ alignItems: 'center', minHeight: MAP3D_HEIGHT_MIN }}>
      <CircularProgress size={20} aria-hidden="true" />
      <Typography color="text.secondary">{MAP3D_LOADING}</Typography>
    </Stack>
  );
}

// ---- The map -------------------------------------------------------------------------------------------------------

export function MapView({
  store,
  now,
  active,
  selectedService,
  onSelectService,
  createRenderer = canvasRenderer,
  createWebGLRenderer,
}: MapViewProps) {
  const { selected, project, timelines, stats } = useProjectStore(store, 'selected', 'project', 'timelines', 'stats');
  useStatsSampler(store, active);
  const theme = useTheme();
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const [area, setArea] = useState<HTMLElement | null>(null);
  const areaWidth = useWidthOf(area);
  const layout = useMemo(() => (project === undefined ? undefined : layoutProject(project)), [project]);

  const [choice, choose] = useMapViewChoice();
  const [noWebGL, setNoWebGL] = useState(false);
  const shows3d = choice === '3d' && !noWebGL;
  // The 3D view is made the first time the map is shown with 3D chosen, kept while its tab is hidden, and let go with
  // 2D (FR-M7, FR-M4).
  const [opened3d, setOpened3d] = useState(false);
  const opens3d = shows3d && (opened3d || active);
  if (opens3d !== opened3d) setOpened3d(opens3d);
  const three = useThreeModule(opens3d);
  const fallBack = useCallback(() => setNoWebGL(true), []);

  const input: MapInput | undefined =
    project === undefined || layout === undefined || timelines.length === 0
      ? undefined
      : { project, layout, timelines, stats, selectedService, reducedMotion };
  const pixelRatio = window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;

  if (input === undefined) {
    return (
      <Typography color="text.secondary" sx={{ pt: 2 }}>
        Reading the history of {selected}…
      </Typography>
    );
  }

  // The 2D layout's size, scaled down to a narrower area, never enlarged; nothing until the area's width is known
  // (FR-M1).
  const scale =
    areaWidth === undefined ? 0 : input.layout.width > 0 ? Math.min(1, areaWidth / input.layout.width) : 1;
  const chosen = input.project.services.find(({ name }) => name === selectedService);
  return (
    <Stack spacing={1.5} sx={{ pt: 2 }}>
      <ViewSwitch shown={shows3d ? '3d' : '2d'} noWebGL={noWebGL} onChoose={choose} />
      {noWebGL && <Alert severity="info">{NO_WEBGL}</Alert>}
      <Box ref={setArea} sx={{ width: '100%' }}>
        {!shows3d ? (
          <Map2d
            input={input}
            scale={scale}
            pixelRatio={pixelRatio}
            active={active}
            now={now}
            theme={theme}
            createRenderer={createRenderer}
            onSelectService={onSelectService}
          />
        ) : opens3d && three !== undefined ? (
          <Map3d
            three={three}
            createWebGLRenderer={createWebGLRenderer}
            input={input}
            areaWidth={areaWidth ?? 0}
            pixelRatio={pixelRatio}
            active={active}
            now={now}
            theme={theme}
            onSelectService={onSelectService}
            onNoWebGL={fallBack}
          />
        ) : (
          <Loading3d />
        )}
      </Box>
      {chosen !== undefined && <Selection service={chosen} store={store} />}
      <Typography variant="body2" color="text.secondary">
        {shows3d ? `${MAP_LEGEND} ${MAP_FLOORS}` : MAP_LEGEND}
      </Typography>
    </Stack>
  );
}
