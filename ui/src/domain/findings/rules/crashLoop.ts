import type { Finding } from '../../types';
import type { RuleContext } from '../types';
import { currentPhaseStart, finding, lastExitCodeText } from './common';

/** How far back exits count (FR-D1). */
export const CRASH_LOOP_WINDOW_MS = 300_000;
/** How many exits in the window make a crash loop (FR-D1). */
export const CRASH_LOOP_EXITS = 3;
/** How many restarts with a non-zero exit code make a crash loop when the exits' events are lost (FR-D1). */
const CRASH_LOOP_RESTARTS = 3;

/**
 * FR-D1, crash loop: at least 3 exits with a non-zero code at or after `nowMs` minus 5 minutes, or a RestartCount of
 * at least 3 with a non-zero State.ExitCode (spec §7, "Findings").
 */
export function crashLoop(ctx: RuleContext): Finding | null {
  const { container, timeline, nowMs } = ctx;
  // Later times count too: Docker's clock and the browser's can differ.
  const exits = timeline.markers.filter(
    ({ kind, exitCode, timeMs }) =>
      kind === 'die' && exitCode !== undefined && exitCode !== 0 && timeMs >= nowMs - CRASH_LOOP_WINDOW_MS,
  );
  // Docker sets the exit code to 0 while the container runs.
  const keepsRestarting =
    container.restartCount >= CRASH_LOOP_RESTARTS && container.exitCode !== undefined && container.exitCode !== 0;
  if (exits.length < CRASH_LOOP_EXITS && !keepsRestarting) return null;

  const { service } = container;
  return finding(
    ctx,
    {
      ruleId: 'FR-D1',
      severity: 'error',
      title: `${service} keeps crashing`,
      explanation: `${service} exits with an error each time it starts.`,
      nextStep: 'Read the error in the logs: the process exits right after starting.',
      sinceMs: exits[0]?.timeMs ?? currentPhaseStart(ctx),
    },
    [
      ['Exits in the last 5 min', exits.length === 0 ? undefined : String(exits.length)],
      ['Restarts', String(timeline.restarts)],
      ['Last exit code', lastExitCodeText(timeline)],
    ],
  );
}
