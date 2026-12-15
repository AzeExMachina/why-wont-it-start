// The service map (FR-M1–FR-M6, NFR-3, NFR-4; ADR-0007): the chosen project's layout (layoutProject) drawn on a
// canvas, a node per service with its phase, ports, CPU and memory, an arrow per dependency, and the legend. While its
// tab is shown (`active`) it has the project store sample stats (§8, "Stats") and draws a frame at each animation
// frame, moving between the two latest samples. A transparent button lies over each node for the mouse, the keyboard
// and screen readers; activating one selects its service, which the page keeps (FR-M5), and offers its log peek.
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import { useTheme, type Theme } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { layoutProject } from '../domain/layout';
import type { Service } from '../domain/types';
import type { ProjectStore } from '../state/projectStore';
import { useProjectStore } from '../state/useProjectStore';
import { useStatsSampler } from '../state/useStatsSampler';
import { LogsButton } from './LogsButton';
import { canvasRenderer, type MapViewport } from './mapRenderer';
import { mapScene, nodeLabel, type MapInput } from './mapScene';

/** FR-M6. */
const MAP_LEGEND =
  'Arrows show dependencies, not traffic. Docker reports network use per container, not between containers.';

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

/** What a frame needs, kept up to date for the animation loop, which runs between renders. */
interface FrameInput {
  input?: MapInput;
  viewport: MapViewport;
  theme: Theme;
}

/** Draws the map at each animation frame while `active`, from what `frame` holds then (FR-M4). */
function useAnimationFrames(canvas: HTMLCanvasElement | null, active: boolean, now: () => number, frame: FrameInput) {
  const latest = useRef(frame);
  useLayoutEffect(() => {
    latest.current = frame;
  });
  useEffect(() => {
    if (!active || canvas === null) return;
    const renderer = canvasRenderer(canvas);
    let request = requestAnimationFrame(function draw() {
      const { input, viewport, theme } = latest.current;
      if (input !== undefined) renderer.draw(mapScene(input, now()), viewport, theme);
      request = requestAnimationFrame(draw);
    });
    return () => cancelAnimationFrame(request);
  }, [canvas, active, now]);
}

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

export function MapView({ store, now, active, selectedService, onSelectService }: MapViewProps) {
  const { selected, project, timelines, stats } = useProjectStore(store);
  useStatsSampler(store, active);
  const theme = useTheme();
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const [area, setArea] = useState<HTMLElement | null>(null);
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const areaWidth = useWidthOf(area);
  const layout = useMemo(() => (project === undefined ? undefined : layoutProject(project)), [project]);

  const input: MapInput | undefined =
    project === undefined || layout === undefined || timelines.length === 0
      ? undefined
      : { project, layout, timelines, stats, selectedService, reducedMotion };
  // The layout's size, scaled down to a narrower area, never enlarged; nothing until the area's width is known (FR-M1).
  const scale =
    layout === undefined || areaWidth === undefined ? 0 : layout.width > 0 ? Math.min(1, areaWidth / layout.width) : 1;
  const pixelRatio = window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
  useAnimationFrames(canvas, active, now, { input, viewport: { scale, pixelRatio }, theme });

  if (input === undefined) {
    return (
      <Typography color="text.secondary" sx={{ pt: 2 }}>
        Reading the history of {selected}…
      </Typography>
    );
  }

  const width = input.layout.width * scale;
  const height = input.layout.height * scale;
  const chosen = input.project.services.find(({ name }) => name === selectedService);
  return (
    <Stack spacing={1.5} sx={{ pt: 2 }}>
      <Box ref={setArea} sx={{ position: 'relative', width: '100%' }}>
        <canvas
          ref={setCanvas}
          aria-hidden="true"
          width={Math.round(width * pixelRatio)}
          height={Math.round(height * pixelRatio)}
          style={{ display: 'block', width, height }}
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
                aria-pressed={node.service === selectedService}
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
      {chosen !== undefined && <Selection service={chosen} store={store} />}
      <Typography variant="body2" color="text.secondary">
        {MAP_LEGEND}
      </Typography>
    </Stack>
  );
}
