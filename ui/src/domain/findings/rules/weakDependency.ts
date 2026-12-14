import type { Finding } from '../../types';
import type { RuleContext } from '../types';
import { containersOf, currentPhaseStart, finding } from './common';

/**
 * FR-D6, weak dependency: the container waits only for a dependency to start, although the dependency has a
 * healthcheck (spec §7, "Findings"). It names the first such dependency, by service name.
 */
export function weakDependency(ctx: RuleContext): Finding | null {
  const weak = ctx.container.dependsOn.find(
    ({ service, condition }) =>
      condition === 'service_started' && containersOf(ctx, service).some(({ hasHealthcheck }) => hasHealthcheck),
  );
  if (weak === undefined) return null;

  const { service } = ctx.container;
  return finding(
    ctx,
    {
      ruleId: 'FR-D6',
      severity: 'info',
      title: `${service} doesn't wait for ${weak.service} to be ready`,
      explanation: `${weak.service} has a healthcheck, but ${service} waits only for ${weak.service} to start, so ${service} can start before ${weak.service} is ready.`,
      nextStep: `Use condition: service_healthy so ${service} waits for ${weak.service}.`,
      sinceMs: currentPhaseStart(ctx),
    },
    [
      ['Dependency', weak.service],
      ['Condition', weak.condition],
    ],
  );
}
