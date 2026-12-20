// The startup timeline (FR-T1–FR-T9, ADR-0007): a row for each container of the chosen project, its phases and events
// on one time axis that runs to now, drawn with DOM elements, and a button that opens its log peek (FR-L1). The service
// selected on the map is marked as current (FR-M5). A toggle shows the same data as a table (FR-T8). It reads the
// project store's snapshot (ADR-0005) and the clock the store reads.
//
// The clock moves the window every second (FR-T4), but a row changes only when its events, its notes or what is in the
// window do (NFR-3): the chart gives the window to the browser as CSS custom properties, each span and marker carries
// its own times the same way, and the browser places them. A tick renders the axis and the rows whose text or content
// changes, not every span and marker.
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import { alpha, type Theme } from '@mui/material/styles';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import type { ContainerInfo, ContainerTimeline, EventKind, PhaseSpan, Project, Service } from '../domain/types';
import type { ProjectStore } from '../state/projectStore';
import { useProjectStore } from '../state/useProjectStore';
import { LogsButton } from './LogsButton';
import { phaseColour } from './phaseColour';
import { TimelineTable } from './TimelineTable';
import { markersOf, rowNotes, spanText, type Marker } from './timelineText';
import { TimeOfDay } from './TimeOfDay';

export interface TimelineViewProps {
  store: ProjectStore;
  /** The time in milliseconds: the clock the store reads. */
  now: () => number;
  /** The service selected on the map, whose entry is marked as current (FR-M5). */
  selectedService?: string;
}

/** How often the axis moves on (FR-T4). */
const TICK_MS = 1000;
const MINUTE_MS = 60_000;
/** The width of the column with the services' names, and the height of a row's track, in CSS pixels. */
const LABEL_WIDTH = 200;
const TRACK_HEIGHT = 28;

/** The zoom presets (FR-T4): since project start, or the last minutes before now. */
const ZOOMS = [
  { value: 'start', label: 'Since project start' },
  { value: '15', label: 'Last 15 min', minutes: 15 },
  { value: '5', label: 'Last 5 min', minutes: 5 },
  { value: '1', label: 'Last 1 min', minutes: 1 },
] as const;

type Zoom = (typeof ZOOMS)[number]['value'];
type View = 'chart' | 'table';

/** The time window shown (FR-T4). */
interface TimeWindow {
  fromMs: number;
  toMs: number;
  widthMs: number;
}

function timeWindow(fromMs: number, toMs: number): TimeWindow {
  // Docker's clock and the browser's can differ: a window that would be empty still gets a width.
  return { fromMs, toMs, widthMs: Math.max(toMs - fromMs, 1) };
}

/** The clock's time, read again every TICK_MS so that what depends on now moves with it. */
function useNow(now: () => number): number {
  const [nowMs, setNowMs] = useState(now);
  useEffect(() => {
    const timer = setInterval(() => setNowMs(now()), TICK_MS);
    return () => clearInterval(timer);
  }, [now]);
  return nowMs;
}

/** What the rows read of the clock: its time and the window it gives (FR-T4). The chart provides it at each tick. */
interface Clock {
  nowMs: number;
  range: TimeWindow;
}

const ClockContext = createContext<Clock | undefined>(undefined);

// ---- The time scale, in CSS (FR-T2–FR-T4, NFR-3) ------------------------------------------------------------------
//
// Times are in seconds since the project's start (its earliest container creation), the origin. The chart sets where
// the window starts and how wide it is; a span sets when it starts and, once it has ended, when it ended; a marker sets
// its time. A position is the share of the window's width from its start, and a span is cut at the edges of the window.

const WINDOW_FROM = '--wwis-window-from';
const WINDOW_WIDTH = '--wwis-window-width';
const AT = '--wwis-at';
const UNTIL = '--wwis-until';

/** Where `time` (a CSS expression in seconds since the origin) sits in the window, in percent of the track's width. */
const position = (time: string): string => `(${time} - var(${WINDOW_FROM})) / var(${WINDOW_WIDTH}) * 100%`;
/** A span from its start to its end, or to the window's end while it is open, cut at the edges of the window. */
const SPAN_PLACE = {
  left: `max(0%, ${position(`var(${AT})`)})`,
  right: `max(0%, 100% - ${position(`var(${UNTIL}, var(${WINDOW_FROM}) + var(${WINDOW_WIDTH}))`)})`,
};
const MARKER_LEFT = `calc(${position(`var(${AT})`)})`;

const seconds = (ms: number, originMs: number): number => (ms - originMs) / 1000;

/** Inline CSS custom properties, which React sets as they are. */
const customProperties = (values: Record<`--${string}`, number>): CSSProperties => values as CSSProperties;

