import { describe, expect, it } from 'vitest';
import {
  DEMO_NOW_MS,
  demo,
  demoContainers,
  demoProject,
  demoTimelines,
  eventsOf,
  handWritten,
  ruleContext,
  withContainer,
} from '../../test/demoStack';
import { readRecordedProject } from '../../test/recordedProject';
import { backfillTimeline } from '../backfill';
import type { ContainerInfo, ContainerTimeline, DockerEvent, Finding, Project, Severity } from '../types';
import { diffFindings, readySinceMs, runRules, sortFindings } from './engine';
import { blockedByDependency } from './rules/blockedByDependency';
import { crashLoop } from './rules/crashLoop';
import { exitedWithError } from './rules/exitedWithError';
import { outOfMemory } from './rules/outOfMemory';
import { portConflict } from './rules/portConflict';
import { slowStart } from './rules/slowStart';
import { unhealthy } from './rules/unhealthy';
import { weakDependency } from './rules/weakDependency';

/** Rules D1–D8, in the order of their IDs. */
const RULES = [
  crashLoop, unhealthy, portConflict, outOfMemory, blockedByDependency, weakDependency, exitedWithError, slowStart,
];

const SECOND = 1000;

/** Every field of a Finding (spec §7): a finding has no other, such as an action to run. */
const FINDING_FIELDS = [
  'ruleId', 'severity', 'service', 'containerId', 'title', 'explanation', 'nextStep', 'evidence',
  'rootCause', 'blockedBy', 'sinceMs', 'resolvedMs',
];

/** The finding, which the test needs the rule to give. */
function found(finding: Finding | null): Finding {
  if (finding === null) throw new Error('expected a finding, got null');
  return finding;
}

/** Rule and service of each finding, to read the results at a glance. */
function summary(findings: Finding[]): string[] {
  return findings.map(({ ruleId, service }) => `${ruleId} ${service}`);
}

/** Rule and service of each finding, and whether it is a root cause. */
function ordered(findings: Finding[]): string[] {
  return findings.map(({ ruleId, service, rootCause }) => `${ruleId} ${service}${rootCause ? ' (root cause)' : ''}`);
}

/** The finding with this rule and service among these findings. */
function findingOf(findings: Finding[], ruleId: Finding['ruleId'], service: string): Finding {
  const finding = findings.find((candidate) => candidate.ruleId === ruleId && candidate.service === service);
  if (finding === undefined) throw new Error(`expected a ${ruleId} finding for ${service}`);
  return finding;
}

/** A hand-made live finding, for the order of findings the capture doesn't have. */
function made(ruleId: Finding['ruleId'], service: string, severity: Severity, sinceMs: number, blockedBy?: string): Finding {
  return {
    ruleId,
    severity,
    service,
    containerId: `${service}-1`,
    title: `${ruleId} ${service}`,
    explanation: '',
    nextStep: '',
    evidence: [],
    rootCause: false,
    ...(blockedBy === undefined ? {} : { blockedBy }),
    sinceMs,
  };
}

/** The timelines with this container's built from these events instead. */
function withTimeline(timelines: ContainerTimeline[], container: ContainerInfo, events: DockerEvent[]): ContainerTimeline[] {
  const timeline = backfillTimeline(container, events);
  return timelines.map((candidate) => (candidate.containerId === container.id ? timeline : candidate));
}

/** The demo project with only these services. */
function onlyServices(...names: string[]): Project {
  return { ...demoProject, services: demoProject.services.filter(({ name }) => names.includes(name)) };
}

/** db's last healthcheck in the capture failed; these are its events with one that passes 10 s later. */
function dbHealthyAgain(): DockerEvent[] {
  const events = eventsOf(demo('db'));
  const lastCheck = events.at(-1);
  if (lastCheck === undefined) throw new Error('db should have events');
  expect(lastCheck).toMatchObject({ kind: 'health', health: 'unhealthy' });
  return [...events, handWritten(lastCheck, 'health_status: healthy', 10 * SECOND)];
}

/** oneshot's events, with a start 20 s after its exit: it runs again. */
function oneshotRunningAgain(): DockerEvent[] {
  const events = eventsOf(demo('oneshot'));
  const die = events.at(-1);
  if (die?.kind !== 'die') throw new Error('oneshot should end with a die event');
  return [...events, handWritten(die, 'start', 20 * SECOND)];
}

