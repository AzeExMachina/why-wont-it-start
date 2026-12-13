import { describe, expect, it } from 'vitest';
import inspectRaw from '../test/fixtures/wwis-demo/inspect.json?raw';
import { parseDependsOn } from './dependencies';
import type { Dependency } from './types';

const DEPENDS_ON = 'com.docker.compose.depends_on';

/** One item of `docker inspect` output: the fields these tests read. */
interface InspectJson {
  Name: string;
  Config: { Labels: Record<string, string> };
}

/** The depends_on label of the fixture container with this name, as Compose wrote it (spec §13 A2). */
function dependsOnLabel(name: string): string | undefined {
  const items = JSON.parse(inspectRaw) as InspectJson[];
  const item = items.find((candidate) => candidate.Name === `/${name}`);
  if (item === undefined) throw new Error(`the fixtures have no container ${name}`);
  return item.Config.Labels[DEPENDS_ON];
}

function dependency(service: string, condition: Dependency['condition'], restart = false): Dependency {
  return { service, condition, restart };
}

const nothing = { dependencies: [], skipped: 0 };

describe('parseDependsOn', () => {
  it('[FR-D5] parses the depends_on label of api into [{ service: "db", condition: "service_healthy", restart: false }]', () => {
    expect(parseDependsOn(dependsOnLabel('wwis-demo-api-1'))).toEqual({
      dependencies: [{ service: 'db', condition: 'service_healthy', restart: false }],
      skipped: 0,
    });
  });

  it('[FR-D5] parses several dependencies and all three conditions', () => {
    // web waits for admin to be healthy and for cache to be started (spec §10).
    expect(parseDependsOn(dependsOnLabel('wwis-demo-web-1'))).toEqual({
      dependencies: [dependency('admin', 'service_healthy'), dependency('cache', 'service_started')],
      skipped: 0,
    });
    // Hand-written: the third condition, and restart set to true.
    const label = 'cache:service_started:true,db:service_healthy:false,migrate:service_completed_successfully:true';
    expect(parseDependsOn(label)).toEqual({
      dependencies: [
        dependency('cache', 'service_started', true),
        dependency('db', 'service_healthy'),
        dependency('migrate', 'service_completed_successfully', true),
      ],
      skipped: 0,
    });
  });

  it("[FR-D5] orders dependencies by service name, whatever the label's order", () => {
    // web's two entries, written the other way round.
    expect(parseDependsOn('cache:service_started:false,admin:service_healthy:false')).toEqual({
      dependencies: [dependency('admin', 'service_healthy'), dependency('cache', 'service_started')],
      skipped: 0,
    });
  });

  it('[FR-D6] parses web → cache with service_started', () => {
    const { dependencies } = parseDependsOn(dependsOnLabel('wwis-demo-web-1'));
    expect(dependencies.find(({ service }) => service === 'cache')).toEqual({
      service: 'cache',
      condition: 'service_started',
      restart: false,
    });
  });

  it('[NFR-7] a missing or empty label gives []; an unknown condition is skipped and counted', () => {
    // The plain container has no label; a service without dependencies has it set to "".
    expect(dependsOnLabel('wwis-plain')).toBeUndefined();
    expect(dependsOnLabel('wwis-demo-db-1')).toBe('');
    expect(parseDependsOn(undefined)).toEqual(nothing);
    expect(parseDependsOn(dependsOnLabel('wwis-plain'))).toEqual(nothing);
    expect(parseDependsOn(dependsOnLabel('wwis-demo-db-1'))).toEqual(nothing);

    expect(parseDependsOn('db:service_ready:false,cache:service_started:false')).toEqual({
      dependencies: [dependency('cache', 'service_started')],
      skipped: 1,
    });
  });

  it('[NFR-7] an entry without exactly three parts, without a service name, or with restart other than true or false is skipped and counted', () => {
    const bad = [
      'db',
      'db:service_healthy',
      'db:service_healthy:false:extra',
      ':service_healthy:false',
      'db:service_healthy:yes',
      'db:service_healthy:False',
      '', // a stray comma leaves an empty entry
    ];
    const label = [...bad, 'cache:service_started:false'].join(',');
    expect(() => parseDependsOn(label)).not.toThrow();
    expect(parseDependsOn(label)).toEqual({
      dependencies: [dependency('cache', 'service_started')],
      skipped: bad.length,
    });
  });
});
