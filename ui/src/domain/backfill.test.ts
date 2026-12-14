import { describe, expect, it } from 'vitest';
import eventsRaw from '../test/fixtures/wwis-demo/events.jsonl?raw';
import inspectRaw from '../test/fixtures/wwis-demo/inspect.json?raw';
import { backfillTimeline } from './backfill';
import { parseEventLine, parseEventLines } from './events';
import { toContainerInfo } from './projects';
import { buildTimelines } from './timeline';
import type { ContainerInfo, ContainerTimeline, DockerEvent, Phase, PhaseSpan } from './types';

// Spec §10: the services of demo/compose.yaml, in alphabetical order.
const DEMO_SERVICES = ['admin', 'api', 'cache', 'db', 'docs', 'hog', 'oneshot', 'web', 'worker'];

const MINUTE = 60_000;

/** One line of `docker events --format {{json .}}` (spec §13 A9): the fields these tests change. */
interface EventJson {
  Action: string;
  Actor: { ID: string; Attributes: Record<string, string> };
  time: number;
  timeNano: number;
}

/** The capture's events, in the order Docker sent them. events.test.ts covers the parsing. */
const fixtureEvents = parseEventLines(eventsRaw).events;

/** The capture's Compose containers, the one-off container included. projects.test.ts covers the mapping. */
const fixtureContainers = (JSON.parse(inspectRaw) as unknown[])
  .map((item) => toContainerInfo(item))
  .filter((info) => info !== null);

function containerNamed(name: string): ContainerInfo {
  const found = fixtureContainers.find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`the fixtures have no container ${name}`);
  return found;
}

/** The demo's container of this service: wwis-demo-<service>-1. */
function demo(service: string): ContainerInfo {
  return containerNamed(`wwis-demo-${service}-1`);
}

/** The container's events in the capture, in the order Docker sent them. */
function eventsOf(container: ContainerInfo): DockerEvent[] {
  return fixtureEvents.filter((event) => event.containerId === container.id);
}

/** The container's StartedAt, which the test needs to be set. */
function startedOf(container: ContainerInfo): number {
  if (container.startedMs === undefined) throw new Error(`${container.name} has no StartedAt`);
  return container.startedMs;
}

/** The container's FinishedAt, which the test needs to be set. */
function finishedOf(container: ContainerInfo): number {
  if (container.finishedMs === undefined) throw new Error(`${container.name} has no FinishedAt`);
  return container.finishedMs;
}

/** A separate copy of the event, equal in every field. */
function copyOf(event: DockerEvent): DockerEvent {
  const copy = parseEventLine(event.raw);
  if (copy === null) throw new Error(`no event in ${event.raw}`);
  return copy;
}

/**
 * A hand-written event, for what the capture doesn't have: a copy of a real line of the same container,
 * `ms` milliseconds later, with another action and the given attributes added or replaced.
 */
function handWritten(base: DockerEvent, action: string, ms: number, attributes: Record<string, string> = {}): DockerEvent {
  const json = JSON.parse(base.raw) as EventJson;
  json.Action = action;
  json.timeNano += ms * 1e6;
  json.time = Math.floor(json.timeNano / 1e9);
  Object.assign(json.Actor.Attributes, attributes);
  const event = parseEventLine(JSON.stringify(json));
  if (event === null) throw new Error(`no event in the hand-written ${action} line`);
  return event;
}

/** A span opened by an event, from one event's time to another's; open when there is no `to`. */
function span(phase: Phase, from: DockerEvent, to?: DockerEvent, exitCode?: number): PhaseSpan {
  return { phase, fromMs: from.timeMs, toMs: to?.timeMs, exitCode };
}

/** A span derived from docker inspect, marked approximate (FR-T5); open when there is no `toMs`. */
function approx(phase: Phase, fromMs: number, toMs?: number, exitCode?: number): PhaseSpan {
  return { phase, fromMs, toMs, exitCode, approximate: true };
}

/** The timeline the events alone give. timeline.test.ts covers it. */
function eventsOnly(container: ContainerInfo, events: DockerEvent[]): ContainerTimeline {
  const [timeline] = buildTimelines(events, [container]);
  return timeline;
}

