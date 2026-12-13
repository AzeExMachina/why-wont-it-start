import { describe, expect, it } from 'vitest';
import emptyEventsRaw from '../test/fixtures/empty/events.jsonl?raw';
import eventsRaw from '../test/fixtures/wwis-demo/events.jsonl?raw';
import { parseEventLine, parseEventLines } from './events';
import type { DockerEvent } from './types';

const PROJECT = 'com.docker.compose.project';
const SERVICE = 'com.docker.compose.service';

// Spec §10: the services of demo/compose.yaml, in alphabetical order.
const DEMO_SERVICES = ['admin', 'api', 'cache', 'db', 'docs', 'hog', 'oneshot', 'web', 'worker'];

// The actions in the capture that become an EventKind (spec §7, "Event lines").
const PARSED_ACTIONS = ['create', 'start', 'die', 'oom', 'health_status: healthy', 'health_status: unhealthy'];

/** One line of `docker events --format {{json .}}` (spec §13 A9): the fields these tests read. */
interface EventJson {
  Type: string;
  Action: string;
  Actor: { ID: string; Attributes: Record<string, string> };
  time: number;
  timeNano: number;
}

interface FixtureLine {
  line: string;
  json: EventJson;
}

const fixtureLines: FixtureLine[] = eventsRaw
  .split('\n')
  .filter((line) => line.trim() !== '')
  .map((line) => ({ line, json: JSON.parse(line) as EventJson }));

/** Lines of the demo's containers, the one-off included. The plain container has no Compose labels. */
const composeLines = fixtureLines.filter(({ json }) => json.Actor.Attributes[PROJECT] !== undefined);

function linesWithAction(...actions: string[]): FixtureLine[] {
  return composeLines.filter(({ json }) => actions.includes(json.Action));
}

function serviceOf({ json }: FixtureLine): string {
  return json.Actor.Attributes[SERVICE];
}

/** The service's first fixture line with this action. */
function fixtureLine(service: string, action: string): FixtureLine {
  const found = linesWithAction(action).find((fixture) => serviceOf(fixture) === service);
  if (found === undefined) throw new Error(`the fixtures have no ${action} event for ${service}`);
  return found;
}

/** A hand-written line: a copy of a real fixture line, changed by `edit`. */
function editedLine(base: FixtureLine, edit: (json: EventJson) => void): string {
  const json = JSON.parse(base.line) as EventJson;
  edit(json);
  return JSON.stringify(json);
}

function parseAll(lines: FixtureLine[]): (DockerEvent | null)[] {
  return lines.map(({ line }) => parseEventLine(line));
}

/** A value of each line's event, grouped by the service in the line's labels; null where the line gives no event. */
function byService<T>(lines: FixtureLine[], value: (event: DockerEvent) => T): Record<string, (T | null)[]> {
  const grouped: Record<string, (T | null)[]> = {};
  for (const fixture of lines) {
    const event = parseEventLine(fixture.line);
    (grouped[serviceOf(fixture)] ??= []).push(event === null ? null : value(event));
  }
  return grouped;
}

