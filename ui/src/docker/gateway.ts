// How the app reads Docker (spec §6, §8, ADR-0005). Every gateway builds its commands with docker/commands.ts:
// DdClientGateway inside Docker Desktop, FakeDockerGateway on recorded fixtures, NodeCliGateway in contract tests.

/** Which live events to stream: those of a project from a time, or the project-list changes. */
export interface LiveEventsFilter {
  project?: string;
  sinceSec?: number;
  projectListOnly?: boolean;
}

export interface LiveEventsHandlers {
  /** One line of `docker events --format {{json .}}`, as Docker writes it. */
  onLine(line: string): void;
  /** The stream ended without close(): 'error' when Docker or the command failed (FR-C1), 'closed' when it ended normally. */
  onEnd(reason: 'closed' | 'error', detail?: string): void;
}

export interface LiveEventsStream {
  /** Stops the stream; no handler is called after it. */
  close(): void;
}

export interface DockerGateway {
  listContainerIds(): Promise<string[]>;
  inspect(ids: string[]): Promise<unknown[]>;
  pastEvents(project: string, sinceSec: number, untilSec: number): Promise<string[]>;
  liveEvents(filter: LiveEventsFilter, handlers: LiveEventsHandlers): LiveEventsStream;
  stats(ids: string[]): Promise<string[]>;
  logs(id: string, tail: number): Promise<string>;
}

/** A Docker command that failed (FR-C3): its subcommand, such as `inspect`, and what it wrote to stderr. */
export class DockerCommandError extends Error {
  readonly command: string;
  readonly stderr: string;

  constructor(command: string, stderr: string) {
    super(`docker ${command} failed: ${stderr}`);
    this.name = 'DockerCommandError';
    this.command = command;
    this.stderr = stderr;
  }
}
