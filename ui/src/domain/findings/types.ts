import type { ContainerInfo, ContainerTimeline, Finding, Project } from '../types';

/** What a rule reads about one container of a project (spec §7, "Findings"). */
export interface RuleContext {
  container: ContainerInfo;
  /** The container's timeline. */
  timeline: ContainerTimeline;
  project: Project;
  /** The timelines of all the project's containers. */
  timelines: ContainerTimeline[];
  nowMs: number;
}

/** A rule: a pure function that gives the container's finding, or null when the rule doesn't apply. */
export type Rule = (ctx: RuleContext) => Finding | null;
