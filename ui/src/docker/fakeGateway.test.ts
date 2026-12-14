import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventsRaw from '../test/fixtures/wwis-demo/events.jsonl?raw';
import idsRaw from '../test/fixtures/wwis-demo/ids.txt?raw';
import inspectRaw from '../test/fixtures/wwis-demo/inspect.json?raw';
import workerLogsRaw from '../test/fixtures/wwis-demo/logs/worker-1.txt?raw';
import oneoffLogsRaw from '../test/fixtures/wwis-demo/logs/wwis-oneoff.txt?raw';
import metaRaw from '../test/fixtures/wwis-demo/meta.json?raw';
import statsRaw from '../test/fixtures/wwis-demo/stats.jsonl?raw';
import { inspectCommand, liveEventsCommand, logsCommand, pastEventsCommand, statsCommand } from './commands';
import { FakeDockerGateway, loadFixtureSet, type FixtureSet } from './fakeGateway';
import { DockerCommandError, type DockerGateway, type LiveEventsHandlers } from './gateway';

const PROJECT = 'wwis-demo';
const PROJECT_LABEL = 'com.docker.compose.project';
const DB = 'wwis-demo-db-1';
const CACHE = 'wwis-demo-cache-1';
const WORKER = 'wwis-demo-worker-1';

// The capture window (meta.json): every event of the set is in it.
const { sinceSec: SINCE_SEC, untilSec: UNTIL_SEC } = JSON.parse(metaRaw) as { sinceSec: number; untilSec: number };
const CAPTURE_MS = (UNTIL_SEC - SINCE_SEC) * 1000;

const nonBlank = (raw: string): string[] => raw.split('\n').filter((line) => line !== '');

/** One line of `docker events --format {{json .}}` (spec §13 A9): the fields these tests read. */
interface EventJson {
  Action: string;
  Actor: { ID: string; Attributes: Record<string, string> };
  time: number;
  timeNano: number;
}

const eventJson = (line: string): EventJson => JSON.parse(line) as EventJson;
/** When Docker sent the event, in nanoseconds: a JavaScript number, which keeps millisecond precision (§13 A9). */
const nanosOf = (line: string): number => eventJson(line).timeNano;
/** When Docker sent the event, in whole milliseconds, as the domain reads it. */
const msOf = (line: string): number => Math.floor(nanosOf(line) / 1e6);

/** Every line of the capture, in the order Docker sent them, which is the order of their times. */
const eventLines = nonBlank(eventsRaw);
/** The lines of the demo project: all of them but wwis-plain's, which have no Compose label. */
const demoLines = eventLines.filter((line) => eventJson(line).Actor.Attributes[PROJECT_LABEL] === PROJECT);

/** The line of this action of this container (by name). */
function lineOf(action: string, container: string): string {
  const line = eventLines.find((candidate) => {
    const json = eventJson(candidate);
    return json.Action === action && json.Actor.Attributes.name === container;
  });
  if (line === undefined) throw new Error(`the capture has no ${action} event of ${container}`);
  return line;
}

/** A hand-written line, for what the capture doesn't have: a copy of `line`, `ms` later, with another action. */
function laterLine(line: string, action: string, ms: number): string {
  const json = eventJson(line);
  json.Action = action;
  json.timeNano += ms * 1e6;
  json.time = Math.floor(json.timeNano / 1e9);
  return JSON.stringify(json);
}

/** One item of `docker inspect`: the fields these tests read. */
interface InspectJson {
  Id: string;
  Name: string;
}

const fixtureIds = nonBlank(idsRaw);
const inspectItems = JSON.parse(inspectRaw) as InspectJson[];

/** The inspect item of the container with this name. */
function itemOf(name: string): InspectJson {
  const item = inspectItems.find((candidate) => candidate.Name === `/${name}`);
  if (item === undefined) throw new Error(`the capture has no container named ${name}`);
  return item;
}

const idOf = (name: string): string => itemOf(name).Id;

/** The line of stats.jsonl of the container with this name. */
function statsLineOf(name: string): string {
  const line = nonBlank(statsRaw).find((candidate) => (JSON.parse(candidate) as { Container: string }).Container === idOf(name));
  if (line === undefined) throw new Error(`the capture has no stats of ${name}`);
  return line;
}

/** What a live stream received: its lines and its ends, through the handlers given to liveEvents. */
interface Received {
  lines: string[];
  ends: [reason: 'closed' | 'error', detail?: string][];
  handlers: LiveEventsHandlers;
}

function receiver(): Received {
  const lines: string[] = [];
  const ends: Received['ends'] = [];
  return {
    lines,
    ends,
    handlers: {
      onLine: (line) => {
        lines.push(line);
      },
      onEnd: (reason, detail) => {
        ends.push([reason, detail]);
      },
    },
  };
}

