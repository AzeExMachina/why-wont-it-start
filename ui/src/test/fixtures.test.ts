// @vitest-environment node
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The fixture sets that scripts/capture-fixtures.mjs writes next to this file.
const fixturesDir = fileURLToPath(new URL('./fixtures/', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

const PROJECT = 'com.docker.compose.project';
const SERVICE = 'com.docker.compose.service';
const NUMBER = 'com.docker.compose.container-number';
const ONEOFF = 'com.docker.compose.oneoff';
const WORKING_DIR = 'com.docker.compose.project.working_dir';
const REDACTED_LABELS = [
  WORKING_DIR,
  'com.docker.compose.project.config_files',
  'com.docker.compose.project.environment_file',
];

// Spec §10: the services of demo/compose.yaml, in alphabetical order.
const DEMO_SERVICES = ['admin', 'api', 'cache', 'db', 'docs', 'hog', 'oneshot', 'web', 'worker'];

// Only the fields these checks read.
interface InspectItem {
  Id: string;
  Name: string;
  State: { Running: boolean };
  Config: { Labels: Record<string, string> | null; Env: string[] | null };
}

interface EventLine {
  Type: string;
  Actor: { ID: string; Attributes?: Record<string, string> };
}

interface StatsLine {
  ID: string;
}

interface Meta {
  sinceSec: number;
  untilSec: number;
  dockerVersion: unknown;
  capturedAt: string;
}

function fixturePath(set: string, file: string): string {
  return join(fixturesDir, set, file);
}

function readFixture(set: string, file: string): string {
  const path = fixturePath(set, file);
  expect(existsSync(path), `${set}/${file} exists`).toBe(true);
  return readFileSync(path, 'utf8');
}

function readJsonLines<T>(set: string, file: string): T[] {
  return readFixture(set, file)
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as T);
}

function readIds(): string[] {
  return readFixture('wwis-demo', 'ids.txt')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

function readInspect(): InspectItem[] {
  return JSON.parse(readFixture('wwis-demo', 'inspect.json')) as InspectItem[];
}

function readEvents(): EventLine[] {
  return readJsonLines<EventLine>('wwis-demo', 'events.jsonl');
}

function labelsOf(container: InspectItem): Record<string, string> {
  return container.Config.Labels ?? {};
}

/** A container that `docker compose up` created for a service (not `run`, not plain `docker run`). */
function isServiceContainer(container: InspectItem): boolean {
  const labels = labelsOf(container);
  return labels[PROJECT] === 'wwis-demo' && labels[ONEOFF] !== 'True';
}

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

/** Lower case, with every run of backslashes as one `/`, so `C:\\Users` and `C:/Users` read the same. */
function normalizePaths(text: string): string {
  return text.replace(/\\+/g, '/').toLowerCase();
}

/** Local paths in the text: this machine's home folder and checkout, and any home or drive path. */
function localPathsIn(text: string): string[] {
  const normalized = normalizePaths(text);
  const thisMachine = [homedir(), repoRoot, basename(repoRoot)]
    .map((path) => normalizePaths(path).replace(/\/$/, ''))
    .filter((path) => normalized.includes(path));
  const anyMachine = [
    /\/users\/[^/\s"]+/g, // macOS and Windows home folders
    /\/home\/[^/\s"]+/g, // Linux home folders
    /(?<![a-z0-9])[a-z]:\/(?!\/)/g, // Windows drive paths, but not the "s://" of a URL
  ].flatMap((pattern) => normalized.match(pattern) ?? []);
  return [...thisMachine, ...anyMachine];
}

describe('recorded fixtures: wwis-demo', () => {
  it('[NFR-9] the wwis-demo set has every file the capture writes', () => {
    const files = ['ids.txt', 'events.jsonl', 'inspect.json', 'stats.jsonl', 'compose-up.txt', 'meta.json'];
    const missing = files.filter((file) => !existsSync(fixturePath('wwis-demo', file)));
    const logs = statSync(fixturePath('wwis-demo', 'logs'), { throwIfNoEntry: false });

    expect(missing).toEqual([]);
    expect(logs?.isDirectory(), 'wwis-demo/logs/ exists').toBe(true);
  });

  it('[NFR-9] captures the 9 demo services, one plain container and one one-off container', () => {
    const ids = readIds();
    const containers = readInspect();

    expect(new Set(ids).size, 'ids.txt has no duplicates').toBe(ids.length);
    expect(new Set(containers.map(({ Id }) => Id))).toEqual(new Set(ids));
    expect(containers.filter(isServiceContainer).map((c) => labelsOf(c)[SERVICE]).sort()).toEqual(
      DEMO_SERVICES,
    );
    expect(containers.filter((c) => labelsOf(c)[ONEOFF] === 'True').map(({ Name }) => Name)).toEqual([
      '/wwis-oneoff',
    ]);
    expect(containers.filter((c) => labelsOf(c)[PROJECT] === undefined).map(({ Name }) => Name)).toEqual([
      '/wwis-plain',
    ]);
  });

  it('[NFR-9] events.jsonl holds events of every captured container and of no other', () => {
    const ids = new Set(readIds());
    const events = readEvents();

    expect(events.filter(({ Type, Actor }) => Type !== 'container' || !ids.has(Actor.ID))).toEqual([]);
    // Every container was created inside the capture window, so each has at least its create event.
    expect(new Set(events.map(({ Actor }) => Actor.ID))).toEqual(ids);
  });

  it('[NFR-9] replaces the Compose path labels with /redacted in inspect.json and events.jsonl', () => {
    const labelSets = [
      ...readInspect().map(labelsOf),
      ...readEvents().map(({ Actor }) => Actor.Attributes ?? {}),
    ];
    const found = labelSets.flatMap((labels) =>
      REDACTED_LABELS.filter((name) => name in labels).map((name) => ({ name, value: labels[name] })),
    );

    expect(found.map(({ name }) => name), 'Compose sets the working_dir label').toContain(WORKING_DIR);
    expect(found.filter(({ value }) => value !== '/redacted')).toEqual([]);
  });

  it("[NFR-9] keeps only PATH in each container's environment", () => {
    const containers = readInspect();
    const env = (container: InspectItem) => container.Config.Env ?? [];
    // Names only, so a failure doesn't print the values.
    const extra = containers.flatMap((c) =>
      env(c)
        .filter((entry) => !entry.startsWith('PATH='))
        .map((entry) => `${c.Name}: ${entry.split('=')[0]}`),
    );
    const withoutPath = containers.filter((c) => !env(c).some((entry) => entry.startsWith('PATH=')));

    expect(extra).toEqual([]);
    expect(withoutPath.map(({ Name }) => Name)).toEqual([]);
  });

  it('[NFR-9] stats.jsonl has one sample for each running container', () => {
    const running = readInspect()
      .filter(({ State }) => State.Running)
      .map(({ Id }) => Id);
    const samples = readJsonLines<StatsLine>('wwis-demo', 'stats.jsonl');
    // `docker stats` may give the short id: match it to the full one.
    const sampled = samples.map(({ ID }) => running.find((id) => id.startsWith(ID)) ?? ID);

    expect(running.length).toBeGreaterThan(0);
    expect(sampled.sort()).toEqual([...running].sort());
  });

  it('[NFR-9] has a log file for every captured container, named <service>-<n> for service containers', () => {
    const containers = readInspect();
    const logs = filesUnder(fixturePath('wwis-demo', 'logs')).map((path) => basename(path));
    const serviceLogs = containers
      .filter(isServiceContainer)
      .map((c) => `${labelsOf(c)[SERVICE]}-${labelsOf(c)[NUMBER]}.txt`);

    expect(logs).toEqual(expect.arrayContaining(serviceLogs));
    expect(logs).toHaveLength(containers.length);
  });

  it('[NFR-9] meta.json records the capture window, the Docker version and the capture date', () => {
    const meta = JSON.parse(readFixture('wwis-demo', 'meta.json')) as Meta;

    expect(meta.sinceSec).toEqual(expect.any(Number));
    expect(meta.untilSec).toBeGreaterThan(meta.sinceSec);
    expect(meta.dockerVersion).toMatchObject({ Client: expect.any(Object), Server: expect.any(Object) });
    expect(Number.isNaN(Date.parse(meta.capturedAt)), 'capturedAt is a date').toBe(false);
  });
});

describe('recorded fixtures: empty', () => {
  it('[NFR-9] the empty set has no containers and no events', () => {
    expect(readFixture('empty', 'ids.txt').trim()).toBe('');
    expect(readFixture('empty', 'events.jsonl').trim()).toBe('');
    expect(JSON.parse(readFixture('empty', 'inspect.json'))).toEqual([]);
    expect(readFixture('empty', 'stats.jsonl').trim()).toBe('');
  });
});

describe('recorded fixtures: every set', () => {
  it('[NFR-9] no fixture file contains a local path', () => {
    const files = filesUnder(fixturesDir);
    const leaks = files.flatMap((file) =>
      localPathsIn(readFileSync(file, 'utf8')).map((path) => `${relative(fixturesDir, file)}: ${path}`),
    );

    expect(files.length, 'the capture has written fixture files').toBeGreaterThan(0);
    expect(leaks).toEqual([]);
  });
});
