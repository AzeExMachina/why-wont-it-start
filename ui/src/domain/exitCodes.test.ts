import { describe, expect, it } from 'vitest';
import inspectRaw from '../test/fixtures/wwis-demo/inspect.json?raw';
import { explainExitCode } from './exitCodes';

/** One item of `docker inspect` output: the fields these tests read. */
interface InspectJson {
  Name: string;
  State: { ExitCode: number; OOMKilled: boolean };
}

/** The exit code and OOM flag of the fixture container with this name, as Docker reported them. */
function recordedExit(name: string): { code: number; oomKilled: boolean } {
  const items = JSON.parse(inspectRaw) as InspectJson[];
  const item = items.find((candidate) => candidate.Name === `/${name}`);
  if (item === undefined) throw new Error(`the fixtures have no container ${name}`);
  return { code: item.State.ExitCode, oomKilled: item.State.OOMKilled };
}

// Spec §7, "Exit codes": the codes with a meaning of their own, 137 without oomKilled.
const NAMED: [code: number, text: string][] = [
  [0, 'success'],
  [1, 'application error'],
  [2, 'misuse / usage error'],
  [125, "Docker couldn't run the container"],
  [126, "command can't be executed (permissions)"],
  [127, 'command not found'],
  [130, 'killed by signal 2 (SIGINT, Ctrl+C)'],
  [134, 'killed by signal 6 (SIGABRT)'],
  [137, 'killed by signal 9 (SIGKILL): docker kill or stop timeout'],
  [139, 'killed by signal 11 (SIGSEGV, crash)'],
  [143, 'killed by signal 15 (SIGTERM, normal stop)'],
];

const OUT_OF_MEMORY = 'killed by signal 9 (SIGKILL): out of memory';
const KILLED_OR_STOP_TIMEOUT = 'killed by signal 9 (SIGKILL): docker kill or stop timeout';

describe('explainExitCode', () => {
  it('[FR-D9] explains 0, 1, 2, 125, 126, 127, 130, 134, 137, 139, 143', () => {
    for (const [code, text] of NAMED) {
      expect(explainExitCode(code, { oomKilled: false }), `code ${code}`).toBe(text);
    }

    // The demo's crash loop and failed migration, as Docker recorded them (spec §10, S5 and S9).
    const worker = recordedExit('wwis-demo-worker-1');
    const oneshot = recordedExit('wwis-demo-oneshot-1');
    expect(worker).toEqual({ code: 1, oomKilled: false });
    expect(oneshot).toEqual({ code: 2, oomKilled: false });
    expect(explainExitCode(worker.code, { oomKilled: worker.oomKilled })).toBe('application error');
    expect(explainExitCode(oneshot.code, { oomKilled: oneshot.oomKilled })).toBe('misuse / usage error');
  });

  it('[FR-D9] 137 with oomKilled says "out of memory"; without it mentions docker kill or stop timeout', () => {
    // hog ran past its 16 MiB limit and the kernel killed it (spec §10, S8).
    const hog = recordedExit('wwis-demo-hog-1');
    expect(hog).toEqual({ code: 137, oomKilled: true });
    expect(explainExitCode(hog.code, { oomKilled: hog.oomKilled })).toBe(OUT_OF_MEMORY);

    expect(explainExitCode(137, { oomKilled: true })).toBe(OUT_OF_MEMORY);
    expect(explainExitCode(137, { oomKilled: false })).toBe(KILLED_OR_STOP_TIMEOUT);

    // oomKilled changes only the text for 137.
    for (const [code, text] of NAMED.filter(([code]) => code !== 137)) {
      expect(explainExitCode(code, { oomKilled: true }), `code ${code}`).toBe(text);
    }
    expect(explainExitCode(131, { oomKilled: true })).toBe('killed by signal 3');
    expect(explainExitCode(42, { oomKilled: true })).toBe('exited with code 42');
  });

  it('[FR-D9] other codes above 128 say "killed by signal n"; any other code says "exited with code N"', () => {
    // 128 + n for the signals from 1 to 64 that have no name in the spec.
    const signals: [code: number, signal: number][] = [
      [129, 1],
      [131, 3],
      [135, 7],
      [138, 10],
      [141, 13],
      [142, 14],
      [144, 16],
      [192, 64],
    ];
    for (const [code, signal] of signals) {
      expect(explainExitCode(code, { oomKilled: false }), `code ${code}`).toBe(`killed by signal ${signal}`);
    }

    // web lost port 18080, so Docker never started it and set exit code 128 (spec §13 A7).
    const web = recordedExit('wwis-demo-web-1');
    expect(web).toEqual({ code: 128, oomKilled: false });
    expect(explainExitCode(web.code, { oomKilled: web.oomKilled })).toBe('exited with code 128');

    // No meaning of their own, or beyond the last Linux signal: 255 is usually exit(-1).
    for (const code of [3, 42, 124, 193, 254, 255]) {
      expect(explainExitCode(code, { oomKilled: false }), `code ${code}`).toBe(`exited with code ${code}`);
    }
  });

  it("[NFR-7] negative codes, codes above 255 and codes that aren't whole numbers get the generic text without throwing", () => {
    for (const code of [-1, 256, 4096, 1.5, 129.5]) {
      expect(() => explainExitCode(code, { oomKilled: false }), `code ${code}`).not.toThrow();
      expect(explainExitCode(code, { oomKilled: false }), `code ${code}`).toBe(`exited with code ${code}`);
    }
  });
});
