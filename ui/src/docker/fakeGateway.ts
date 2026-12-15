// A gateway that answers from a recorded fixture set as Docker answered at the end of the capture, and replays its
// events on a clock it is given (spec §8, "Fake gateway"; ADR-0005, ADR-0006). Tests use it, and so does fake mode (§6).
import {
  inspectCommand,
  listContainerIdsCommand,
  liveEventsCommand,
  logsCommand,
  pastEventsCommand,
  projectListEventsCommand,
  statsCommand,
  type DockerCommand,
} from './commands';
import {
  DockerCommandError,
  type DockerGateway,
  type LiveEventsFilter,
  type LiveEventsHandlers,
  type LiveEventsStream,
} from './gateway';

const PROJECT_LABEL = 'com.docker.compose.project';
const SERVICE_LABEL = 'com.docker.compose.service';
const NUMBER_LABEL = 'com.docker.compose.container-number';

/** The actions the project-list stream keeps, as its `--filter event=` arguments do (§8). */
const PROJECT_LIST_ACTIONS: ReadonlySet<string> = new Set(['create', 'destroy']);

/** The files of a recorded fixture set, ui/src/test/fixtures/<name>/, as text. */
export interface FixtureSet {
  /** ids.txt */
  ids: string;
  /** inspect.json */
  inspect: string;
  /** events.jsonl */
  events: string;
  /** stats.jsonl */
  stats: string;
  /** logs/*.txt, by file name, such as worker-1.txt */
  logs: Record<string, string>;
  /** meta.json, with the capture window; left out for a set without one (empty). */
  meta?: string;
}

export interface FakeGatewayOptions {
  /** The time in milliseconds, which moves with the timers. */
  now: () => number;
}

// Every fixture file, loaded only when a set is asked for.
const FIXTURE_FILES = import.meta.glob<string>(['../test/fixtures/*/*.{txt,json,jsonl}', '../test/fixtures/*/logs/*.txt'], {
  query: '?raw',
  import: 'default',
});

const FIXTURES_DIR = '../test/fixtures/';

/** The names of the fixture sets, the folders in ui/src/test/fixtures/, by name. */
export function fixtureSetNames(): string[] {
  const names = Object.keys(FIXTURE_FILES).map((path) => path.slice(FIXTURES_DIR.length).split('/')[0]);
  return [...new Set(names)].sort();
}

/** Reads the fixture set in ui/src/test/fixtures/<name>/. */
export async function loadFixtureSet(name: string): Promise<FixtureSet> {
  const dir = `${FIXTURES_DIR}${name}/`;
  const read = (file: string): Promise<string> => {
    const load = FIXTURE_FILES[dir + file];
    if (load === undefined) throw new Error(`the fixture set ${JSON.stringify(name)} has no ${file}`);
    return load();
  };
  const logFiles = Object.keys(FIXTURE_FILES)
    .filter((path) => path.startsWith(`${dir}logs/`))
    .map((path) => path.slice(`${dir}logs/`.length));
  const hasMeta = dir + 'meta.json' in FIXTURE_FILES;
  const [ids, inspect, events, stats, meta, ...logs] = await Promise.all([
    read('ids.txt'),
    read('inspect.json'),
    read('events.jsonl'),
    read('stats.jsonl'),
    hasMeta ? read('meta.json') : undefined,
    ...logFiles.map((file) => read(`logs/${file}`)),
  ]);
  return {
    ids,
    inspect,
    events,
    stats,
    logs: Object.fromEntries(logFiles.map((file, i) => [file, logs[i]])),
    ...(meta === undefined ? {} : { meta }),
  };
}

const nonBlank = (text: string): string[] => text.split('\n').filter((line) => line !== '');

/** One item of `docker inspect`: the fields the fake reads. */
interface InspectItem {
  Id: string;
  Name: string;
  Config?: { Labels?: Record<string, string> | null };
}

const labelsOf = (item: InspectItem): Record<string, string> => item.Config?.Labels ?? {};

/** logs/<service>-<number>.txt, or logs/<name>.txt for a container without a number (plain and one-off ones). */
function logFileOf(item: InspectItem): string {
  const labels = labelsOf(item);
  const service = labels[SERVICE_LABEL];
  const number = labels[NUMBER_LABEL];
  return service !== undefined && number !== undefined ? `${service}-${number}.txt` : `${item.Name.replace(/^\//, '')}.txt`;
}

/** The last `tail` lines of `text`, each with its line break, as `docker logs --tail` gives them. */
function lastLines(text: string, tail: number): string {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  return lines.slice(Math.max(lines.length - tail, 0)).join('');
}

/** One line of events.jsonl, with the fields the command's filters read. */
interface EventLine {
  line: string;
  action: string;
  project?: string;
  /** timeNano */
  nanos: number;
  /** timeNano in whole milliseconds: when the replay sends the line. */
  ms: number;
}

function readEventLine(line: string): EventLine {
  const json = JSON.parse(line) as { Action: string; Actor: { Attributes: Record<string, string> }; timeNano: number };
  return {
    line,
    action: json.Action,
    project: json.Actor.Attributes[PROJECT_LABEL],
    nanos: json.timeNano,
    ms: Math.floor(json.timeNano / 1e6),
  };
}

