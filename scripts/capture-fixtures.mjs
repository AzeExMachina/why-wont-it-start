// Records real Docker output from a demo stack (spec §10) into ui/src/test/fixtures/<set>/,
// so the tests run on what Docker really prints (ADR-0006, NFR-9).
//
//   node scripts/capture-fixtures.mjs [--set wwis-demo|wwis-net] [--wait <seconds>] [--down]
//
//   --set   the fixture set to capture (default wwis-demo):
//             wwis-demo  demo/compose.yaml, plus one plain and one one-off container; also writes the empty set
//             wwis-net   demo/networks.yaml, the networks demo
//   --wait  seconds the demo runs before the output is recorded (default 75)
//   --down  take the demo stack down at the end
//
// Docker is called with argument arrays and no shell, so nothing needs quoting.
// The fixtures go into a public repository: local paths and environment values
// are removed before anything is written, the same way for every set.

import { execFile, spawn } from 'node:child_process';
import { mkdir, open, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const fixturesDir = join(repoRoot, 'ui', 'src', 'test', 'fixtures');

/**
 * The fixture sets this script captures: each names its Compose file, its project and its output folder
 * (ui/src/test/fixtures/<dir>/). Only wwis-demo adds a plain container and a one-off container (FR-P2).
 */
const SETS = {
  'wwis-demo': { composeFile: 'demo/compose.yaml', project: 'wwis-demo', dir: 'wwis-demo', extraContainers: true },
  'wwis-net': { composeFile: 'demo/networks.yaml', project: 'wwis-net', dir: 'wwis-net', extraContainers: false },
};
const PLAIN = 'wwis-plain';
const ONEOFF = 'wwis-oneoff';

// Compose labels whose values are local paths.
const PATH_LABELS = [
  'com.docker.compose.project.working_dir',
  'com.docker.compose.project.config_files',
  'com.docker.compose.project.environment_file',
];
const REDACTED = '/redacted';
// A path label and its JSON string value, as they appear in an event line.
const PATH_LABEL_IN_JSON = new RegExp(
  `("(?:${PATH_LABELS.map((name) => name.replaceAll('.', '\\.')).join('|')})":)"(?:[^"\\\\]|\\\\.)*"`,
  'g',
);

const execFileAsync = promisify(execFile);

/** Runs `docker <args>` from the repository root. A failure throws, unless `allowFailure` is set. */
async function docker(args, { allowFailure = false } = {}) {
  try {
    const { stdout, stderr } = await execFileAsync('docker', args, {
      cwd: repoRoot,
      maxBuffer: 256 * 1024 * 1024,
    });
    return { stdout, stderr };
  } catch (error) {
    // A number is docker's exit code; anything else (such as ENOENT) means docker didn't run.
    if (!allowFailure || typeof error.code !== 'number') throw error;
    return { stdout: error.stdout ?? '', stderr: error.stderr ?? '' };
  }
}

/**
 * Writes `docker logs --tail 50 --timestamps <id>` to a file. Docker prints the
 * container's stdout and stderr on its own two streams; both go to the same file,
 * so the lines stay in the order Docker gives them.
 */
async function writeLogs(id, path) {
  const file = await open(path, 'w');
  try {
    const child = spawn('docker', ['logs', '--tail', '50', '--timestamps', id], {
      cwd: repoRoot,
      stdio: ['ignore', file.fd, file.fd],
    });
    const code = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    if (code !== 0) throw new Error(`docker logs ${id} exited with code ${code}`);
  } finally {
    await file.close();
  }
}

/**
 * Streams `docker events --since <sinceSec>` until `stop()`. The daemon keeps only its
 * last ~256 events, and healthchecks fill that within a minute, so asking afterwards
 * with `--until` loses the early events: the window is recorded live instead.
 */
function recordEvents(sinceSec) {
  const child = spawn(
    'docker',
    ['events', '--since', String(sinceSec), '--filter', 'type=container', '--format', '{{json .}}'],
    { cwd: repoRoot, stdio: ['ignore', 'pipe', 'inherit'] },
  );
  let text = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    text += chunk;
  });
  const closed = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  return {
    /** Ends the stream and gives what it printed; safe to call more than once. */
    async stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await closed;
      return text;
    },
  };
}