/** The value, frozen with everything in it, so that changing it throws (ES modules run in strict mode). */
function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    Object.values(value).forEach((child) => deepFreeze(child));
    Object.freeze(value);
  }
  return value;
}

describe('backfillTimeline', () => {
  it('[FR-T5] with no events, a running healthy container gets created → healthy spans from Created / StartedAt, marked approximate', () => {
    for (const service of ['admin', 'cache', 'docs']) {
      const container = demo(service);
      const started = startedOf(container);
      const timeline = backfillTimeline(container, []);

      expect(container, service).toMatchObject({ status: 'running', health: { status: 'healthy' } });
      expect(container.finishedMs, service).toBeUndefined();
      expect(timeline, service).toMatchObject({
        containerId: container.id,
        service: container.service,
        number: container.number,
      });
      expect(timeline.spans, service).toEqual([
        approx('created', container.createdMs, started),
        approx('healthy', started),
      ]);
    }
  });

  it('[FR-T5] an exited container gets a running span until FinishedAt, then an exited span with its exit code', () => {
    // worker shows its latest run only: StartedAt is its sixth start (spec §13 A8).
    for (const [service, exitCode] of [['oneshot', 2], ['worker', 1]] as const) {
      const container = demo(service);
      const started = startedOf(container);
      const finished = finishedOf(container);

      expect(container, service).toMatchObject({ status: 'exited', exitCode, oomKilled: false });
      expect(backfillTimeline(container, []).spans, service).toEqual([
        approx('created', container.createdMs, started),
        approx('running', started, finished),
        approx('exited', finished, undefined, exitCode),
      ]);
    }
  });

  it('[FR-T5] a never-started container (api) gets a single created span', () => {
    // web too: Docker set exit code 128 when it lost its port, but it never started (spec §13 A7).
    for (const service of ['api', 'web']) {
      const container = demo(service);

      expect(container.status, service).toBe('created');
      expect(container.startedMs, service).toBeUndefined();
      expect(backfillTimeline(container, []).spans, service).toEqual([approx('created', container.createdMs)]);
    }
  });

  it('[FR-T5] when events exist for a container, backfill only fills the time before the first event', () => {
    // The create events are lost (A4): each container's events begin with its first start.
    const docs = demo('docs');
    const [, start, healthy] = eventsOf(docs);

    expect(backfillTimeline(docs, [start, healthy]).spans).toEqual([
      approx('created', docs.createdMs, start.timeMs),
      span('starting', start, healthy),
      span('healthy', healthy),
    ]);
    for (const service of ['admin', 'cache', 'db', 'docs', 'hog', 'oneshot', 'worker']) {
      const container = demo(service);
      const [create, ...events] = eventsOf(container);

      expect([create.kind, events[0].kind], service).toEqual(['create', 'start']);
      expect(backfillTimeline(container, events).spans, service).toEqual([
        approx('created', container.createdMs, events[0].timeMs),
        ...eventsOnly(container, events).spans,
      ]);
    }
  });

  it('[FR-T5] with no events, a running container shows its health status from StartedAt, or the start phase without one', () => {
    const db = demo('db');
    const started = startedOf(db);
    const created = approx('created', db.createdMs, started);
    // Hand-made from db: still before its first check; a status Docker doesn't define; no status yet;
    // no healthcheck; and a FinishedAt from a run before the one that started at StartedAt.
    const waiting: ContainerInfo = { ...db, health: { status: 'starting', failingStreak: 0 } };
    const odd: ContainerInfo = { ...db, health: { status: 'none', failingStreak: 0 } };
    const noStatus: ContainerInfo = { ...db, health: undefined };
    const noHealthcheck: ContainerInfo = { ...db, hasHealthcheck: false, healthcheckTest: undefined, health: undefined };
    const startedAgain: ContainerInfo = { ...db, finishedMs: started - 1 };

    expect(db).toMatchObject({ status: 'running', health: { status: 'unhealthy' } });
    expect(backfillTimeline(db, []).spans).toEqual([created, approx('unhealthy', started)]);
    expect(backfillTimeline(waiting, []).spans).toEqual([created, approx('starting', started)]);
    expect(backfillTimeline(odd, []).spans).toEqual([created, approx('starting', started)]);
    expect(backfillTimeline(noStatus, []).spans).toEqual([created, approx('starting', started)]);
    expect(backfillTimeline(noHealthcheck, []).spans).toEqual([created, approx('running', started)]);
    expect(backfillTimeline(startedAgain, []).spans).toEqual([created, approx('unhealthy', started)]);
  });

  it('[FR-T5] a run that ended shows the start phase, whatever its last health status, and FinishedAt ends it', () => {
    const oneshot = demo('oneshot');
    const started = startedOf(oneshot);
    const finished = finishedOf(oneshot);
    // Hand-made from oneshot: with a healthcheck that passed before it exited.
    const checked: ContainerInfo = {
      ...oneshot,
      hasHealthcheck: true,
      healthcheckTest: ['CMD', 'true'],
      health: { status: 'healthy', failingStreak: 0 },
    };
    // Hand-made from worker: between two automatic restarts, FinishedAt is after StartedAt.
    const worker = demo('worker');
    const restarting: ContainerInfo = { ...worker, status: 'restarting', restarting: true };

    expect(backfillTimeline(checked, []).spans).toEqual([
      approx('created', oneshot.createdMs, started),
      approx('starting', started, finished),
      approx('exited', finished, undefined, 2),
    ]);
    expect(backfillTimeline(restarting, []).spans).toEqual(backfillTimeline(worker, []).spans);
  });

  it('[FR-T5] an exited container that Docker reports as out of memory gets oom-killed (hog: 137)', () => {
    const hog = demo('hog');
    const started = startedOf(hog);
    const finished = finishedOf(hog);

    expect(hog).toMatchObject({ status: 'exited', exitCode: 137, oomKilled: true });
    expect(backfillTimeline(hog, []).spans).toEqual([
      approx('created', hog.createdMs, started),
      approx('running', started, finished),
      approx('oom-killed', finished, undefined, 137),
    ]);
  });

  it("[FR-T5] with the create event nothing is missing: the timeline is the events' own", () => {
    for (const service of DEMO_SERVICES) {
      const container = demo(service);
      const events = eventsOf(container);

      // Docker takes Created when it begins creating the container and sends create when it is done.
      expect(container.createdMs, service).toBeLessThan(events[0].timeMs);
      expect(backfillTimeline(container, events), service).toEqual(eventsOnly(container, events));
    }
  });

  it('[FR-T5] when the first event is a health or die event, the start phase fills the time from StartedAt to it', () => {
    const docs = demo('docs');
    const [, , healthy] = eventsOf(docs);
    const db = demo('db');
    const [, , unhealthy] = eventsOf(db);
    const hog = demo('hog');
    const [, , oom, die] = eventsOf(hog);
    const worker = demo('worker');
    const workerEvents = eventsOf(worker);
    const lastDie = workerEvents[workerEvents.length - 1];

    expect(backfillTimeline(docs, [healthy]).spans).toEqual([
      approx('created', docs.createdMs, startedOf(docs)),
      approx('starting', startedOf(docs), healthy.timeMs),
      span('healthy', healthy),
    ]);
    // The start phase, not db's current health status: the unhealthy event says when that began.
    expect(backfillTimeline(db, [unhealthy]).spans).toEqual([
      approx('created', db.createdMs, startedOf(db)),
      approx('starting', startedOf(db), unhealthy.timeMs),
      span('unhealthy', unhealthy),
    ]);
    // The oom opens no span: the die does.
    expect(backfillTimeline(hog, [oom, die]).spans).toEqual([
      approx('created', hog.createdMs, startedOf(hog)),
      approx('running', startedOf(hog), die.timeMs),
      span('oom-killed', die, undefined, 137),
    ]);
    // worker's last die ends the run that began at StartedAt, its sixth start.
    expect(lastDie.kind).toBe('die');
    expect(backfillTimeline(worker, [lastDie]).spans).toEqual([
      approx('created', worker.createdMs, startedOf(worker)),
      approx('running', startedOf(worker), lastDie.timeMs),
      span('exited', lastDie, undefined, 1),
    ]);
  });

  it('[FR-T5] nothing is filled when StartedAt is of a later run than the first event', () => {
    const worker = demo('worker');
    // From worker's third die on: its first two runs are lost, and StartedAt is its sixth start.
    const fromThirdDie = eventsOf(worker).slice(6);
    const docs = demo('docs');
    const [, , healthy] = eventsOf(docs);
    // Hand-made from docs: restarted a minute after it became healthy, before inspect was read.
    const docsRestarted: ContainerInfo = { ...docs, startedMs: healthy.timeMs + MINUTE };

    expect(fromThirdDie.map(({ kind }) => kind)).toEqual(['die', 'start', 'die', 'start', 'die', 'start', 'die']);
    expect(startedOf(worker)).toBeGreaterThan(fromThirdDie[0].timeMs);
    expect(backfillTimeline(worker, fromThirdDie).spans).toEqual(eventsOnly(worker, fromThirdDie).spans);
    expect(backfillTimeline(docsRestarted, [healthy]).spans).toEqual([span('healthy', healthy)]);
  });

  it('[FR-T5] when the first event is a destroy, all the derived spans are kept up to it', () => {
    const oneshot = demo('oneshot');
    const started = startedOf(oneshot);
    const finished = finishedOf(oneshot);
    const [, , die] = eventsOf(oneshot);
    const destroy = handWritten(die, 'destroy', 5000);
    // A destroy before FinishedAt, or of a container that still runs, doesn't follow the run inspect describes.
    const tooEarly = handWritten(die, 'destroy', -1000);
    const cache = demo('cache');
    const [, , cacheHealthy] = eventsOf(cache);
    const cacheDestroy = handWritten(cacheHealthy, 'destroy', MINUTE);
    // api, which never started, removed by `docker compose down`.
    const api = demo('api');
    const [apiCreate] = eventsOf(api);
    const apiDestroy = handWritten(apiCreate, 'destroy', MINUTE);

    expect(backfillTimeline(oneshot, [destroy]).spans).toEqual([
      approx('created', oneshot.createdMs, started),
      approx('running', started, finished),
      approx('exited', finished, destroy.timeMs, 2),
      span('removed', destroy),
    ]);
    expect(backfillTimeline(api, [apiDestroy]).spans).toEqual([
      approx('created', api.createdMs, apiDestroy.timeMs),
      span('removed', apiDestroy),
    ]);
    expect(tooEarly.timeMs).toBeLessThan(finished);
    expect(backfillTimeline(oneshot, [tooEarly]).spans).toEqual([span('removed', tooEarly)]);
    expect(backfillTimeline(cache, [cacheDestroy]).spans).toEqual([span('removed', cacheDestroy)]);
  });

  it('[FR-T5] events that open no span (oom, kill, stop, restart) count as no events for the spans', () => {
    const cache = demo('cache');
    const [, , healthy] = eventsOf(cache);
    const markersOnly = [
      handWritten(healthy, 'oom', 1000),
      handWritten(healthy, 'kill', 2000, { signal: '15' }),
      handWritten(healthy, 'stop', 3000),
      handWritten(healthy, 'restart', 4000),
    ];
    const timeline = backfillTimeline(cache, markersOnly);

    expect(markersOnly.map(({ kind }) => kind)).toEqual(['oom', 'kill', 'stop', 'restart']);
    expect(timeline.spans).toEqual(backfillTimeline(cache, []).spans);
    expect(timeline.markers).toEqual(markersOnly);
  });

  it('[FR-T5] markers, firstStartMs and firstHealthyMs come from the events only', () => {
    const firsts = ({ markers, firstStartMs, firstHealthyMs }: ContainerTimeline) => ({
      markers,
      firstStartMs,
      firstHealthyMs,
    });
    const docs = demo('docs');
    const events = eventsOf(docs);
    const [, start, healthy] = events;

    // docs runs and is healthy, but without its events nothing says when it first started or became healthy.
    expect(firsts(backfillTimeline(docs, []))).toEqual({
      markers: [],
      firstStartMs: undefined,
      firstHealthyMs: undefined,
    });
    expect(firsts(backfillTimeline(docs, [healthy]))).toEqual({
      markers: [healthy],
      firstStartMs: undefined,
      firstHealthyMs: healthy.timeMs,
    });
    expect(firsts(backfillTimeline(docs, events))).toEqual({
      markers: events,
      firstStartMs: start.timeMs,
      firstHealthyMs: healthy.timeMs,
    });
    // worker's StartedAt is its latest start, not its first.
    expect(backfillTimeline(demo('worker'), []).firstStartMs).toBeUndefined();
  });

  it('[FR-T9] restarts is at least RestartCount when start events are lost (worker: 5)', () => {
    const worker = demo('worker');
    const events = eventsOf(worker);
    // Hand-written: cache restarted once with `docker restart`; RestartCount (0 in the capture) counts less.
    const cache = demo('cache');
    const cacheEvents = eventsOf(cache);
    const healthy = cacheEvents[2];
    const manualRestart = [
      handWritten(healthy, 'die', 1000, { exitCode: '0' }),
      handWritten(healthy, 'start', 1100),
      handWritten(healthy, 'restart', 1200),
    ];

    expect(worker.restartCount).toBe(5);
    expect(backfillTimeline(worker, []).restarts).toBe(5);
    expect(backfillTimeline(worker, events.slice(-2)).restarts).toBe(5);
    expect(backfillTimeline(worker, events).restarts).toBe(5);
    expect(cache.restartCount).toBe(0);
    expect(backfillTimeline(cache, [...cacheEvents, ...manualRestart]).restarts).toBe(1);
  });

  it('[FR-T1] an event of another container changes nothing', () => {
    const oneshot = demo('oneshot');
    // The one-off container runs oneshot too: same project and service, another container.
    const oneOff = eventsOf(containerNamed('wwis-oneoff'));

    expect(backfillTimeline(oneshot, oneOff)).toEqual(backfillTimeline(oneshot, []));
    expect(backfillTimeline(oneshot, fixtureEvents)).toEqual(backfillTimeline(oneshot, eventsOf(oneshot)));
  });

  it('[NFR-7] missing or out-of-order inspect times never give an empty or negative span', () => {
    const oneshot = demo('oneshot');
    const created = oneshot.createdMs;
    const finished = finishedOf(oneshot);
    const [, start] = eventsOf(oneshot);
    const cases: [what: string, container: ContainerInfo, events: DockerEvent[], spans: PhaseSpan[]][] = [
      [
        'StartedAt equal to Created',
        { ...oneshot, startedMs: created },
        [],
        [approx('running', created, finished), approx('exited', finished, undefined, 2)],
      ],
      [
        'StartedAt before Created',
        { ...oneshot, startedMs: created - 1000 },
        [],
        [approx('running', created - 1000, finished), approx('exited', finished, undefined, 2)],
      ],
      ['FinishedAt without StartedAt', { ...oneshot, startedMs: undefined }, [], [approx('created', created)]],
      ['Created after the first event', { ...oneshot, createdMs: start.timeMs + 1000 }, [start], [span('running', start)]],
    ];

    for (const [what, container, events, spans] of cases) {
      const timeline = backfillTimeline(container, events);

      expect(timeline.spans, what).toEqual(spans);
      for (const { fromMs, toMs } of timeline.spans) {
        if (toMs !== undefined) expect(toMs, what).toBeGreaterThan(fromMs);
      }
    }
  });

  it('[FR-T5] leaves the container and the events it was given unchanged', () => {
    // The store runs backfill again whenever the events or inspect data change (spec §7, "Backfill").
    const docs = deepFreeze(structuredClone(demo('docs')));
    const events = eventsOf(docs)
      .slice(1)
      .map((event) => deepFreeze(copyOf(event)));
    const unchanged = structuredClone({ docs, events });

    backfillTimeline(docs, events);

    expect({ docs, events }).toEqual(unchanged);
  });
});
