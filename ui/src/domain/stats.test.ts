import { describe, expect, it } from 'vitest';
import inspectRaw from '../test/fixtures/wwis-demo/inspect.json?raw';
import statsRaw from '../test/fixtures/wwis-demo/stats.jsonl?raw';
import { parseStatsLine } from './stats';
import type { StatsSample } from './types';

// The end of the capture window (meta.json untilSec), in milliseconds.
const NOW_MS = 1_797_120_047_000;

/** One line of `docker stats --no-stream --format {{json .}}` (spec §13 A6): the fields these tests read. */
interface StatsJson {
  Container: string;
  Name: string;
}

const fixtureLines: string[] = statsRaw.split('\n').filter((line) => line.trim() !== '');

function fixtureJson(line: string): StatsJson {
  return JSON.parse(line) as StatsJson;
}

/** The fixture line of the container with this name. */
function fixtureLine(name: string): string {
  const found = fixtureLines.find((line) => fixtureJson(line).Name === name);
  if (found === undefined) throw new Error(`the fixtures have no stats line for ${name}`);
  return found;
}

/** A hand-written line: a copy of cache's real line, changed by `edit`. */
function editedLine(edit: (json: Record<string, unknown>) => void): string {
  const json = JSON.parse(fixtureLine('wwis-demo-cache-1')) as Record<string, unknown>;
  edit(json);
  return JSON.stringify(json);
}

/** parseStatsLine of a line that must give a sample. */
function sample(line: string): StatsSample {
  const result = parseStatsLine(line, NOW_MS);
  if (result === null) throw new Error(`parseStatsLine gave null for ${line}`);
  return result;
}

/** The sample of a hand-written line whose MemUsage and NetIO both read `size / size`. */
function sizesOf(size: unknown): Pick<StatsSample, 'memBytes' | 'memLimitBytes' | 'netRxBytes' | 'netTxBytes'> {
  const { memBytes, memLimitBytes, netRxBytes, netTxBytes } = sample(
    editedLine((json) => {
      json.MemUsage = `${String(size)} / ${String(size)}`;
      json.NetIO = `${String(size)} / ${String(size)}`;
    }),
  );
  return { memBytes, memLimitBytes, netRxBytes, netTxBytes };
}

function allSizes(bytes: number): Pick<StatsSample, 'memBytes' | 'memLimitBytes' | 'netRxBytes' | 'netTxBytes'> {
  return { memBytes: bytes, memLimitBytes: bytes, netRxBytes: bytes, netTxBytes: bytes };
}

// Spec §7, "Stats lines": decimal units are powers of 1000, binary units powers of 1024,
// and sizes are rounded to the nearest whole byte.
const SIZES: [text: string, bytes: number][] = [
  ['0B', 0],
  ['126B', 126],
  ['1.81kB', 1_810],
  ['12.3kB', 12_300],
  ['2KiB', 2_048],
  ['1.5KiB', 1_536],
  ['5.16MB', 5_160_000],
  ['12.5MiB', 13_107_200],
  ['6.941MiB', 7_278_166], // 7 278 166.016
  ['2GB', 2_000_000_000],
  ['1.9GiB', 2_040_109_466], // 2 040 109 465.6
  ['15.57GiB', 16_718_160_200], // 16 718 160 199.68
];

// Sizes the fixtures don't have, written as Docker writes them: Go's %g gives an exponent
// to a size just under 1000 of a decimal unit, and long-lived containers reach TB.
const LARGE_SIZES: [text: string, bytes: number][] = [
  ['1e+03kB', 1_000_000],
  ['1e+03MB', 1_000_000_000],
  ['1.5TB', 1_500_000_000_000],
  ['2TiB', 2_199_023_255_552],
  ['1PB', 1_000_000_000_000_000],
  ['1PiB', 1_125_899_906_842_624],
];

