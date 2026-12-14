import { describe, expect, it } from 'vitest';
import idsRaw from '../test/fixtures/wwis-demo/ids.txt?raw';
import {
  assertReadOnly,
  inspectCommand,
  listContainerIdsCommand,
  liveEventsCommand,
  logsCommand,
  pastEventsCommand,
  projectListEventsCommand,
  statsCommand,
  type DockerCommand,
} from './commands';

const PROJECT = 'wwis-demo';

// The capture window of the fixtures (meta.json sinceSec and untilSec).
const SINCE_SEC = 1_797_119_966;
const UNTIL_SEC = 1_797_120_047;

// Real container ids, as `docker ps -a -q --no-trunc` gives them.
const fixtureIds: string[] = idsRaw.split('\n').map((line) => line.trim()).filter((line) => line !== '');
const [ID_A, ID_B] = fixtureIds;

/** Every command the extension builds, from the fixtures' values. */
function fixtureCommands(): DockerCommand[] {
  return [
    listContainerIdsCommand(),
    inspectCommand(fixtureIds),
    pastEventsCommand(PROJECT, SINCE_SEC, UNTIL_SEC),
    liveEventsCommand(PROJECT, UNTIL_SEC),
    projectListEventsCommand(),
    statsCommand(fixtureIds),
    logsCommand(ID_A, 50),
  ];
}

/** The argument that follows `flag` in `command`. */
function valueAfter(command: DockerCommand, flag: string): string {
  const index = command.args.indexOf(flag);
  if (index < 0) throw new Error(`${flag} is missing from ${JSON.stringify(command)}`);
  return command.args[index + 1];
}