/**
 * Whether two sets of props are the same, an array being the same as another with the same items: what the rows
 * compare to render again only when what they show changes (NFR-3).
 */
function sameProps<P extends object>(a: P, b: P): boolean {
  const keys = Object.keys(a) as (keyof P)[];
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => {
      const x = a[key];
      const y = b[key];
      return (
        Object.is(x, y) ||
        (Array.isArray(x) && Array.isArray(y) && x.length === y.length && x.every((item, i) => Object.is(item, y[i])))
      );
    })
  );
}

// ---- Colours: each phase (phaseColour.ts) and event has one, and always a text too (FR-T2, NFR-4) -----------------

function markerColour(theme: Theme, kind: EventKind): string {
  switch (kind) {
    case 'start':
    case 'restart':
      return theme.palette.success.main;
    case 'health':
      return theme.palette.info.main;
    default:
      return theme.palette.error.main;
  }
}

// ---- The chart -----------------------------------------------------------------------------------------------------

/** The time axis: the times where the window starts and ends, and three between them (FR-T4). */
function Axis({ range }: { range: TimeWindow }) {
  const fractions = [0, 0.25, 0.5, 0.75, 1];
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: `${LABEL_WIDTH}px 1fr`, columnGap: 2 }}>
      <Box />
      <Box
        component="ol"
        aria-label="Time axis"
        sx={{ position: 'relative', height: 24, m: 0, p: 0, listStyle: 'none', borderBottom: 1, borderColor: 'divider' }}
      >
        {fractions.map((fraction) => (
          <Box
            component="li"
            key={fraction}
            style={{ left: `${fraction * 100}%`, transform: `translateX(-${fraction * 100}%)` }}
            sx={{ position: 'absolute', top: 0, typography: 'caption', color: 'text.secondary', whiteSpace: 'nowrap' }}
          >
            <TimeOfDay ms={fraction === 1 ? range.toMs : Math.round(range.fromMs + fraction * (range.toMs - range.fromMs))} />
          </Box>
        ))}
      </Box>
    </Box>
  );
}

/** One span of a row, which the browser places on the time scale and cuts at the edges of the window (FR-T2, FR-T5). */
function Span({ span, originMs }: { span: PhaseSpan; originMs: number }) {
  const times = customProperties(
    span.toMs === undefined
      ? { [AT]: seconds(span.fromMs, originMs) }
      : { [AT]: seconds(span.fromMs, originMs), [UNTIL]: seconds(span.toMs, originMs) },
  );
  return (
    <Box
      component="li"
      style={times}
      sx={(theme) => {
        const colour = phaseColour(theme, span.phase);
        return {
          position: 'absolute',
          ...SPAN_PLACE,
          top: 2,
          bottom: 2,
          boxSizing: 'border-box',
          overflow: 'hidden',
          px: 0.5,
          border: 1,
          borderStyle: span.approximate ? 'dashed' : 'solid',
          borderColor: colour,
          borderRadius: 0.5,
          bgcolor: alpha(colour, span.approximate ? 0.08 : 0.24),
          color: 'text.primary',
          typography: 'caption',
          lineHeight: `${TRACK_HEIGHT - 6}px`,
          whiteSpace: 'nowrap',
          textOverflow: 'ellipsis',
        };
      }}
    >
      {spanText(span)}
    </Box>
  );
}

/** One event of a row: a button that shows its time and details on hover or keyboard focus (FR-T3). */
function MarkerButton({ marker, originMs }: { marker: Marker; originMs: number }) {
  const { event, label, details } = marker;
  const round = event.kind === 'start' || event.kind === 'restart';
  const title = (
    <Box>
      <Box>
        <TimeOfDay ms={event.timeMs} /> · {label}
      </Box>
      {details !== undefined && <Box>{details}</Box>}
    </Box>
  );
  return (
    <Tooltip title={title} describeChild>
      <Box
        component="button"
        type="button"
        aria-label={label}
        style={customProperties({ [AT]: seconds(event.timeMs, originMs) })}
        sx={(theme) => ({
          position: 'absolute',
          left: MARKER_LEFT,
          top: '50%',
          width: 12,
          height: 12,
          p: 0,
          border: 2,
          borderColor: 'background.paper',
          borderRadius: round ? '50%' : 0.25,
          bgcolor: event.kind === 'health' ? 'background.paper' : markerColour(theme, event.kind),
          outline: event.kind === 'health' ? `2px solid ${markerColour(theme, event.kind)}` : 'none',
          transform: `translate(-50%, -50%)${round ? '' : ' rotate(45deg)'}`,
          cursor: 'pointer',
          pointerEvents: 'auto',
          '&:focus-visible': { outline: `2px solid ${theme.palette.primary.main}`, outlineOffset: 2 },
        })}
      />
    </Tooltip>
  );
}

