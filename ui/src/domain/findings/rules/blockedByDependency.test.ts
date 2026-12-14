import { describe, expect, it } from 'vitest';
import { demo, eventsOf, handWritten, ruleContext, withOtherContainer } from '../../../test/demoStack';
import { backfillTimeline } from '../../backfill';
import type { ContainerInfo, Dependency, DependencyCondition, DockerEvent, Finding, Phase } from '../../types';
import type { RuleContext } from '../types';
import { blockedByDependency } from './blockedByDependency';

/** The finding, which the test needs the rule to give. */
function found(finding: Finding | null): Finding {
  if (finding === null) throw new Error('expected a finding, got null');
  return finding;
}

function dependency(service: string, condition: DependencyCondition): Dependency {
  return { service, condition, restart: false };
}

/** api, which never started (A10), waiting for these dependencies instead of db. */
function apiWaitingFor(...dependsOn: Dependency[]): ContainerInfo {
  return { ...demo('api'), dependsOn };
}

/** The container's event of this kind in the capture. */
function eventOf(container: ContainerInfo, kind: DockerEvent['kind']): DockerEvent {
  const event = eventsOf(container).find((candidate) => candidate.kind === kind);
  if (event === undefined) throw new Error(`${container.service} should have a ${kind} event`);
  return event;
}

/** The current phase of this container in the context: the phase of the last span of its timeline. */
function phaseIn(ctx: RuleContext, container: ContainerInfo): Phase | undefined {
  return ctx.timelines.find(({ containerId }) => containerId === container.id)?.spans.at(-1)?.phase;
}

/** The evidence of a finding that names this dependency, condition and phase. */
function evidence(service: string, condition: DependencyCondition, phase: string): Finding['evidence'] {
  return [
    { label: 'Dependency', value: service },
    { label: 'Condition', value: condition },
    { label: 'Dependency phase', value: phase },
  ];
}

