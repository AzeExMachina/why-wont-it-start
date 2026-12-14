import { describe, expect, it } from 'vitest';
import { demo, eventsOf, handWritten, ruleContext } from '../../../test/demoStack';
import type { ContainerInfo, DockerEvent, Finding } from '../../types';
import { crashLoop } from './crashLoop';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The finding, which the test needs the rule to give. */
function found(finding: Finding | null): Finding {
  if (finding === null) throw new Error('expected a finding, got null');
  return finding;
}

/** The container's die events among these events. */
function diesOf(events: DockerEvent[]): DockerEvent[] {
  return events.filter(({ kind }) => kind === 'die');
}

/** worker as if Docker had restarted it only twice, so that only its exits can make it a crash loop. */
function workerRestartedTwice(): ContainerInfo {
  return { ...demo('worker'), restartCount: 2 };
}

/** worker's first events: create, then a start and a die per run, for this many runs. */
function workerRuns(runs: number): DockerEvent[] {
  const events = eventsOf(demo('worker')).slice(0, 1 + 2 * runs);
  expect(events.map(({ kind }) => kind)).toEqual(['create', ...Array<string[]>(runs).fill(['start', 'die']).flat()]);
  return events;
}

describe('crashLoop', () => {
  it('[FR-D1] worker in the fixtures is a crash loop, with exit code 1 and its meaning in the evidence', () => {
    const worker = demo('worker');
    const dies = diesOf(eventsOf(worker));

    // Spec §13 A8: 6 starts and 6 dies with exit code 1, RestartCount 5.
    expect(dies.map(({ exitCode }) => exitCode)).toEqual([1, 1, 1, 1, 1, 1]);
    expect(worker).toMatchObject({ restartCount: 5, exitCode: 1 });
    expect(crashLoop(ruleContext(worker))).toEqual({
      ruleId: 'FR-D1',
      severity: 'error',
      service: 'worker',
      containerId: worker.id,
      title: 'worker keeps crashing',
      explanation: 'worker exits with an error each time it starts.',
      nextStep: 'Read the error in the logs: the process exits right after starting.',
      evidence: [
        { label: 'Exits in the last 5 min', value: '6' },
        { label: 'Restarts', value: '5' },
        { label: 'Last exit code', value: '1 — application error' },
      ],
      rootCause: false,
      sinceMs: dies[0].timeMs,
    });
  });

  it('[FR-D1] two exits in 5 minutes are not a crash loop; three are', () => {
    const worker = workerRestartedTwice();
    const three = workerRuns(3);
    const [first, second] = diesOf(three);

    expect(crashLoop(ruleContext(worker, { events: workerRuns(2) }))).toBeNull();
    expect(crashLoop(ruleContext(worker, { events: three }))).toEqual({
      ruleId: 'FR-D1',
      severity: 'error',
      service: 'worker',
      containerId: worker.id,
      title: 'worker keeps crashing',
      explanation: 'worker exits with an error each time it starts.',
      nextStep: 'Read the error in the logs: the process exits right after starting.',
      evidence: [
        { label: 'Exits in the last 5 min', value: '3' },
        { label: 'Restarts', value: '2' },
        { label: 'Last exit code', value: '1 — application error' },
      ],
      rootCause: false,
      sinceMs: first.timeMs,
    });
    // The window starts 5 minutes before nowMs, that time included.
    expect(crashLoop(ruleContext(worker, { events: three, nowMs: first.timeMs + 5 * MINUTE }))).not.toBeNull();
    expect(crashLoop(ruleContext(worker, { events: three, nowMs: first.timeMs + 5 * MINUTE + 1 }))).toBeNull();
    // An exit after nowMs counts too: Docker's clock and the browser's can differ.
    expect(crashLoop(ruleContext(worker, { events: three, nowMs: second.timeMs }))).not.toBeNull();
  });

  it('[FR-D1] only exits with a non-zero exit code count', () => {
    const worker = workerRestartedTwice();
    const events = workerRuns(3);
    const withCode = (code: string) =>
      events.map((event) => (event.kind === 'die' ? handWritten(event, 'die', 0, { exitCode: code }) : event));
    const cleanExits = withCode('0');
    const noCodes = withCode('unknown');

    expect(diesOf(cleanExits).map(({ exitCode }) => exitCode)).toEqual([0, 0, 0]);
    expect(diesOf(noCodes).map(({ exitCode }) => exitCode)).toEqual([undefined, undefined, undefined]);
    expect(crashLoop(ruleContext(worker, { events: cleanExits }))).toBeNull();
    expect(crashLoop(ruleContext(worker, { events: noCodes }))).toBeNull();
  });

  it('[FR-D1] RestartCount ≥ 3 with a non-zero exit code is a crash loop, even without exits in the last 5 min', () => {
    const worker = demo('worker');
    const lastDie = diesOf(eventsOf(worker)).at(-1);
    if (lastDie === undefined || worker.finishedMs === undefined) throw new Error('worker should have exited');
    const restartsAndLastExit = [
      { label: 'Restarts', value: '5' },
      { label: 'Last exit code', value: '1 — application error' },
    ];

    // An hour later, the exits are out of the window; sinceMs is the start of the last span, the last exit.
    expect(crashLoop(ruleContext(worker, { nowMs: lastDie.timeMs + HOUR }))).toMatchObject({
      ruleId: 'FR-D1',
      evidence: restartsAndLastExit,
      sinceMs: lastDie.timeMs,
    });
    // With its events lost (A4), backfill's exited span starts at FinishedAt.
    expect(crashLoop(ruleContext(worker, { events: [] }))).toMatchObject({
      ruleId: 'FR-D1',
      evidence: restartsAndLastExit,
      sinceMs: worker.finishedMs,
    });
    expect(found(crashLoop(ruleContext({ ...worker, restartCount: 3 }, { events: [] }))).evidence).toEqual([
      { label: 'Restarts', value: '3' },
      { label: 'Last exit code', value: '1 — application error' },
    ]);
    expect(crashLoop(ruleContext({ ...worker, restartCount: 2 }, { events: [] }))).toBeNull();
    // Docker sets the exit code to 0 while the container runs: it crashed at first, then came up.
    const running: ContainerInfo = { ...worker, status: 'running', exitCode: 0, finishedMs: undefined };
    expect(crashLoop(ruleContext(running, { events: [] }))).toBeNull();
  });

  it('[FR-D1] the last exit code says "out of memory" when an oom event came before that exit', () => {
    const events = workerRuns(3);
    const lastDie = events[6];
    const oomKilled = [
      ...events.slice(0, 6),
      handWritten(lastDie, 'oom', -1),
      handWritten(lastDie, 'die', 0, { exitCode: '137' }),
    ];

    expect(found(crashLoop(ruleContext(workerRestartedTwice(), { events: oomKilled }))).evidence).toEqual([
      { label: 'Exits in the last 5 min', value: '3' },
      { label: 'Restarts', value: '2' },
      { label: 'Last exit code', value: '137 — killed by signal 9 (SIGKILL): out of memory' },
    ]);
  });
});
