// Contract tests (spec §8, §13 A1–A10; ADR-0006, ADR-0012; docs/testing.md, "Contract tests"): the production command
// builders run through NodeCliGateway against a real Docker, and the domain reads their live output as the app does.
// The suite brings up the demo stack (spec §10) itself, as scripts/capture-fixtures.mjs does, records its events from
// the start, and leaves it running. It needs only Docker: in ui/, npm run test:contract
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { beforeAll, describe, expect, it } from 'vitest';
import { backfillTimeline } from '../src/domain/backfill';
import { parseEventLine, parseEventLines } from '../src/domain/events';
import { runRules, sortFindings } from '../src/domain/findings/engine';
import { groupProjects, toContainerInfo } from '../src/domain/projects';
import { parseStatsLine } from '../src/domain/stats';
import type { ContainerInfo, DockerEvent, Finding, Project, Severity } from '../src/domain/types';
import { DEMO_NOW_MS, demoProject, demoTimelines } from '../src/test/demoStack';
import { NodeCliGateway } from './nodeCliGateway';

const DEMO = 'wwis-demo';
const COMPOSE = ['compose', '-f', fileURLToPath(new URL('../../demo/compose.yaml', import.meta.url))];
/** How long the demo runs before the tests read it: the capture's wait, so the demo is where the fixtures are. */
const DEMO_WAIT_MS = 75_000;
/** The setup: taking the stack down, pulling the images on a first run, bringing it up, then the wait. */
const SETUP_TIMEOUT_MS = 240_000;
/** The labels of the FR-T6 probe: a project of its own, so it never joins wwis-demo. */
const PROBE = { project: 'wwis-contract', service: 'probe' };

const execDocker = promisify(execFile);

/**
 * Runs the docker CLI for the suite's own setup (ADR-0012): `info`, compose `down` and `up`, and the FR-T6 probe.
 * Never through a shell, and never through docker/commands.ts or a gateway, which only read. With `allowFailure`, a
 * command that ran and exited with an error gives its stdout instead of throwing.
 */
async function docker(args: string[], { allowFailure = false } = {}): Promise<string> {
  try {
    return (await execDocker('docker', args)).stdout;
  } catch (failure) {
    // A number is docker's exit code; anything else, such as ENOENT, means docker didn't run.
    const { code, stdout } = failure as { code?: unknown; stdout?: unknown };
    if (allowFailure && typeof code === 'number') return typeof stdout === 'string' ? stdout : '';
    throw failure;
  }
}

/** Why `docker info` failed, or undefined when Docker can be reached. */
async function whyDockerIsUnreachable(): Promise<string | undefined> {
  try {
    await docker(['info']);
    return undefined;
  } catch (failure) {
    return failure instanceof Error ? failure.message : String(failure);
  }
}

const unreachable = await whyDockerIsUnreachable();
if (unreachable !== undefined) {
  console.warn(
    'Contract tests skipped: `docker info` failed, so Docker can\'t be reached. ' +
      'Start Docker, then run `npm run test:contract` again.\n' +
      unreachable,
  );
}

const gateway = new NodeCliGateway();

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until `done()` holds or the clock reaches `deadlineMs`, checking every 50 ms. */
async function waitUntil(done: () => boolean, deadlineMs: number): Promise<void> {
  while (!done() && Date.now() < deadlineMs) await pause(50);
}

/** The demo's live event lines, recorded from before `compose up` until the end of the wait. */
interface RecordedDemo {
  lines: string[];
  /** The end of the recording: the time the findings are computed at, as DEMO_NOW_MS for the fixtures. */
  nowMs: number;
}

/** Takes the demo stack down, then brings it up while recording its live events, as the capture does (ADR-0012). */
async function bringUpDemo(): Promise<RecordedDemo> {
  await docker([...COMPOSE, 'down', '-v', '--remove-orphans']);
  const lines: string[] = [];
  let ended: string | undefined;
  const stream = gateway.liveEvents(
    { project: DEMO, sinceSec: Date.now() / 1000 },
    {
      onLine: (line) => lines.push(line),
      onEnd: (reason, detail) => {
        ended = detail === undefined ? reason : `${reason}: ${detail}`;
      },
    },
  );
  try {
    await docker([...COMPOSE, 'up', '-d'], { allowFailure: true }); // reports errors: that is the demo (spec §10)
    await pause(DEMO_WAIT_MS);
  } finally {
    stream.close();
  }
  if (ended !== undefined) throw new Error(`the live events of ${DEMO} ended early (${ended})`);
  return { lines, nowMs: Date.now() };
}

/** The Compose projects Docker has now, read as the app reads them: ps, then inspect (FR-P1). */
async function readProjects(): Promise<Project[]> {
  const items = await gateway.inspect(await gateway.listContainerIds());
  return groupProjects(items.map((item) => toContainerInfo(item)).filter((info) => info !== null));
}

async function readDemo(): Promise<Project> {
  const demo = (await readProjects()).find(({ name }) => name === DEMO);
  if (demo === undefined) throw new Error(`${DEMO} has no containers`);
  return demo;
}

const containersOf = (project: Project): ContainerInfo[] => project.services.flatMap(({ containers }) => containers);

/** The project's findings from these events, as the app computes them: backfill, the rules, then the order (FR-D10). */
function findingsOf(project: Project, events: DockerEvent[], nowMs: number): Finding[] {
  const timelines = containersOf(project).map((container) =>
    backfillTimeline(container, events.filter(({ containerId }) => containerId === container.id)),
  );
  return sortFindings(runRules(project, timelines, nowMs));
}

/** The golden findings: those of the recorded wwis-demo fixtures, as in engine.test.ts. */
const goldenFindings = (): Finding[] => sortFindings(runRules(demoProject, demoTimelines, DEMO_NOW_MS));

