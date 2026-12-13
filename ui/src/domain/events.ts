import type { DockerEvent, EventKind } from './types';

const PROJECT_LABEL = 'com.docker.compose.project';
const SERVICE_LABEL = 'com.docker.compose.service';
const HEALTH_PREFIX = 'health_status: ';

type Health = NonNullable<DockerEvent['health']>;

// Actions named like their EventKind. Health changes arrive as `health_status: <status>` (spec §13 A1).
const KINDS: readonly EventKind[] = ['create', 'start', 'die', 'restart', 'oom', 'kill', 'stop', 'destroy'];
const HEALTH: readonly Health[] = ['starting', 'healthy', 'unhealthy'];

/** The fields of a `docker events --format {{json .}}` line that the parser needs (spec §13 A9). */
interface EventFields {
  type: string;
  action: string;
  containerId: string;
  attributes: Record<string, unknown>;
  timeNano: number;
}

/** Why a line gives no event: `bad` lines are counted as skipped (NFR-7), `unused` ones are not. */
type NoEvent = 'bad' | 'unused';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The line's fields, or undefined when the line isn't JSON with them: a bad line. */
function readFields(line: string): EventFields | undefined {
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isRecord(json) || !isRecord(json.Actor)) return undefined;
  const { Type: type, Action: action, timeNano } = json;
  const { ID: containerId, Attributes: attributes } = json.Actor;
  if (typeof type !== 'string' || typeof action !== 'string' || typeof timeNano !== 'number') return undefined;
  if (typeof containerId !== 'string' || !isRecord(attributes)) return undefined;
  return { type, action, containerId, attributes, timeNano };
}

function isKind(action: string): action is EventKind {
  return (KINDS as readonly string[]).includes(action);
}

function isHealth(status: string): status is Health {
  return (HEALTH as readonly string[]).includes(status);
}

function kindOf(action: string): Pick<DockerEvent, 'kind' | 'health'> | undefined {
  if (isKind(action)) return { kind: action };
  if (!action.startsWith(HEALTH_PREFIX)) return undefined;
  const health = action.slice(HEALTH_PREFIX.length);
  return isHealth(health) ? { kind: 'health', health } : undefined;
}

/** `exitCode` as a number, or undefined when it isn't a whole number. */
function exitCodeOf(value: unknown): number | undefined {
  return typeof value === 'string' && /^-?\d+$/.test(value) ? Number(value) : undefined;
}

function readLine(line: string): DockerEvent | NoEvent {
  if (line.trim() === '') return 'unused';
  const fields = readFields(line);
  if (fields === undefined) return 'bad';

  const kind = kindOf(fields.action);
  const { [PROJECT_LABEL]: project, [SERVICE_LABEL]: service } = fields.attributes;
  if (fields.type !== 'container' || kind === undefined) return 'unused';
  if (typeof project !== 'string' || typeof service !== 'string') return 'unused';

  const exitCode = kind.kind === 'die' ? exitCodeOf(fields.attributes.exitCode) : undefined;
  return {
    ...kind,
    containerId: fields.containerId,
    project,
    service,
    timeMs: Math.floor(fields.timeNano / 1e6),
    ...(exitCode === undefined ? {} : { exitCode }),
    raw: line,
  };
}

/** One `docker events --format {{json .}}` line as a DockerEvent, or null when it gives none (spec §7, "Event lines"). */
export function parseEventLine(line: string): DockerEvent | null {
  const result = readLine(line);
  return typeof result === 'string' ? null : result;
}

/** Every event in the text, in order, and the number of bad lines skipped (NFR-7). */
export function parseEventLines(text: string): { events: DockerEvent[]; skipped: number } {
  const events: DockerEvent[] = [];
  let skipped = 0;
  for (const line of text.split(/\r?\n/)) {
    const result = readLine(line);
    if (result === 'bad') skipped += 1;
    else if (result !== 'unused') events.push(result);
  }
  return { events, skipped };
}