describe('blockedByDependency', () => {
  it('[FR-D5] api is blocked by db (service_healthy, db unhealthy), with blockedBy = "db"', () => {
    const api = demo('api');

    // Spec §13 A2 and A10: api waits for db to be healthy, never started and has only a create event.
    expect(api.dependsOn).toEqual([dependency('db', 'service_healthy')]);
    expect(eventsOf(api).map(({ kind }) => kind)).toEqual(['create']);
    expect(phaseIn(ruleContext(api), demo('db'))).toBe('unhealthy');
    expect(blockedByDependency(ruleContext(api))).toEqual({
      ruleId: 'FR-D5',
      severity: 'blocked',
      service: 'api',
      containerId: api.id,
      title: 'api is waiting for db',
      explanation: "api starts only once db is healthy, so it hasn't started yet.",
      nextStep: 'Fix db first; api starts once db is healthy.',
      evidence: evidence('db', 'service_healthy', 'unhealthy'),
      rootCause: false,
      blockedBy: 'db',
      sinceMs: eventOf(api, 'create').timeMs,
    });
    // With its events lost (A4), backfill's created span starts at Created.
    expect(blockedByDependency(ruleContext(api, { events: [] }))).toMatchObject({
      ruleId: 'FR-D5',
      blockedBy: 'db',
      sinceMs: api.createdMs,
    });
  });

  it('[FR-D5] api is no longer blocked once db is healthy, nor while db is healthy', () => {
    const db = demo('db');
    const lastCheck = eventsOf(db).at(-1);
    if (lastCheck === undefined) throw new Error('db should have events');
    const healthyAgain = handWritten(lastCheck, 'health_status: healthy', 10_000);
    const ctx = withOtherContainer(ruleContext(demo('api')), db, { events: [...eventsOf(db), healthyAgain] });

    expect(lastCheck).toMatchObject({ kind: 'health', health: 'unhealthy' });
    expect(phaseIn(ctx, db)).toBe('healthy');
    expect(blockedByDependency(ctx)).toBeNull();
  });

  it('[FR-D5] covers service_started and service_completed_successfully conditions', () => {
    const docs = demo('docs');
    const worker = demo('worker');
    const oneshot = demo('oneshot');
    // docs before its healthcheck passes, worker in its first run, oneshot exiting with code 0.
    const docsStarting = { events: eventsOf(docs).slice(0, 2) };
    const workerRunning = { events: eventsOf(worker).slice(0, 2) };
    const oneshotDone = {
      events: eventsOf(oneshot).map((event) =>
        event.kind === 'die' ? handWritten(event, 'die', 0, { exitCode: '0' }) : event,
      ),
    };
    const waitingForDocs = (condition: DependencyCondition) =>
      withOtherContainer(ruleContext(apiWaitingFor(dependency('docs', condition))), docs, docsStarting);

    expect(phaseIn(waitingForDocs('service_started'), docs)).toBe('starting');

    // service_started: met while the dependency runs, healthy or not.
    expect(blockedByDependency(waitingForDocs('service_started'))).toBeNull();
    expect(blockedByDependency(ruleContext(apiWaitingFor(dependency('cache', 'service_started'))))).toBeNull();
    expect(blockedByDependency(ruleContext(apiWaitingFor(dependency('db', 'service_started'))))).toBeNull();
    const workerCtx = withOtherContainer(ruleContext(apiWaitingFor(dependency('worker', 'service_started'))), worker, workerRunning);
    expect(phaseIn(workerCtx, worker)).toBe('running');
    expect(blockedByDependency(workerCtx)).toBeNull();
    // ...and not met once it stopped: hog was killed for lack of memory.
    expect(blockedByDependency(ruleContext(apiWaitingFor(dependency('hog', 'service_started'))))).toEqual({
      ruleId: 'FR-D5',
      severity: 'blocked',
      service: 'api',
      containerId: demo('api').id,
      title: 'api is waiting for hog',
      explanation: "api starts only once hog is running, so it hasn't started yet.",
      nextStep: 'Fix hog first; api starts once hog is running.',
      evidence: evidence('hog', 'service_started', 'oom-killed'),
      rootCause: false,
      blockedBy: 'hog',
      sinceMs: eventOf(demo('api'), 'create').timeMs,
    });

    // service_completed_successfully: met only once the dependency exited with code 0.
    expect(blockedByDependency(ruleContext(apiWaitingFor(dependency('oneshot', 'service_completed_successfully'))))).toMatchObject({
      title: 'api is waiting for oneshot',
      explanation: "api starts only once oneshot has exited with code 0, so it hasn't started yet.",
      nextStep: 'Fix oneshot first; api starts once oneshot has exited with code 0.',
      evidence: evidence('oneshot', 'service_completed_successfully', 'exited'),
      blockedBy: 'oneshot',
    });
    const oneshotCtx = withOtherContainer(
      ruleContext(apiWaitingFor(dependency('oneshot', 'service_completed_successfully'))),
      oneshot,
      oneshotDone,
    );
    expect(blockedByDependency(oneshotCtx)).toBeNull();
    expect(
      found(blockedByDependency(ruleContext(apiWaitingFor(dependency('cache', 'service_completed_successfully'))))).evidence,
    ).toEqual(evidence('cache', 'service_completed_successfully', 'healthy'));

    // service_healthy: not met while the dependency is still starting.
    expect(found(blockedByDependency(waitingForDocs('service_healthy'))).evidence).toEqual(
      evidence('docs', 'service_healthy', 'starting'),
    );
  });

  it('[FR-D5] only a container that never started is blocked', () => {
    const waiting = [dependency('oneshot', 'service_completed_successfully')];
    const web = demo('web');

    // cache runs, worker exited: they started.
    expect(blockedByDependency(ruleContext({ ...demo('cache'), dependsOn: waiting }))).toBeNull();
    expect(blockedByDependency(ruleContext({ ...demo('worker'), dependsOn: waiting }))).toBeNull();
    expect(blockedByDependency(ruleContext(apiWaitingFor()))).toBeNull();
    // web never started (it lost its port, A7), but admin is healthy and cache runs.
    expect(web.dependsOn).toEqual([dependency('admin', 'service_healthy'), dependency('cache', 'service_started')]);
    expect(blockedByDependency(ruleContext(web))).toBeNull();
  });

  it('[FR-D5] reports the first dependency, by service name, that does not meet its condition', () => {
    const api = apiWaitingFor(
      dependency('cache', 'service_healthy'),
      dependency('db', 'service_healthy'),
      dependency('oneshot', 'service_completed_successfully'),
    );

    expect(blockedByDependency(ruleContext(api))).toMatchObject({
      title: 'api is waiting for db',
      evidence: evidence('db', 'service_healthy', 'unhealthy'),
      blockedBy: 'db',
    });
  });

  it('[FR-D5] a dependency meets its condition when each of its containers does; one without containers does not', () => {
    const cache = demo('cache');
    const base = ruleContext(apiWaitingFor(dependency('cache', 'service_healthy')));
    // cache scaled to two containers; #2 is still starting.
    const cache2: ContainerInfo = {
      ...cache,
      id: `${cache.id}-2`,
      name: 'wwis-demo-cache-2',
      number: 2,
      health: { status: 'starting', failingStreak: 0 },
    };
    const scaled: RuleContext = {
      ...base,
      project: {
        ...base.project,
        services: base.project.services.map((service) =>
          service.name === 'cache' ? { ...service, containers: [...service.containers, cache2] } : service,
        ),
      },
      timelines: [...base.timelines, backfillTimeline(cache2, [])],
    };

    expect(phaseIn(scaled, cache2)).toBe('starting');
    expect(blockedByDependency(base)).toBeNull();
    expect(blockedByDependency(scaled)).toMatchObject({
      evidence: evidence('cache', 'service_healthy', 'starting'),
      blockedBy: 'cache',
    });

    // No container of queue in the project.
    expect(blockedByDependency(ruleContext(apiWaitingFor(dependency('queue', 'service_started'))))).toMatchObject({
      title: 'api is waiting for queue',
      explanation: "api starts only once queue is running, so it hasn't started yet.",
      nextStep: 'Fix queue first; api starts once queue is running.',
      evidence: evidence('queue', 'service_started', 'no container'),
      blockedBy: 'queue',
    });

    // A dependency whose timeline has no spans has no current phase.
    const api = ruleContext(demo('api'));
    const dbId = demo('db').id;
    const noSpans: RuleContext = {
      ...api,
      timelines: api.timelines.map((timeline) => (timeline.containerId === dbId ? { ...timeline, spans: [] } : timeline)),
    };
    expect(blockedByDependency(noSpans)).toMatchObject({ evidence: evidence('db', 'service_healthy', 'unknown') });
  });
});