describe('runRules', () => {
  it('[FR-D*] runRules gives the wwis-demo findings in the order of the services, then of the rule IDs', () => {
    const findings = runRules(demoProject, demoTimelines, DEMO_NOW_MS);

    expect(summary(findings)).toEqual([
      'FR-D5 api', 'FR-D2 db', 'FR-D8 docs', 'FR-D4 hog', 'FR-D7 oneshot', 'FR-D3 web', 'FR-D6 web', 'FR-D1 worker',
    ]);
    expect(findings).toEqual([
      found(blockedByDependency(ruleContext(demo('api')))),
      found(unhealthy(ruleContext(demo('db')))),
      found(slowStart(ruleContext(demo('docs')))),
      found(outOfMemory(ruleContext(demo('hog')))),
      found(exitedWithError(ruleContext(demo('oneshot')))),
      found(portConflict(ruleContext(demo('web')))),
      found(weakDependency(ruleContext(demo('web')))),
      found(crashLoop(ruleContext(demo('worker')))),
    ]);
  });

  it('[FR-D*] the rules of a container run in the order of their IDs', () => {
    const worker: ContainerInfo = {
      ...demo('worker'),
      oomKilled: true,
      error: 'Bind for 0.0.0.0:9000 failed: port is already allocated',
      dependsOn: [{ service: 'cache', condition: 'service_started', restart: false }],
    };
    const findings = runRules(withContainer(demoProject, worker), demoTimelines, DEMO_NOW_MS);

    expect(summary(findings)).toEqual([
      'FR-D5 api', 'FR-D2 db', 'FR-D8 docs', 'FR-D4 hog', 'FR-D7 oneshot', 'FR-D3 web', 'FR-D6 web',
      'FR-D1 worker', 'FR-D3 worker', 'FR-D4 worker', 'FR-D6 worker',
    ]);
  });

  it('[FR-D*] timelines are matched by containerId; a container without one gets backfillTimeline(container, [])', () => {
    const reversed = [...demoTimelines].reverse();
    const withoutEvents = demoContainers.map((container) => backfillTimeline(container, []));

    expect(runRules(demoProject, reversed, DEMO_NOW_MS)).toEqual(runRules(demoProject, demoTimelines, DEMO_NOW_MS));
    expect(runRules(demoProject, [], DEMO_NOW_MS)).toEqual(runRules(demoProject, withoutEvents, DEMO_NOW_MS));
    // Without events (A4), docker inspect still shows the same problems, except FR-D8, which needs the start events.
    expect(summary(runRules(demoProject, [], DEMO_NOW_MS))).toEqual([
      'FR-D5 api', 'FR-D2 db', 'FR-D4 hog', 'FR-D7 oneshot', 'FR-D3 web', 'FR-D6 web', 'FR-D1 worker',
    ]);
  });

  it('[FR-D*] each rule returns null for a healthy container (cache)', () => {
    const cache = demo('cache');

    expect(cache).toMatchObject({ status: 'running', health: { status: 'healthy' }, restartCount: 0, oomKilled: false });
    expect(cache.error).toBeUndefined();
    for (const rule of RULES) expect(rule(ruleContext(cache)), rule.name).toBeNull();
  });

  it('[FR-D*] the next step is text only (contains no instruction to run anything automatically)', () => {
    const findings = [
      ...runRules(demoProject, demoTimelines, DEMO_NOW_MS),
      ...runRules(demoProject, [], DEMO_NOW_MS),
    ];

    expect(findings).toHaveLength(15);
    for (const finding of findings) {
      const label = `${finding.ruleId} ${finding.service}`;
      expect(typeof finding.nextStep, label).toBe('string');
      expect(FINDING_FIELDS, label).toEqual(expect.arrayContaining(Object.keys(finding)));
      for (const { label: name, value } of finding.evidence) expect(typeof value, `${label}: ${name}`).toBe('string');
      expect(finding.rootCause, label).toBe(false);
    }
  });
});

