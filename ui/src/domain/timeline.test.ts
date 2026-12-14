import { describe, expect, it } from 'vitest';
import eventsRaw from '../test/fixtures/wwis-demo/events.jsonl?raw';
import inspectRaw from '../test/fixtures/wwis-demo/inspect.json?raw';
import { parseEventLine, parseEventLines } from './events';
import { groupProjects, toContainerInfo } from './projects';
import { applyEvent, buildTimelines, formatDuration } from './timeline';
import type { ContainerInfo, ContainerTimeline, DockerEvent, Phase, PhaseSpan } from './types';

// Spec §10: the services of demo/compose.yaml, in alphabetical order.
const DEMO_SERVICES = ['admin', 'api', 'cache', 'db', 'docs', 'hog', 'oneshot', 'web', 'worker'];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** One line of `docker events --format {{json .}}` (spec §13 A9): the fields these tests change. */
interface EventJson {
  Action: string;
  Actor: { ID: string; Attributes: Record<string, string> };
  time: number;
  timeNano: number;
}

/** The capture's events, in the order Docker sent them. events.test.ts covers the parsing. */
const fixtureEvents = parseEventLines(eventsRaw).events;

/** The capture's Compose containers, the one-off container included (the plain container gives null). */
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

/** The demo project's containers, ordered by service; groupProjects leaves out the one-off container. */
function demoContainers(): ContainerInfo[] {
  return groupProjects(fixtureContainers).flatMap(({ services }) => services.flatMap(({ containers }) => containers));
}

/** The container's events in the capture, in the order Docker sent them. */
function eventsOf(container: ContainerInfo): DockerEvent[] {
  return fixtureEvents.filter((event) => event.containerId === container.id);
}

/** The container's timeline after applying these events one at a time, starting from none. */
function replay(container: ContainerInfo, events: DockerEvent[]): ContainerTimeline {
  let timeline: ContainerTimeline | undefined;
  for (const event of events) timeline = applyEvent(timeline, event, container);
  if (timeline === undefined) throw new Error('replay needs at least one event');
  return timeline;
}

/** A separate copy of the event, equal in every field, as if Docker had sent its line again. */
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

/** The span of `phase` from one event's time to another's; open when there is no `to`. */
function span(phase: Phase, from: DockerEvent, to?: DockerEvent, exitCode?: number): PhaseSpan {
  return { phase, fromMs: from.timeMs, toMs: to?.timeMs, exitCode };
}

/** The value, frozen with everything in it, so that changing it throws (ES modules run in strict mode). */
function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    Object.values(value).forEach((child) => deepFreeze(child));
    Object.freeze(value);
  }
  return value;
}

