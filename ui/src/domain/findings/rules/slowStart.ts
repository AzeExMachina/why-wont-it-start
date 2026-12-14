import { formatDuration } from '../../timeline';
import type { Finding } from '../../types';
import type { RuleContext } from '../types';
import { finding } from './common';

/** How long a container may take from its first start to its first healthy check before it is slow (FR-D8). */
export const SLOW_START_MS = 30_000;

/**
 * FR-D8, slow start: the first healthy check came more than SLOW_START_MS after the first start (spec §7, "Findings").
 * Both times come from events only, so without them there is no finding.
 */
export function slowStart(ctx: RuleContext): Finding | null {
  const { firstStartMs, firstHealthyMs } = ctx.timeline;
  if (firstStartMs === undefined || firstHealthyMs === undefined) return null;
  if (firstHealthyMs - firstStartMs <= SLOW_START_MS) return null;

  const { service } = ctx.container;
  const duration = formatDuration(firstHealthyMs - firstStartMs);
  return finding(
    ctx,
    {
      ruleId: 'FR-D8',
      severity: 'warning',
      title: `${service} took ${duration} to become healthy`,
      explanation: `The healthcheck of ${service} passed for the first time ${duration} after ${service} started, and services that wait for ${service} to be healthy wait as long.`,
      nextStep: 'Expected for heavy services; otherwise check start-up work.',
      sinceMs: firstStartMs,
    },
    [['Time to healthy', duration]],
  );
}
