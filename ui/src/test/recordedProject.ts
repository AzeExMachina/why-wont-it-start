// A recorded fixture set (NFR-9) read the way the app reads it, for the tests on a set other than wwis-demo, which
// demoStack.ts reads. The set is loaded when a test asks for it, so a test on a set that isn't there fails on its own.
import { loadFixtureSet } from '../docker/fakeGateway';
import { backfillTimeline } from '../domain/backfill';
import { parseEventLines } from '../domain/events';
import { groupProjects, toContainerInfo } from '../domain/projects';
import type { ContainerTimeline, Project } from '../domain/types';

export interface RecordedProject {
  /** The set's Compose project, which has the set's name. */
  project: Project;
  /** Every container's timeline from all its events in the capture, as the app builds it (FR-T5). */
  timelines: ContainerTimeline[];
  /** The end of the capture window: the time the findings are computed at. */
  nowMs: number;
}

/** The project of the fixture set ui/src/test/fixtures/<name>/, its timelines, and the end of its capture. */
export async function readRecordedProject(name: string): Promise<RecordedProject> {
  const set = await loadFixtureSet(name);
  if (set.meta === undefined) throw new Error(`the fixture set ${name} has no meta.json`);
  const containers = (JSON.parse(set.inspect) as unknown[])
    .map((item) => toContainerInfo(item))
    .filter((info) => info !== null);
  const projects = groupProjects(containers);
  const [project] = projects;
  if (projects.length !== 1 || project.name !== name) {
    throw new Error(`the fixture set ${name} should give the ${name} project only`);
  }
  const events = parseEventLines(set.events).events;
  const timelines = project.services
    .flatMap((service) => service.containers)
    .map((container) => backfillTimeline(container, events.filter((event) => event.containerId === container.id)));
  return { project, timelines, nowMs: (JSON.parse(set.meta) as { untilSec: number }).untilSec * 1000 };
}
