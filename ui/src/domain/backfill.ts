import { buildTimelines } from './timeline';
import type { ContainerInfo, ContainerTimeline, DockerEvent, EventKind, Phase, PhaseSpan } from './types';

/** Events that open no span: they are markers only (spec §7, "Timelines"). */
const MARKERS_ONLY: readonly EventKind[] = ['oom', 'kill', 'stop', 'restart'];

/** The health statuses that are phases (FR-T2). */
const HEALTH_PHASES: readonly Phase[] = ['starting', 'healthy', 'unhealthy'];

/** A derived span whose end is the start of the next one. */
type Change = Pick<PhaseSpan, 'phase' | 'fromMs' | 'exitCode'>;

/** The phase a `start` event opens. */
function startPhase(container: ContainerInfo): Phase {
  return container.hasHealthcheck ? 'starting' : 'running';
}

/**
 * When the container's latest run ended: its FinishedAt, when that is after its StartedAt. Otherwise undefined: it
 * never started, still runs, or its FinishedAt is of an earlier run.
 */
function runEndMs({ startedMs, finishedMs }: ContainerInfo): number | undefined {
  return startedMs !== undefined && finishedMs !== undefined && finishedMs > startedMs ? finishedMs : undefined;
}

/**
 * The changes `docker inspect` gives, in order: created at Created, `runPhase` from StartedAt, then exited or
 * oom-killed when the run ended.
 */
function inspectChanges(container: ContainerInfo, runPhase: Phase): Change[] {
  const { createdMs, startedMs, exitCode, oomKilled } = container;
  const endMs = runEndMs(container);
  const changes: Change[] = [{ phase: 'created', fromMs: createdMs }];
  if (startedMs === undefined) return changes;
  changes.push({ phase: runPhase, fromMs: startedMs });
  if (endMs === undefined) return changes;
  changes.push({
    phase: oomKilled ? 'oom-killed' : 'exited',
    fromMs: endMs,
    ...(exitCode === undefined ? {} : { exitCode }),
  });
  return changes;
}

/**
 * Approximate spans for the changes, each ending where the next one starts and the last one at `endMs`, or open
 * without it. A span that would end at or before its start is left out (NFR-7).
 */
function approximateSpans(changes: Change[], endMs?: number): PhaseSpan[] {
  return changes
    .map((change, index) => ({ change, toMs: index + 1 < changes.length ? changes[index + 1].fromMs : endMs }))
    .filter(({ change, toMs }) => toMs === undefined || toMs > change.fromMs)
    .map(({ change, toMs }) => ({ ...change, ...(toMs === undefined ? {} : { toMs }), approximate: true }));
}

/** The spans derived from `docker inspect` for the time before the first span the events open (spec §7, "Backfill"). */
function derivedSpans(container: ContainerInfo, timeline: ContainerTimeline): PhaseSpan[] {
  if (timeline.spans.length === 0) {
    // While the container runs, nothing says when its health status changed: it starts at StartedAt.
    const health = HEALTH_PHASES.find((phase) => phase === container.health?.status);
    const runPhase = runEndMs(container) === undefined ? (health ?? startPhase(container)) : startPhase(container);
    return approximateSpans(inspectChanges(container, runPhase));
  }
  // Inspect times come before the events of the same change, so the event that opens the first span says which
  // changes came before it.
  const firstMs = timeline.spans[0].fromMs;
  const opener = timeline.markers.find(({ timeMs, kind }) => timeMs === firstMs && !MARKERS_ONLY.includes(kind));
  const changes = inspectChanges(container, startPhase(container));
  const { startedMs } = container;
  const endMs = runEndMs(container);
  switch (opener?.kind) {
    case 'start':
      return approximateSpans(changes.slice(0, 1), firstMs);
    case 'health':
    case 'die':
      // A later StartedAt is of a later run: the first event belongs to a run whose start inspect no longer has.
      return startedMs !== undefined && startedMs < firstMs ? approximateSpans(changes.slice(0, 2), firstMs) : [];
    case 'destroy':
      // A container is removed once stopped: its whole history, when inspect's run ended before the destroy.
      return startedMs === undefined || (endMs !== undefined && endMs < firstMs) ? approximateSpans(changes, firstMs) : [];
    default:
      // create: nothing is missing.
      return [];
  }
}

/**
 * The container's timeline built from its events as `buildTimelines` builds it, with approximate spans derived from
 * `docker inspect` for the history the daemon no longer has (FR-T5, A4). Events of other containers are dropped.
 * Markers, firstStartMs and firstHealthyMs come from the events only; restarts is at least RestartCount (FR-T9).
 */
export function backfillTimeline(container: ContainerInfo, events: DockerEvent[]): ContainerTimeline {
  const [timeline] = buildTimelines(events, [container]);
  return {
    ...timeline,
    spans: [...derivedSpans(container, timeline), ...timeline.spans],
    restarts: Math.max(timeline.restarts, container.restartCount),
  };
}