describe('parseStatsLine', () => {
  it('[FR-M3] parses CPUPerc "12.34%" to 12.34', () => {
    const cpuOf = (text: string) => sample(editedLine((json) => (json.CPUPerc = text))).cpuPercent;

    expect(cpuOf('12.34%')).toBe(12.34);
    expect(cpuOf('0.00%')).toBe(0);
    // Above 100 when a container uses several CPUs.
    expect(cpuOf('212.50%')).toBe(212.5);
  });

  it('[FR-M3] parses sizes in B, kB, KiB, MB, MiB, GB, GiB (decimal and binary units)', () => {
    for (const [text, bytes] of SIZES) {
      expect(sizesOf(text), text).toEqual(allSizes(bytes));
    }
  });

  it("[FR-M3] reads sizes as Docker prints them: Go's exponent (1e+03kB), TB, TiB, PB, PiB", () => {
    for (const [text, bytes] of LARGE_SIZES) {
      expect(sizesOf(text), text).toEqual(allSizes(bytes));
    }
  });

  it('[FR-M3] parses MemUsage "12.5MiB / 1.9GiB" into used and limit bytes, NetIO into rx and tx', () => {
    const parsed = sample(
      editedLine((json) => {
        json.MemUsage = '12.5MiB / 1.9GiB';
        json.NetIO = '2.45kB / 126B';
      }),
    );

    expect(parsed).toMatchObject({
      memBytes: 13_107_200,
      memLimitBytes: 2_040_109_466,
      netRxBytes: 2_450,
      netTxBytes: 126,
    });
  });

  it('[FR-M3] a MemUsage with one size (no limit, as on Windows containers) gives a limit of 0', () => {
    const parsed = sample(editedLine((json) => (json.MemUsage = '12.5MiB')));

    expect(parsed).toMatchObject({ memBytes: 13_107_200, memLimitBytes: 0 });
  });

  it('[NFR-7] "--" or empty values give 0 and don\'t throw', () => {
    const containerId = fixtureJson(fixtureLine('wwis-demo-cache-1')).Container;
    const zero = { containerId, atMs: NOW_MS, cpuPercent: 0, ...allSizes(0) };
    // What Docker prints for a container whose stats it can't read, empty values, a number
    // without its unit or %, an unknown unit, and values that aren't strings.
    const unreadable: unknown[] = ['--', '-- / --', '', '12', '12 parsecs', 42, null];

    for (const value of unreadable) {
      const line = editedLine((json) => {
        json.CPUPerc = value;
        json.MemUsage = value;
        json.NetIO = value;
      });
      expect(() => parseStatsLine(line, NOW_MS), String(value)).not.toThrow();
      expect(parseStatsLine(line, NOW_MS), String(value)).toEqual(zero);
    }

    const missing = editedLine((json) => {
      delete json.CPUPerc;
      delete json.MemUsage;
      delete json.NetIO;
    });
    expect(parseStatsLine(missing, NOW_MS), 'missing fields').toEqual(zero);
  });

  it('[NFR-7] returns null for blank lines, malformed JSON and lines without a Container, without throwing', () => {
    const noSample = [
      '',
      '   ',
      '{',
      'not json',
      '[]',
      'null',
      '42',
      '"text"',
      editedLine((json) => delete json.Container),
      editedLine((json) => (json.Container = '')),
      editedLine((json) => (json.Container = 42)),
    ];

    for (const line of noSample) {
      expect(() => parseStatsLine(line, NOW_MS), line).not.toThrow();
      expect(parseStatsLine(line, NOW_MS), line).toBeNull();
    }
  });

  it('[FR-M3] parses every line of stats.jsonl', () => {
    const inspectIds = new Set((JSON.parse(inspectRaw) as { Id: string }[]).map((item) => item.Id));

    expect(fixtureLines.length).toBeGreaterThan(0);
    for (const line of fixtureLines) {
      const { Container, Name } = fixtureJson(line);
      const parsed = sample(line);

      // Container is the full id the command was given, the one docker inspect has.
      expect(parsed.containerId, Name).toBe(Container);
      expect(inspectIds.has(parsed.containerId), Name).toBe(true);
      expect(parsed.atMs, Name).toBe(NOW_MS);
      expect(parsed.memBytes, Name).toBeGreaterThan(0);
      expect(parsed.memLimitBytes, Name).toBeGreaterThanOrEqual(parsed.memBytes);
      for (const value of [parsed.cpuPercent, parsed.netRxBytes, parsed.netTxBytes]) {
        expect(Number.isFinite(value) && value >= 0, Name).toBe(true);
      }
    }

    // cache's line: "CPUPerc":"4.50%", "MemUsage":"6.941MiB / 15.57GiB", "NetIO":"1.81kB / 126B".
    expect(sample(fixtureLine('wwis-demo-cache-1'))).toEqual({
      containerId: '8da54942b87357893d35a8103a3fb377af15f901f591504899e5130bc7cdf70e',
      atMs: NOW_MS,
      cpuPercent: 4.5,
      memBytes: 7_278_166,
      memLimitBytes: 16_718_160_200,
      netRxBytes: 1_810,
      netTxBytes: 126,
    });
  });
});
