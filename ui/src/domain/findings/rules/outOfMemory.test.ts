import { describe, expect, it } from 'vitest';
import { demo, eventsOf, handWritten, ruleContext } from '../../../test/demoStack';
import type { ContainerInfo, DockerEvent, Finding } from '../../types';
import { outOfMemory } from './outOfMemory';

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;
const TiB = 1024 * GiB;

const HOG_TEXTS = {
  ruleId: 'FR-D4',
  severity: 'error',
  service: 'hog',
  title: 'hog ran out of memory',
  explanation: 'hog needed more memory than it may use, so the kernel killed its process.',
  nextStep: 'Raise the memory limit (mem_limit) or fix the memory use.',
  rootCause: false,
} as const;

const LIMIT_16_MIB = { label: 'Memory limit', value: '16 MiB' };
const EXIT_137 = { label: 'Exit code', value: '137 — killed by signal 9 (SIGKILL): out of memory' };

/** The finding, which the test needs the rule to give. */
function found(finding: Finding | null): Finding {
  if (finding === null) throw new Error('expected a finding, got null');
  return finding;
}

/** hog's event of this kind in the capture. */
function hogEvent(kind: DockerEvent['kind']): DockerEvent {
  const event = eventsOf(demo('hog')).find((candidate) => candidate.kind === kind);
  if (event === undefined) throw new Error(`hog should have a ${kind} event`);
  return event;
}

/** hog as if docker inspect didn't report the out-of-memory kill. */
function hogWithoutOomKilled(): ContainerInfo {
  return { ...demo('hog'), oomKilled: false };
}

describe('outOfMemory', () => {
  it('[FR-D4] hog is out of memory, with the 16 MiB limit in the evidence', () => {
    const hog = demo('hog');

    // mem_limit: 16m (spec §10); Docker reports the kill and sends oom before die (A9).
    expect(hog).toMatchObject({ oomKilled: true, memoryLimitBytes: 16 * MiB, exitCode: 137 });
    expect(eventsOf(hog).map(({ kind }) => kind)).toEqual(['create', 'start', 'oom', 'die']);
    expect(outOfMemory(ruleContext(hog))).toEqual({
      ...HOG_TEXTS,
      containerId: hog.id,
      evidence: [LIMIT_16_MIB, EXIT_137],
      sinceMs: hogEvent('oom').timeMs,
    });
  });

  it('[FR-D4] an oom event is enough even if OOMKilled is false', () => {
    const hog = hogWithoutOomKilled();
    const [create, start, oom] = eventsOf(hog);

    expect(outOfMemory(ruleContext(hog))).toEqual({
      ...HOG_TEXTS,
      containerId: hog.id,
      evidence: [LIMIT_16_MIB, EXIT_137],
      sinceMs: oom.timeMs,
    });
    // A process inside the container was killed, and the container still runs: there is no exit code.
    const running: ContainerInfo = { ...hog, status: 'running', exitCode: 0, finishedMs: undefined };
    expect(outOfMemory(ruleContext(running, { events: [create, start, oom] }))).toEqual({
      ...HOG_TEXTS,
      containerId: hog.id,
      evidence: [LIMIT_16_MIB],
      sinceMs: oom.timeMs,
    });
  });

  it('[FR-D4] an oom event before the last start is not enough: the container runs again', () => {
    const startedAgain = handWritten(hogEvent('die'), 'start', 1000);

    expect(outOfMemory(ruleContext(hogWithoutOomKilled(), { events: [...eventsOf(demo('hog')), startedAgain] }))).toBeNull();
  });

  it('[FR-D4] OOMKilled is enough without an oom event, and the exit code still says "out of memory"', () => {
    const hog = demo('hog');
    const die = hogEvent('die');
    if (hog.finishedMs === undefined) throw new Error('hog should have exited');

    // The oom event lost: the die event opens an exited span, which is the start of the problem.
    const withoutOom = eventsOf(hog).filter(({ kind }) => kind !== 'oom');
    expect(outOfMemory(ruleContext(hog, { events: withoutOom }))).toEqual({
      ...HOG_TEXTS,
      containerId: hog.id,
      evidence: [LIMIT_16_MIB, EXIT_137],
      sinceMs: die.timeMs,
    });
    // All its events lost (A4): backfill's oom-killed span starts at FinishedAt.
    expect(outOfMemory(ruleContext(hog, { events: [] }))).toMatchObject({
      evidence: [LIMIT_16_MIB, EXIT_137],
      sinceMs: hog.finishedMs,
    });
    expect(outOfMemory(ruleContext(hogWithoutOomKilled(), { events: withoutOom }))).toBeNull();
  });

  it('[FR-D4] the memory limit is in binary units, rounded down to one decimal, or "no limit"', () => {
    const limit = (memoryLimitBytes: number) =>
      found(outOfMemory(ruleContext({ ...demo('hog'), memoryLimitBytes }))).evidence[0];
    const cases: [number, string][] = [
      [0, 'no limit'],
      [1000, '1000 B'],
      [1023, '1023 B'],
      [1024, '1 KiB'],
      [1536, '1.5 KiB'],
      [16 * MiB, '16 MiB'],
      [1.5 * GiB, '1.5 GiB'],
      [2 * GiB - 1, '1.9 GiB'],
      [TiB, '1 TiB'],
      [2048 * TiB, '2048 TiB'],
    ];

    for (const [bytes, value] of cases) expect(limit(bytes), String(bytes)).toEqual({ label: 'Memory limit', value });
  });
});
