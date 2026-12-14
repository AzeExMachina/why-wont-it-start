import { backfillTimeline } from '../backfill';
import type { ContainerTimeline, Finding, Project } from '../types';
import { crashLoop } from './rules/crashLoop';
import { outOfMemory } from './rules/outOfMemory';
import { portConflict } from './rules/portConflict';
import { unhealthy } from './rules/unhealthy';
import type { Rule, RuleContext } from './types';

/** The rules, in the order of their IDs. */
const RULES: readonly Rule[] = [crashLoop, unhealthy, portConflict, outOfMemory];

/**
 * The findings of a project (FR-D, spec §7 "Findings"): every rule on every container, in the order of the
 * project's services and their containers, then of the rules' IDs. A container's timeline is the one with its
 * containerId; a container without one gets `backfillTimeline(container, [])`.
 */
export function runRules(project: Project, timelines: readonly ContainerTimeline[], nowMs: number): Finding[] {
  const byId = new Map(timelines.map((timeline) => [timeline.containerId, timeline]));
  const containers = project.services.flatMap(({ containers: ofService }) => ofService);
  const projectTimelines = containers.map((container) => byId.get(container.id) ?? backfillTimeline(container, []));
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
