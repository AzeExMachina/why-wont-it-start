import type { Dependency, DependencyCondition, Finding, Phase, PhaseSpan } from '../../types';
import type { RuleContext } from '../types';
import { containersOf, currentPhase, currentPhaseStart, finding, lastSpanOf } from './common';

/** The phases of a container that runs, healthy or not. */
const RUNNING: ReadonlySet<Phase> = new Set(['starting', 'running', 'healthy', 'unhealthy']);

/** Whether a container whose last span is this one meets the condition (FR-D5). */
const MEETS: Record<DependencyCondition, (last: PhaseSpan | undefined) => boolean> = {
  service_healthy: (last) => last?.phase === 'healthy',
  service_started: (last) => last !== undefined && RUNNING.has(last.phase),
  service_completed_successfully: (last) => last?.phase === 'exited' && last.exitCode === 0,
};

/** What the dependency must do for the container to start, in words: "api starts once db is healthy". */
const UNTIL: Record<DependencyCondition, string> = {
  service_healthy: 'is healthy',
  service_started: 'is running',
  service_completed_successfully: 'has exited with code 0',
};

/**
 * The phase shown for a dependency that doesn't meet its condition: the current phase of the first of its containers
 * that doesn't, "unknown" when that container's timeline has no spans, "no container" when it has none. Undefined
 * when the dependency meets its condition.
 */
function unmetPhase(ctx: RuleContext, { service, condition }: Dependency): string | undefined {
  const containers = containersOf(ctx, service);
  if (containers.length === 0) return 'no container';
  for (const container of containers) {
    const last = lastSpanOf(ctx, container);
    if (!MEETS[condition](last)) return last?.phase ?? 'unknown';
  }
  return undefined;
}

/**
 * FR-D5, blocked by a dependency: the container never started and one of its dependencies doesn't meet its condition
 * (spec §7, "Findings"). It names the first such dependency, by service name.
 */
export function blockedByDependency(ctx: RuleContext): Finding | null {
  if (currentPhase(ctx.timeline) !== 'created') return null;
  for (const dependency of ctx.container.dependsOn) {
    const phase = unmetPhase(ctx, dependency);
    if (phase === undefined) continue;

    const { service } = ctx.container;
    const until = `${dependency.service} ${UNTIL[dependency.condition]}`;
    return finding(
      ctx,
      {
        ruleId: 'FR-D5',
        severity: 'blocked',
        title: `${service} is waiting for ${dependency.service}`,
        explanation: `${service} starts only once ${until}, so it hasn't started yet.`,
        nextStep: `Fix ${dependency.service} first; ${service} starts once ${until}.`,
        blockedBy: dependency.service,
        sinceMs: currentPhaseStart(ctx),
      },
      [
        ['Dependency', dependency.service],
        ['Condition', dependency.condition],
        ['Dependency phase', phase],
      ],
    );
  }
  return null;
}