describe('sortFindings', () => {
  it('[FR-D*] the wwis-demo fixtures produce exactly these findings, in this order', () => {
    const findings = sortFindings(runRules(demoProject, demoTimelines, DEMO_NOW_MS));

    // FR-D10: the root cause first; then the errors by sinceMs: web was created at 23:59:27.410 (it never started),
    // worker first exited at 27.829, hog's oom came at 28.568 and oneshot exited at 29.077; then blocked, warning, info.
    expect(ordered(findings)).toEqual([
      'FR-D2 db (root cause)', 'FR-D3 web', 'FR-D1 worker', 'FR-D4 hog', 'FR-D7 oneshot', 'FR-D5 api', 'FR-D8 docs',
      'FR-D6 web',
    ]);
    expect(findings).toEqual([
      { ...found(unhealthy(ruleContext(demo('db')))), rootCause: true },
      found(portConflict(ruleContext(demo('web')))),
      found(crashLoop(ruleContext(demo('worker')))),
      found(outOfMemory(ruleContext(demo('hog')))),
      found(exitedWithError(ruleContext(demo('oneshot')))),
      found(blockedByDependency(ruleContext(demo('api')))),
      found(slowStart(ruleContext(demo('docs')))),
      found(weakDependency(ruleContext(demo('web')))),
    ]);
  });

  it('[FR-D10] db is marked root cause and listed first; then by severity, then by time', () => {
    const findings = runRules(demoProject, demoTimelines, DEMO_NOW_MS);
    const [first, ...rest] = sortFindings(findings);
    const errorTimes = rest.filter(({ severity }) => severity === 'error').map(({ sinceMs }) => sinceMs);

    // api waits for db (FR-D5), so db's error is the root cause.
    expect(findingOf(findings, 'FR-D5', 'api').blockedBy).toBe('db');
    expect(first).toMatchObject({ ruleId: 'FR-D2', service: 'db', rootCause: true });
    expect(rest.map(({ rootCause }) => rootCause)).toEqual([false, false, false, false, false, false, false]);
    expect(rest.map(({ severity }) => severity)).toEqual(['error', 'error', 'error', 'error', 'blocked', 'warning', 'info']);
    expect(errorTimes).toEqual([...errorTimes].sort((a, b) => a - b));
    // The root cause comes first, although its problem began after the other errors.
    expect(first.sinceMs).toBeGreaterThan(Math.max(...errorTimes));
    // sortFindings doesn't change its argument.
    expect(findings).toEqual(runRules(demoProject, demoTimelines, DEMO_NOW_MS));
  });

  it('[FR-D10] only errors are root causes: when c waits for b and b waits for a, the errors of a are', () => {
    const findings = [
      made('FR-D6', 'p', 'info', 10),
      made('FR-D5', 'c', 'blocked', 1, 'b'),
      made('FR-D6', 'q', 'info', 10),
      made('FR-D8', 'a', 'warning', 0),
      made('FR-D5', 'b', 'blocked', 2, 'a'),
      made('FR-D7', 'x', 'error', 3),
      made('FR-D2', 'a', 'error', 5),
      made('FR-D3', 'a', 'error', 4),
      // Nothing waits for y: sortFindings sets rootCause for every finding.
      { ...made('FR-D1', 'y', 'error', 3), rootCause: true },
    ];
    const before = structuredClone(findings);

    expect(ordered(sortFindings(findings))).toEqual([
      'FR-D3 a (root cause)', 'FR-D2 a (root cause)', 'FR-D7 x', 'FR-D1 y', 'FR-D5 c', 'FR-D5 b', 'FR-D8 a', 'FR-D6 p',
      'FR-D6 q',
    ]);
    expect(findings).toEqual(before);
    expect(sortFindings([])).toEqual([]);
  });

  it('[FR-D7] the wwis-net fixtures give one finding: shop exited with code 1', async () => {
    const { project, timelines, nowMs } = await readRecordedProject('wwis-net');
    const shop = project.services.find(({ name }) => name === 'shop')?.containers[0];
    if (shop === undefined) throw new Error('the wwis-net capture has no container for shop');

    const findings = sortFindings(runRules(project, timelines, nowMs));

    // Spec §10, networks demo: every other service is healthy or running, and nothing waits for shop.
    expect(ordered(findings)).toEqual(['FR-D7 shop']);
    expect(findings[0]).toMatchObject({
      severity: 'error',
      containerId: shop.id,
      title: 'shop exited with code 1',
      explanation: "shop stopped with an error and isn't restarted.",
      nextStep: 'Read the error in the logs.',
    });
    // No `Error`: Docker started shop; its command failed (A13).
    expect(findings[0].evidence).toEqual([{ label: 'Exit code', value: '1 — application error' }]);
  });
});