/**
 * Each finding's rule and service, by group: root causes, then each severity. Within a group the order is by time,
 * and Compose starts the services without dependencies at the same time, so it isn't compared (ADR-0012).
 */
function byGroup(findings: readonly Finding[]): Record<'root cause' | Severity, string[]> {
  const groups: Record<'root cause' | Severity, string[]> = {
    'root cause': [], error: [], blocked: [], warning: [], info: [],
  };
  for (const { ruleId, service, severity, rootCause } of findings) {
    groups[rootCause ? 'root cause' : severity].push(`${ruleId} ${service}`);
  }
  for (const group of Object.values(groups)) group.sort();
  return groups;
}

describe.skipIf(unreachable !== undefined)('the demo stack through the real docker CLI', () => {
  let recorded: RecordedDemo;

  beforeAll(async () => {
    recorded = await bringUpDemo();
  }, SETUP_TIMEOUT_MS);

  it('[FR-P1] finds wwis-demo with 9 services', async () => {
    const demo = (await readProjects()).find(({ name }) => name === DEMO);

    expect(demo?.services.map(({ name }) => name)).toEqual([
      'admin', 'api', 'cache', 'db', 'docs', 'hog', 'oneshot', 'web', 'worker',
    ]);
  });

  it('[FR-D*] the live demo, recorded from its start, produces the same findings as the golden fixture test', async () => {
    const { events } = parseEventLines(recorded.lines.join('\n'));

    const findings = findingsOf(await readDemo(), events, recorded.nowMs);

    expect(byGroup(findings)).toEqual(byGroup(goldenFindings()));
  });

  it('[FR-T5] past events and backfill, as loaded on project select, give the golden findings without docs\' FR-D8, whose start event Docker has dropped (A4)', async () => {
    const demo = await readDemo();
    const nowMs = Date.now();
    const sinceSec = Math.min(...containersOf(demo).map(({ createdMs }) => createdMs)) / 1000;
    const { events } = parseEventLines((await gateway.pastEvents(DEMO, sinceSec, nowMs / 1000)).join('\n'));

    const findings = findingsOf(demo, events, nowMs);

    const withoutSlowStart = goldenFindings().filter(({ ruleId, service }) => !(ruleId === 'FR-D8' && service === 'docs'));
    expect(byGroup(findings)).toEqual(byGroup(withoutSlowStart));
  });

  it('[FR-T6] a probe container (labelled project wwis-contract, service probe, running sleep 2) produces create, start and die events on the live stream within 10 s', async () => {
    const events: DockerEvent[] = [];
    let ended: string | undefined;
    const stream = gateway.liveEvents(
      { project: PROBE.project, sinceSec: Date.now() / 1000 },
      {
        onLine: (line) => {
          const event = parseEventLine(line);
          if (event !== null) events.push(event);
        },
        onEnd: (reason, detail) => {
          ended = detail === undefined ? reason : `${reason}: ${detail}`;
        },
      },
    );
    let probeId: string | undefined;
    try {
      const deadlineMs = Date.now() + 10_000;
      probeId = (
        await docker([
          'run', '-d',
          '--label', `com.docker.compose.project=${PROBE.project}`,
          '--label', `com.docker.compose.service=${PROBE.service}`,
          'busybox:1.36', 'sleep', '2',
        ])
      ).trim();
      const ofProbe = (): DockerEvent[] => events.filter(({ containerId }) => containerId === probeId);
      await waitUntil(() => ended !== undefined || ofProbe().some(({ kind }) => kind === 'die'), deadlineMs);

      expect(ended, 'the live stream ended').toBeUndefined();
      expect(ofProbe().map(({ kind, project, service, exitCode }) => ({ kind, project, service, exitCode }))).toEqual([
        { ...PROBE, kind: 'create' },
        { ...PROBE, kind: 'start' },
        { ...PROBE, kind: 'die', exitCode: 0 },
      ]);
    } finally {
      stream.close();
      if (probeId !== undefined) await docker(['rm', '-f', probeId]);
    }
  });

  it('[FR-M3] stats return numbers for running containers', async () => {
    const running = containersOf(await readDemo()).filter(({ status }) => status === 'running');
    expect(running.length, 'running demo containers').toBeGreaterThan(0);

    const nowMs = Date.now();
    const samples = (await gateway.stats(running.map(({ id }) => id))).map((line) => parseStatsLine(line, nowMs));

    expect(samples.map((sample) => sample?.containerId)).toEqual(running.map(({ id }) => id));
    for (const [i, sample] of samples.entries()) {
      const name = running[i].name;
      expect(sample?.cpuPercent, `${name} CPU %`).toBeGreaterThanOrEqual(0);
      expect(sample?.memBytes, `${name} memory used`).toBeGreaterThan(0);
      expect(sample?.memLimitBytes, `${name} memory limit`).toBeGreaterThan(0);
      expect(sample?.netRxBytes, `${name} bytes received`).toBeGreaterThanOrEqual(0);
      expect(sample?.netTxBytes, `${name} bytes sent`).toBeGreaterThanOrEqual(0);
    }
  });

  it('[FR-L1] worker\'s logs contain "REDIS_URL is not set"', async () => {
    const worker = containersOf(await readDemo()).find(({ service }) => service === 'worker');
    if (worker === undefined) throw new Error(`${DEMO} has no worker container`);

    const logs = await gateway.logs(worker.id, 50);

    // worker writes to stderr; each line starts with its time in UTC with nine decimals (--timestamps, spec §8).
    expect(logs).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{9}Z worker: REDIS_URL is not set$/m);
  });
});
