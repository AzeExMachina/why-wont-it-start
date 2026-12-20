// The project store (spec §8, "Project store"): runs the commands of §8 through a DockerGateway, reads what they give
// with the domain, and keeps it in one snapshot that React reads with useSyncExternalStore (ADR-0005).
import { DockerCommandError, type DockerGateway, type LiveEventsHandlers, type LiveEventsStream } from '../docker/gateway';
import { backfillTimeline } from '../domain/backfill';
import { parseEventLines } from '../domain/events';
import { diffFindings, runRules, sortFindings } from '../domain/findings/engine';
import { groupProjects, projectStatus, toContainerInfo } from '../domain/projects';
import { parseStatsLine } from '../domain/stats';
import type {
  ContainerInfo,
  ContainerTimeline,
  DockerEvent,
  EventKind,
  Finding,
  Project,
  ProjectStatus,
  StatsSample,
} from '../domain/types';

/** Where the selected project is saved (FR-P3). */
export const SELECTED_PROJECT_KEY = 'wwis.selectedProject';
/** The delay before a stream that ended opens again: 1 s, doubled after each failed attempt, at most 30 s (FR-C1). */
export const RECONNECT_MIN_MS = 1000;
export const RECONNECT_MAX_MS = 30000;
/** A reopened stream that sends nothing is back once it has stayed open this long (FR-C1). */
export const RECONNECT_SETTLE_MS = 2000;
/**
 * How often the selected project's created containers are inspected again: Docker sends no event when it fails to
 * start one, and only its details say so (§8, "Recheck"; FR-D3, FR-D7, FR-D11).
 */
export const CREATED_RECHECK_MS = 2000;
/** How many of a container's last log lines the log peek reads (FR-L1). */
export const LOG_PEEK_LINES = 50;
/** How often the stats of the selected project's running containers are sampled while the map is shown (FR-M4). */
export const STATS_INTERVAL_MS = 2000;

/** The events that ask for an inspect of their container, for what events don't carry (§8 table). */
const REFRESHING: ReadonlySet<EventKind> = new Set<EventKind>(['create', 'start', 'die', 'health']);

export interface ProjectSummary { name: string; services: number; status: ProjectStatus; }   // FR-P1

export interface CommandError { command: string; stderr: string; atMs: number; }            // FR-C3

export interface LogPeek {              // FR-L1
  containerId: string;
  lines?: string[];                     // left out while they are read, and after a failure
  error?: string;                       // the stderr of a failed `logs` command (FR-C3)
}

export interface StatsPair {            // FR-M4: what the map interpolates between
  previous?: StatsSample;               // the container's sample before `latest`; left out after its first
  latest: StatsSample;
}

export interface ProjectStoreSnapshot {
  projects?: ProjectSummary[];          // by name; left out until the list is first read
  selected?: string;                    // the selected project's name
  project?: Project;                    // the selected project, from the latest inspect
  timelines: ContainerTimeline[];       // one per container of `project`, in its order
  findings: Finding[];                  // live, then resolved (FR-D11)
  connection: 'live' | 'reconnecting';  // FR-C1
  errors: CommandError[];                                                       // FR-C3
  skipped: { eventLines: number; inspectItems: number; dependencies: number; statsLines: number };  // NFR-7
  logs?: LogPeek;                       // the open log peek; left out when none is open (FR-L1)
  stats?: Record<string, StatsPair>;    // by container id; left out while no sample is kept (FR-M4)
}

/** Where the selected project is kept (FR-P3): window.localStorage in the app. */
export type ProjectStoreStorage = Pick<Storage, 'getItem' | 'setItem'>;

export interface ProjectStoreOptions {
  gateway: DockerGateway;
  /** The time in milliseconds. */
  now: () => number;
  storage: ProjectStoreStorage;
}

