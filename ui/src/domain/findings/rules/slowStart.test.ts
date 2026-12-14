import { describe, expect, it } from 'vitest';
import { demo, eventsOf, handWritten, ruleContext } from '../../../test/demoStack';
import type { ContainerInfo, DockerEvent } from '../../types';
import { SLOW_START_MS, slowStart } from './slowStart';

/** The container's first event of this kind in the capture, with this health status for health events. */
function eventOf(container: ContainerInfo, kind: DockerEvent['kind'], health?: DockerEvent['health']): DockerEvent {
  const event = eventsOf(container).find((candidate) => candidate.kind === kind && candidate.health === health);
  if (event === undefined) throw new Error(`${container.service} should have a ${kind} event`);
  return event;
}

describe('slowStart', () => {
  it('[FR-D8] docs is a slow start (> 30 s to healthy); cache is not', () => {
    const docs = demo('docs');
    const start = eventOf(docs, 'start');
    const healthy = eventOf(docs, 'health', 'healthy');
    const cache = demo('cache');

    // Spec §10 S2: docs becomes healthy about 40 s after it starts; cache within a few seconds.
    expect(healthy.timeMs - start.timeMs).toBeGreaterThanOrEqual(40_000);
    expect(healthy.timeMs - start.timeMs).toBeLessThan(41_000);
    expect(eventOf(cache, 'health', 'healthy').timeMs - eventOf(cache, 'start').timeMs).toBeLessThan(5_000);
    expect(slowStart(ruleContext(docs))).toEqual({
      ruleId: 'FR-D8',
      severity: 'warning',
      service: 'docs',
      containerId: docs.id,
      title: 'docs took 40 s to become healthy',
      explanation:
        'The healthcheck of docs passed for the first time 40 s after docs started, and services that wait for docs to be healthy wait as long.',
      nextStep: 'Expected for heavy services; otherwise check start-up work.',
      evidence: [{ label: 'Time to healthy', value: '40 s' }],
      rootCause: false,
      sinceMs: start.timeMs,
    });
    expect(slowStart(ruleContext(cache))).toBeNull();
    expect(slowStart(ruleContext(demo('admin')))).toBeNull();
  });

  it('[FR-D8] more than 30 s to healthy is slow; 30 s is not', () => {
    const docs = demo('docs');
    const [create, start] = eventsOf(docs);
    const healthyAfter = (ms: number) => [create, start, handWritten(start, 'health_status: healthy', ms)];

    expect(SLOW_START_MS).toBe(30_000);
    expect([create.kind, start.kind]).toEqual(['create', 'start']);
    expect(healthyAfter(30_000)[2].timeMs - start.timeMs).toBe(30_000);
    expect(slowStart(ruleContext(docs, { events: healthyAfter(30_000) }))).toBeNull();
    expect(slowStart(ruleContext(docs, { events: healthyAfter(30_001) }))).toMatchObject({
      ruleId: 'FR-D8',
      title: 'docs took 30 s to become healthy',
      evidence: [{ label: 'Time to healthy', value: '30 s' }],
      sinceMs: start.timeMs,
    });
  });

  it('[FR-D8] no finding until the container is healthy, or without the event of its start', () => {
    const docs = demo('docs');
    const [create, start] = eventsOf(docs);
    const healthy = eventOf(docs, 'health', 'healthy');

    // Still starting: nothing says yet how long it takes.
    expect(slowStart(ruleContext(docs, { events: [create, start] }))).toBeNull();
    // db never became healthy.
    expect(slowStart(ruleContext(demo('db')))).toBeNull();
    // Events lost (A4): firstStartMs and firstHealthyMs come from the events only.
    expect(slowStart(ruleContext(docs, { events: [] }))).toBeNull();
    expect(slowStart(ruleContext(docs, { events: [healthy] }))).toBeNull();
  });
});
