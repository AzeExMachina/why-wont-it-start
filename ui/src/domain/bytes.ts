/** Binary units, each 1024 times the one before. */
const UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
const UNIT_STEP = 1024;

/**
 * A size in the largest binary unit that gives at least 1, with at most one decimal, rounded down and without a
 * trailing ".0": "16 MiB", "1.5 GiB" (FR-D4's memory limit, FR-M3's memory used). A size that isn't a positive number
 * is "0 B".
 */
export function formatBytes(bytes: number): string {
  const size = bytes > 0 && Number.isFinite(bytes) ? bytes : 0;
  let unit = 0;
  while (unit < UNITS.length - 1 && size >= UNIT_STEP ** (unit + 1)) unit += 1;
  // Tenths of the unit, counted from whole numbers so that rounding down is exact.
  const tenths = Math.floor((size * 10) / UNIT_STEP ** unit);
  const whole = Math.floor(tenths / 10);
  const decimal = tenths % 10;
  return `${decimal === 0 ? whole : `${whole}.${decimal}`} ${UNITS[unit]}`;
}
