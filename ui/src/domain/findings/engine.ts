import { backfillTimeline } from '../backfill';
import type { ContainerInfo, ContainerTimeline, Finding, PhaseSpan, Project, Severity } from '../types';
import { blockedByDependency } from './rules/blockedByDependency';
import { crashLoop } from './rules/crashLoop';
import { exitedWithError } from './rules/exitedWithError';
import { outOfMemory } from './rules/outOfMemory';
import { portConflict } from './rules/portConflict';
import { slowStart } from './rules/slowStart';
import { unhealthy } from './rules/unhealthy';
import { weakDependency } from './rules/weakDependency';
import type { Rule, RuleContext } from './types';

/** The rules, in the order of their IDs. */
const RULES: readonly Rule[] = [
  crashLoop,
  unhealthy,
  portConflict,
  outOfMemory,
  blockedByDependency,
  weakDependency,
  exitedWithError,
  slowStart,
];

/** The order of severities (FR-D10). */
const SEVERITY_RANK: Record<Severity, number> = { error: 0, blocked: 1, warning: 2, info: 3 };

/**
 * The project's containers, in the order of its services and their containers, each with its timeline: the one with
 * its containerId, or `backfillTimeline(container, [])` when there is none.
 */
function withTimelines(
  project: Project,
  timelines: readonly ContainerTimeline[],
): { containers: ContainerInfo[]; timelines: ContainerTimeline[] } {
  const byId = new Map(timelines.map((timeline) => [timeline.containerId, timeline]));
  const containers = project.services.flatMap(({ containers: ofService }) => ofService);
  return {
    containers,
    timelines: containers.map((container) => byId.get(container.id) ?? backfillTimeline(container, [])),
  };
}

/**
 * The findings of a project (FR-D, spec §7 "Findings"): every rule on every container, in the order of the
 * project's services and their containers, then of the rules' IDs. A container's timeline is the one with its
 * containerId; a container without one gets `backfillTimeline(container, [])`.
 */
export function runRules(project: Project, timelines: readonly ContainerTimeline[], nowMs: number): Finding[] {
  const { containers, timelines: projectTimelines } = withTimelines(project, timelines);
  const contexts = containers.map(
    (container, index): RuleContext => ({
      container,
      timeline: projectTimelines[index],
      project,
      timelines: projectTimelines,
      nowMs,
    }),
  );
  return contexts.flatMap((ctx) => RULES.map((rule) => rule(ctx)).filter((finding) => finding !== null));
}

/**
 * Live findings in the FR-D10 order, each a copy with rootCause set: true for an error of a service that an FR-D5
 * finding waits for (blockedBy). Root causes come first, then the others by severity; each group by sinceMs, oldest
 * first, and findings equal in all three keep their order.
 */
export function sortFindings(findings: readonly Finding[]): Finding[] {
  const waitedFor = new Set(
    findings.flatMap(({ ruleId, blockedBy }) => (ruleId === 'FR-D5' && blockedBy !== undefined ? [blockedBy] : [])),
  );
  return findings
    .map((finding) => ({ ...finding, rootCause: finding.severity === 'error' && waitedFor.has(finding.service) }))
    .sort(
      (a, b) =>
        Number(b.rootCause) - Number(a.rootCause) ||
        SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
        a.sinceMs - b.sinceMs,
    );
}

/** What makes two findings the same finding across runs (FR-D11). */
function findingKey({ ruleId, containerId }: Finding): string {
  return `${ruleId}/${containerId}`;
}

/**
 * The findings after a new run of the rules (FR-D11): `next`, the live findings, then the findings of `previous` with
 * no match in `next`, resolved at `nowMs` unless they already were. Resolved findings come newest first.
 */
export function diffFindings(previous: readonly Finding[], next: readonly Finding[], nowMs: number): Finding[] {
  const live = new Set(next.map(findingKey));
  const resolved = previous
    .filter((finding) => !live.has(findingKey(finding)))
    .map((finding) => ({ ...finding, resolvedMs: finding.resolvedMs ?? nowMs }))
    .sort((a, b) => b.resolvedMs - a.resolvedMs);
  return [...next, ...resolved];
}

/** Whether a container whose last span is this one is ready: healthy, running, or a job that exited with 0 (FR-D12). */
function isReady(last: PhaseSpan | undefined): last is PhaseSpan {
  return (
    last?.phase === 'healthy' || last?.phase === 'running' || (last?.phase === 'exited' && last.exitCode === 0)
  );
}

/**
 * When the last container of the project became ready (FR-D12): the latest start of the ready containers' last spans,
 * or undefined while one of them isn't ready, or when the project has no containers. Timelines are matched as in
 * runRules.
 */
export function readySinceMs(project: Project, timelines: readonly ContainerTimeline[]): number | undefined {
  const lastSpans = withTimelines(project, timelines).timelines.map(({ spans }) => spans.at(-1));
  if (lastSpans.length === 0 || !lastSpans.every(isReady)) return undefined;
  return Math.max(...lastSpans.map(({ fromMs }) => fromMs));
}
