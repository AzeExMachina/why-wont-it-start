// A time as the local time of day, with seconds (FR-T4, FR-T8). The <time> element carries the exact time in UTC, for
// assistive technology and for tests, whatever the time zone.
const FORMAT = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export function TimeOfDay({ ms }: { ms: number }) {
  return <time dateTime={new Date(ms).toISOString()}>{FORMAT.format(ms)}</time>;
}
