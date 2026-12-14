import type { v1 } from '@docker/extension-api-client-types';
import { describe, expect, it, vi, type Mock } from 'vitest';
import eventsRaw from '../test/fixtures/wwis-demo/events.jsonl?raw';
import idsRaw from '../test/fixtures/wwis-demo/ids.txt?raw';
import inspectRaw from '../test/fixtures/wwis-demo/inspect.json?raw';
import adminLogsRaw from '../test/fixtures/wwis-demo/logs/admin-1.txt?raw';
import workerLogsRaw from '../test/fixtures/wwis-demo/logs/worker-1.txt?raw';
import metaRaw from '../test/fixtures/wwis-demo/meta.json?raw';
import statsRaw from '../test/fixtures/wwis-demo/stats.jsonl?raw';
import {
  inspectCommand,
  listContainerIdsCommand,
  liveEventsCommand,
  logsCommand,
  pastEventsCommand,
  projectListEventsCommand,
  statsCommand,
} from './commands';
import { DdClientGateway } from './ddClientGateway';
import { DockerCommandError } from './gateway';

const PROJECT = 'wwis-demo';

// The capture window (meta.json).
const { sinceSec: SINCE_SEC, untilSec: UNTIL_SEC } = JSON.parse(metaRaw) as { sinceSec: number; untilSec: number };

const nonBlank = (raw: string): string[] => raw.split('\n').filter((line) => line !== '');

const fixtureIds = nonBlank(idsRaw);
const [ID_A, ID_B] = fixtureIds;
const eventLines = nonBlank(eventsRaw);

/** What Docker printed for a command run once, or what Docker Desktop rejected it with. */
type Answer = { stdout?: string; stderr?: string } | { rejection: unknown };

/** One call of `exec`, as the gateway made it. */
interface ExecCall {
  cmd: string;
  args: string[];
  /** The third argument, when the gateway passed one. */
  options?: v1.ExecOptions | v1.SpawnOptions;
}

/** A command started as a stream: the callbacks the gateway gave, and the process `exec` returned. */
interface StreamCall {
  stream: v1.ExecStreamOptions;
  process: { close: Mock<() => void> };
}

/** A result as Docker Desktop gives it, with the parsing helpers of the SDK's ExecResult. */
function execResult(stdout: string, stderr: string): v1.ExecResult {
  return {
    code: 0,
    stdout,
    stderr,
    lines: () => stdout.split('\n'),
    parseJsonLines: () => nonBlank(stdout).map((line) => JSON.parse(line) as unknown),
    parseJsonObject: () => JSON.parse(stdout) as unknown,
  };
}

/** A hand-written stand-in for the Extensions SDK client: the part the gateway uses, `ddClient.docker.cli.exec`. */
class StandInDdClient {
  readonly calls: ExecCall[] = [];
  readonly streams: StreamCall[] = [];
  /** Runs inside `exec` for a stream, before `exec` returns, to report output that early. */
  duringStreamExec?: (stream: v1.ExecStreamOptions) => void;
  readonly docker = { cli: { exec: this.exec.bind(this) } };
  /** What the next commands run once give, by subcommand. Without an answer, a command prints nothing. */
  private readonly answers = new Map<string, Answer[]>();

  answerNext(cmd: string, answer: Answer): void {
    this.answers.set(cmd, [...(this.answers.get(cmd) ?? []), answer]);
  }

  exec(cmd: string, args: string[], options?: v1.ExecOptions): Promise<v1.ExecResult>;
  exec(cmd: string, args: string[], options: v1.SpawnOptions): v1.ExecProcess;
  exec(cmd: string, args: string[], options?: v1.ExecOptions | v1.SpawnOptions): Promise<v1.ExecResult> | v1.ExecProcess {
    this.calls.push({ cmd, args, options });
    if (options !== undefined && 'stream' in options) {
      const call: StreamCall = { stream: options.stream, process: { close: vi.fn<() => void>() } };
      this.streams.push(call);
      this.duringStreamExec?.(options.stream);
      return call.process;
    }
    const answer = this.answers.get(cmd)?.shift() ?? {};
    if ('rejection' in answer) return Promise.reject(answer.rejection);
    return Promise.resolve(execResult(answer.stdout ?? '', answer.stderr ?? ''));
  }
}

/** Reports through the callbacks the gateway gave `exec`, as Docker Desktop does. */
function sdk({ stream }: StreamCall) {
  return {
    stdout: (line: string) => stream.onOutput?.({ stdout: line }),
    stderr: (line: string) => stream.onOutput?.({ stderr: line }),
    error: (error: unknown) => stream.onError?.(error),
    close: (exitCode: number) => stream.onClose?.(exitCode),
  };
}

