// Reading the docker CLI's output, the same way in every gateway that runs the CLI (spec §8): DdClientGateway inside
// Docker Desktop and NodeCliGateway in the contract tests.

/** The lines of a command's output that aren't blank, as listContainerIds, pastEvents and stats give them. */
export const nonBlankLines = (text: string): string[] => text.split('\n').filter((line) => line.trim() !== '');

/** The lines of a command's output, without the line break that ends the last one. */
const linesOf = (text: string): string[] => (text === '' ? [] : text.replace(/\n$/, '').split('\n'));

/** The time that starts a line of `docker logs --timestamps`: UTC with nine decimals, so the texts compare as the times do. */
const timeOf = (line: string): string => line.split(' ', 1)[0];

/**
 * The output of `docker logs --timestamps` from the stdout and stderr Docker prints it on: their lines merged in time
 * order, each stream in its order, stdout first when two times are equal, each line ending with a line break (FR-L1).
 */
export function mergeLogStreams(stdout: string, stderr: string): string {
  const outLines = linesOf(stdout);
  const errLines = linesOf(stderr);
  const merged: string[] = [];
  let out = 0;
  let err = 0;
  while (out < outLines.length || err < errLines.length) {
    const stderrFirst =
      out === outLines.length || (err < errLines.length && timeOf(errLines[err]) < timeOf(outLines[out]));
    merged.push(stderrFirst ? errLines[err++] : outLines[out++]);
  }
  return merged.map((line) => `${line}\n`).join('');
}
