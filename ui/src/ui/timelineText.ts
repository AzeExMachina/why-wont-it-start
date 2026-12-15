// What the timeline says in words (FR-T2, FR-T3, FR-T5, FR-T7, FR-T9): pure functions of a container's timeline, shared
// by the chart and the table.
import { exitCodeText } from '../domain/findings/rules/common';
import { formatDuration } from '../domain/timeline';
import type { ContainerTimeline, DockerEvent, Phase, PhaseSpan } from '../domain/types';

/** The phases of a container that runs: a run is a sequence of them (FR-T7). */
const RUNNING: readonly Phase[] = ['starting', 'running', 'healthy', 'unhealthy'];

/** A span in words: its phase, then its exit code and "approximate" when they apply (FR-T2, FR-T5). */
export function spanText(span: PhaseSpan): string {
  const exited = (span.phase === 'exited' || span.phase === 'oom-killed') && span.exitCode !== undefined;
  return [span.phase, exited ? `exit code ${span.exitCode}` : '', span.approximate ? 'approximate' : '']
    .filter((part) => part !== '')
    .join(', ');
}

/** A container's current phase in words, "approximate" when its span is (FR-T8), or "unknown" without spans. */
export function currentPhaseText(timeline: ContainerTimeline | undefined): string {
  const span = timeline?.spans.at(-1);
  if (span === undefined) return 'unknown';
  return span.approximate ? `${span.phase}, approximate` : span.phase;
}

/** An event marked on a row (FR-T3): what happened, and the details its tooltip adds. */
export interface Marker {
  event: DockerEvent;
  label: string;
  details?: string;
}

function labelOf(event: DockerEvent, isRestart: boolean): string {
  switch (event.kind) {
    case 'start':
      return isRestart ? 'Restarted' : 'Started';
    case 'die':
      return event.exitCode === undefined ? 'Exited' : `Exited with code ${event.exitCode}`;
    case 'oom':
      return 'Out of memory';
    case 'health':
      return event.health === 'healthy' ? 'Became healthy' : event.health === 'unhealthy' ? 'Became unhealthy' : 'Healthcheck starting';
    case 'kill':
      return 'Killed';
    case 'stop':
      return 'Stopped';
    case 'restart':
      return 'Restarted with docker restart';
    default:
      return event.kind;
  }
}

/**
 * The markers of a timeline, in time order (FR-T3): every event but create and destroy, whose phases show them. A start
 * after the first is a restart (FR-T9); an exit's details are its code and meaning, out of memory when an oom event
 * came after the last start (FR-D9).
 */
export function markersOf(timeline: ContainerTimeline): Marker[] {
  const markers: Marker[] = [];
  let starts = 0;
  let oomSinceStart = false;
  for (const event of timeline.markers) {
    if (event.kind === 'start') oomSinceStart = false;
    if (event.kind === 'oom') oomSinceStart = true;
    if (event.kind === 'create' || event.kind === 'destroy') continue;
    const details =
      event.kind === 'die' && event.exitCode !== undefined
        ? `Exit code ${exitCodeText(event.exitCode, oomSinceStart)}`
        : undefined;
    markers.push({ event, label: labelOf(event, starts > 0), ...(details === undefined ? {} : { details }) });
    if (event.kind === 'start') starts += 1;
  }
  return markers;
}

/** When the last run began: the first of the running spans just before the last span, if any (FR-T7). */
function lastRunStartMs(spans: readonly PhaseSpan[]): number | undefined {
  let startMs: number | undefined;
  for (let i = spans.length - 2; i >= 0 && RUNNING.includes(spans[i].phase); i--) startMs = spans[i].fromMs;
  return startMs;
}

/** The key durations of a row, in words, each when it applies (FR-T7). */
function keyDurations(timeline: ContainerTimeline, nowMs: number): string[] {
  const texts: string[] = [];
  const { firstStartMs, firstHealthyMs } = timeline;
  if (firstStartMs !== undefined && firstHealthyMs !== undefined) {
    texts.push(`healthy after ${formatDuration(firstHealthyMs - firstStartMs)}`);
  }
  const last = timeline.spans.at(-1);
  if (last?.phase === 'exited' || last?.phase === 'oom-killed') {
    const runStartMs = lastRunStartMs(timeline.spans);
    if (runStartMs !== undefined) texts.push(`ran ${formatDuration(last.fromMs - runStartMs)} before exiting`);
  }
  if (last?.phase === 'created' || last?.phase === 'starting') {
    texts.push(`waiting for ${formatDuration(nowMs - last.fromMs)}`);
  }
  return texts;
}

/** What a row says beside its name: its key durations (FR-T7), then its restart count when it has restarted (FR-T9). */
export function rowNotes(timeline: ContainerTimeline, nowMs: number): string[] {
  const { restarts } = timeline;
  const notes = keyDurations(timeline, nowMs);
  return restarts === 0 ? notes : [...notes, `${restarts} ${restarts === 1 ? 'restart' : 'restarts'}`];
}