function liveHandlers() {
  return {
    onLine: vi.fn<(line: string) => void>(),
    onEnd: vi.fn<(reason: 'closed' | 'error', detail?: string) => void>(),
  };
}

/** How a stream ended: one entry per call of onEnd. */
const endsOf = (onEnd: ReturnType<typeof liveHandlers>['onEnd']) =>
  onEnd.mock.calls.map(([reason, detail]) => ({ reason, detail }));

/** Lets the callbacks and timers already scheduled run. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** A gateway on a stand-in client, with one live stream of the demo project open. */
function openStream() {
  const client = new StandInDdClient();
  const gateway = new DdClientGateway(client);
  const handlers = liveHandlers();
  const live = gateway.liveEvents({ project: PROJECT, sinceSec: SINCE_SEC }, handlers);
  return { client, handlers, live, report: sdk(client.streams[0]), process: client.streams[0].process };
}

describe('DdClientGateway', () => {
  it('[§8] each method calls ddClient.docker.cli.exec with the cmd and args of its builder, as they are', async () => {
    const client = new StandInDdClient();
    const gateway = new DdClientGateway(client);
    client.answerNext('inspect', { stdout: inspectRaw });

    // Ids are given out of order on purpose: the commands keep the order they get.
    await gateway.listContainerIds();
    await gateway.inspect([ID_B, ID_A]);
    await gateway.pastEvents(PROJECT, SINCE_SEC, UNTIL_SEC);
    await gateway.stats([ID_B, ID_A]);
    await gateway.logs(ID_A, 50);
    gateway.liveEvents({ project: PROJECT, sinceSec: UNTIL_SEC }, liveHandlers());
    gateway.liveEvents({ projectListOnly: true }, liveHandlers());

    expect(client.calls.map(({ cmd, args }) => ({ cmd, args }))).toEqual([
      listContainerIdsCommand(),
      inspectCommand([ID_B, ID_A]),
      pastEventsCommand(PROJECT, SINCE_SEC, UNTIL_SEC),
      statsCommand([ID_B, ID_A]),
      logsCommand(ID_A, 50),
      liveEventsCommand(PROJECT, UNTIL_SEC),
      projectListEventsCommand(),
    ]);
    // The commands run once are run with exec(cmd, args); only the streams pass options.
    expect(client.calls.slice(0, 5).map((call) => call.options)).toEqual([undefined, undefined, undefined, undefined, undefined]);
    expect(client.streams).toHaveLength(2);
  });

  it('[§8] inspect and stats of no containers give [] without running a command', async () => {
    const client = new StandInDdClient();
    const gateway = new DdClientGateway(client);

    await expect(gateway.inspect([])).resolves.toEqual([]);
    await expect(gateway.stats([])).resolves.toEqual([]);
    expect(client.calls).toEqual([]);
  });

  it('[§8] refuses the values the command builders refuse, without running a command', async () => {
    const client = new StandInDdClient();
    const gateway = new DdClientGateway(client);

    await expect(gateway.inspect([ID_A, '-a'])).rejects.toThrow();
    await expect(gateway.pastEvents('wwis demo', SINCE_SEC, UNTIL_SEC)).rejects.toThrow();
    await expect(gateway.pastEvents(PROJECT, Number.NaN, UNTIL_SEC)).rejects.toThrow();
    await expect(gateway.stats(['$(id)'])).rejects.toThrow();
    await expect(gateway.logs(ID_A, -1)).rejects.toThrow();
    expect(() => gateway.liveEvents({ project: 'wwis;demo', sinceSec: SINCE_SEC }, liveHandlers())).toThrow();
    expect(() => gateway.liveEvents({ project: PROJECT }, liveHandlers())).toThrow();
    expect(() => gateway.liveEvents({}, liveHandlers())).toThrow();
    expect(client.calls).toEqual([]);
  });

  it('[§8] results are read from stdout: ids and lines without blank lines, inspect items as parsed JSON', async () => {
    const client = new StandInDdClient();
    const gateway = new DdClientGateway(client);
    client.answerNext('ps', { stdout: `${fixtureIds.join('\n')}\n\n` });
    client.answerNext('inspect', { stdout: inspectRaw });
    client.answerNext('events', { stdout: `${eventLines[0]}\n\n${eventLines.slice(1).join('\n')}\n` });
    client.answerNext('stats', { stdout: statsRaw });

    await expect(gateway.listContainerIds()).resolves.toEqual(fixtureIds);
    await expect(gateway.inspect(fixtureIds)).resolves.toEqual(JSON.parse(inspectRaw));
    await expect(gateway.pastEvents(PROJECT, SINCE_SEC, UNTIL_SEC)).resolves.toEqual(eventLines);
    await expect(gateway.stats(fixtureIds)).resolves.toEqual(nonBlank(statsRaw));
  });

  it('[FR-L1] logs gives the lines of stdout and stderr merged in time order, as Docker prints them', async () => {
    const client = new StandInDdClient();
    const gateway = new DdClientGateway(client);
    // nginx writes its access log to stdout and its notices to stderr.
    const adminLines = nonBlank(adminLogsRaw);
    const adminStdout = adminLines.filter((line) => !line.includes('[notice]'));
    const adminStderr = adminLines.filter((line) => line.includes('[notice]'));
    expect(adminStdout.length).toBeGreaterThan(0);
    expect(adminStderr.length).toBeGreaterThan(0);
    client.answerNext('logs', { stdout: `${adminStdout.join('\n')}\n`, stderr: `${adminStderr.join('\n')}\n` });
    // worker writes only to stderr.
    client.answerNext('logs', { stdout: '', stderr: workerLogsRaw });

    await expect(gateway.logs(ID_A, 50)).resolves.toBe(adminLogsRaw);
    const workerLogs = await gateway.logs(ID_B, 50);
    expect(workerLogs).toBe(workerLogsRaw);
    expect(workerLogs).toContain('REDIS_URL is not set');
  });

  it('[FR-L1] logs puts a line of stdout first when two times are equal, and ends each line with a line break', async () => {
    const client = new StandInDdClient();
    const gateway = new DdClientGateway(client);
    const T1 = '2026-12-12T23:59:27.000000001Z';
    const T2 = '2026-12-12T23:59:27.500000000Z';
    const T3 = '2026-12-12T23:59:28.000000000Z';
    client.answerNext('logs', { stdout: `${T1} out 1\n${T2} out 2`, stderr: `${T1} err 1\n${T3} err 3\n` });
    client.answerNext('logs', { stdout: '', stderr: '' });

    await expect(gateway.logs(ID_A, 50)).resolves.toBe(`${T1} out 1\n${T1} err 1\n${T2} out 2\n${T3} err 3\n`);
    await expect(gateway.logs(ID_A, 50)).resolves.toBe('');
  });

  it('[FR-T6] liveEvents asks for the output line by line and forwards each line of stdout to onLine', async () => {
    const { client, handlers, report } = openStream();
    const [{ stream }] = client.streams;
    expect(stream.splitOutputLines).toBe(true);
    expect(stream.onOutput).toEqual(expect.any(Function));
    expect(stream.onError).toEqual(expect.any(Function));
    expect(stream.onClose).toEqual(expect.any(Function));

    report.stdout(eventLines[0]);
    report.stderr('a warning from docker');
    report.stdout(eventLines[1]);
    report.stdout(eventLines[2]);
    await settle();

    expect(handlers.onLine.mock.calls).toEqual([[eventLines[0]], [eventLines[1]], [eventLines[2]]]);
    expect(handlers.onEnd).not.toHaveBeenCalled();
  });

  it('[FR-T6] no handler is called before liveEvents has returned; what the SDK reported earlier follows right after', async () => {
    const client = new StandInDdClient();
    const gateway = new DdClientGateway(client);
    client.duringStreamExec = (stream) => {
      stream.onOutput?.({ stdout: eventLines[0] });
      stream.onClose?.(0);
    };
    const handlers = liveHandlers();

    gateway.liveEvents({ project: PROJECT, sinceSec: SINCE_SEC }, handlers);
    expect(handlers.onLine).not.toHaveBeenCalled();
    expect(handlers.onEnd).not.toHaveBeenCalled();

    await settle();
    expect(handlers.onLine.mock.calls).toEqual([[eventLines[0]]]);
    expect(endsOf(handlers.onEnd)).toEqual([{ reason: 'closed', detail: undefined }]);
  });

  it('[FR-C2] close() calls close() on the value exec returned, and no handler is called after it', async () => {
    const { handlers, live, report, process } = openStream();
    report.stdout(eventLines[0]);
    await settle();

    live.close();
    expect(process.close).toHaveBeenCalledTimes(1);
    report.stdout(eventLines[1]);
    report.stderr('killed');
    report.error(new Error('the process was closed'));
    report.close(1);
    await settle();

    expect(handlers.onLine.mock.calls).toEqual([[eventLines[0]]]);
    expect(handlers.onEnd).not.toHaveBeenCalled();
  });

  it('[FR-C2] what the SDK reported before exec returned is dropped when close() comes first', async () => {
    const client = new StandInDdClient();
    const gateway = new DdClientGateway(client);
    client.duringStreamExec = (stream) => stream.onOutput?.({ stdout: eventLines[0] });
    const handlers = liveHandlers();

    gateway.liveEvents({ project: PROJECT, sinceSec: SINCE_SEC }, handlers).close();
    await settle();

    expect(handlers.onLine).not.toHaveBeenCalled();
    expect(handlers.onEnd).not.toHaveBeenCalled();
  });

  it('[FR-C1] the stream ends with onEnd("closed") when the command exits with code 0', async () => {
    const { handlers, report } = openStream();
    report.stdout(eventLines[0]);
    report.close(0);
    await settle();

    expect(endsOf(handlers.onEnd)).toEqual([{ reason: 'closed', detail: undefined }]);
  });

  it('[FR-C1] onClose with a non-zero code calls onEnd("error", stderr), without a detail when stderr is empty', async () => {
    const failed = openStream();
    failed.report.stderr('error during connect: Get "http://docker/v1.47/events": EOF');
    failed.report.stderr('the engine stopped');
    failed.report.close(1);

    const silent = openStream();
    silent.report.close(137);
    await settle();

    expect(endsOf(failed.handlers.onEnd)).toEqual([
      { reason: 'error', detail: 'error during connect: Get "http://docker/v1.47/events": EOF\nthe engine stopped' },
    ]);
    expect(endsOf(silent.handlers.onEnd)).toEqual([{ reason: 'error', detail: undefined }]);
  });

  it('[FR-C1] onError calls onEnd("error", detail) with the error\'s stderr, else its message, else the error as text', async () => {
    const errors: unknown[] = [
      { stderr: 'Cannot connect to the Docker daemon' },
      new Error('Docker Desktop is stopping'),
      'the stream was interrupted',
    ];
    const streams = errors.map((error) => {
      const opened = openStream();
      opened.report.error(error);
      return opened;
    });
    await settle();

    expect(streams.map(({ handlers }) => endsOf(handlers.onEnd))).toEqual([
      [{ reason: 'error', detail: 'Cannot connect to the Docker daemon' }],
      [{ reason: 'error', detail: 'Docker Desktop is stopping' }],
      [{ reason: 'error', detail: 'the stream was interrupted' }],
    ]);
  });

  it('[FR-C1] onEnd is called once, even when the SDK reports an error and then the close', async () => {
    const { handlers, report } = openStream();
    report.error(new Error('Docker Desktop is stopping'));
    report.close(1);
    report.close(0);
    await settle();

    expect(endsOf(handlers.onEnd)).toEqual([{ reason: 'error', detail: 'Docker Desktop is stopping' }]);
  });

  it('[FR-C3] a failed exec rejects with a DockerCommandError that holds the command name and stderr', async () => {
    const client = new StandInDdClient();
    const gateway = new DdClientGateway(client);
    const failure = (cmd: string, stderr: string) => ({
      rejection: { cmd: `docker ${cmd}`, code: 1, killed: false, stdout: '', stderr },
    });
    client.answerNext('ps', failure('ps', 'Cannot connect to the Docker daemon\n'));
    client.answerNext('inspect', failure('inspect', `Error: No such object: ${ID_A}\n`));
    client.answerNext('events', failure('events', 'invalid filter\n'));
    client.answerNext('stats', failure('stats', `Error response from daemon: No such container: ${ID_A}\n`));
    client.answerNext('logs', failure('logs', `Error response from daemon: No such container: ${ID_A}\n`));

    const results = await Promise.allSettled([
      gateway.listContainerIds(),
      gateway.inspect([ID_A]),
      gateway.pastEvents(PROJECT, SINCE_SEC, UNTIL_SEC),
      gateway.stats([ID_A]),
      gateway.logs(ID_A, 50),
    ]);

    for (const result of results) {
      expect(result.status).toBe('rejected');
      expect((result as PromiseRejectedResult).reason).toBeInstanceOf(DockerCommandError);
    }
    expect(results.map((result) => {
      const { command, stderr } = (result as PromiseRejectedResult).reason as DockerCommandError;
      return { command, stderr };
    })).toEqual([
      { command: 'ps', stderr: 'Cannot connect to the Docker daemon\n' },
      { command: 'inspect', stderr: `Error: No such object: ${ID_A}\n` },
      { command: 'events', stderr: 'invalid filter\n' },
      { command: 'stats', stderr: `Error response from daemon: No such container: ${ID_A}\n` },
      { command: 'logs', stderr: `Error response from daemon: No such container: ${ID_A}\n` },
    ]);
  });

  it('[FR-C3] a rejection without a stderr gives its message, or the rejection as text', async () => {
    const client = new StandInDdClient();
    const gateway = new DdClientGateway(client);
    client.answerNext('inspect', { rejection: new Error('Docker Desktop is not running') });
    client.answerNext('inspect', { rejection: 'timeout' });

    await expect(gateway.inspect([ID_A])).rejects.toMatchObject({
      command: 'inspect',
      stderr: 'Docker Desktop is not running',
    });
    await expect(gateway.inspect([ID_A])).rejects.toMatchObject({ command: 'inspect', stderr: 'timeout' });
  });
});
