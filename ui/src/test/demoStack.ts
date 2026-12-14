// The recorded wwis-demo capture (spec §10), read the way the app reads it, for the tests of the findings.
// events.test.ts, projects.test.ts, timeline.test.ts and backfill.test.ts cover the reading itself.
import eventsRaw from './fixtures/wwis-demo/events.jsonl?raw';
import inspectRaw from './fixtures/wwis-demo/inspect.json?raw';
import metaRaw from './fixtures/wwis-demo/meta.json?raw';
import { backfillTimeline } from '../domain/backfill';
import { parseEventLine, parseEventLines } from '../domain/events';
import type { RuleContext } from '../domain/findings/types';
import { groupProjects, toContainerInfo } from '../domain/projects';
import type { ContainerInfo, ContainerTimeline, DockerEvent, Project } from '../domain/types';

/** The end of the capture window: the time the findings are computed at. */
export const DEMO_NOW_MS = (JSON.parse(metaRaw) as { untilSec: number }).untilSec * 1000;

/** The capture's events, in the order Docker sent them. */
export const demoEvents: DockerEvent[] = parseEventLines(eventsRaw).events;

const fixtureContainers = (JSON.parse(inspectRaw) as unknown[])
  .map((item) => toContainerInfo(item))
  .filter((info) => info !== null);

function onlyProject(projects: Project[]): Project {
  const [project] = projects;
  if (projects.length !== 1 || project.name !== 'wwis-demo') throw new Error('the fixtures should give the wwis-demo project only');
  return project;
}

/** The wwis-demo project: 9 services, without the plain and one-off containers. */
export const demoProject: Project = onlyProject(groupProjects(fixtureContainers));

/** The demo project's containers, in the order of its services. */
export const demoContainers: ContainerInfo[] = demoProject.services.flatMap(({ containers }) => containers);

/** The demo's container of this service: wwis-demo-<service>-1. */
export function demo(service: string): ContainerInfo {
  const found = demoContainers.find((candidate) => candidate.name === `wwis-demo-${service}-1`);
  if (found === undefined) throw new Error(`the fixtures have no container for ${service}`);
  return found;
}

/** The container's events in the capture, in the order Docker sent them. */
export function eventsOf(container: ContainerInfo): DockerEvent[] {
  return demoEvents.filter((event) => event.containerId === container.id);
}

/** Every demo container's timeline from all its events, as the app builds it (FR-T5). */
export const demoTimelines: ContainerTimeline[] = demoContainers.map((container) =>
  backfillTimeline(container, eventsOf(container)),
);

/** The project with this container in place of the one with the same id. */
export function withContainer(project: Project, container: ContainerInfo): Project {
  return {
    ...project,
    services: project.services.map((service) => ({
      ...service,
      containers: service.containers.map((candidate) => (candidate.id === container.id ? container : candidate)),
    })),
  };
}

/**
 * The context a rule gets for this container: its timeline built from `events` (all its events in the capture
 * unless given), the demo project and timelines with this container's in place, and `nowMs` (the end of the
 * capture unless given).
 */
export function ruleContext(
  container: ContainerInfo,
  { events = eventsOf(container), nowMs = DEMO_NOW_MS }: { events?: DockerEvent[]; nowMs?: number } = {},
): RuleContext {
  const timeline = backfillTimeline(container, events);
  return {
    container,
    timeline,
    project: withContainer(demoProject, container),
    timelines: demoTimelines.map((candidate) => (candidate.containerId === container.id ? timeline : candidate)),
    nowMs,
  };
}

/**
 * The context with another of the project's containers in place of the one with the same id, and that container's
 * timeline built from `events` (all its events in the capture unless given): for the rules that read other containers.
 */
export function withOtherContainer(
  ctx: RuleContext,
  container: ContainerInfo,
  { events = eventsOf(container) }: { events?: DockerEvent[] } = {},
): RuleContext {
  const timeline = backfillTimeline(container, events);
  return {
    ...ctx,
    project: withContainer(ctx.project, container),
    timelines: ctx.timelines.map((candidate) => (candidate.containerId === container.id ? timeline : candidate)),
  };
}

/** One line of `docker events --format {{json .}}` (spec §13 A9): the fields hand-written events change. */
interface EventJson {
  Action: string;
  Actor: { ID: string; Attributes: Record<string, string> };
  time: number;
  timeNano: number;
}

/**
 * A hand-written event, for what the capture doesn't have: a copy of a real line of the same container,
 * `ms` milliseconds later, with another action and the given attributes added or replaced.
 */
export function handWritten(
  base: DockerEvent,
  action: string,
  ms: number,
  attributes: Record<string, string> = {},
): DockerEvent {
  const json = JSON.parse(base.raw) as EventJson;
  json.Action = action;
  json.timeNano += ms * 1e6;
  json.time = Math.floor(json.timeNano / 1e9);
  Object.assign(json.Actor.Attributes, attributes);
  const event = parseEventLine(JSON.stringify(json));
  if (event === null) throw new Error(`no event in the hand-written ${action} line`);
  return event;
}
