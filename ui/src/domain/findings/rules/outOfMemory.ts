import type { Finding } from '../../types';
import type { RuleContext } from '../types';
import { currentPhaseStart, exitCodeText, finding, isExitWithCode } from './common';

/** Binary units, each 1024 times the one before. */
const UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
const UNIT_STEP = 1024;

/**
 * A memory limit in the largest unit that gives at least 1, with at most one decimal, rounded down and without a
 * trailing ".0": "16 MiB", "1.5 GiB". No limit when it is 0.
 */
function memoryLimitText(bytes: number): string {
  if (!(bytes > 0)) return 'no limit';
  let unit = 0;
  while (unit < UNITS.length - 1 && bytes >= UNIT_STEP ** (unit + 1)) unit += 1;
  // Tenths of the unit, counted from whole numbers so that rounding down is exact.
  const tenths = Math.floor((bytes * 10) / UNIT_STEP ** unit);
  const whole = Math.floor(tenths / 10);
  const decimal = tenths % 10;
  return `${decimal === 0 ? whole : `${whole}.${decimal}`} ${UNITS[unit]}`;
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
