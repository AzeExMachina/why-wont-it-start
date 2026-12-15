import { formatBytes } from '../../bytes';
import type { Finding } from '../../types';
import type { RuleContext } from '../types';
import { currentPhaseStart, exitCodeText, finding, isExitWithCode } from './common';

/** A memory limit in words: "16 MiB", "1.5 GiB" (formatBytes), or no limit when it is 0. */
function memoryLimitText(bytes: number): string {
  return bytes > 0 ? formatBytes(bytes) : 'no limit';
}

/**
 * FR-D4, out of memory: State.OOMKilled, or an `oom` event with no `start` event after it (spec §7, "Findings").
 */
export function outOfMemory(ctx: RuleContext): Finding | null {
  const { container, timeline } = ctx;
  const { markers } = timeline;
  const lastOom = markers.findLastIndex(({ kind }) => kind === 'oom');
  const oomSinceStart = lastOom !== -1 && lastOom > markers.findLastIndex(({ kind }) => kind === 'start');
  if (!container.oomKilled && !oomSinceStart) return null;

  // While the container still runs, a process inside it was killed: there is no exit code.
  const last = timeline.spans.at(-1);
  const exitCode = isExitWithCode(last) ? exitCodeText(last.exitCode, true) : undefined;
  const { service } = container;
  return finding(
    ctx,
    {
      ruleId: 'FR-D4',
      severity: 'error',
      title: `${service} ran out of memory`,
      explanation: `${service} needed more memory than it may use, so the kernel killed its process.`,
      nextStep: 'Raise the memory limit (mem_limit) or fix the memory use.',
      sinceMs: oomSinceStart ? markers[lastOom].timeMs : currentPhaseStart(ctx),
    },
    [
      ['Memory limit', memoryLimitText(container.memoryLimitBytes)],
      ['Exit code', exitCode],
    ],
  );
}
