// @vitest-environment node
import { readFileSync, statSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The packaging files live at the repository root, two levels above this file.
const repoRoot = new URL('../../', import.meta.url);

function repoPath(relative: string): string {
  return fileURLToPath(new URL(relative, repoRoot));
}

function readRepoFile(relative: string): string {
  return readFileSync(repoPath(relative), 'utf8');
}

function isRepoFile(relative: string): boolean {
  return statSync(repoPath(relative), { throwIfNoEntry: false })?.isFile() === true;
}

// Spec §9: the icon and the screenshots are served from the main branch of the repository.
const RAW_MAIN = 'https://raw.githubusercontent.com/azeexmachina/why-wont-it-start/main/';

/** The version being released (spec §9). */
function packageVersion(): string {
  return (JSON.parse(readRepoFile('ui/package.json')) as { version: string }).version;
}

/** The newest version in CHANGELOG.md: the first `## ` heading that names one, such as `## [0.1.0] - 2026-12-16`. */
function newestChangelogVersion(): string | undefined {
  if (!isRepoFile('CHANGELOG.md')) return undefined;
  return /^## \[?(\d+\.\d+\.\d+)\]?/m.exec(readRepoFile('CHANGELOG.md'))?.[1];
}

// Spec §9: the labels `docker extension validate` requires on the image.
const REQUIRED_LABELS = [
  'org.opencontainers.image.title',
  'org.opencontainers.image.description',
  'org.opencontainers.image.vendor',
  'com.docker.desktop.extension.api.version',
  'com.docker.desktop.extension.icon',
  'com.docker.extension.screenshots',
  'com.docker.extension.detailed-description',
  'com.docker.extension.publisher-url',
  'com.docker.extension.changelog',
];

// `build.outDir` in vite.config.ts: where `npm run build` writes the UI.
const VITE_OUT_DIR = 'build';

interface Metadata {
  icon?: unknown;
  ui?: { 'dashboard-tab'?: { title?: unknown; root?: unknown; src?: unknown } };
}

function readMetadata(): Metadata {
  return JSON.parse(readRepoFile('metadata.json')) as Metadata;
}

// A small Dockerfile reader: just enough to check stages, labels and copies.

interface Instruction {
  keyword: string; // upper case, e.g. COPY
  args: string;
  workdir: string; // the WORKDIR in effect for this instruction
}

interface Stage {
  name?: string;
  instructions: Instruction[];
}

/** Joins `\` continuations and drops comments and blank lines. */
function logicalLines(text: string): string[] {
  const lines: string[] = [];
  let current = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (line.trimStart().startsWith('#') || line.trim() === '') continue;
    if (line.endsWith('\\')) {
      current += line.slice(0, -1);
      continue;
    }
    lines.push((current + line).trim());
    current = '';
  }
  if (current.trim() !== '') lines.push(current.trim());
  return lines;
}

function parseDockerfile(text: string): Stage[] {
  const stages: Stage[] = [];
  let workdir = '/';
  for (const line of logicalLines(text)) {
    const [, word, args] = /^(\S+)\s*(.*)$/s.exec(line)!;
    const keyword = word.toUpperCase();
    if (keyword === 'FROM') {
      // FROM [--platform=…] <image> [AS <name>]; base images are assumed to start in /.
      const name = /\sas\s+(\S+)\s*$/i.exec(args)?.[1];
      stages.push({ name, instructions: [] });
      workdir = '/';
      continue;
    }
    if (keyword === 'WORKDIR') workdir = posix.resolve(workdir, args);
    stages.at(-1)?.instructions.push({ keyword, args, workdir });
  }
  return stages;
}

function unquote(text: string): string {
  if (text.startsWith('"')) return text.slice(1, -1).replace(/\\(.)/g, '$1');
  if (text.startsWith("'")) return text.slice(1, -1);
  return text;
}

function labelsOf(stage: Stage): Map<string, string> {
  const labels = new Map<string, string>();
  for (const { keyword, args } of stage.instructions) {
    if (keyword !== 'LABEL') continue;
    for (const [, key, value] of args.matchAll(/([^\s=]+)=("(?:[^"\\]|\\.)*"|'[^']*'|\S+)/g)) {
      labels.set(unquote(key), unquote(value));
    }
  }
  return labels;
}

interface Copy {
  fromStage?: number; // index of the stage named by --from; -1 for an outside image
  sources: string[];
  dest: string; // absolute, as resolved against the WORKDIR
}