describe('docker command builders', () => {
  it('[§8] builds the exact args for ps, inspect, past events, live events, project-list events, stats and logs', () => {
    // Ids are given out of order on purpose: builders keep the order they get.
    expect({
      ps: listContainerIdsCommand(),
      inspect: inspectCommand([ID_B, ID_A]),
      pastEvents: pastEventsCommand(PROJECT, SINCE_SEC, UNTIL_SEC),
      liveEvents: liveEventsCommand(PROJECT, UNTIL_SEC),
      projectListEvents: projectListEventsCommand(),
      stats: statsCommand([ID_B, ID_A]),
      logs: logsCommand(ID_A, 50),
    }).toEqual({
      ps: {
        cmd: 'ps',
        args: ['-a', '-q', '--no-trunc', '--filter', 'label=com.docker.compose.project'],
      },
      inspect: { cmd: 'inspect', args: [ID_B, ID_A] },
      pastEvents: {
        cmd: 'events',
        args: [
          '--since', '1797119966',
          '--until', '1797120047',
          '--filter', 'type=container',
          '--filter', 'label=com.docker.compose.project=wwis-demo',
          '--format', 'json',
        ],
      },
      liveEvents: {
        cmd: 'events',
        args: [
          '--since', '1797120047',
          '--filter', 'type=container',
          '--filter', 'label=com.docker.compose.project=wwis-demo',
          '--format', 'json',
        ],
      },
      projectListEvents: {
        cmd: 'events',
        args: [
          '--filter', 'type=container',
          '--filter', 'label=com.docker.compose.project',
          '--filter', 'event=create',
          '--filter', 'event=destroy',
          '--format', 'json',
        ],
      },
      stats: { cmd: 'stats', args: ['--no-stream', '--format', 'json', ID_B, ID_A] },
      logs: { cmd: 'logs', args: ['--tail', '50', '--timestamps', ID_A] },
    });
  });

  it('[§8] no argument holds a space or a quote, so every gateway can pass them as they are (A5, ADR-0011)', () => {
    for (const command of fixtureCommands()) {
      for (const arg of command.args) {
        expect(arg, `${command.cmd} ${arg}`).not.toMatch(/\s|["']/);
      }
    }
  });

  it('[§8] the --since and --until values are whole seconds', () => {
    // Times with a fraction, such as the time of the last event received (in ms) divided by 1000 (FR-C1).
    const past = pastEventsCommand(PROJECT, 1_797_119_966.999, 1_797_120_047.5);
    const live = liveEventsCommand(PROJECT, 1_797_120_046_789 / 1000);
    const fromZero = pastEventsCommand(PROJECT, 0, 0.75);

    expect(valueAfter(past, '--since')).toBe('1797119966');
    expect(valueAfter(past, '--until')).toBe('1797120047');
    expect(valueAfter(live, '--since')).toBe('1797120046');
    expect(valueAfter(fromZero, '--since')).toBe('0');
    expect(valueAfter(fromZero, '--until')).toBe('0');
  });

  it('[§8] rejects a time that is not a finite number of at least 0, and a tail that is not a whole number of at least 0', () => {
    for (const time of [Number.NaN, -1, -0.5, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => pastEventsCommand(PROJECT, time, UNTIL_SEC), `since ${time}`).toThrow();
      expect(() => pastEventsCommand(PROJECT, SINCE_SEC, time), `until ${time}`).toThrow();
      expect(() => liveEventsCommand(PROJECT, time), `live since ${time}`).toThrow();
    }
    for (const tail of [Number.NaN, -1, 2.5, Number.POSITIVE_INFINITY]) {
      expect(() => logsCommand(ID_A, tail), `tail ${tail}`).toThrow();
    }

    expect(valueAfter(logsCommand(ID_A, 0), '--tail')).toBe('0');
  });

  it('[§8] inspect and stats need at least one container id', () => {
    // `docker stats` without ids would read every running container on the machine.
    expect(() => inspectCommand([])).toThrow();
    expect(() => statsCommand([])).toThrow();
  });

  it('[NFR-1] assertReadOnly accepts ps, inspect, events, stats, logs and throws for anything else (rm, stop, kill, restart, exec, run, compose)', () => {
    for (const cmd of ['ps', 'inspect', 'events', 'stats', 'logs']) {
      expect(() => assertReadOnly({ cmd, args: [] }), cmd).not.toThrow();
    }
    for (const cmd of ['rm', 'stop', 'kill', 'restart', 'exec', 'run', 'compose', 'container', 'system', '', 'PS', ' ps']) {
      expect(() => assertReadOnly({ cmd, args: [] }), JSON.stringify(cmd)).toThrow();
    }
  });

  it('[NFR-1] no argument contains a pipe, ";", "&&" or a newline', () => {
    // The commands the extension builds have none…
    for (const command of fixtureCommands()) {
      for (const arg of command.args) {
        expect(arg, `${command.cmd} ${arg}`).not.toMatch(/\||;|&&|[\r\n]/);
      }
    }

    // …assertReadOnly rejects a command that has one…
    for (const arg of ['a|b', 'a;b', 'a&&b', 'a\nb', 'a\rb']) {
      expect(() => assertReadOnly({ cmd: 'ps', args: ['-a', arg] }), JSON.stringify(arg)).toThrow();
    }

    // …and no project name or container id can bring one in.
    for (const value of [
      'wwis-demo|docker rm -f wwis-demo-db-1',
      'wwis-demo;docker rm -f wwis-demo-db-1',
      'wwis-demo&&docker rm -f wwis-demo-db-1',
      'wwis-demo\ndocker rm -f wwis-demo-db-1',
      'wwis-demo\rdocker rm -f wwis-demo-db-1',
    ]) {
      const label = JSON.stringify(value);
      expect(() => pastEventsCommand(value, SINCE_SEC, UNTIL_SEC), label).toThrow();
      expect(() => liveEventsCommand(value, SINCE_SEC), label).toThrow();
      expect(() => inspectCommand([ID_A, value]), label).toThrow();
      expect(() => statsCommand([ID_A, value]), label).toThrow();
      expect(() => logsCommand(value, 50), label).toThrow();
    }
  });

  it('[NFR-1] a project name or container id cannot be read as an option or split into several arguments', () => {
    for (const value of ['', '-a', '--since=0', 'wwis demo', '"wwis-demo"', "wwis'demo", 'wwis=demo', '$(id)', 'wwis-démo']) {
      const label = JSON.stringify(value);
      expect(() => pastEventsCommand(value, SINCE_SEC, UNTIL_SEC), label).toThrow();
      expect(() => liveEventsCommand(value, SINCE_SEC), label).toThrow();
      expect(() => inspectCommand([value]), label).toThrow();
      expect(() => statsCommand([value]), label).toThrow();
      expect(() => logsCommand(value, 50), label).toThrow();
    }

    // ASCII letters, digits, "_", "." and "-" are fine after a first letter or digit.
    const plain = '0_app.v2-X';
    const projectFilter = `label=com.docker.compose.project=${plain}`;
    expect(pastEventsCommand(plain, SINCE_SEC, UNTIL_SEC).args).toContain(projectFilter);
    expect(liveEventsCommand(plain, SINCE_SEC).args).toContain(projectFilter);
    expect(inspectCommand([plain]).args).toEqual([plain]);
    expect(statsCommand([plain]).args.at(-1)).toBe(plain);
    expect(logsCommand(plain, 50).args.at(-1)).toBe(plain);
  });
});