export interface ProjectStore {
  /** Calls `listener` once for each new snapshot; returns a function that removes it. */
  subscribe(listener: () => void): () => void;
  /** The same object until something in it changes. */
  getSnapshot(): ProjectStoreSnapshot;
  /** Opens the project-list stream, reads the list and restores the saved selection. Never rejects. */
  start(): Promise<void>;
  /** Selects a project and backfills its history, then follows its live events. Never rejects. */
  select(project: string): Promise<void>;
  /** Opens the log peek of a container of the selected project and reads its last lines once (FR-L1). Never rejects. */
  showLogs(containerId: string): Promise<void>;
  /** Closes the log peek. */
  hideLogs(): void;
  /** Samples the stats of the selected project's running containers at once, then every 2 s (FR-M4). */
  startStats(): void;
  /** Stops sampling the stats, and leaves them and a stats error out. */
  stopStats(): void;
  /** Closes the streams and stops every update. */
  dispose(): void;
}

// ---- A stream that opens again when it ends (FR-C1) ----------------------------------------------------------------

interface KeptStream {
  /** It ended and isn't back yet. */
  readonly waiting: boolean;
  close(): void;
}

interface KeepOpenOptions {
  /** Opens the stream; `reopening` is false the first time. */
  open(handlers: LiveEventsHandlers, reopening: boolean): LiveEventsStream;
  onLine(line: string): void;
  /** `waiting` changed. */
  onWaiting(): void;
  /** A reopened stream is back. */
  onBack?(): void;
}

/**
 * Keeps a `docker events` stream open: one that ends opens again after RECONNECT_MIN_MS, then twice the previous
 * delay, at most RECONNECT_MAX_MS. A reopened stream is back once it sends a line or has stayed open for
 * RECONNECT_SETTLE_MS; the delay then starts again from RECONNECT_MIN_MS.
 */
function keepOpen({ open, onLine, onWaiting, onBack }: KeepOpenOptions): KeptStream {
  let stream: LiveEventsStream | undefined;
  let closed = false;
  let waiting = false;
  let delayMs = RECONNECT_MIN_MS;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;

  const back = (): void => {
    clearTimeout(settleTimer);
    if (!waiting) return;
    waiting = false;
    delayMs = RECONNECT_MIN_MS;
    onWaiting();
    onBack?.();
  };

  const connect = (reopening: boolean): void => {
    let ended = false;
    stream = open(
      {
        onLine: (line) => {
          if (closed || ended) return;
          back();
          onLine(line);
        },
        onEnd: () => {
          if (closed || ended) return;
          ended = true;
          stream = undefined;
          clearTimeout(settleTimer);
          retryTimer = setTimeout(() => connect(true), delayMs);
          delayMs = Math.min(delayMs * 2, RECONNECT_MAX_MS);
          if (!waiting) {
            waiting = true;
            onWaiting();
          }
        },
      },
      reopening,
    );
    // No handler runs before open() has returned, so the stream can't have ended yet.
    if (waiting) settleTimer = setTimeout(back, RECONNECT_SETTLE_MS);
  };

  connect(false);
  return {
    get waiting() {
      return waiting;
    },
    close() {
      closed = true;
      clearTimeout(retryTimer);
      clearTimeout(settleTimer);
      stream?.close();
      stream = undefined;
    },
  };
}

// ---- The store -----------------------------------------------------------------------------------------------------

/** Whether two parts of a snapshot are equal in value: the same primitives, and arrays and objects of equal values. */
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((key) => key in y && sameValue(x[key], y[key]));
}

/**
 * `next`, with each part that is equal in value to the one in `previous` taken from `previous` (§8, "Snapshot"): a stats
 * sample changes `stats` alone, so a component that reads other parts doesn't render again (NFR-3).
 */
function keepUnchanged(previous: ProjectStoreSnapshot, next: ProjectStoreSnapshot): ProjectStoreSnapshot {
  const kept = { ...next };
  for (const part of Object.keys(next) as (keyof ProjectStoreSnapshot)[]) {
    if (sameValue(previous[part], next[part])) Object.assign(kept, { [part]: previous[part] });
  }
  return kept;
}