function copiesOf(stage: Stage, stages: Stage[]): Copy[] {
  return stage.instructions
    .filter(({ keyword }) => keyword === 'COPY')
    .map(({ args, workdir }) => {
      const words: string[] = args.startsWith('[')
        ? (JSON.parse(args) as string[])
        : args.split(/\s+/);
      const flags = words.filter((word) => word.startsWith('--'));
      const paths = words.filter((word) => !word.startsWith('--'));
      const from = flags.find((flag) => flag.startsWith('--from='))?.slice('--from='.length);
      const dest = paths.pop() ?? '';
      if (from === undefined) return { sources: paths, dest: posix.resolve(workdir, dest) };
      // --from names a stage (case-insensitively) or gives its index.
      const fromStage = /^\d+$/.test(from)
        ? Number(from)
        : stages.findIndex(({ name }) => name?.toLowerCase() === from.toLowerCase());
      // With --from, sources are read from the root of that stage, not from its WORKDIR.
      const sources = paths.map((path) => posix.resolve('/', path));
      return { fromStage, sources, dest: posix.resolve(workdir, dest) };
    });
}

function isViteBuild({ keyword, args }: Instruction): boolean {
  return keyword === 'RUN' && /\bnpm run build\b/.test(args);
}

describe('extension packaging', () => {
  it('[NFR-8] metadata.json declares a dashboard tab with root "/ui" and src "index.html"', () => {
    const metadata = readMetadata();

    expect(metadata.ui?.['dashboard-tab']).toMatchObject({ root: '/ui', src: 'index.html' });
  });

  it('[NFR-8] metadata.json points to an icon file that exists', () => {
    const { icon } = readMetadata();

    expect(icon).toEqual(expect.any(String));
    expect(statSync(repoPath(icon as string), { throwIfNoEntry: false })?.isFile()).toBe(true);
  });

  it('[NFR-8] the Dockerfile declares every required extension label', () => {
    // Labels only reach the image from its final stage.
    const finalStage = parseDockerfile(readRepoFile('Dockerfile')).at(-1);
    expect(finalStage).toBeDefined();
    const labels = labelsOf(finalStage!);

    const missing = REQUIRED_LABELS.filter((name) => !labels.get(name)?.trim());

    expect(missing).toEqual([]);
  });

  it('[NFR-8] the Dockerfile copies the Vite build into /ui', () => {
    const stages = parseDockerfile(readRepoFile('Dockerfile'));
    const builderIndex = stages.findIndex(({ instructions }) => instructions.some(isViteBuild));
    expect(builderIndex, 'a stage runs "npm run build"').toBeGreaterThanOrEqual(0);
    const buildRun = stages[builderIndex].instructions.find(isViteBuild)!;
    const buildDir = posix.resolve(buildRun.workdir, VITE_OUT_DIR);

    expect(copiesOf(stages.at(-1)!, stages)).toContainEqual({
      fromStage: builderIndex,
      sources: [buildDir],
      dest: '/ui',
    });
  });

  it('[NFR-8] the icon and screenshot labels name files on the main branch of the repository', () => {
    const labels = labelsOf(parseDockerfile(readRepoFile('Dockerfile')).at(-1)!);
    const screenshots = JSON.parse(labels.get('com.docker.extension.screenshots') ?? '[]') as { url?: unknown }[];
    expect(screenshots, 'the screenshots label lists at least one').not.toEqual([]);
    const urls = [labels.get('com.docker.desktop.extension.icon'), ...screenshots.map(({ url }) => url)];

    const broken = urls.filter(
      (url) => typeof url !== 'string' || !url.startsWith(RAW_MAIN) || !isRepoFile(url.slice(RAW_MAIN.length)),
    );

    expect(broken).toEqual([]);
  });

  it('[NFR-8] the newest entry of CHANGELOG.md is the version in ui/package.json', () => {
    expect(newestChangelogVersion(), 'the newest version in CHANGELOG.md').toBe(packageVersion());
  });

  it('[NFR-8] the changelog label describes the version in ui/package.json', () => {
    const labels = labelsOf(parseDockerfile(readRepoFile('Dockerfile')).at(-1)!);
    const changelog = labels.get('com.docker.extension.changelog') ?? '';

    expect(/\d+\.\d+\.\d+/.exec(changelog)?.[0], 'the version in the changelog label').toBe(packageVersion());
  });
});