describe('diffFindings', () => {
  it('[FR-D11] when a later snapshot makes the trigger false, the finding moves to resolved with resolvedMs', () => {
    const live = sortFindings(runRules(demoProject, demoTimelines, DEMO_NOW_MS));
    const laterMs = DEMO_NOW_MS + 30 * SECOND;
    // db's healthcheck passes: db is no longer unhealthy, and api no longer waits for it.
    const next = sortFindings(runRules(demoProject, withTimeline(demoTimelines, demo('db'), dbHealthyAgain()), laterMs));
    const first = diffFindings([], live, DEMO_NOW_MS);

    expect(first).toEqual(live);
    expect(summary(next)).toEqual(['FR-D3 web', 'FR-D1 worker', 'FR-D4 hog', 'FR-D7 oneshot', 'FR-D8 docs', 'FR-D6 web']);
    expect(diffFindings(first, next, laterMs)).toEqual([
      ...next,
      // As they were when last live, db's still marked as the root cause.
      { ...findingOf(first, 'FR-D2', 'db'), resolvedMs: laterMs },
      { ...findingOf(first, 'FR-D5', 'api'), resolvedMs: laterMs },
    ]);
  });

  it('[FR-D11] a resolved finding keeps its resolvedMs, the newest resolved come first, and a finding that holds again comes back live', () => {
    const live = sortFindings(runRules(demoProject, demoTimelines, DEMO_NOW_MS));
    const laterMs = DEMO_NOW_MS + 30 * SECOND;
    const evenLaterMs = laterMs + 30 * SECOND;
    const dbHealthy = withTimeline(demoTimelines, demo('db'), dbHealthyAgain());
    // Then oneshot runs again too: its exit no longer holds.
    const oneshotRunning = withTimeline(dbHealthy, demo('oneshot'), oneshotRunningAgain());
    const afterDb = diffFindings(live, sortFindings(runRules(demoProject, dbHealthy, laterMs)), laterMs);
    const next = sortFindings(runRules(demoProject, oneshotRunning, evenLaterMs));
    const afterDbCopy = structuredClone(afterDb);
    const afterOneshot = diffFindings(afterDb, next, evenLaterMs);

    expect(summary(next)).toEqual(['FR-D3 web', 'FR-D1 worker', 'FR-D4 hog', 'FR-D8 docs', 'FR-D6 web']);
    expect(afterOneshot).toEqual([
      ...next,
      { ...findingOf(live, 'FR-D7', 'oneshot'), resolvedMs: evenLaterMs },
      { ...findingOf(live, 'FR-D2', 'db'), resolvedMs: laterMs },
      { ...findingOf(live, 'FR-D5', 'api'), resolvedMs: laterMs },
    ]);
    // Nothing changes when the rules give the same findings again.
    expect(diffFindings(afterOneshot, next, evenLaterMs + 30 * SECOND)).toEqual(afterOneshot);
    // db fails its healthcheck and oneshot exits again: the findings come back live, without their resolved copies.
    expect(diffFindings(afterOneshot, live, evenLaterMs + 60 * SECOND)).toEqual(live);
    // diffFindings doesn't change its arguments.
    expect(afterDb).toEqual(afterDbCopy);
  });
});

describe('readySinceMs', () => {
  it('[FR-D12] a healthy project gives no findings and reports when the last service became ready', () => {
    const healthy = onlyServices('admin', 'cache');
    const adminHealthy = eventsOf(demo('admin')).find(({ health }) => health === 'healthy');
    const cacheHealthy = eventsOf(demo('cache')).find(({ health }) => health === 'healthy');
    if (adminHealthy === undefined || cacheHealthy === undefined) throw new Error('admin and cache should become healthy');

    expect(healthy.services.map(({ name }) => name)).toEqual(['admin', 'cache']);
    expect(runRules(healthy, demoTimelines, DEMO_NOW_MS)).toEqual([]);
    // admin became healthy at 23:59:29.982, cache at 31.190.
    expect(adminHealthy.timeMs).toBeLessThan(cacheHealthy.timeMs);
    expect(readySinceMs(healthy, demoTimelines)).toBe(cacheHealthy.timeMs);
    // Timelines are matched as in runRules: without events, backfill shows the health status from StartedAt.
    expect(readySinceMs(healthy, [])).toBe(demo('cache').startedMs);
  });

  it("[FR-D12] readySinceMs is undefined while a container isn't ready; a finished job and a running container without a healthcheck are ready", () => {
    const docs = demo('docs');
    const [docsCreate, docsStart] = eventsOf(docs);
    const oneshot = demo('oneshot');
    const [oneshotCreate, oneshotStart, oneshotDie] = eventsOf(oneshot);
    const cleanExit = handWritten(oneshotDie, 'die', 0, { exitCode: '0' });
    const worker = demo('worker');
    const [workerCreate, workerStart] = eventsOf(worker);

    // The demo: api never started, db is unhealthy, worker, hog and oneshot exited with errors.
    expect(readySinceMs(demoProject, demoTimelines)).toBeUndefined();
    expect(readySinceMs({ name: 'wwis-demo', services: [] }, [])).toBeUndefined();
    // docs before its healthcheck passed.
    expect(readySinceMs(onlyServices('cache', 'docs'), withTimeline(demoTimelines, docs, [docsCreate, docsStart]))).toBeUndefined();
    // oneshot as a job that finished with exit code 0, and as captured, with exit code 2.
    expect(readySinceMs(onlyServices('oneshot'), withTimeline(demoTimelines, oneshot, [oneshotCreate, oneshotStart, cleanExit]))).toBe(
      cleanExit.timeMs,
    );
    expect(readySinceMs(onlyServices('oneshot'), demoTimelines)).toBeUndefined();
    // worker during its first run: running, without a healthcheck.
    expect(readySinceMs(onlyServices('worker'), withTimeline(demoTimelines, worker, [workerCreate, workerStart]))).toBe(
      workerStart.timeMs,
    );
  });
});
