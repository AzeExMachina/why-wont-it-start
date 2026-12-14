// The gateway of the contract tests (spec §6, §8 "Gateway"; ADR-0005, ADR-0006): it runs the commands of
// docker/commands.ts with the real docker CLI through Node's child_process, passing their args as they are, with no
// shell, so the contract tests prove the same commands the extension runs.
import { spawn } from 'node:child_process';
import {
  inspectCommand,
  listContainerIdsCommand,
  liveEventsCommand,
  logsCommand,
  pastEventsCommand,
  projectListEventsCommand,
  statsCommand,
  type DockerCommand,
} from '../src/docker/commands';
import {
  DockerCommandError,
  type DockerGateway,
  type LiveEventsFilter,
  type LiveEventsHandlers,
  type LiveEventsStream,
} from '../src/docker/gateway';
import { mergeLogStreams, nonBlankLines } from '../src/docker/output';

/** Starts `docker <cmd> <args>` without a shell and without stdin. */
const spawnDocker = (command: DockerCommand) =>
  spawn('docker', [command.cmd, ...command.args], { stdio: ['ignore', 'pipe', 'pipe'] });

/** Runs `command` once and gives its stdout and stderr; a failure rejects with a DockerCommandError (FR-C3). */
function run(command: DockerCommand): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawnDocker(command);
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.on('error', (error) => reject(new DockerCommandError(command.cmd, error.message)));
    child.on('close', (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new DockerCommandError(command.cmd, stderr));
    });
  });
}

/**
 * Runs `command` as a stream: each line of stdout goes to onLine, and the stream ends once, with 'closed' for exit
 * code 0, or 'error' and stderr (FR-C1). Node reports output in later ticks, so no handler runs before it has
 * returned, and none after close().
 */
function streamLines(command: DockerCommand, handlers: LiveEventsHandlers): LiveEventsStream {
  const child = spawnDocker(command);
  let open = true;
  let ended = false;
  let partial = '';
  let stderr = '';

  const end = (reason: 'closed' | 'error', detail?: string): void => {
    if (ended || !open) return;
    ended = true;
    handlers.onEnd(reason, detail);
  };
  const send = (line: string): void => {
    if (open && line.trim() !== '') handlers.onLine(line);
  };

  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    const lines = (partial + chunk).split('\n');
    partial = lines.pop() ?? '';
    for (const line of lines) send(line);
  });
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
  child.on('error', (error) => end('error', error.message));
  child.on('close', (code) => {
    send(partial);
    if (code === 0) end('closed');
    else end('error', stderr.trim() === '' ? undefined : stderr.trim());
  });

  return {
    close: () => {
      open = false;
      child.kill();
    },
  };
}

export class NodeCliGateway implements DockerGateway {
  async listContainerIds(): Promise<string[]> {
    return nonBlankLines((await run(listContainerIdsCommand())).stdout);
  }

  async inspect(ids: string[]): Promise<unknown[]> {
    if (ids.length === 0) return [];
    return JSON.parse((await run(inspectCommand(ids))).stdout) as unknown[];
  }

  async pastEvents(project: string, sinceSec: number, untilSec: number): Promise<string[]> {
    return nonBlankLines((await run(pastEventsCommand(project, sinceSec, untilSec))).stdout);
  }

  liveEvents(filter: LiveEventsFilter, handlers: LiveEventsHandlers): LiveEventsStream {
    // A missing project or time makes the builder throw, as it does for every gateway.
    const { projectListOnly, project = '', sinceSec = Number.NaN } = filter;
    const command = projectListOnly ? projectListEventsCommand() : liveEventsCommand(project, sinceSec);
    return streamLines(command, handlers);
  }

  async stats(ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    return nonBlankLines((await run(statsCommand(ids))).stdout);
  }

  async logs(id: string, tail: number): Promise<string> {
    const { stdout, stderr } = await run(logsCommand(id, tail));
    return mergeLogStreams(stdout, stderr);
  }
}
