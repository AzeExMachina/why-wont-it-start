// The gateway inside Docker Desktop (spec §8, "Docker Desktop gateway"; ADR-0003, ADR-0005): it runs the commands of
// docker/commands.ts with ddClient.docker.cli.exec of the Extensions SDK client, passing their args as they are.
import type { v1 } from '@docker/extension-api-client-types';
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

/** The part of the Extensions SDK client the gateway uses. */
export interface DdClient {
  docker: { cli: { exec: v1.Exec } };
}

const nonBlankLines = (text: string): string[] => text.split('\n').filter((line) => line.trim() !== '');

/** The lines of a command's output, without the line break that ends the last one. */
const linesOf = (text: string): string[] => (text === '' ? [] : text.replace(/\n$/, '').split('\n'));

/** The time that starts a line of `docker logs --timestamps`: UTC with nine decimals, so the texts compare as the times do. */
const timeOf = (line: string): string => line.split(' ', 1)[0];

/** The lines of two streams merged in time order, each stream in its order, stdout first when two times are equal (FR-L1). */
function mergeInTimeOrder(stdout: string[], stderr: string[]): string {
  const merged: string[] = [];
  let out = 0;
  let err = 0;
  while (out < stdout.length || err < stderr.length) {
    const stderrFirst = out === stdout.length || (err < stderr.length && timeOf(stderr[err]) < timeOf(stdout[out]));
    merged.push(stderrFirst ? stderr[err++] : stdout[out++]);
  }
  return merged.map((line) => `${line}\n`).join('');
}

/** What a failure says: its `stderr` (Docker Desktop rejects with the command's result, spec §13 A11), else its message. */
function failureText(failure: unknown): string {
  if (typeof failure === 'object' && failure !== null) {
    const { stderr, message } = failure as { stderr?: unknown; message?: unknown };
    if (typeof stderr === 'string') return stderr;
    if (typeof message === 'string') return message;
  }
  return String(failure);
}

/**
 * Runs `command` as a stream, one line at a time: each line of stdout goes to onLine, and the stream ends once, with
 * 'closed' for exit code 0, or 'error' and stderr (FR-C1). No handler runs before it has returned, or after close().
 */
function streamLines(client: DdClient, command: DockerCommand, handlers: LiveEventsHandlers): LiveEventsStream {
  let open = true;
  let ended = false;
  const stderr: string[] = [];
  // What the SDK reports before streamLines has returned waits here until right after it.
  let waiting: (() => void)[] | undefined = [];

  const deliver = (call: () => void): void => {
    if (!open) return;
    if (waiting === undefined) call();
    else waiting.push(call);
  };
  const end = (reason: 'closed' | 'error', detail?: string): void => {
    if (ended) return;
    ended = true;
    deliver(() => handlers.onEnd(reason, detail));
  };

  const process = client.docker.cli.exec(command.cmd, command.args, {
    stream: {
      onOutput: (data) => {
        if (data.stdout === undefined) {
          stderr.push(data.stderr);
        } else {
          const line = data.stdout;
          deliver(() => handlers.onLine(line));
        }
      },
      onError: (error: unknown) => end('error', failureText(error)),
      onClose: (exitCode: number) => {
        if (exitCode === 0) end('closed');
        else end('error', stderr.length > 0 ? stderr.join('\n') : undefined);
      },
      splitOutputLines: true,
    },
  });

  queueMicrotask(() => {
    const calls = waiting ?? [];
    waiting = undefined;
    for (const call of calls) if (open) call();
  });

  return {
    close: () => {
      open = false;
      process.close();
    },
  };
}

export class DdClientGateway implements DockerGateway {
  private readonly client: DdClient;

  /** `client` is the Extensions SDK client, `createDockerDesktopClient()`, which only Docker Desktop provides. */
  constructor(client: DdClient) {
    this.client = client;
  }

  async listContainerIds(): Promise<string[]> {
    return nonBlankLines((await this.run(listContainerIdsCommand())).stdout);
  }

  async inspect(ids: string[]): Promise<unknown[]> {
    if (ids.length === 0) return [];
    return JSON.parse((await this.run(inspectCommand(ids))).stdout) as unknown[];
  }

  async pastEvents(project: string, sinceSec: number, untilSec: number): Promise<string[]> {
    return nonBlankLines((await this.run(pastEventsCommand(project, sinceSec, untilSec))).stdout);
  }

  liveEvents(filter: LiveEventsFilter, handlers: LiveEventsHandlers): LiveEventsStream {
    // A missing project or time makes the builder throw, as it does for every gateway.
    const { projectListOnly, project = '', sinceSec = Number.NaN } = filter;
    const command = projectListOnly ? projectListEventsCommand() : liveEventsCommand(project, sinceSec);
    return streamLines(this.client, command, handlers);
  }

  async stats(ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    return nonBlankLines((await this.run(statsCommand(ids))).stdout);
  }

  async logs(id: string, tail: number): Promise<string> {
    const { stdout, stderr } = await this.run(logsCommand(id, tail));
    return mergeInTimeOrder(linesOf(stdout), linesOf(stderr));
  }

  /** Runs `command` once; a failure rejects with a DockerCommandError (FR-C3). */
  private async run(command: DockerCommand): Promise<v1.ExecResult> {
    try {
      return await this.client.docker.cli.exec(command.cmd, command.args);
    } catch (failure) {
      throw new DockerCommandError(command.cmd, failureText(failure));
    }
  }
}