/**
 * A fake gateway on the wwis-demo set (or on `fixtures`), with a clock that reads `startMs` now, the start of the
 * capture unless given, and moves with Vitest's fake timers. Date.now reads another time, so the fake must replay on
 * the clock it is given.
 */
async function demoGateway({ startMs = SINCE_SEC * 1000, fixtures }: { startMs?: number; fixtures?: FixtureSet } = {}) {
  const set = fixtures ?? (await loadFixtureSet('wwis-demo'));
  const startedAt = Date.now();
  const now = (): number => startMs + (Date.now() - startedAt);
  return { gateway: new FakeDockerGateway(set, { now }), now };
}

/** The message of the error the command builder throws for these values. */
function builderError(build: () => unknown): string {
  try {
    build();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the builder accepted the values');
}

/** One call of each command, with values the fixtures have. */
const CALLS: [command: string, call: (gateway: DockerGateway) => Promise<unknown>][] = [
  ['ps', (gateway) => gateway.listContainerIds()],
  ['inspect', (gateway) => gateway.inspect([idOf(DB)])],
  ['events', (gateway) => gateway.pastEvents(PROJECT, SINCE_SEC, UNTIL_SEC)],
  ['stats', (gateway) => gateway.stats([idOf(DB)])],
  ['logs', (gateway) => gateway.logs(idOf(WORKER), 50)],
];

describe('FakeDockerGateway', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('[§8] listContainerIds and inspect return the fixture data', async () => {
    const { gateway } = await demoGateway();

    // ids.txt in its order, without wwis-plain, which `ps --filter label=com.docker.compose.project` leaves out.
    const ids = await gateway.listContainerIds();
    expect(ids).toEqual(fixtureIds.filter((id) => id !== idOf('wwis-plain')));
    expect(ids).toHaveLength(10); // the 9 services and the one-off container

    // inspect.json has the containers in the order of ids.txt.
    expect(await gateway.inspect(ids)).toEqual(inspectItems.filter((item) => item.Name !== '/wwis-plain'));
    // Items come in the order asked, and the plain container is there for whoever asks for it.
    expect(await gateway.inspect([idOf('wwis-plain'), idOf(DB)])).toEqual([itemOf('wwis-plain'), itemOf(DB)]);

    const empty = new FakeDockerGateway(await loadFixtureSet('empty'), { now: () => Date.now() });
    expect(await empty.listContainerIds()).toEqual([]);
  });

  it('[§8] inspect and stats of no containers give [] without running a command', async () => {
    const { gateway } = await demoGateway();
    gateway.failNext('inspect', 'inspect ran');
    gateway.failNext('stats', 'stats ran');

    expect(await gateway.inspect([])).toEqual([]);
    expect(await gateway.stats([])).toEqual([]);

    // No command ran, so the failures are still waiting for the next ones.
    await expect(gateway.inspect([idOf(DB)])).rejects.toMatchObject({ command: 'inspect', stderr: 'inspect ran' });
    await expect(gateway.stats([idOf(DB)])).rejects.toMatchObject({ command: 'stats', stderr: 'stats ran' });
  });

  it('[§8] refuses the values the command builders refuse', async () => {
    const { gateway } = await demoGateway();
    const worker = idOf(WORKER);

    await expect(gateway.inspect(['--all'])).rejects.toThrow(builderError(() => inspectCommand(['--all'])));
    await expect(gateway.pastEvents('wwis demo', SINCE_SEC, UNTIL_SEC)).rejects.toThrow(
      builderError(() => pastEventsCommand('wwis demo', SINCE_SEC, UNTIL_SEC)),
    );
    await expect(gateway.pastEvents(PROJECT, Number.NaN, UNTIL_SEC)).rejects.toThrow(
      builderError(() => pastEventsCommand(PROJECT, Number.NaN, UNTIL_SEC)),
    );
    await expect(gateway.stats([`${worker};rm`])).rejects.toThrow(builderError(() => statsCommand([`${worker};rm`])));
    await expect(gateway.logs(worker, 1.5)).rejects.toThrow(builderError(() => logsCommand(worker, 1.5)));
    expect(() => gateway.liveEvents({ project: '-p', sinceSec: SINCE_SEC }, receiver().handlers)).toThrow(
      builderError(() => liveEventsCommand('-p', SINCE_SEC)),
    );
  });

  it('[§8] pastEvents returns the fixture events between since and until', async () => {
    const { gateway } = await demoGateway();

    // The whole capture: every line of the project, in the order Docker sent them. The healthchecks' exec_* lines and
    // the one-off container's lines are in, as Docker sends them; wwis-plain's are out (no Compose label).
    expect(await gateway.pastEvents(PROJECT, SINCE_SEC, UNTIL_SEC)).toEqual(demoLines);

    // From 2 s to 6 s into the capture, asked with fractions: Docker gets whole seconds, rounded down (§8), and keeps
    // the events from the first nanosecond of `since` to the first nanosecond of `until`, both included.
    const since = SINCE_SEC + 2;
    const until = SINCE_SEC + 6;
    const window = demoLines.filter((line) => since * 1e9 <= nanosOf(line) && nanosOf(line) <= until * 1e9);
    expect(await gateway.pastEvents(PROJECT, since + 0.9, until + 0.9)).toEqual(window);
    // The window has events of the second `since`, and the capture has events before it and later in the second
    // `until`, which are left out.
    expect(window.some((line) => eventJson(line).time === since)).toBe(true);
    expect(demoLines.some((line) => eventJson(line).time === since - 1)).toBe(true);
    expect(demoLines.some((line) => eventJson(line).time === until)).toBe(true);

    expect(await gateway.pastEvents('another-project', SINCE_SEC, UNTIL_SEC)).toEqual([]);
  });

  it('[§8] liveEvents replays fixture events in order as the fake clock advances, and stops after close()', async () => {
    const { gateway, now } = await demoGateway(); // the start of the capture
    const received = receiver();
    const stream = gateway.liveEvents({ project: PROJECT, sinceSec: SINCE_SEC }, received.handlers);
    const dueBy = (ms: number): string[] => demoLines.filter((line) => msOf(line) <= ms);

    // docs becomes healthy 44 s into the capture (§10 S2). Each line comes when the clock reaches its time, in order.
    const docsHealthy = lineOf('health_status: healthy', 'wwis-demo-docs-1');
    await vi.advanceTimersByTimeAsync(msOf(docsHealthy) - 1 - now());
    expect(received.lines).toEqual(dueBy(now()));
    expect(received.lines).not.toContain(docsHealthy);

    await vi.advanceTimersByTimeAsync(1);
    expect(received.lines).toEqual(dueBy(now()));
    expect(received.lines.at(-1)).toBe(docsHealthy);

    // After close(), nothing more: no line, and no end, since the caller ended the stream itself.
    stream.close();
    await vi.advanceTimersByTimeAsync(CAPTURE_MS);
    expect(received.lines).toEqual(dueBy(msOf(docsHealthy)));
    expect(received.ends).toEqual([]);
  });

  it('[§8] liveEvents first sends the events since sinceSec that have already happened', async () => {
    // At the end of the capture, resuming from 6 s into it, as after a reconnect (FR-C1).
    const { gateway } = await demoGateway({ startMs: UNTIL_SEC * 1000 });
    const received = receiver();
    const since = SINCE_SEC + 6;
    const sinceThen = demoLines.filter((line) => nanosOf(line) >= since * 1e9);

    gateway.liveEvents({ project: PROJECT, sinceSec: since + 0.5 }, received.handlers);
    expect(received.lines).toEqual([]); // nothing before liveEvents has returned

    await vi.advanceTimersByTimeAsync(0);
    expect(received.lines).toEqual(sinceThen);

    // Each line comes once.
    await vi.advanceTimersByTimeAsync(CAPTURE_MS);
    expect(received.lines).toEqual(sinceThen);
    expect(received.ends).toEqual([]);
  });

  it('[§8] liveEvents with projectListOnly sends the create and destroy events of Compose containers from the time it opens', async () => {
    // The capture has no destroy event: the one-off container is removed by hand, 100 ms after the capture's last event.
    const oneoffDie = lineOf('die', 'wwis-oneoff');
    const oneoffDestroy = laterLine(oneoffDie, 'destroy', msOf(eventLines[eventLines.length - 1]) + 100 - msOf(oneoffDie));
    const set = await loadFixtureSet('wwis-demo');
    const { gateway } = await demoGateway({ fixtures: { ...set, events: `${set.events.trimEnd()}\n${oneoffDestroy}\n` } });

    const fromStart = receiver();
    gateway.liveEvents({ projectListOnly: true }, fromStart.handlers);
    // 3 s into the capture, every Compose container exists but the one-off one, created at 5.6 s.
    await vi.advanceTimersByTimeAsync(3000);
    const later = receiver();
    gateway.liveEvents({ projectListOnly: true }, later.handlers);
    await vi.advanceTimersByTimeAsync(CAPTURE_MS);

    const composeCreates = demoLines.filter((line) => eventJson(line).Action === 'create');
    expect(composeCreates).toHaveLength(10);
    // Not wwis-plain's create (no Compose label), nor any other action.
    expect(fromStart.lines).toEqual([...composeCreates, oneoffDestroy]);
    expect(later.lines).toEqual([lineOf('create', 'wwis-oneoff'), oneoffDestroy]);
  });

  it('[§8] stats and logs return the fixture data for a container id', async () => {
    const { gateway } = await demoGateway();

    // One line per container asked, in the order asked.
    expect(await gateway.stats([idOf(DB), idOf(CACHE)])).toEqual([statsLineOf(DB), statsLineOf(CACHE)]);

    // The last `tail` lines of the container's log, as `docker logs --tail` gives them.
    const worker = idOf(WORKER);
    expect(workerLogsRaw).toContain('worker: REDIS_URL is not set');
    expect(await gateway.logs(worker, 50)).toBe(workerLogsRaw);
    expect(await gateway.logs(worker, 2)).toBe(`${nonBlank(workerLogsRaw).slice(-2).join('\n')}\n`);
    // A container without a number has its log under its name.
    expect(await gateway.logs(idOf('wwis-oneoff'), 50)).toBe(oneoffLogsRaw);
  });

  it.each(CALLS)('[§8] failNext("%s", stderr) makes the next call of that command reject', async (command, call) => {
    const { gateway } = await demoGateway();
    const answer = await call(gateway);
    const stderr = `Error response from daemon: ${command} failed on purpose`;
    gateway.failNext(command, stderr);

    // The other commands still work…
    for (const [other, otherCall] of CALLS) {
      if (other !== command) await expect(otherCall(gateway)).resolves.toBeDefined();
    }
    // …and the next call of this one rejects with the command and its stderr (FR-C3).
    const error = await call(gateway).then(
      () => undefined,
      (rejection: unknown) => rejection,
    );
    expect(error).toBeInstanceOf(DockerCommandError);
    expect(error).toMatchObject({ command, stderr });

    // Only that call.
    expect(await call(gateway)).toEqual(answer);
  });

  it('[§8] failNext("events", stderr) ends the next live stream with that error', async () => {
    const { gateway } = await demoGateway();
    const stderr = 'Cannot connect to the Docker daemon. Is the docker daemon running?';
    gateway.failNext('events', stderr);

    const failed = receiver();
    gateway.liveEvents({ project: PROJECT, sinceSec: SINCE_SEC }, failed.handlers);
    expect(failed.ends).toEqual([]); // nothing before liveEvents has returned
    await vi.advanceTimersByTimeAsync(0);
    expect(failed.ends).toEqual([['error', stderr]]);
    await vi.advanceTimersByTimeAsync(CAPTURE_MS);
    expect(failed.lines).toEqual([]);
    expect(failed.ends).toHaveLength(1);

    // Only that stream: the next one works. The clock is at the end of the capture now.
    const next = receiver();
    gateway.liveEvents({ project: PROJECT, sinceSec: SINCE_SEC }, next.handlers);
    await vi.advanceTimersByTimeAsync(0);
    expect(next.lines).toEqual(demoLines);
    expect(next.ends).toEqual([]);
  });

  it('[§8] endStream() ends the live stream as if Docker had stopped', async () => {
    const { gateway } = await demoGateway();
    const project = receiver();
    const projectList = receiver();
    gateway.liveEvents({ project: PROJECT, sinceSec: SINCE_SEC }, project.handlers);
    gateway.liveEvents({ projectListOnly: true }, projectList.handlers);
    await vi.advanceTimersByTimeAsync(3000);
    const linesBefore = project.lines.length;
    const listLinesBefore = projectList.lines.length;
    expect(linesBefore).toBeGreaterThan(0);

    // Every open stream ends once, with an error, and gets nothing more: not even the one-off's create at 5.6 s.
    gateway.endStream();
    await vi.advanceTimersByTimeAsync(CAPTURE_MS);
    expect(project.ends.map(([reason]) => reason)).toEqual(['error']);
    expect(projectList.ends.map(([reason]) => reason)).toEqual(['error']);
    expect(project.lines).toHaveLength(linesBefore);
    expect(projectList.lines).toHaveLength(listLinesBefore);

    // Docker is back: a stream opened now resumes from the second of the last line received (FR-C1). Every event of
    // the capture has happened by now.
    const lastSec = Math.floor(nanosOf(project.lines[linesBefore - 1]) / 1e9);
    const resumed = receiver();
    gateway.liveEvents({ project: PROJECT, sinceSec: lastSec }, resumed.handlers);
    await vi.advanceTimersByTimeAsync(0);
    expect(resumed.lines).toEqual(demoLines.filter((line) => nanosOf(line) >= lastSec * 1e9));
    expect(resumed.ends).toEqual([]);
  });
});
