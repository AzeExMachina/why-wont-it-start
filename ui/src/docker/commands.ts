// Every Docker command the extension runs (spec §8). The extension only reads (NFR-1, ADR-0004),
// so each builder passes its command through assertReadOnly before returning it.

/** One `docker` CLI call: the subcommand and its arguments, one array element per argument. */
export interface DockerCommand {
  cmd: string;
  args: string[];
}

/** The only subcommands the extension runs (NFR-1). */
const READ_ONLY_COMMANDS: ReadonlySet<string> = new Set(['ps', 'inspect', 'events', 'stats', 'logs']);

/** What a shell would read as the start of another command. */
const COMMAND_SEPARATOR = /\||;|&&|[\r\n]/;

/** Docker's rule for container names, which Compose project names and container ids follow. */
const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

const PROJECT_LABEL = 'com.docker.compose.project';
/** The CLI's name for the template `{{json .}}`: the same output, with no argument that needs quoting (ADR-0011). */
const JSON_FORMAT = ['--format', 'json'];

/** Throws unless `command` runs one of the read-only subcommands with no argument that could start another command. */
export function assertReadOnly(command: DockerCommand): void {
  if (!READ_ONLY_COMMANDS.has(command.cmd)) {
    throw new Error(`docker ${JSON.stringify(command.cmd)} isn't allowed: the extension only reads (NFR-1)`);
  }
  const unsafe = command.args.find((arg) => COMMAND_SEPARATOR.test(arg));
  if (unsafe !== undefined) {
    throw new Error(`docker ${command.cmd}: the argument ${JSON.stringify(unsafe)} could start another command`);
  }
}

function readOnly(cmd: string, args: string[]): DockerCommand {
  const command = { cmd, args };
  assertReadOnly(command);
  return command;
}

function plainName(value: string, what: string): string {
  if (!PLAIN_NAME.test(value)) {
    throw new Error(`the ${what} ${JSON.stringify(value)} could be read as an option or as several arguments`);
  }
  return value;
}

function containerIds(ids: string[]): string[] {
  // Without ids, `docker stats` would read every running container on the machine.
  if (ids.length === 0) throw new Error('at least one container id is needed');
  return ids.map((id) => plainName(id, 'container id'));
}

function wholeSeconds(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) throw new RangeError(`${sec} isn't a time in seconds of at least 0`);
  return String(Math.floor(sec));
}

function projectEventFilters(project: string): string[] {
  return ['--filter', 'type=container', '--filter', `label=${PROJECT_LABEL}=${plainName(project, 'project name')}`];
}

/** `docker ps`: the ids of every Compose container, running or stopped. */
export function listContainerIdsCommand(): DockerCommand {
  return readOnly('ps', ['-a', '-q', '--no-trunc', '--filter', `label=${PROJECT_LABEL}`]);
}

/** `docker inspect` of these containers, in this order. */
export function inspectCommand(ids: string[]): DockerCommand {
  return readOnly('inspect', containerIds(ids));
}

/** The project's past container events between two Unix times in seconds, rounded down. */
export function pastEventsCommand(project: string, sinceSec: number, untilSec: number): DockerCommand {
  return readOnly('events', [
    '--since', wholeSeconds(sinceSec),
    '--until', wholeSeconds(untilSec),
    ...projectEventFilters(project),
    ...JSON_FORMAT,
  ]);
}

/** The project's container events from a Unix time in seconds, rounded down, as a stream. */
export function liveEventsCommand(project: string, sinceSec: number): DockerCommand {
  return readOnly('events', ['--since', wholeSeconds(sinceSec), ...projectEventFilters(project), ...JSON_FORMAT]);
}

/** The create and destroy events of every Compose container, as a stream, to refresh the project list (FR-P5). */
export function projectListEventsCommand(): DockerCommand {
  return readOnly('events', [
    '--filter', 'type=container',
    '--filter', `label=${PROJECT_LABEL}`,
    '--filter', 'event=create',
    '--filter', 'event=destroy',
    ...JSON_FORMAT,
  ]);
}

/** One `docker stats` sample of these containers, in this order. */
export function statsCommand(ids: string[]): DockerCommand {
  return readOnly('stats', ['--no-stream', ...JSON_FORMAT, ...containerIds(ids)]);
}

/** The last `tail` log lines of a container, with timestamps (FR-L1). */
export function logsCommand(id: string, tail: number): DockerCommand {
  if (!Number.isInteger(tail) || tail < 0) throw new RangeError(`${tail} isn't a whole number of lines of at least 0`);
  return readOnly('logs', ['--tail', String(tail), '--timestamps', plainName(id, 'container id')]);
}