/** The project's containers, in the order of its services (FR-T1). */
const containersOf = (project: Project): ContainerInfo[] => project.services.flatMap((service) => service.containers);

/** The selected project: its kept events, and its timelines and findings once the backfill is done. */
interface Selection {
  name: string;
  /** The end of the backfill, and where the live stream starts, in seconds. */
  untilSec: number;
  ready: boolean;
  /** Kept events by container id (FR-T6), the lines they came from, and the latest event time. */
  events: Map<string, DockerEvent[]>;
  lines: Set<string>;
  latestMs?: number;
  timelines: ContainerTimeline[];
  findings: Finding[];
  stream?: KeptStream;
  /** Rechecks its created containers once the backfill is done. */
  recheckTimer?: ReturnType<typeof setInterval>;
}

/** The lines of `docker logs` output, as Docker writes them, without their line breaks (FR-L1). */
const logLines = (output: string): string[] => (output === '' ? [] : output.replace(/\n$/, '').split('\n'));

/** Closes the selection's live stream and stops its rechecks (FR-C2). */
function stopSelection(sel: Selection | undefined): void {
  sel?.stream?.close();
  clearInterval(sel?.recheckTimer);
}

export function createProjectStore({ gateway, now, storage }: ProjectStoreOptions): ProjectStore {
  const listeners = new Set<() => void>();
  let disposed = false;
  /** The latest details of each container ps lists; undefined until the list is first read. */
  let containers: Map<string, ContainerInfo> | undefined;
  let selection: Selection | undefined;
  let listStream: KeptStream | undefined;
  /** The latest failure of each command (FR-C3). */
  const errors = new Map<string, CommandError>();
  let skippedEventLines = 0;
  let skippedInspectItems = 0;
  /** The open log peek (FR-L1): a new object each time it changes, so a read can tell whether it is still current. */
  let logPeek: LogPeek | undefined;
  /** The stats sampling (FR-M4): a new object for each startStats(), so a sample can tell whether it is still current. */
  let sampling: { timer: ReturnType<typeof setInterval> } | undefined;
  /** A `stats` runs (NFR-3); it counts until it ends, whatever sampling it was for. */
  let sampleRunning = false;
  let stats: Record<string, StatsPair> | undefined;
  let skippedStatsLines = 0;
  let snapshot = buildSnapshot();

  function allContainers(): ContainerInfo[] {
    return [...(containers?.values() ?? [])];
  }

  function projectNamed(name: string): Project {
    return groupProjects(allContainers()).find((project) => project.name === name) ?? { name, services: [] };
  }

  function summaryOf(project: Project): ProjectSummary {
    const sel = selection;
    // Inspect alone, except for the selected project once its backfill is done (FR-P1).
    const findings = sel?.ready && sel.name === project.name ? sel.findings : runRules(project, [], now());
    return { name: project.name, services: project.services.length, status: projectStatus(project, findings) };
  }

  function buildSnapshot(): ProjectStoreSnapshot {
    const sel = selection;
    const ready = sel?.ready === true;
    const waiting = listStream?.waiting === true || sel?.stream?.waiting === true;
    return {
      projects: containers && groupProjects(allContainers()).map(summaryOf),
      selected: sel?.name,
      project: sel && projectNamed(sel.name),
      timelines: ready ? sel.timelines : [],
      findings: ready ? sel.findings : [],
      connection: waiting ? 'reconnecting' : 'live',
      errors: [...errors.values()].sort((a, b) => a.atMs - b.atMs),
      skipped: {
        eventLines: skippedEventLines,
        inspectItems: skippedInspectItems,
        dependencies: allContainers().reduce((sum, { skippedDependencies = 0 }) => sum + skippedDependencies, 0),
        statsLines: skippedStatsLines,
      },
      logs: logPeek,
      stats,
    };
  }

  /** A new snapshot, which every listener hears of; the parts that didn't change are the same objects as before. */
  function emit(): void {
    if (disposed) return;
    snapshot = keepUnchanged(snapshot, buildSnapshot());
    for (const listener of [...listeners]) listener();
  }

  /** A command's failure replaces its error (FR-C3). */
  function keepError(command: string, error: unknown): void {
    // A gateway rejects with a DockerCommandError; anything else (a value a builder refuses) is shown as it is, so
    // the store never rejects.
    const stderr = error instanceof DockerCommandError ? error.stderr : String(error);
    errors.set(command, { command, stderr, atMs: now() });
  }

  /** Runs a command: its failure replaces the command's error, its success removes it (FR-C3). */
  async function attempt<T>(command: string, run: () => Promise<T>): Promise<T | undefined> {
    try {
      const value = await run();
      if (errors.delete(command)) emit();
      return value;
    } catch (error) {
      keepError(command, error);
      emit();
      return undefined;
    }
  }

  /** The selected project's timelines and findings, from its kept events and the latest details (FR-T6, FR-D11). */
  function rebuild(): void {
    const sel = selection;
    if (sel?.ready !== true) return;
    const project = projectNamed(sel.name);
    const nowMs = now();
    sel.timelines = containersOf(project).map((container) =>
      backfillTimeline(container, sel.events.get(container.id) ?? []),
    );
    sel.findings = diffFindings(sel.findings, sortFindings(runRules(project, sel.timelines, nowMs)), nowMs);
  }

  /** Keeps the events of these lines that aren't kept yet, and returns them. */
  function keep(sel: Selection, lines: readonly string[]): DockerEvent[] {
    const { events, skipped } = parseEventLines(lines.join('\n'));
    skippedEventLines += skipped;
    const added: DockerEvent[] = [];
    for (const event of events) {
      if (sel.lines.has(event.raw)) continue;
      sel.lines.add(event.raw);
      const kept = sel.events.get(event.containerId);
      if (kept === undefined) sel.events.set(event.containerId, [event]);
      else kept.push(event);
      sel.latestMs = Math.max(sel.latestMs ?? event.timeMs, event.timeMs);
      added.push(event);
    }
    return added;
  }

  /**
   * New details of some containers: they replace the old ones, and a new container joins its service. Returns whether
   * any of them differs from the details kept.
   */
  function update(items: readonly unknown[]): boolean {
    let changed = false;
    for (const item of items) {
      const info = toContainerInfo(item);
      if (info === null || containers === undefined) continue;
      // Both come from toContainerInfo, which gives the same fields in the same order, so their JSON compares them.
      if (JSON.stringify(containers.get(info.id)) === JSON.stringify(info)) continue;
      containers.set(info.id, info);
      changed = true;
    }
    return changed;
  }

  // The project list (FR-P1, FR-P5): one read at a time; asked for during one, one more runs after it.
  let listRun: Promise<void> | undefined;
  let listAgain = false;

  function readList(): Promise<void> {
    if (listRun !== undefined) {
      listAgain = true;
      return listRun;
    }
    const run = async (): Promise<void> => {
      do {
        listAgain = false;
        await readListOnce();
      } while (listAgain && !disposed);
      listRun = undefined;
    };
    listRun = run();
    return listRun;
  }

  async function readListOnce(): Promise<void> {
    const ids = await attempt('ps', () => gateway.listContainerIds());
    const items = ids && (await attempt('inspect', () => gateway.inspect(ids)));
    if (disposed) return;
    if (items === undefined) {
      // A failed read keeps the list there was, or gives an empty one at first.
      if (containers === undefined) {
        containers = new Map();
        emit();
      }
      return;
    }
    const read = new Map<string, ContainerInfo>();
    let bad = 0;
    for (const item of items) {
      const info = toContainerInfo(item);
      if (info === null) bad += 1;
      else read.set(info.id, info);
    }
    containers = read;
    skippedInspectItems = bad;
    rebuild();
    emit();
  }

  // Inspect refreshes after live events, and rechecks: one at a time. A refresh after events is for every container
  // asked for since the previous one began.
  const refreshIds = new Set<string>();
  let refreshing = false;

  function refresh(id: string): void {
    refreshIds.add(id);
    if (!refreshing) void runRefreshes();
  }

  async function runRefreshes(): Promise<void> {
    refreshing = true;
    while (refreshIds.size > 0 && !disposed) {
      const ids = [...refreshIds];
      refreshIds.clear();
      const items = await attempt('inspect', () => gateway.inspect(ids));
      if (disposed) break;
      if (items === undefined) continue;
      update(items);
      rebuild();
      emit();
    }
    refreshing = false;
  }

  /**
   * Inspects the selected project's created containers again, for a start that failed without an event (§8,
   * "Recheck"). Skipped while an inspect refresh runs. Details that are the same change nothing (FR-D11).
   */
  async function recheck(sel: Selection): Promise<void> {
    if (refreshing || disposed || selection !== sel) return;
    const ids = containersOf(projectNamed(sel.name))
      .filter(({ status }) => status === 'created')
      .map(({ id }) => id);
    if (ids.length === 0) return;
    refreshing = true;
    const items = await attempt('inspect', () => gateway.inspect(ids));
    if (!disposed && selection === sel && items !== undefined && update(items)) {
      rebuild();
      emit();
    }
    refreshing = false;
    // Refreshes asked for by events meanwhile run now.
    if (refreshIds.size > 0 && !disposed) void runRefreshes();
  }

  function savedProject(): string | undefined {
    try {
      return storage.getItem(SELECTED_PROJECT_KEY) ?? undefined;
    } catch {
      return undefined; // FR-P3: a storage that fails is treated as empty
    }
  }

  async function start(): Promise<void> {
    if (disposed) return;
    // Opened before the list is read, so no change is missed in between (FR-P5). It has no --since, so the list is
    // read again when it is back after an end.
    listStream = keepOpen({
      open: (handlers) => gateway.liveEvents({ projectListOnly: true }, handlers),
      onLine: () => void readList(),
      onWaiting: emit,
      onBack: () => void readList(),
    });
    await readList();
    const saved = savedProject();
    if (saved !== undefined && groupProjects(allContainers()).some(({ name }) => name === saved)) await select(saved);
  }

  async function select(name: string): Promise<void> {
    if (disposed || selection?.name === name) return;
    try {
      storage.setItem(SELECTED_PROJECT_KEY, name);
    } catch {
      // FR-P3: failing to store is silent
    }
    stopSelection(selection); // FR-C2
    logPeek = undefined;
    stats = undefined;
    const sel: Selection = {
      name,
      untilSec: now() / 1000,
      ready: false,
      events: new Map(),
      lines: new Set(),
      timelines: [],
      findings: [],
    };
    selection = sel;
    emit();

    // Backfill (FR-T5): the latest details of the project's containers, and its past events since the earliest one
    // was created.
    const projectContainers = containersOf(projectNamed(name));
    const ids = projectContainers.map(({ id }) => id);
    const sinceSec = Math.min(...projectContainers.map(({ createdMs }) => createdMs)) / 1000;
    const [items, lines] = await Promise.all([
      attempt('inspect', () => gateway.inspect(ids)),
      ids.length === 0 ? [] : attempt('events', () => gateway.pastEvents(name, sinceSec, sel.untilSec)),
    ]);
    if (disposed || selection !== sel) return;
    if (items !== undefined) update(items);
    keep(sel, lines ?? []);
    sel.ready = true;
    rebuild();
    emit();
    sel.recheckTimer = setInterval(() => void recheck(sel), CREATED_RECHECK_MS);

    // Live events (FR-T6), resumed from the latest kept event after an end (FR-C1).
    sel.stream = keepOpen({
      open: (handlers, reopening) => {
        const sinceSec = reopening && sel.latestMs !== undefined ? sel.latestMs / 1000 : sel.untilSec;
        return gateway.liveEvents({ project: name, sinceSec }, handlers);
      },
      onLine: (line) => {
        const skippedBefore = skippedEventLines;
        const added = keep(sel, [line]);
        for (const event of added) if (REFRESHING.has(event.kind)) refresh(event.containerId);
        if (added.length > 0) rebuild();
        if (added.length > 0 || skippedEventLines !== skippedBefore) emit();
      },
      onWaiting: emit,
    });
  }

  /**
   * Opens the log peek of a container of the selected project and reads its last LOG_PEEK_LINES lines (FR-L1). A read
   * for a peek that is no longer the open one is dropped; a failed one gives the peek its stderr (FR-C3).
   */
  async function showLogs(containerId: string): Promise<void> {
    const sel = selection;
    if (disposed || sel === undefined) return;
    if (!containersOf(projectNamed(sel.name)).some(({ id }) => id === containerId)) return;
    const peek: LogPeek = { containerId };
    logPeek = peek;
    emit();
    let read: LogPeek;
    try {
      read = { containerId, lines: logLines(await gateway.logs(containerId, LOG_PEEK_LINES)) };
    } catch (error) {
      // As in attempt(): anything but a DockerCommandError is shown as it is, so showLogs never rejects.
      read = { containerId, error: error instanceof DockerCommandError ? error.stderr : String(error) };
    }
    if (disposed || logPeek !== peek) return;
    logPeek = read;
    emit();
  }

  function hideLogs(): void {
    if (logPeek === undefined) return;
    logPeek = undefined;
    emit();
  }

  /** The ids of the selection's running containers, in the order of its project: the ones `docker stats` reads. */
  function runningIds(sel: Selection | undefined): string[] {
    if (sel === undefined) return [];
    return containersOf(projectNamed(sel.name))
      .filter(({ status }) => status === 'running')
      .map(({ id }) => id);
  }

  /**
   * One stats sample of the selected project's running containers (FR-M4), skipped while one runs (NFR-3). Its lines
   * replace `stats`, each container's latest sample becoming its previous one. A sample that ends after stopStats(),
   * select or dispose() is dropped.
   */
  async function sample(): Promise<void> {
    const current = sampling;
    const sel = selection;
    if (disposed || current === undefined || sampleRunning) return;
    const ids = runningIds(sel);
    if (ids.length === 0) {
      // No command runs, and nothing is sampled.
      if (stats !== undefined) {
        stats = undefined;
        emit();
      }
      return;
    }
    sampleRunning = true;
    const answer = await gateway.stats(ids).then(
      (lines) => ({ lines }),
      (error: unknown) => ({ error }),
    );
    sampleRunning = false;
    if (disposed || sampling !== current || selection !== sel) return;
    if ('error' in answer) {
      keepError('stats', answer.error); // the samples stay
      emit();
      return;
    }
    errors.delete('stats');
    const atMs = now();
    const next: Record<string, StatsPair> = {};
    for (const line of answer.lines) {
      const latest = parseStatsLine(line, atMs);
      if (latest === null) {
        skippedStatsLines += 1; // NFR-7
        continue;
      }
      const previous = stats?.[latest.containerId]?.latest;
      next[latest.containerId] = previous === undefined ? { latest } : { previous, latest };
    }
    stats = Object.keys(next).length === 0 ? undefined : next;
    emit();
  }

  function startStats(): void {
    if (disposed || sampling !== undefined) return;
    sampling = { timer: setInterval(() => void sample(), STATS_INTERVAL_MS) };
    void sample();
  }

  function stopStats(): void {
    if (sampling === undefined) return;
    clearInterval(sampling.timer);
    sampling = undefined;
    // Nothing shows the stats any more, nor their error.
    const hadError = errors.delete('stats');
    if (stats === undefined && !hadError) return;
    stats = undefined;
    emit();
  }

  function dispose(): void {
    disposed = true;
    listStream?.close();
    stopSelection(selection);
    clearInterval(sampling?.timer);
    sampling = undefined;
    listeners.clear();
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    start,
    select,
    showLogs,
    hideLogs,
    startStats,
    stopStats,
    dispose,
  };
}