describe('applyEvent', () => {
  it('[FR-T2] create → start → healthy gives spans created, starting, healthy with the right times', () => {
    for (const service of ['admin', 'cache', 'docs']) {
      const events = eventsOf(demo(service));
      const [create, start, healthy] = events;

      expect(events.map(({ kind, health }) => health ?? kind), service).toEqual(['create', 'start', 'healthy']);
      expect(replay(demo(service), events).spans, service).toEqual([
        span('created', create, start),
        span('starting', start, healthy),
        span('healthy', healthy),
      ]);
    }
  });

  it('[FR-T2] a healthcheck that never passes gives created → starting → unhealthy (db)', () => {
    const db = demo('db');
    const [create, start, unhealthy] = eventsOf(db);

    expect(unhealthy.health).toBe('unhealthy');
    expect(replay(db, eventsOf(db)).spans).toEqual([
      span('created', create, start),
      span('starting', start, unhealthy),
      span('unhealthy', unhealthy),
    ]);
  });

  it('[FR-T2] a container without a healthcheck goes created → running', () => {
    for (const service of ['hog', 'oneshot', 'worker']) {
      const container = demo(service);
      const [create, start] = eventsOf(container);

      expect(container.hasHealthcheck, service).toBe(false);
      expect(replay(container, [create, start]).spans, service).toEqual([
        span('created', create, start),
        span('running', start),
      ]);
    }
  });

  it('[FR-T2] a container that never started stays created (api, blocked by db; web, which lost its port)', () => {
    for (const service of ['api', 'web']) {
      const events = eventsOf(demo(service));

      expect(events.map(({ kind }) => kind), service).toEqual(['create']);
      expect(replay(demo(service), events).spans, service).toEqual([span('created', events[0])]);
    }
  });

  it('[FR-T2] die ends the open span and opens exited with the exit code', () => {
    const oneshot = demo('oneshot');
    const [create, start, die] = eventsOf(oneshot);
    // A die line whose exit code can't be read (NFR-7).
    const noCode = handWritten(die, 'die', 100, { exitCode: 'none' });

    expect(replay(oneshot, [create, start, die]).spans).toEqual([
      span('created', create, start),
      span('running', start, die),
      span('exited', die, undefined, 2),
    ]);
    expect(noCode.exitCode).toBeUndefined();
    expect(replay(oneshot, [create, start, noCode]).spans).toEqual([
      span('created', create, start),
      span('running', start, noCode),
      span('exited', noCode),
    ]);
  });

  it('[FR-T2] oom before die gives oom-killed instead of exited', () => {
    const hog = demo('hog');
    const events = eventsOf(hog);
    const [create, start, , die] = events;
    // Hand-written: hog starts again and crashes without running out of memory.
    const startAgain = handWritten(die, 'start', 1000);
    const crash = handWritten(die, 'die', 2000, { exitCode: '1' });

    expect(events.map(({ kind }) => kind)).toEqual(['create', 'start', 'oom', 'die']);
    // The oom opens nothing: running lasts until the die.
    expect(replay(hog, events).spans).toEqual([
      span('created', create, start),
      span('running', start, die),
      span('oom-killed', die, undefined, 137),
    ]);
    // Only an oom since the last start counts.
    expect(replay(hog, [...events, startAgain, crash]).spans.slice(2)).toEqual([
      span('oom-killed', die, startAgain, 137),
      span('running', startAgain, crash),
      span('exited', crash, undefined, 1),
    ]);
  });

  it('[FR-T2] oom, kill, stop and restart are markers only: they open no phase', () => {
    const worker = demo('worker');
    const [create, start] = eventsOf(worker);
    const markersOnly = [
      handWritten(start, 'kill', 10, { signal: '15' }),
      handWritten(start, 'stop', 20),
      handWritten(start, 'restart', 30),
      handWritten(start, 'oom', 40),
    ];
    const timeline = replay(worker, [create, start, ...markersOnly]);

    expect(markersOnly.map(({ kind }) => kind)).toEqual(['kill', 'stop', 'restart', 'oom']);
    expect(timeline.spans).toEqual([span('created', create, start), span('running', start)]);
    expect(timeline.markers).toEqual([create, start, ...markersOnly]);
  });

  it('[FR-T2] destroy opens removed', () => {
    const oneshot = demo('oneshot');
    const [create, start, die] = eventsOf(oneshot);
    const destroy = handWritten(die, 'destroy', 5000);
    // api, which never started, removed by `docker compose down`.
    const api = demo('api');
    const [apiCreate] = eventsOf(api);
    const apiDestroy = handWritten(apiCreate, 'destroy', MINUTE);

    expect(replay(oneshot, [create, start, die, destroy]).spans).toEqual([
      span('created', create, start),
      span('running', start, die),
      span('exited', die, destroy, 2),
      span('removed', destroy),
    ]);
    expect(replay(api, [apiCreate, apiDestroy]).spans).toEqual([
      span('created', apiCreate, apiDestroy),
      span('removed', apiDestroy),
    ]);
  });

  it('[FR-T2] a health event opens its phase while the container runs, unless that phase is already open', () => {
    const db = demo('db');
    const [create, start, unhealthy] = eventsOf(db);
    const stillUnhealthy = handWritten(unhealthy, 'health_status: unhealthy', 1000);
    const healthy = handWritten(unhealthy, 'health_status: healthy', 3000);
    const unhealthyAgain = handWritten(unhealthy, 'health_status: unhealthy', 6000);
    const docs = demo('docs');
    const [docsCreate, docsStart] = eventsOf(docs);
    // Docker sends no health_status: starting (spec §13 A1). After a start, starting is already open.
    const docsStarting = handWritten(docsStart, 'health_status: starting', 1000);

    expect(replay(db, [create, start, unhealthy, stillUnhealthy, healthy, unhealthyAgain]).spans).toEqual([
      span('created', create, start),
      span('starting', start, unhealthy),
      span('unhealthy', unhealthy, healthy),
      span('healthy', healthy, unhealthyAgain),
      span('unhealthy', unhealthyAgain),
    ]);
    expect(replay(docs, [docsCreate, docsStart, docsStarting]).spans).toEqual([
      span('created', docsCreate, docsStart),
      span('starting', docsStart),
    ]);
  });

  it('[FR-T2] a health event after the container stopped is a marker only', () => {
    const db = demo('db');
    const running = eventsOf(db);
    const unhealthy = running[2];
    const oom = handWritten(unhealthy, 'oom', 900);
    const die = handWritten(unhealthy, 'die', 1000, { exitCode: '137' });
    const healthyAfterDie = handWritten(unhealthy, 'health_status: healthy', 2000);
    const destroy = handWritten(unhealthy, 'destroy', 3000);
    const healthyAfterDestroy = handWritten(unhealthy, 'health_status: healthy', 4000);
    const exited = replay(db, [...running, die, healthyAfterDie]);

    expect(exited.spans.at(-1)).toEqual(span('exited', die, undefined, 137));
    expect(exited.markers.at(-1)).toEqual(healthyAfterDie);
    expect(replay(db, [...running, oom, die, healthyAfterDie]).spans.at(-1)).toEqual(
      span('oom-killed', die, undefined, 137),
    );
    expect(replay(db, [...running, die, destroy, healthyAfterDestroy]).spans.slice(-2)).toEqual([
      span('exited', die, destroy, 137),
      span('removed', destroy),
    ]);
  });

  it("[FR-T2] when a container's earlier events are lost (A4), its first event opens its phase", () => {
    const [, , healthy] = eventsOf(demo('docs'));
    const [lastStart, lastDie] = eventsOf(demo('worker')).slice(-2);

    expect(replay(demo('docs'), [healthy]).spans).toEqual([span('healthy', healthy)]);
    expect(replay(demo('worker'), [lastStart, lastDie]).spans).toEqual([
      span('running', lastStart, lastDie),
      span('exited', lastDie, undefined, 1),
    ]);
  });

  it('[FR-T9] restarts count starts after the first one (worker in the fixtures has the expected number)', () => {
    const worker = demo('worker');
    const timeline = replay(worker, eventsOf(worker));
    const restartsByService = Object.fromEntries(
      DEMO_SERVICES.map((service) => [service, replay(demo(service), eventsOf(demo(service))).restarts]),
    );

    // 6 starts (spec §13 A8): 5 restarts, the count Docker keeps in RestartCount.
    expect(eventsOf(worker).filter(({ kind }) => kind === 'start')).toHaveLength(6);
    expect(timeline.restarts).toBe(5);
    expect(worker.restartCount).toBe(5);
    expect(timeline.spans.map(({ phase, exitCode }) => [phase, exitCode])).toEqual([
      ['created', undefined],
      ...Array.from({ length: 6 }, () => [
        ['running', undefined],
        ['exited', 1],
      ]).flat(),
    ]);
    expect(restartsByService).toEqual({
      admin: 0,
      api: 0,
      cache: 0,
      db: 0,
      docs: 0,
      hog: 0,
      oneshot: 0,
      web: 0,
      worker: 5,
    });
  });

  it('[FR-T9] a restart event adds no restart: the start that comes with it does', () => {
    // `docker restart` sends a restart event as well as die and start; automatic restarts send none (A8).
    const cache = demo('cache');
    const events = eventsOf(cache);
    const healthy = events[2];
    const manualRestart = [
      handWritten(healthy, 'die', 1000, { exitCode: '0' }),
      handWritten(healthy, 'start', 1100),
      handWritten(healthy, 'restart', 1200),
    ];

    expect(replay(cache, [...events, manualRestart[2]]).restarts).toBe(0);
    expect(replay(cache, [...events, ...manualRestart]).restarts).toBe(1);
  });

  it('[FR-T3] every event is kept as a marker in time order', () => {
    for (const service of DEMO_SERVICES) {
      const events = eventsOf(demo(service));
      const times = events.map(({ timeMs }) => timeMs);

      expect(times, `${service}: the capture is in time order`).toEqual([...times].sort((a, b) => a - b));
      expect(replay(demo(service), events).markers, service).toEqual(events);
    }
  });

  it('[FR-T3] events with the same time keep the order they were applied in', () => {
    const oneshot = demo('oneshot');
    const [create, start, die] = eventsOf(oneshot);
    const kill = handWritten(die, 'kill', 0, { signal: '9' });

    expect(kill.timeMs).toBe(die.timeMs);
    expect(replay(oneshot, [create, start, kill, die]).markers).toEqual([create, start, kill, die]);
    expect(replay(oneshot, [create, start, die, kill]).markers).toEqual([create, start, die, kill]);
  });

  it('[FR-T7] firstStartMs and firstHealthyMs are set (docs becomes healthy ~40 s after start)', () => {
    const docs = demo('docs');
    const [, start, healthy] = eventsOf(docs);
    const timeline = replay(docs, eventsOf(docs));
    const healthyAfterMs = (timeline.firstHealthyMs ?? Number.NaN) - (timeline.firstStartMs ?? Number.NaN);

    expect(timeline).toMatchObject({ firstStartMs: start.timeMs, firstHealthyMs: healthy.timeMs });
    expect(healthyAfterMs).toBeGreaterThanOrEqual(40_000);
    expect(healthyAfterMs).toBeLessThan(41_000);
    expect(formatDuration(healthyAfterMs)).toBe('40 s');
  });

  it('[FR-T7] firstStartMs is the first start and firstHealthyMs the first healthy, each unset until there is one', () => {
    const firsts = ({ firstStartMs, firstHealthyMs }: ContainerTimeline) => ({ firstStartMs, firstHealthyMs });
    const worker = demo('worker');
    const db = demo('db');
    const [, dbStart, unhealthy] = eventsOf(db);
    const healthy = handWritten(unhealthy, 'health_status: healthy', 1000);
    const unhealthyAgain = handWritten(unhealthy, 'health_status: unhealthy', 2000);
    const healthyAgain = handWritten(unhealthy, 'health_status: healthy', 3000);

    expect(firsts(replay(worker, eventsOf(worker)))).toEqual({
      firstStartMs: eventsOf(worker)[1].timeMs,
      firstHealthyMs: undefined,
    });
    expect(firsts(replay(db, eventsOf(db)))).toEqual({ firstStartMs: dbStart.timeMs, firstHealthyMs: undefined });
    expect(firsts(replay(db, [...eventsOf(db), healthy, unhealthyAgain, healthyAgain]))).toEqual({
      firstStartMs: dbStart.timeMs,
      firstHealthyMs: healthy.timeMs,
    });
    expect(firsts(replay(demo('api'), eventsOf(demo('api'))))).toEqual({
      firstStartMs: undefined,
      firstHealthyMs: undefined,
    });
  });

  it('[FR-T6] applying the same event twice changes nothing (idempotent)', () => {
    for (const service of DEMO_SERVICES) {
      const container = demo(service);
      const events = eventsOf(container);
      const once = replay(container, events);
      // Every event again after the last one, as after a reconnect; and each event twice in a row.
      const again = events.reduce((timeline, event) => applyEvent(timeline, copyOf(event), container), once);
      const twice = replay(container, events.flatMap((event) => [event, copyOf(event)]));

      expect(again, service).toEqual(once);
      expect(twice, service).toEqual(once);
    }
  });

  it('[FR-T6] an out-of-order event is placed by time, and spans are rebuilt correctly', () => {
    const hog = demo('hog');
    const [create, start, oom, die] = eventsOf(hog);
    const cache = demo('cache');
    const [cacheCreate, cacheStart, cacheHealthy] = eventsOf(cache);
    const late = replay(hog, [create, start, die, oom]);

    // The oom arrives after the die it explains: hog is still oom-killed.
    expect(late.spans.at(-1)).toEqual(span('oom-killed', die, undefined, 137));
    expect(late).toEqual(replay(hog, [create, start, oom, die]));
    // The create arrives last: the spans still begin with created.
    expect(replay(cache, [cacheStart, cacheHealthy, cacheCreate]).spans).toEqual([
      span('created', cacheCreate, cacheStart),
      span('starting', cacheStart, cacheHealthy),
      span('healthy', cacheHealthy),
    ]);
    // Every container's events in reverse give the same timeline as in order.
    for (const service of DEMO_SERVICES) {
      const events = eventsOf(demo(service));

      expect(replay(demo(service), [...events].reverse()), service).toEqual(replay(demo(service), events));
    }
  });

  it('[FR-T1] an event of another container changes nothing', () => {
    const oneshot = demo('oneshot');
    const timeline = replay(oneshot, eventsOf(oneshot).slice(0, 2));
    const [, dbStart] = eventsOf(demo('db'));
    // The one-off container runs oneshot too: same project and service, another container.
    const [, , oneOffDie] = eventsOf(containerNamed('wwis-oneoff'));

    expect(oneOffDie).toMatchObject({ kind: 'die', project: 'wwis-demo', service: 'oneshot' });
    expect(applyEvent(timeline, dbStart, oneshot)).toEqual(timeline);
    expect(applyEvent(timeline, oneOffDie, oneshot)).toEqual(timeline);
  });

  it('[FR-T6] applyEvent returns a new timeline and leaves the one it was given unchanged', () => {
    // The store hands timelines out in snapshots (spec §6): a snapshot changed in place would hide live updates.
    const worker = deepFreeze(structuredClone(demo('worker')));
    const [create, start, die] = eventsOf(worker).map((event) => deepFreeze(copyOf(event)));
    const before = deepFreeze(replay(worker, [create, start]));
    const unchanged = structuredClone(before);

    const after = applyEvent(before, die, worker);

    expect(before).toEqual(unchanged);
    expect(after).not.toBe(before);
    expect(after.spans).toEqual([
      span('created', create, start),
      span('running', start, die),
      span('exited', die, undefined, 1),
    ]);
  });
});

