import { describe, expect, it } from 'vitest';
import { demo, eventsOf, handWritten, ruleContext } from '../../../test/demoStack';
import type { ContainerInfo, DockerEvent, Finding } from '../../types';
import { unhealthy } from './unhealthy';

/** The finding, which the test needs the rule to give. */
function found(finding: Finding | null): Finding {
  if (finding === null) throw new Error('expected a finding, got null');
  return finding;
}

/** db's health_status: unhealthy event in the capture. */
function unhealthyEvent(): DockerEvent {
  const event = eventsOf(demo('db')).find(({ kind, health }) => kind === 'health' && health === 'unhealthy');
  if (event === undefined) throw new Error('db should have turned unhealthy');
  return event;
}

/** db as docker inspect gives it, with these health data. */
function dbWithHealth(health: ContainerInfo['health']): ContainerInfo {
  return { ...demo('db'), health };
}

/** db with its last check's output replaced. */
function dbWithOutput(lastOutput: string): ContainerInfo {
  const { health } = demo('db');
  if (health === undefined) throw new Error('db should have health data');
  return dbWithHealth({ ...health, lastOutput });
}

/** db with another healthcheck command. */
function dbWithTest(healthcheckTest: string[] | undefined): ContainerInfo {
  return { ...demo('db'), healthcheckTest };
}

/** The value of the evidence with this label, or undefined when it is left out. */
function evidence(finding: Finding | null, label: string): string | undefined {
  return found(finding).evidence.find((item) => item.label === label)?.value;
}

describe('unhealthy', () => {
  it('[FR-D2] db is unhealthy, with the healthcheck command, failing streak and last output (trimmed to 500 chars)', () => {
    const db = demo('db');

    expect(db).toMatchObject({
      healthcheckTest: ['CMD', 'false'],
      health: { status: 'unhealthy', failingStreak: 25, lastOutput: '', lastExitCode: 1 },
    });
    expect(unhealthy(ruleContext(db))).toEqual({
      ruleId: 'FR-D2',
      severity: 'error',
      service: 'db',
      containerId: db.id,
      title: 'db is unhealthy',
      explanation: "db is running, but its healthcheck fails, so services that wait for db to be healthy don't start.",
      nextStep: 'Run the healthcheck yourself: docker exec wwis-demo-db-1 false',
      evidence: [
        { label: 'Healthcheck', value: 'false' },
        { label: 'Failing streak', value: '25' },
        { label: 'Last check exit code', value: '1' },
        { label: 'Last check output', value: '(no output)' },
      ],
      rootCause: false,
      sinceMs: unhealthyEvent().timeMs,
    });
  });

  it('[FR-D2] the last output loses the white space at both ends and is cut to 500 characters, with …', () => {
    const output = (lastOutput: string) => evidence(unhealthy(ruleContext(dbWithOutput(lastOutput))), 'Last check output');

    expect(output('  PONG\n')).toBe('PONG');
    expect(output(` ${'x'.repeat(500)}\n`)).toBe('x'.repeat(500));
    expect(output(`${'x'.repeat(500)}y\n`)).toBe(`${'x'.repeat(500)}…`);
    expect(output(`${'z'.repeat(5000)}`)).toBe(`${'z'.repeat(500)}…`);
    expect(output(' \n\t')).toBe('(no output)');
  });

  it('[FR-D2] the command: CMD arguments joined with spaces, quoted when empty or with white space; CMD-SHELL runs with sh -c', () => {
    const check = (test: string[] | undefined) => {
      const finding = unhealthy(ruleContext(dbWithTest(test)));
      return { command: evidence(finding, 'Healthcheck'), nextStep: found(finding).nextStep };
    };

    expect(check(['CMD', 'redis-cli', 'ping'])).toEqual({
      command: 'redis-cli ping',
      nextStep: 'Run the healthcheck yourself: docker exec wwis-demo-db-1 redis-cli ping',
    });
    expect(check(['CMD', 'sh', '-c', 'test -f /tmp/ready', ''])).toEqual({
      command: "sh -c 'test -f /tmp/ready' ''",
      nextStep: "Run the healthcheck yourself: docker exec wwis-demo-db-1 sh -c 'test -f /tmp/ready' ''",
    });
    expect(check(['CMD-SHELL', 'pg_isready -U app'])).toEqual({
      command: 'pg_isready -U app',
      nextStep: "Run the healthcheck yourself: docker exec wwis-demo-db-1 sh -c 'pg_isready -U app'",
    });
    for (const test of [undefined, ['/bin/check'], []]) {
      expect(check(test), JSON.stringify(test)).toEqual({
        command: undefined,
        nextStep: 'Run the healthcheck yourself with docker exec.',
      });
    }
  });

  it('[FR-D2] evidence that docker inspect doesn\'t have is left out', () => {
    expect(found(unhealthy(ruleContext(dbWithHealth(undefined)))).evidence).toEqual([
      { label: 'Healthcheck', value: 'false' },
    ]);
    expect(found(unhealthy(ruleContext(dbWithHealth({ status: 'unhealthy', failingStreak: 3 })))).evidence).toEqual([
      { label: 'Healthcheck', value: 'false' },
      { label: 'Failing streak', value: '3' },
    ]);
  });

  it('[FR-D2] triggers on the current phase: not while starting or once healthy again, and again when unhealthy', () => {
    const db = demo('db');
    const events = eventsOf(db);
    const turned = unhealthyEvent();
    const healthyAgain = handWritten(turned, 'health_status: healthy', 3000);
    const unhealthyAgain = handWritten(turned, 'health_status: unhealthy', 6000);
    const died = handWritten(turned, 'die', 9000, { exitCode: '137' });

    expect(events.map(({ kind }) => kind)).toEqual(['create', 'start', 'health']);
    expect(unhealthy(ruleContext(db, { events: events.slice(0, 2) }))).toBeNull();
    expect(unhealthy(ruleContext(db, { events: [...events, healthyAgain] }))).toBeNull();
    expect(unhealthy(ruleContext(db, { events: [...events, healthyAgain, unhealthyAgain] }))).toMatchObject({
      ruleId: 'FR-D2',
      sinceMs: unhealthyAgain.timeMs,
    });
    expect(unhealthy(ruleContext(db, { events: [...events, died] }))).toBeNull();
    // With its events lost (A4), backfill shows inspect's health status from StartedAt.
    expect(unhealthy(ruleContext(db, { events: [] }))).toMatchObject({ ruleId: 'FR-D2', sinceMs: db.startedMs });
  });
});
