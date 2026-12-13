/** What Docker reports along with an exit code. */
export interface ExitContext {
  /** Docker reported an out-of-memory kill: `State.OOMKilled`, or an `oom` event before the `die`. */
  oomKilled: boolean;
}

/** Exit codes with a meaning of their own (spec §7, "Exit codes"). */
const MEANINGS: ReadonlyMap<number, string> = new Map([
  [0, 'success'],
  [1, 'application error'],
  [2, 'misuse / usage error'],
  [125, "Docker couldn't run the container"],
  [126, "command can't be executed (permissions)"],
  [127, 'command not found'],
]);

/** A process killed by signal n exits with 128 + n. */
const SIGNAL_OFFSET = 128;
/** The last Linux signal (SIGRTMAX). */
const LAST_SIGNAL = 64;
const SIGKILL = 9;

/** The signals the spec names, with what they usually mean. */
const SIGNAL_NAMES: ReadonlyMap<number, string> = new Map([
  [2, 'SIGINT, Ctrl+C'],
  [6, 'SIGABRT'],
  [SIGKILL, 'SIGKILL'],
  [11, 'SIGSEGV, crash'],
  [15, 'SIGTERM, normal stop'],
]);

/** The signal that ended the process, or undefined when the code isn't 128 + n for a Linux signal n. */
function signalOf(code: number): number | undefined {
  const signal = code - SIGNAL_OFFSET;
  return Number.isInteger(signal) && signal >= 1 && signal <= LAST_SIGNAL ? signal : undefined;
}

/**
 * The meaning of an exit code in words (FR-D9), such as "application error" for 1. `oomKilled` changes only
 * the text for 137. A code without a meaning of its own gives "exited with code N"; this never throws (NFR-7).
 */
export function explainExitCode(code: number, { oomKilled }: ExitContext): string {
  const meaning = MEANINGS.get(code);
  if (meaning !== undefined) return meaning;

  const signal = signalOf(code);
  if (signal === undefined) return `exited with code ${code}`;

  const name = SIGNAL_NAMES.get(signal);
  const killed = name === undefined ? `killed by signal ${signal}` : `killed by signal ${signal} (${name})`;
  if (signal !== SIGKILL) return killed;
  return `${killed}: ${oomKilled ? 'out of memory' : 'docker kill or stop timeout'}`;
}
