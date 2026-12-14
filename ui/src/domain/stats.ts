import type { StatsSample } from './types';

// Spec §7, "Stats lines": the units Docker writes, in bytes. Decimal units for NetIO, binary ones for MemUsage.
const BYTES_PER_UNIT: ReadonlyMap<string, number> = new Map([
  ['B', 1],
  ['kB', 1e3],
  ['MB', 1e6],
  ['GB', 1e9],
  ['TB', 1e12],
  ['PB', 1e15],
  ['KiB', 1024],
  ['MiB', 1024 ** 2],
  ['GiB', 1024 ** 3],
  ['TiB', 1024 ** 4],
  ['PiB', 1024 ** 5],
]);

// A number as Go's %g writes it: `12.5`, or `1e+03` just under 1000 of a unit.
const NUMBER = String.raw`\d+(?:\.\d+)?(?:e[+-]?\d+)?`;
const SIZE = new RegExp(`^(${NUMBER})([A-Za-z]+)$`);
const PERCENT = new RegExp(`^(${NUMBER})%$`);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The field's text, trimmed, or '' when it isn't a string. */
function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** A number followed by `%`, or 0 when the text isn't one (NFR-7). */
function parsePercent(text: string): number {
  const match = PERCENT.exec(text);
  return match === null ? 0 : Number(match[1]);
}

/** A size in whole bytes, or 0 when the text isn't a number followed by a known unit (NFR-7). */
function parseSize(text: string): number {
  const match = SIZE.exec(text.trim());
  if (match === null) return 0;
  const [, number, unit] = match;
  const bytesPerUnit = BYTES_PER_UNIT.get(unit);
  return bytesPerUnit === undefined ? 0 : Math.round(Number(number) * bytesPerUnit);
}

/** The two sizes of a `used / limit` or `received / sent` value; a missing second size is 0. */
function parseSizePair(text: string): [number, number] {
  const [first, second = ''] = text.split('/');
  return [parseSize(first), parseSize(second)];
}

/** One `docker stats --no-stream --format {{json .}}` line as a StatsSample taken at nowMs, or null (spec §7, "Stats lines"). */
export function parseStatsLine(line: string, nowMs: number): StatsSample | null {
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(json) || typeof json.Container !== 'string' || json.Container === '') return null;

  const [memBytes, memLimitBytes] = parseSizePair(textOf(json.MemUsage));
  const [netRxBytes, netTxBytes] = parseSizePair(textOf(json.NetIO));
  return {
    containerId: json.Container,
    atMs: nowMs,
    cpuPercent: parsePercent(textOf(json.CPUPerc)),
    memBytes,
    memLimitBytes,
    netRxBytes,
    netTxBytes,
  };
}