interface TrackProps {
  /** The spans and markers in the window, in time order (FR-T4). */
  spans: readonly PhaseSpan[];
  markers: readonly Marker[];
  /** The time the scale counts from: the project's start. */
  originMs: number;
}

/** A row's track: its spans and markers in the window, on the shared time scale (FR-T2, FR-T3, NFR-3). */
const Track = memo(function Track({ spans, markers, originMs }: TrackProps) {
  const layer = { position: 'absolute', inset: 0, m: 0, p: 0, listStyle: 'none' } as const;
  return (
    <Box sx={{ position: 'relative', height: TRACK_HEIGHT }}>
      <Box component="ol" aria-label="Phases" sx={layer}>
        {spans.map((span) => (
          <Span key={`${span.phase}-${span.fromMs}`} span={span} originMs={originMs} />
        ))}
      </Box>
      <Box component="ul" aria-label="Events" sx={{ ...layer, pointerEvents: 'none' }}>
        {markers.map((marker, i) => (
          <li key={i}>
            <MarkerButton marker={marker} originMs={originMs} />
          </li>
        ))}
      </Box>
    </Box>
  );
}, sameProps);

/** Opens the log peek of the container with this id (FR-L1). */
type ShowLogs = (containerId: string) => void;

interface RowProps extends TrackProps {
  /** The row's name: the service's, with the container's number when the service is scaled (FR-T1). */
  name: string;
  /** The service's name, which the row shows when the service isn't scaled, with this id for its entry's name. */
  service: string;
  nameId: string;
  /** The container's number, which the row shows when the service is scaled (FR-T1). */
  number?: number;
  /** What the row says beside its name: durations and restarts (FR-T7, FR-T9). */
  notes: readonly string[];
  containerId: string;
  showLogs: ShowLogs;
}

/** A container's row: its name, durations and restarts, its logs button, then its track (FR-T1, FR-T7, FR-T9, FR-L1). */
const Row = memo(function Row({ name, service, nameId, number, notes, containerId, showLogs, ...track }: RowProps) {
  return (
    <Box
      role="group"
      aria-label={name}
      sx={{ display: 'grid', gridTemplateColumns: `${LABEL_WIDTH}px 1fr`, columnGap: 2, alignItems: 'center', py: 0.5 }}
    >
      <Box sx={{ minWidth: 0 }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
          <Box sx={{ minWidth: 0 }}>
            {number === undefined ? (
              <ServiceName id={nameId} service={service} />
            ) : (
              <Typography variant="body2">{`#${number}`}</Typography>
            )}
          </Box>
          <LogsButton name={name} onClick={() => showLogs(containerId)} />
        </Stack>
        {notes.map((note, i) => (
          <Typography key={i} variant="caption" component="div" color="text.secondary">
            {note}
          </Typography>
        ))}
      </Box>
      <Track {...track} />
    </Box>
  );
}, sameProps);

const NONE: readonly never[] = [];

/**
 * A container's row as the clock moves (FR-T4, FR-T7): what of it is in the window, and its notes, read again at each
 * tick. The row itself renders again only when they change.
 */
function ContainerRow({ container, service, nameId, scaled, timeline, originMs, showLogs }: {
  container: ContainerInfo;
  service: string;
  nameId: string;
  scaled: boolean;
  timeline?: ContainerTimeline;
  originMs: number;
  showLogs: ShowLogs;
}) {
  const clock = useContext(ClockContext);
  const markers = useMemo(() => (timeline === undefined ? [] : markersOf(timeline)), [timeline]);
  if (clock === undefined) throw new Error('a timeline row needs the chart around it');
  const { nowMs, range } = clock;
  return (
    <Row
      name={scaled ? `${service} #${container.number}` : service}
      service={service}
      nameId={nameId}
      {...(scaled ? { number: container.number } : {})}
      notes={timeline === undefined ? NONE : rowNotes(timeline, nowMs)}
      spans={(timeline?.spans ?? NONE).filter((span) => (span.toMs ?? nowMs) > range.fromMs && span.fromMs < range.toMs)}
      markers={markers.filter(({ event }) => event.timeMs >= range.fromMs && event.timeMs <= range.toMs)}
      originMs={originMs}
      containerId={container.id}
      showLogs={showLogs}
    />
  );
}

/** A service's name, which names its entry (FR-T1). */
function ServiceName({ id, service }: { id: string; service: string }) {
  return (
    <Typography id={id} variant="body2" sx={{ fontWeight: 600 }}>
      {service}
    </Typography>
  );
}

/**
 * A service's entry: one row, or one sub-row per container when it is scaled (FR-T1). The current one, the service
 * selected on the map, is highlighted and scrolled into view (FR-M5). It renders again only when the store's data or
 * the selection change: its rows follow the clock themselves.
 */
const ServiceEntry = memo(function ServiceEntry({ service, timelines, originMs, showLogs, current }: {
  service: Service;
  timelines: readonly ContainerTimeline[];
  originMs: number;
  showLogs: ShowLogs;
  current: boolean;
}) {
  const nameId = useId();
  const entry = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (current) entry.current?.scrollIntoView({ block: 'nearest' });
  }, [current]);
  const scaled = service.containers.length > 1;
  const timelineOf = (container: ContainerInfo) => timelines.find(({ containerId }) => containerId === container.id);
  return (
    <Box
      component="li"
      ref={entry}
      aria-labelledby={nameId}
      aria-current={current ? 'true' : undefined}
      sx={{ borderTop: 1, borderColor: 'divider', py: 0.5, bgcolor: current ? 'action.selected' : undefined }}
    >
      {scaled && <ServiceName id={nameId} service={service.name} />}
      {service.containers.map((container) => (
        <ContainerRow
          key={container.id}
          container={container}
          service={service.name}
          nameId={nameId}
          scaled={scaled}
          timeline={timelineOf(container)}
          originMs={originMs}
          showLogs={showLogs}
        />
      ))}
    </Box>
  );
});

