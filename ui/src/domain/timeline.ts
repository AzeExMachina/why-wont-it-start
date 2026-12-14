import type { ContainerInfo, ContainerTimeline, DockerEvent, Phase, PhaseSpan } from './types';

/** Phases of a container that no longer runs: a health event then changes nothing. */
const STOPPED: readonly Phase[] = ['exited', 'oom-killed', 'removed'];

/** True when the two events are equal in every field (spec §7, "Timelines"). */
function sameEvent(a: DockerEvent, b: DockerEvent): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof DockerEvent>;
  return [...keys].every((key) => a[key] === b[key]);
}

/** The markers with the event placed by its time, after any marker with the same time (FR-T6). */
function insertByTime(markers: DockerEvent[], event: DockerEvent): DockerEvent[] {
  const index = markers.findLastIndex((marker) => marker.timeMs <= event.timeMs) + 1;
  return [...markers.slice(0, index), event, ...markers.slice(index)];
}

/** The span the event opens, without its start time, or undefined when it opens none. */
function opens(
  event: DockerEvent,
  open: Phase | undefined,
  hasHealthcheck: boolean,
  oomSinceStart: boolean,
): Omit<PhaseSpan, 'fromMs'> | undefined {
  switch (event.kind) {
    case 'create':
      return { phase: 'created' };
    case 'start':
      return { phase: hasHealthcheck ? 'starting' : 'running' };
    case 'health': {
      const phase = event.health;
      if (phase === undefined || phase === open || (open !== undefined && STOPPED.includes(open))) return undefined;
      return { phase };
    }
    case 'die':
      return {
        phase: oomSinceStart ? 'oom-killed' : 'exited',
        ...(event.exitCode === undefined ? {} : { exitCode: event.exitCode }),
      };
    case 'destroy':
      return { phase: 'removed' };
    default:
      // oom, kill, stop and restart are markers only (FR-T3).
      return undefined;
  }
}

/** The phases the markers give, in time order; each span ends where the next one starts (FR-T2). */
function spansOf(markers: DockerEvent[], hasHealthcheck: boolean): PhaseSpan[] {
  const spans: PhaseSpan[] = [];
  let oomSinceStart = false;
  for (const event of markers) {
    const open = spans.at(-1);
    const next = opens(event, open?.phase, hasHealthcheck, oomSinceStart);
    if (event.kind === 'start') oomSinceStart = false;
    if (event.kind === 'oom') oomSinceStart = true;
    if (next === undefined) continue;
    if (open !== undefined) spans[spans.length - 1] = { ...open, toMs: event.timeMs };
    spans.push({ ...next, fromMs: event.timeMs });
  }
  return spans;
}

/** The container's timeline, rebuilt from its markers. */
function timelineOf(container: ContainerInfo, markers: DockerEvent[]): ContainerTimeline {
  const starts = markers.filter(({ kind }) => kind === 'start');
  const firstHealthy = markers.find(({ kind, health }) => kind === 'health' && health === 'healthy');
  return {
    containerId: container.id,
    service: container.service,
    number: container.number,
    spans: spansOf(markers, container.hasHealthcheck),
    markers,
    ...(starts.length === 0 ? {} : { firstStartMs: starts[0].timeMs }),
    ...(firstHealthy === undefined ? {} : { firstHealthyMs: firstHealthy.timeMs }),
    restarts: Math.max(starts.length - 1, 0),
  };
}

/**
 * The container's timeline with one more event (spec §7, "Timelines"): `state` is its timeline so far, or
 * undefined before its first event. Never changes `state`. An event of another container, or one already
 * applied, changes nothing.
 */
export function applyEvent(
  state: ContainerTimeline | undefined,
  event: DockerEvent,
  container: ContainerInfo,
): ContainerTimeline {
  const timeline = state ?? timelineOf(container, []);
  if (event.containerId !== container.id) return timeline;
  if (timeline.markers.some((marker) => sameEvent(marker, event))) return timeline;
  return timelineOf(container, insertByTime(timeline.markers, event));
}

/** One timeline per container, in the order given; events of other containers are dropped (FR-T1, FR-P2). */
export function buildTimelines(events: DockerEvent[], containers: ContainerInfo[]): ContainerTimeline[] {
  return containers.map((container) =>
    events
      .filter((event) => event.containerId === container.id)
      .reduce((timeline, event) => applyEvent(timeline, event, container), timelineOf(container, [])),
  );
}

/**
 * A duration in words (FR-T7): "40 s", "2 min", "1 h 5 min", each unit rounded down. A negative duration, or one
 * that isn't a finite number, gives "0 s" (NFR-7).
 */
export function formatDuration(ms: number): string {
  const seconds = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 === 0 ? `${hours} h` : `${hours} h ${minutes % 60} min`;
}