describe('parseEventLine', () => {
  it('[FR-T3] parses create, start, die and oom lines from the fixtures', () => {
    const lines = linesWithAction('create', 'start', 'die', 'oom');

    expect(new Set(lines.map(({ json }) => json.Action))).toEqual(new Set(['create', 'start', 'die', 'oom']));
    expect(parseAll(lines)).toEqual(
      lines.map(({ line, json }) =>
        expect.objectContaining({ kind: json.Action, containerId: json.Actor.ID, raw: line }),
      ),
    );
  });

  it('[FR-T3] parses kill, stop, destroy and restart lines, which the capture has none of', () => {
    // Hand-written from worker's create line: the capture stops nothing, and automatic restarts
    // send die and start, not restart (spec §13 A8).
    const create = fixtureLine('worker', 'create');
    const kinds = ['kill', 'stop', 'destroy', 'restart'];
    const lines = kinds.map((kind) =>
      editedLine(create, (json) => {
        json.Action = kind;
        if (kind === 'kill') json.Actor.Attributes.signal = '15';
      }),
    );

    expect(lines.map((line) => parseEventLine(line))).toEqual(
      kinds.map((kind, i) => ({
        kind,
        containerId: create.json.Actor.ID,
        project: 'wwis-demo',
        service: 'worker',
        timeMs: Math.floor(create.json.timeNano / 1e6),
        raw: lines[i],
      })),
    );
  });

  it('[FR-T3] reads the exit code of die events as a number', () => {
    const others = linesWithAction(...PARSED_ACTIONS.filter((action) => action !== 'die'));

    // worker exits 6 times (spec §13 A8), oneshot once as a service and once as the one-off container.
    expect(byService(linesWithAction('die'), (event) => event.exitCode)).toEqual({
      worker: [1, 1, 1, 1, 1, 1],
      hog: [137],
      oneshot: [2, 2],
    });
    expect(parseAll(others).filter((event) => event?.exitCode !== undefined)).toEqual([]);
  });

  it('[FR-T3] parses health_status lines into health = starting | healthy | unhealthy', () => {
    const lines = linesWithAction('health_status: healthy', 'health_status: unhealthy');
    // Docker sends no health_status: starting event (spec §13 A1), so that one is hand-written.
    const starting = editedLine(fixtureLine('db', 'health_status: unhealthy'), (json) => {
      json.Action = 'health_status: starting';
    });

    expect(byService(lines, ({ kind, health }) => ({ kind, health }))).toEqual({
      admin: [{ kind: 'health', health: 'healthy' }],
      cache: [{ kind: 'health', health: 'healthy' }],
      db: [{ kind: 'health', health: 'unhealthy' }],
      docs: [{ kind: 'health', health: 'healthy' }],
    });
    expect(parseEventLine(starting)).toMatchObject({ kind: 'health', health: 'starting', service: 'db' });
  });

  it('[FR-T6] uses timeNano for time, so events in the same second keep their order', () => {
    // The capture's first second: the 9 creates, then worker's first start and die, then admin's start.
    const firstSecond = composeLines[0].json.time;
    const lines = linesWithAction(...PARSED_ACTIONS).filter(({ json }) => json.time === firstSecond);
    const times = parseAll(lines).map((event) => event?.timeMs ?? Number.NaN);
    const increasing = times.every((time, i) => i === 0 || time > times[i - 1]);

    expect(lines.length).toBeGreaterThan(1);
    expect(times).toEqual(lines.map(({ json }) => Math.floor(json.timeNano / 1e6)));
    expect(increasing, 'times increase in the order Docker sent the events').toBe(true);
    // worker's first die has timeNano 1797119967829695200: rounded down, not to the nearest millisecond.
    expect(parseEventLine(fixtureLine('worker', 'die').line)?.timeMs).toBe(1797119967829);
  });

  it("[FR-T3] reads project and service from the event's labels", () => {
    const created = parseAll(linesWithAction('create'));
    const relabelled = editedLine(fixtureLine('db', 'start'), (json) => {
      json.Actor.Attributes[PROJECT] = 'shop';
      json.Actor.Attributes[SERVICE] = 'orders';
    });

    expect(created.map((event) => event?.project)).toEqual(created.map(() => 'wwis-demo'));
    // The 9 services of spec §10, and oneshot again for the one-off container.
    expect(created.map((event) => event?.service).sort()).toEqual([...DEMO_SERVICES, 'oneshot'].sort());
    // Read from the labels, not from the container name, which is still wwis-demo-db-1.
    expect(parseEventLine(relabelled)).toMatchObject({ project: 'shop', service: 'orders' });
  });

  it('[NFR-7] returns null for non-container events, blank lines and malformed JSON, without throwing', () => {
    const lines = [
      '',
      '   ',
      'not json',
      '{"Type":"container","Action":"start",',
      'null',
      '42',
      '"start"',
      '[]',
      '{}',
      '{"Type":"container","Action":"start","timeNano":1}',
      '{"Type":"container","Action":"start","Actor":null,"timeNano":1}',
      '{"Type":"container","Action":"start","Actor":{"Attributes":{}},"timeNano":1}',
      '{"Type":"container","Action":"start","Actor":{"ID":"abc"},"timeNano":1}',
      '{"Type":"container","Action":"start","Actor":{"ID":"abc","Attributes":{}},"timeNano":"1"}',
      '{"Type":"container","Actor":{"ID":"abc","Attributes":{}},"timeNano":1}',
      editedLine(fixtureLine('db', 'start'), (json) => {
        json.Type = 'network';
      }),
    ];

    expect(lines.map((line) => parseEventLine(line))).toEqual(lines.map(() => null));
  });

  it("[NFR-7] returns null for events it doesn't use: healthcheck exec_* events, other actions, containers outside Compose", () => {
    const healthchecks = fixtureLines.filter(({ json }) => json.Action.startsWith('exec_'));
    const plain = fixtureLines.filter(({ json }) => json.Actor.Attributes[PROJECT] === undefined);
    const start = fixtureLine('db', 'start');
    const otherActions = ['pause', 'rename', 'health_status: paused'].map((action) =>
      editedLine(start, (json) => {
        json.Action = action;
      }),
    );
    const lines = [...healthchecks, ...plain].map(({ line }) => line).concat(otherActions);

    expect(healthchecks.length).toBeGreaterThan(0);
    expect(plain.length, 'the plain container has events').toBeGreaterThan(0);
    expect(lines.filter((line) => parseEventLine(line) !== null)).toEqual([]);
  });

  it('[NFR-7] a die line without a whole-number exit code gives a die event without exitCode', () => {
    const die = fixtureLine('worker', 'die');
    const lines = [
      editedLine(die, (json) => {
        delete json.Actor.Attributes.exitCode;
      }),
      ...['', 'abc', '1.5'].map((exitCode) =>
        editedLine(die, (json) => {
          json.Actor.Attributes.exitCode = exitCode;
        }),
      ),
    ];
    const events = lines.map((line) => parseEventLine(line));

    expect(events).toEqual(lines.map(() => expect.objectContaining({ kind: 'die', service: 'worker' })));
    expect(events.map((event) => event?.exitCode)).toEqual(lines.map(() => undefined));
  });
});

describe('parseEventLines', () => {
  it('[NFR-7] parseEventLines counts skipped lines', () => {
    const start = fixtureLine('db', 'start').line;
    const unhealthy = fixtureLine('db', 'health_status: unhealthy').line;
    const healthcheck = linesWithAction('exec_die')[0].line;
    const text = [start, '', 'not json', healthcheck, '{"Type":"container"}', unhealthy, ''].join('\n');

    expect(parseEventLines(text)).toEqual({
      events: [expect.objectContaining({ raw: start }), expect.objectContaining({ raw: unhealthy })],
      // "not json" and the incomplete event. Blank lines and the healthcheck's exec_die aren't bad lines.
      skipped: 2,
    });
  });

  it('[NFR-7] parseEventLines reads the whole capture in order and skips nothing', () => {
    const { events, skipped } = parseEventLines(eventsRaw);

    // Most lines are healthcheck exec_* events (spec §13 A9): dropped, but they aren't bad lines.
    expect(skipped).toBe(0);
    expect(events.map(({ raw }) => raw)).toEqual(linesWithAction(...PARSED_ACTIONS).map(({ line }) => line));
    expect(parseEventLines(emptyEventsRaw)).toEqual({ events: [], skipped: 0 });
  });
});
