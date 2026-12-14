import { describe, expect, it } from 'vitest';
import { demo, eventsOf, handWritten, ruleContext } from '../../../test/demoStack';
import type { ContainerInfo, DockerEvent, Finding } from '../../types';
import { crashLoop } from './crashLoop';
import { exitedWithError } from './exitedWithError';
import { outOfMemory } from './outOfMemory';
import { portConflict } from './portConflict';

/** The error Docker reports when a container's command doesn't exist (exit code 127). */
const COMMAND_NOT_FOUND =
  'failed to create task for container: failed to create shim task: OCI runtime create failed: runc create failed: ' +
  'unable to start container process: error during container init: exec: "nginx": executable file not found in $PATH: unknown';

/** The finding, which the test needs the rule to give. */
function found(finding: Finding | null): Finding {
  if (finding === null) throw new Error('expected a finding, got null');
  return finding;
}

/** oneshot's create, start and die events in the capture. */
function oneshotEvents(): [DockerEvent, DockerEvent, DockerEvent] {
  const events = eventsOf(demo('oneshot'));
  expect(events.map(({ kind }) => kind)).toEqual(['create', 'start', 'die']);
  const [create, start, die] = events;
  return [create, start, die];
}

describe('exitedWithError', () => {
  it('[FR-D7] oneshot exited with code 2; not reported again when D1, D3 or D4 already covers the container (web, which lost the port, has exit code 128)', () => {
    const oneshot = demo('oneshot');
    const [, , die] = oneshotEvents();
    const web = demo('web');
    const worker = demo('worker');
    const hog = demo('hog');

    // Spec §10 S9: oneshot exits once with code 2 and isn't restarted.
    expect(oneshot).toMatchObject({ status: 'exited', exitCode: 2, restarting: false });
    expect(exitedWithError(ruleContext(oneshot))).toEqual({
      ruleId: 'FR-D7',
      severity: 'error',
      service: 'oneshot',
      containerId: oneshot.id,
      title: 'oneshot exited with code 2',
      explanation: "oneshot stopped with an error and isn't restarted.",
      nextStep: 'Read the error in the logs.',
      evidence: [{ label: 'Exit code', value: '2 — misuse / usage error' }],
      rootCause: false,
      sinceMs: die.timeMs,
    });
    // With its events lost (A4), backfill's exited span starts at FinishedAt.
    expect(exitedWithError(ruleContext(oneshot, { events: [] }))).toMatchObject({
      ruleId: 'FR-D7',
      sinceMs: oneshot.finishedMs,
    });

    // A7: web never started, Docker set exit code 128, and FR-D3 reports the port conflict.
    expect(web).toMatchObject({ status: 'created', exitCode: 128 });
    expect(portConflict(ruleContext(web))).not.toBeNull();
    expect(exitedWithError(ruleContext(web))).toBeNull();
    // worker's last exit code is 1 (FR-D1), hog's 137 (FR-D4).
    expect(crashLoop(ruleContext(worker))).not.toBeNull();
    expect(exitedWithError(ruleContext(worker))).toBeNull();
    expect(outOfMemory(ruleContext(hog))).not.toBeNull();
    expect(exitedWithError(ruleContext(hog))).toBeNull();
  });

  it('[FR-D7] without the finding of D1, D3 or D4, the same containers are reported', () => {
    const web: ContainerInfo = { ...demo('web'), error: undefined };
    const [webCreate] = eventsOf(web);
    // worker after two runs, restarted twice: not a crash loop yet.
    const worker: ContainerInfo = { ...demo('worker'), restartCount: 2 };
    const workerTwoRuns = eventsOf(worker).slice(0, 5);
    const workerLastDie = workerTwoRuns[4];
    // hog without the out-of-memory report: its exit code 137 doesn't point to memory.
    const hog: ContainerInfo = { ...demo('hog'), oomKilled: false };
    const hogWithoutOom = eventsOf(hog).filter(({ kind }) => kind !== 'oom');
    const hogDie = hogWithoutOom[2];

    expect(workerTwoRuns.map(({ kind }) => kind)).toEqual(['create', 'start', 'die', 'start', 'die']);
    expect(hogWithoutOom.map(({ kind }) => kind)).toEqual(['create', 'start', 'die']);
    expect(portConflict(ruleContext(web))).toBeNull();
    expect(crashLoop(ruleContext(worker, { events: workerTwoRuns }))).toBeNull();
    expect(outOfMemory(ruleContext(hog, { events: hogWithoutOom }))).toBeNull();

    expect(exitedWithError(ruleContext(web))).toEqual({
      ruleId: 'FR-D7',
      severity: 'error',
      service: 'web',
      containerId: web.id,
      title: "web couldn't start (exit code 128)",
      explanation: "Docker couldn't start web.",
      nextStep: 'Read the error in the logs.',
      evidence: [{ label: 'Exit code', value: '128 — exited with code 128' }],
      rootCause: false,
      sinceMs: webCreate.timeMs,
    });
    expect(exitedWithError(ruleContext(worker, { events: workerTwoRuns }))).toMatchObject({
      title: 'worker exited with code 1',
      explanation: "worker stopped with an error and isn't restarted.",
      evidence: [{ label: 'Exit code', value: '1 — application error' }],
      sinceMs: workerLastDie.timeMs,
    });
    expect(exitedWithError(ruleContext(hog, { events: hogWithoutOom }))).toMatchObject({
      title: 'hog exited with code 137',
      evidence: [{ label: 'Exit code', value: '137 — killed by signal 9 (SIGKILL): docker kill or stop timeout' }],
      sinceMs: hogDie.timeMs,
    });
  });

  it('[FR-D7] a container that never started reports the exit code Docker set, with State.Error', () => {
    const web: ContainerInfo = { ...demo('web'), exitCode: 127, error: COMMAND_NOT_FOUND };
    const [webCreate] = eventsOf(web);
    const oneshot: ContainerInfo = { ...demo('oneshot'), error: 'some error' };

    expect(exitedWithError(ruleContext(web))).toEqual({
      ruleId: 'FR-D7',
      severity: 'error',
      service: 'web',
      containerId: web.id,
      title: "web couldn't start (exit code 127)",
      explanation: "Docker couldn't start web.",
      nextStep: 'Read the error in the logs.',
      evidence: [
        { label: 'Exit code', value: '127 — command not found' },
        { label: 'Error', value: COMMAND_NOT_FOUND },
      ],
      rootCause: false,
      sinceMs: webCreate.timeMs,
    });
    expect(found(exitedWithError(ruleContext(oneshot))).evidence).toEqual([
      { label: 'Exit code', value: '2 — misuse / usage error' },
      { label: 'Error', value: 'some error' },
    ]);
    // api never started either, and Docker left its exit code at 0 (A10).
    expect(demo('api')).toMatchObject({ status: 'created', exitCode: 0 });
    expect(exitedWithError(ruleContext(demo('api')))).toBeNull();
  });

  it('[FR-D7] no finding while the container restarts, after someone stopped it, or once it runs again', () => {
    const oneshot = demo('oneshot');
    const [create, start, die] = oneshotEvents();
    const startAgain = handWritten(die, 'start', 1_000);
    const dieAgain = handWritten(die, 'die', 2_000);
    // docker stop sends kill, die and stop; docker kill sends kill and die.
    const stopped = [create, start, handWritten(die, 'kill', -1, { signal: '15' }), die, handWritten(die, 'stop', 1)];
    const killed = [create, start, handWritten(die, 'kill', -1, { signal: '9' }), die];
    const killedThenRanAgain = [...killed, startAgain, dieAgain];
    const withoutExitCode = [create, start, handWritten(die, 'die', 0, { exitCode: 'unknown' })];

    expect(exitedWithError(ruleContext({ ...oneshot, restarting: true }))).toBeNull();
    expect(exitedWithError(ruleContext(oneshot, { events: stopped }))).toBeNull();
    expect(exitedWithError(ruleContext(oneshot, { events: killed }))).toBeNull();
    // A kill before the last start belongs to an earlier run.
    expect(exitedWithError(ruleContext(oneshot, { events: killedThenRanAgain }))).toMatchObject({
      ruleId: 'FR-D7',
      sinceMs: dieAgain.timeMs,
    });
    // Running again: its current phase isn't an exit.
    expect(exitedWithError(ruleContext(oneshot, { events: [create, start, die, startAgain] }))).toBeNull();
    // A die without an exit code (NFR-7) leaves the container without one.
    expect(withoutExitCode[2].exitCode).toBeUndefined();
    expect(exitedWithError(ruleContext(oneshot, { events: withoutExitCode }))).toBeNull();
  });
});