/** The chart: the axis and the services' entries, in the window the zoom and the clock give (FR-T4). */
function Chart({ project, timelines, zoom, now, showLogs, selectedService }: {
  project: Project;
  timelines: readonly ContainerTimeline[];
  zoom: Zoom;
  now: () => number;
  showLogs: ShowLogs;
  selectedService?: string;
}) {
  const nowMs = useNow(now);
  const originMs = Math.min(...project.services.flatMap(({ containers }) => containers.map(({ createdMs }) => createdMs)));
  const clock = useMemo((): Clock => {
    const preset = ZOOMS.find(({ value }) => value === zoom) ?? ZOOMS[0];
    return { nowMs, range: timeWindow('minutes' in preset ? nowMs - preset.minutes * MINUTE_MS : originMs, nowMs) };
  }, [nowMs, zoom, originMs]);
  const { range } = clock;
  return (
    <ClockContext.Provider value={clock}>
      <Box>
        <Axis range={range} />
        <Box
          component="ul"
          aria-label="Services"
          style={customProperties({
            [WINDOW_FROM]: seconds(range.fromMs, originMs),
            [WINDOW_WIDTH]: range.widthMs / 1000,
          })}
          sx={{ m: 0, p: 0, listStyle: 'none' }}
        >
          {project.services.map((service) => (
            <ServiceEntry
              key={service.name}
              service={service}
              timelines={timelines}
              originMs={originMs}
              showLogs={showLogs}
              current={service.name === selectedService}
            />
          ))}
        </Box>
      </Box>
    </ClockContext.Provider>
  );
}

// ---- The view ------------------------------------------------------------------------------------------------------

export function TimelineView({ store, now, selectedService }: TimelineViewProps) {
  const { selected, project, timelines } = useProjectStore(store, 'selected', 'project', 'timelines');
  const [view, setView] = useState<View>('chart');
  const [zoom, setZoom] = useState<Zoom>('start');
  const showLogs = useCallback((containerId: string) => void store.showLogs(containerId), [store]);

  if (project === undefined || timelines.length === 0) {
    return <Typography color="text.secondary">Reading the history of {selected}…</Typography>;
  }

  return (
    <Stack spacing={2} sx={{ pt: 2 }}>
      <Stack direction="row" spacing={2} useFlexGap sx={{ flexWrap: 'wrap' }}>
        <ToggleButtonGroup
          size="small"
          exclusive
          aria-label="View"
          value={view}
          onChange={(_, value: View | null) => {
            if (value !== null) setView(value);
          }}
        >
          <ToggleButton value="chart">Chart</ToggleButton>
          <ToggleButton value="table">Table</ToggleButton>
        </ToggleButtonGroup>
        {view === 'chart' && (
          <ToggleButtonGroup
            size="small"
            exclusive
            aria-label="Zoom"
            value={zoom}
            onChange={(_, value: Zoom | null) => {
              if (value !== null) setZoom(value);
            }}
          >
            {ZOOMS.map(({ value, label }) => (
              <ToggleButton key={value} value={value}>
                {label}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        )}
      </Stack>
      {view === 'chart' ? (
        <Chart
          project={project}
          timelines={timelines}
          zoom={zoom}
          now={now}
          showLogs={showLogs}
          selectedService={selectedService}
        />
      ) : (
        <TimelineTable project={project} timelines={timelines} />
      )}
    </Stack>
  );
}