/** A live stream that sends each of its lines when the clock reaches its time. */
interface Replay extends LiveEventsStream {
  /** Ends the stream with an error, as when Docker stops or the command fails. */
  fail(detail?: string): void;
}

function replay(
  lines: EventLine[],
  handlers: LiveEventsHandlers,
  now: () => number,
  { failure, onStop }: { failure?: string; onStop: () => void },
): Replay {
  let next = 0;
  let open = true;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const stop = (): void => {
    open = false;
    clearTimeout(timer);
    onStop();
  };
  const sendDue = (): void => {
    while (open && next < lines.length && lines[next].ms <= now()) handlers.onLine(lines[next++].line);
    if (open && next < lines.length) timer = setTimeout(sendDue, lines[next].ms - now());
  };
  const fail = (detail?: string): void => {
    if (!open) return;
    stop();
    handlers.onEnd('error', detail);
  };

  // As with Docker, nothing comes before liveEvents has returned.
  timer = setTimeout(failure === undefined ? sendDue : () => fail(failure), 0);
  return { close: stop, fail };
}

export class FakeDockerGateway implements DockerGateway {
  private readonly fixtures: FixtureSet;
  private readonly now: () => number;
  private readonly events: EventLine[];
  /** The stderr of the next failures, by command. */
  private readonly failures = new Map<string, string[]>();
  private readonly streams = new Set<Replay>();

  constructor(fixtures: FixtureSet, { now }: FakeGatewayOptions) {
    this.fixtures = fixtures;
    this.now = now;
    this.events = nonBlank(fixtures.events).map(readEventLine);
  }

  /** Makes the next call that runs `command` (ps, inspect, events, stats or logs) fail with this stderr. */
  failNext(command: string, stderr: string): void {
    this.failures.set(command, [...(this.failures.get(command) ?? []), stderr]);
  }

  /** Ends every open stream with an error, as when Docker stops. Streams opened afterwards work again. */
  endStream(): void {
    for (const stream of [...this.streams]) stream.fail();
  }

  async listContainerIds(): Promise<string[]> {
    return this.run(listContainerIdsCommand(), () => {
      const composeIds = new Set(this.items().filter((item) => PROJECT_LABEL in labelsOf(item)).map((item) => item.Id));
      return nonBlank(this.fixtures.ids).filter((id) => composeIds.has(id));
    });
  }

  async inspect(ids: string[]): Promise<unknown[]> {
    if (ids.length === 0) return [];
    return this.run(inspectCommand(ids), () => {
      const items = this.items();
      return ids.flatMap((id) => items.filter((item) => item.Id === id));
    });
  }

  async pastEvents(project: string, sinceSec: number, untilSec: number): Promise<string[]> {
    return this.run(pastEventsCommand(project, sinceSec, untilSec), () => {
      const since = Math.floor(sinceSec) * 1e9;
      const until = Math.floor(untilSec) * 1e9;
      return this.events
        .filter((event) => event.project === project && since <= event.nanos && event.nanos <= until)
        .map((event) => event.line);
    });
  }

  liveEvents(filter: LiveEventsFilter, handlers: LiveEventsHandlers): LiveEventsStream {
    // A missing project or time makes the builder throw, as it does for every gateway.
    const { projectListOnly, project = '', sinceSec = Number.NaN } = filter;
    const command = projectListOnly ? projectListEventsCommand() : liveEventsCommand(project, sinceSec);
    const openedMs = this.now();
    const since = Math.floor(sinceSec) * 1e9;
    const keep = projectListOnly
      ? (event: EventLine) => event.project !== undefined && PROJECT_LIST_ACTIONS.has(event.action) && event.ms > openedMs
      : (event: EventLine) => event.project === project && event.nanos >= since;
    const stream = replay(this.events.filter(keep), handlers, this.now, {
      failure: this.takeFailure(command),
      onStop: () => this.streams.delete(stream),
    });
    this.streams.add(stream);
    return stream;
  }

  async stats(ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    return this.run(statsCommand(ids), () => {
      const lines = nonBlank(this.fixtures.stats);
      return ids.flatMap((id) => lines.filter((line) => (JSON.parse(line) as { Container?: unknown }).Container === id));
    });
  }

  async logs(id: string, tail: number): Promise<string> {
    return this.run(logsCommand(id, tail), () => {
      const item = this.items().find((candidate) => candidate.Id === id);
      const text = item === undefined ? '' : (this.fixtures.logs[logFileOf(item)] ?? '');
      return lastLines(text, tail);
    });
  }

  /** inspect.json, read again for each call, as Docker gives new output each time. */
  private items(): InspectItem[] {
    return JSON.parse(this.fixtures.inspect) as InspectItem[];
  }

  private takeFailure(command: DockerCommand): string | undefined {
    return this.failures.get(command.cmd)?.shift();
  }

  /** Runs `command` as Docker would: it fails when failNext asked for it, otherwise it gives `answer()`. */
  private run<T>(command: DockerCommand, answer: () => T): T {
    const stderr = this.takeFailure(command);
    if (stderr !== undefined) throw new DockerCommandError(command.cmd, stderr);
    return answer();
  }
}
