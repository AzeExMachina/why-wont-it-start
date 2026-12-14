import type { ContainerTimeline, Finding } from '../../types';
import type { Rule, RuleContext } from '../types';
import { crashLoop } from './crashLoop';
import { currentPhaseStart, exitCodeText, finding, isExitWithCode } from './common';
import { outOfMemory } from './outOfMemory';
import { portConflict } from './portConflict';

/** The rules whose finding already covers a container's exit (FR-D7). */
const COVERING: readonly Rule[] = [crashLoop, portConflict, outOfMemory];

/** The exit FR-D7 reads, and whether the container ran before it. */
interface Exit {
  code: number;
  oomKilled: boolean;
  started: boolean;
}

/**
 * The exit code of the last span when the container stopped, or the one Docker set on a container it couldn't start
 * (128 after a port conflict, 127 when the command doesn't exist). Undefined in any other phase.
 */
function exitOf({ container, timeline }: RuleContext): Exit | undefined {
  const last = timeline.spans.at(-1);
  if (isExitWithCode(last)) return { code: last.exitCode, oomKilled: last.phase === 'oom-killed', started: true };
  if (last?.phase === 'created' && container.exitCode !== undefined) {
    return { code: container.exitCode, oomKilled: false, started: false };
  }
  return undefined;
}

/** Whether someone stopped the container: a `kill` or `stop` event after its last `start` (docker stop, docker kill). */
function stoppedOnPurpose({ markers }: ContainerTimeline): boolean {
  const lastStart = markers.findLastIndex(({ kind }) => kind === 'start');
  return markers.some(({ kind }, index) => index > lastStart && (kind === 'kill' || kind === 'stop'));
}

/**
 * FR-D7, exited with error: the container stopped with a non-zero exit code, or Docker couldn't start it, and it isn't
 * restarting, nobody stopped it and FR-D1, FR-D3 and FR-D4 don't report it (spec §7, "Findings").
 */
export function exitedWithError(ctx: RuleContext): Finding | null {
  const exit = exitOf(ctx);
  if (exit === undefined || exit.code === 0 || ctx.container.restarting || stoppedOnPurpose(ctx.timeline)) return null;
  if (COVERING.some((rule) => rule(ctx) !== null)) return null;

  const { service, error } = ctx.container;
  const texts = exit.started
    ? {
        title: `${service} exited with code ${exit.code}`,
        explanation: `${service} stopped with an error and isn't restarted.`,
      }
    : {
        title: `${service} couldn't start (exit code ${exit.code})`,
        explanation: `Docker couldn't start ${service}.`,
      };
  return finding(
    ctx,
    { ruleId: 'FR-D7', severity: 'error', ...texts, nextStep: 'Read the error in the logs.', sinceMs: currentPhaseStart(ctx) },
    [
      ['Exit code', exitCodeText(exit.code, exit.oomKilled)],
      ['Error', error],
    ],
  );
}