describe('buildTimelines', () => {
  it('[FR-T1] gives one timeline per container, in the order given, with its service and number', () => {
    const containers = demoContainers();
    const timelines = buildTimelines(fixtureEvents, containers);

    expect(containers.map(({ service }) => service)).toEqual(DEMO_SERVICES);
    expect(timelines.map(({ containerId, service, number }) => ({ containerId, service, number }))).toEqual(
      containers.map(({ id, service, number }) => ({ containerId: id, service, number })),
    );
    expect(timelines).toEqual(containers.map((container) => replay(container, eventsOf(container))));
    expect(buildTimelines(fixtureEvents, [...containers].reverse())).toEqual([...timelines].reverse());
  });

  it('[FR-T1] a container without events gets a timeline with no spans and no markers', () => {
    // A second worker container (`--scale worker=2`) with no events yet.
    const second: ContainerInfo = { ...demo('worker'), id: 'worker-2', name: 'wwis-demo-worker-2', number: 2 };
    const containers = [...demoContainers(), second];
    const empty = ({ id, service, number }: ContainerInfo): ContainerTimeline => ({
      containerId: id,
      service,
      number,
      spans: [],
      markers: [],
      restarts: 0,
    });

    expect(buildTimelines([], containers)).toEqual(containers.map(empty));
    // worker's events belong to worker #1 only.
    expect(buildTimelines(fixtureEvents, [second])).toEqual([empty(second)]);
    expect(buildTimelines(fixtureEvents, [])).toEqual([]);
  });

  it("[FR-P2] drops the events of containers it isn't given, such as the one-off container's", () => {
    const containers = demoContainers();
    const ids = new Set(containers.map(({ id }) => id));
    const kept = buildTimelines(fixtureEvents, containers).flatMap(({ markers }) => markers);

    // `docker compose run` gives the one-off container the labels of oneshot. (The parser already drops the
    // plain container's events: it has no Compose labels.)
    expect(eventsOf(containerNamed('wwis-oneoff')).map(({ kind, service }) => [kind, service])).toEqual([
      ['create', 'oneshot'],
      ['start', 'oneshot'],
      ['die', 'oneshot'],
    ]);
    expect(kept).toHaveLength(fixtureEvents.filter(({ containerId }) => ids.has(containerId)).length);
    expect(kept.filter(({ containerId }) => !ids.has(containerId))).toEqual([]);
  });
});