function lines(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

function asLines(items) {
  return items.length === 0 ? '' : `${items.join('\n')}\n`;
}

/** Edits the line as text, so the rest stays exactly as Docker wrote it (timeNano doesn't fit a JS number). */
function redactEventLine(line) {
  return line.replace(PATH_LABEL_IN_JSON, `$1"${REDACTED}"`);
}

function redactContainer(container) {
  const labels = container.Config?.Labels;
  if (labels) {
    for (const name of PATH_LABELS) if (name in labels) labels[name] = REDACTED;
  }
  if (container.Config?.Env) {
    container.Config.Env = container.Config.Env.filter((entry) => entry.startsWith('PATH='));
  }
  return container;
}

/** `<service>-<n>` for a container that `compose up` created; the container name for the others. */
function logName(container) {
  const labels = container.Config?.Labels ?? {};
  const service = labels['com.docker.compose.service'];
  if (service && labels['com.docker.compose.oneoff'] !== 'True') {
    return `${service}-${labels['com.docker.compose.container-number']}`;
  }
  return container.Name.replace(/^\//, '');
}

/** Writes the set's folder: the project's containers, and `extraIds` (the plain container of wwis-demo). */
async function writeSet(set, { extraIds, composeUp, eventsText, sinceSec, untilSec }) {
  const projectIds = lines(
    (await docker(['ps', '-a', '-q', '--no-trunc', '--filter', `label=com.docker.compose.project=${set.project}`]))
      .stdout,
  );
  const ids = [...projectIds, ...extraIds];
  const captured = new Set(ids);

  // Other containers on this machine must not end up in the fixtures.
  const events = lines(eventsText)
    .filter((line) => captured.has(JSON.parse(line).Actor?.ID))
    .map(redactEventLine);

  const inspectText = (await docker(['inspect', ...ids])).stdout;
  // JSON.parse would round such a number, and the fixture would no longer be what Docker printed.
  if (/[:[,]\s*-?\d{16,}\s*[,}\]\r\n]/.test(inspectText)) {
    throw new Error('docker inspect printed a number too large to copy exactly');
  }
  const containers = JSON.parse(inspectText).map(redactContainer);

  const runningIds = containers.filter(({ State }) => State.Running).map(({ Id }) => Id);
  const stats =
    runningIds.length === 0
      ? []
      : lines((await docker(['stats', '--no-stream', '--format', '{{json .}}', ...runningIds])).stdout);

  const dockerVersion = JSON.parse((await docker(['version', '--format', '{{json .}}'])).stdout);

  const dir = join(fixturesDir, set.dir);
  await rm(dir, { recursive: true, force: true });
  await mkdir(join(dir, 'logs'), { recursive: true });
  await writeFile(join(dir, 'ids.txt'), asLines(ids));
  await writeFile(join(dir, 'events.jsonl'), asLines(events));
  await writeFile(join(dir, 'inspect.json'), `${JSON.stringify(containers, null, 4)}\n`);
  await writeFile(join(dir, 'stats.jsonl'), asLines(stats));
  await writeFile(join(dir, 'compose-up.txt'), composeUp);
  for (const container of containers) {
    await writeLogs(container.Id, join(dir, 'logs', `${logName(container)}.txt`));
  }
  const meta = { sinceSec, untilSec, dockerVersion, capturedAt: new Date().toISOString() };
  await writeFile(join(dir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`);
  console.log(`Wrote ${dir}: ${ids.length} containers, ${events.length} events`);
}

/** The `empty` set: no containers and no events, for empty-state tests. */
async function writeEmptySet() {
  const dir = join(fixturesDir, 'empty');
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'ids.txt'), '');
  await writeFile(join(dir, 'events.jsonl'), '');
  await writeFile(join(dir, 'inspect.json'), '[]\n');
  await writeFile(join(dir, 'stats.jsonl'), '');
  console.log(`Wrote ${dir}`);
}

const { values } = parseArgs({
  options: {
    set: { type: 'string', default: 'wwis-demo' },
    wait: { type: 'string', default: '75' },
    down: { type: 'boolean', default: false },
  },
});
const set = Object.hasOwn(SETS, values.set) ? SETS[values.set] : undefined;
if (set === undefined) throw new Error(`--set takes one of: ${Object.keys(SETS).join(', ')}`);
const waitSec = Number(values.wait);
if (!Number.isFinite(waitSec) || waitSec < 0) throw new Error('--wait takes a number of seconds');
const COMPOSE = ['compose', '-f', set.composeFile];

console.log(`Taking down ${set.project} and what an earlier capture left behind`);
await docker([...COMPOSE, 'down', '-v', '--remove-orphans']);
if (set.extraContainers) await docker(['rm', '-f', PLAIN, ONEOFF], { allowFailure: true });
const sinceSec = Math.floor(Date.now() / 1000);
const events = recordEvents(sinceSec);

try {
  const extraIds = [];
  if (set.extraContainers) {
    console.log(`Starting ${PLAIN}`);
    extraIds.push((await docker(['run', '-d', '--name', PLAIN, 'busybox:1.36', 'sleep', '600'])).stdout.trim());
  }
  console.log(`Starting ${set.project} (compose up may report errors: the demos are meant to fail)`);
  const up = await docker([...COMPOSE, 'up', '-d'], { allowFailure: true });

  if (set.extraContainers) {
    console.log(`Creating the one-off container ${ONEOFF}`);
    await docker([...COMPOSE, 'run', '-d', '--name', ONEOFF, 'oneshot']);
  }

  console.log(`Waiting ${waitSec} s`);
  await new Promise((resolve) => setTimeout(resolve, waitSec * 1000));
  const untilSec = Math.ceil(Date.now() / 1000);
  const eventsText = await events.stop();

  await writeSet(set, { extraIds, composeUp: up.stderr, eventsText, sinceSec, untilSec });
} finally {
  await events.stop();
  if (set.extraContainers) {
    console.log(`Removing ${PLAIN} and ${ONEOFF}`);
    await docker(['rm', '-f', PLAIN, ONEOFF], { allowFailure: true });
  }
  if (values.down) await docker([...COMPOSE, 'down', '-v']);
}

if (set.extraContainers) await writeEmptySet();
