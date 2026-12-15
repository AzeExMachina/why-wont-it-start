// The startup timeline (FR-T1–FR-T9, ADR-0007): a row for each container of the chosen project, its phases and events
// on one time axis that runs to now, drawn with DOM elements, and a button that opens its log peek (FR-L1). The service
// selected on the map is marked as current (FR-M5). A toggle shows the same data as a table (FR-T8). It reads the
// project store's snapshot (ADR-0005) and the clock the store reads.
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import { alpha, type Theme } from '@mui/material/styles';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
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

/** The time window shown, and where a time sits in it, in percent of the track's width (FR-T4). */
interface TimeWindow {
  fromMs: number;
  toMs: number;
  at(ms: number): number;
}

function timeWindow(fromMs: number, toMs: number): TimeWindow {
  // Docker's clock and the browser's can differ: a window that would be empty still gets a width.
  const widthMs = Math.max(toMs - fromMs, 1);
  return { fromMs, toMs, at: (ms) => ((ms - fromMs) / widthMs) * 100 };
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

/** One span of a row, cut at the edges of the window (FR-T2, FR-T5). */
function Span({ span, range, nowMs }: { span: PhaseSpan; range: TimeWindow; nowMs: number }) {
  const left = range.at(Math.max(span.fromMs, range.fromMs));
  const right = range.at(Math.min(span.toMs ?? nowMs, range.toMs));
  return (
    <Box
      component="li"
      style={{ left: `${left}%`, width: `${right - left}%` }}
      sx={(theme) => {
        const colour = phaseColour(theme, span.phase);
        return {
          position: 'absolute',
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
function MarkerButton({ marker, left }: { marker: Marker; left: number }) {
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
        style={{ left: `${left}%` }}
        sx={(theme) => ({
          position: 'absolute',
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

/** A row's track: its spans and markers in the window, on the shared time scale (FR-T2, FR-T3, NFR-3). */
function Track({ timeline, range, nowMs }: { timeline?: ContainerTimeline; range: TimeWindow; nowMs: number }) {
  const spans = (timeline?.spans ?? []).filter(
    (span) => (span.toMs ?? nowMs) > range.fromMs && span.fromMs < range.toMs,
  );
  const markers = (timeline === undefined ? [] : markersOf(timeline)).filter(
    ({ event }) => event.timeMs >= range.fromMs && event.timeMs <= range.toMs,
  );
  const layer = { position: 'absolute', inset: 0, m: 0, p: 0, listStyle: 'none' } as const;
  return (
    <Box sx={{ position: 'relative', height: TRACK_HEIGHT }}>
      <Box component="ol" aria-label="Phases" sx={layer}>
        {spans.map((span) => (
          <Span key={`${span.phase}-${span.fromMs}`} span={span} range={range} nowMs={nowMs} />
        ))}
      </Box>
      <Box component="ul" aria-label="Events" sx={{ ...layer, pointerEvents: 'none' }}>
        {markers.map((marker, i) => (
          <li key={i}>
            <MarkerButton marker={marker} left={range.at(marker.event.timeMs)} />
          </li>
        ))}
      </Box>
    </Box>
  );
}

interface ContainerRowProps {
  /** The row's name: the service's, with the container's number when the service is scaled (FR-T1). */
  name: string;
  /** What the row shows of its name. */
  label: ReactNode;
  timeline?: ContainerTimeline;
  range: TimeWindow;
  nowMs: number;
  /** Opens the container's log peek (FR-L1). */
  onShowLogs: () => void;
}

/** A container's row: its name, durations and restarts, its logs button, then its track (FR-T1, FR-T7, FR-T9, FR-L1). */
function ContainerRow({ name, label, timeline, range, nowMs, onShowLogs }: ContainerRowProps) {
  const notes = timeline === undefined ? [] : rowNotes(timeline, nowMs);
  return (
    <Box
      role="group"
      aria-label={name}
      sx={{ display: 'grid', gridTemplateColumns: `${LABEL_WIDTH}px 1fr`, columnGap: 2, alignItems: 'center', py: 0.5 }}
    >
      <Box sx={{ minWidth: 0 }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
          <Box sx={{ minWidth: 0 }}>{label}</Box>
          <LogsButton name={name} onClick={onShowLogs} />
        </Stack>
        {notes.map((note) => (
          <Typography key={note} variant="caption" component="div" color="text.secondary">
            {note}
          </Typography>
        ))}
      </Box>
      <Track timeline={timeline} range={range} nowMs={nowMs} />
    </Box>
  );
}

/** Opens the log peek of the container with this id (FR-L1). */
type ShowLogs = (containerId: string) => void;

/**
 * A service's entry: one row, or one sub-row per container when it is scaled (FR-T1). The current one, the service
 * selected on the map, is highlighted and scrolled into view (FR-M5).
 */
function ServiceEntry({ service, timelines, range, nowMs, showLogs, current }: {
  service: Service;
  timelines: readonly ContainerTimeline[];
  range: TimeWindow;
  nowMs: number;
  showLogs: ShowLogs;
  current: boolean;
}) {
  const nameId = useId();
  const entry = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (current) entry.current?.scrollIntoView({ block: 'nearest' });
  }, [current]);
  const scaled = service.containers.length > 1;
  const name = (
    <Typography id={nameId} variant="body2" sx={{ fontWeight: 600 }}>
      {service.name}
    </Typography>
  );
  const timelineOf = (container: ContainerInfo) => timelines.find(({ containerId }) => containerId === container.id);
  return (
    <Box
      component="li"
      ref={entry}
      aria-labelledby={nameId}
      aria-current={current ? 'true' : undefined}
      sx={{ borderTop: 1, borderColor: 'divider', py: 0.5, bgcolor: current ? 'action.selected' : undefined }}
    >
      {scaled && name}
      {service.containers.map((container) => (
        <ContainerRow
          key={container.id}
          name={scaled ? `${service.name} #${container.number}` : service.name}
          label={scaled ? <Typography variant="body2">{`#${container.number}`}</Typography> : name}
          timeline={timelineOf(container)}
          range={range}
          nowMs={nowMs}
          onShowLogs={() => showLogs(container.id)}
        />
      ))}
    </Box>
  );
}

function Chart({ project, timelines, range, nowMs, showLogs, selectedService }: {
  project: Project;
  timelines: readonly ContainerTimeline[];
  range: TimeWindow;
  nowMs: number;
  showLogs: ShowLogs;
  selectedService?: string;
}) {
  return (
    <Box>
      <Axis range={range} />
      <Box component="ul" aria-label="Services" sx={{ m: 0, p: 0, listStyle: 'none' }}>
        {project.services.map((service) => (
          <ServiceEntry
            key={service.name}
            service={service}
            timelines={timelines}
            range={range}
            nowMs={nowMs}
            showLogs={showLogs}
            current={service.name === selectedService}
          />
        ))}
      </Box>
    </Box>
  );
}

// ---- The view ------------------------------------------------------------------------------------------------------

export function TimelineView({ store, now, selectedService }: TimelineViewProps) {
  const { selected, project, timelines } = useProjectStore(store);
  const nowMs = useNow(now);
  const [view, setView] = useState<View>('chart');
  const [zoom, setZoom] = useState<Zoom>('start');

  if (project === undefined || timelines.length === 0) {
    return <Typography color="text.secondary">Reading the history of {selected}…</Typography>;
  }

  const preset = ZOOMS.find(({ value }) => value === zoom) ?? ZOOMS[0];
  const startMs = Math.min(...project.services.flatMap(({ containers }) => containers.map(({ createdMs }) => createdMs)));
  const range = timeWindow('minutes' in preset ? nowMs - preset.minutes * MINUTE_MS : startMs, nowMs);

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
          range={range}
          nowMs={nowMs}
          showLogs={(containerId) => void store.showLogs(containerId)}
          selectedService={selectedService}
        />
      ) : (
        <TimelineTable project={project} timelines={timelines} />
      )}
    </Stack>
  );
}