describe('formatDuration', () => {
  it('[FR-T7] formatDuration gives "3 s", "40 s", "2 min", "1 h 5 min"', () => {
    const durations = [3_000, 40_000, 2 * MINUTE, HOUR + 5 * MINUTE];

    expect(durations.map((ms) => formatDuration(ms))).toEqual(['3 s', '40 s', '2 min', '1 h 5 min']);
  });

  it('[FR-T7] rounds each unit down: seconds under a minute, minutes under an hour, then hours and minutes', () => {
    const cases: [ms: number, text: string][] = [
      [0, '0 s'],
      [999, '0 s'],
      [40_393, '40 s'], // docs: healthy 40.393 s after its start
      [40_400.5, '40 s'],
      [MINUTE - 1, '59 s'],
      [MINUTE, '1 min'],
      [3 * MINUTE - 1, '2 min'],
      [HOUR - 1, '59 min'],
      [HOUR, '1 h'],
      [HOUR + MINUTE - 1, '1 h'],
      [HOUR + MINUTE, '1 h 1 min'],
      [26 * HOUR + 5 * MINUTE, '26 h 5 min'],
    ];

    for (const [ms, text] of cases) expect(formatDuration(ms), `${ms} ms`).toBe(text);
  });

  it("[NFR-7] gives \"0 s\" for a negative duration or one that isn't a finite number, without throwing", () => {
    const odd = [-1, -MINUTE, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];

    expect(odd.map((ms) => formatDuration(ms))).toEqual(odd.map(() => '0 s'));
  });
});
