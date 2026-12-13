import { describe, expect, it } from 'vitest';
import emptyInspectRaw from '../test/fixtures/empty/inspect.json?raw';
import inspectRaw from '../test/fixtures/wwis-demo/inspect.json?raw';
import { groupProjects, projectStatus, toContainerInfo } from './projects';
import type { ContainerInfo, Finding, Project, Service, Severity } from './types';

const PROJECT = 'com.docker.compose.project';
const SERVICE = 'com.docker.compose.service';
const NUMBER = 'com.docker.compose.container-number';
const ONEOFF = 'com.docker.compose.oneoff';
const DEPENDS_ON = 'com.docker.compose.depends_on';

// Spec §10: the services of demo/compose.yaml, in alphabetical order.
const DEMO_SERVICES = ['admin', 'api', 'cache', 'db', 'docs', 'hog', 'oneshot', 'web', 'worker'];

interface PortBinding {
  HostIp: string;
  HostPort: string;
}

/** One item of `docker inspect` output: the fields these tests read or change. */
interface InspectJson {
  Id: string;
  Name: string;
  Created: string;
  State: {
    Status: string;
    Restarting: boolean;
    Error: string;
    Health?: { Status: string; FailingStreak: number; Log: unknown[] };
  };
  Config: { Labels: Record<string, string>; Healthcheck?: { Test: string[] } };
  HostConfig: { PortBindings: Record<string, PortBinding[] | null> };
  NetworkSettings: { Ports: Record<string, PortBinding[] | null> };
}

function fixtureItems(raw = inspectRaw): InspectJson[] {
  return JSON.parse(raw) as InspectJson[];
}

/** A fresh copy of the fixture item of the container with this name, changed by `edit`. */
function inspectItem(name: string, edit?: (item: InspectJson) => void): InspectJson {
  const item = fixtureItems().find((candidate) => candidate.Name === `/${name}`);
  if (item === undefined) throw new Error(`the fixtures have no container ${name}`);
  edit?.(item);
  return item;
}

/** toContainerInfo of a fixture item, which must give a ContainerInfo. */
function containerInfo(name: string, edit?: (item: InspectJson) => void): ContainerInfo {
  const info = toContainerInfo(inspectItem(name, edit));
  if (info === null) throw new Error(`toContainerInfo gave null for ${name}`);
  return info;
}

/** toContainerInfo of every fixture item, without the nulls. */
function fixtureContainers(raw = inspectRaw): ContainerInfo[] {
  return fixtureItems(raw)
    .map((item) => toContainerInfo(item))
    .filter((info) => info !== null);
}

/** A time on the capture's day, 12 Dec 2026 (UTC), in milliseconds. */
function at(time: string): number {
  return Date.parse(`2026-12-12T${time}Z`);
}

/** The expected ContainerInfo. `dependsOn` comes from parseDependsOn, whose own tests cover it (FR-D5). */
function expected(fields: Omit<ContainerInfo, 'dependsOn'>): ContainerInfo {
  return { ...fields, dependsOn: expect.any(Array) };
}

/** The one project these containers form. */
function projectOf(...containers: ContainerInfo[]): Project {
  const projects = groupProjects(containers);
  if (projects.length !== 1) throw new Error(`expected one project, got ${projects.length}`);
  return projects[0];
}

function serviceNamed(project: Project, name: string): Service {
  const found = project.services.find((service) => service.name === name);
  if (found === undefined) throw new Error(`${project.name} has no service ${name}`);
  return found;
}

const RULE_OF: Record<Severity, Finding['ruleId']> = { error: 'FR-D2', blocked: 'FR-D5', warning: 'FR-D8', info: 'FR-D6' };

/** A hand-written finding about this container; resolved when `resolvedMs` is given (FR-D11). */
function finding(container: ContainerInfo, severity: Severity, resolvedMs?: number): Finding {
  return {
    ruleId: RULE_OF[severity],
    severity,
    service: container.service,
    containerId: container.id,
    title: `${container.service}: ${severity}`,
    explanation: '',
    nextStep: '',
    evidence: [],
    rootCause: false,
    sinceMs: container.createdMs,
    ...(resolvedMs === undefined ? {} : { resolvedMs }),
  };
}

describe('toContainerInfo', () => {
  it('[FR-P1] toContainerInfo maps inspect output: ids, service, number, times, exit code, OOM flag, error text, restart count, healthcheck, memory limit, ports, networks', () => {
    const names = ['web', 'admin', 'cache', 'db', 'hog', 'worker'].map((service) => `wwis-demo-${service}-1`);
    const [web, admin, cache, db, hog, worker] = names.map((name) => inspectItem(name));
    // What the demo's containers share, unless a container below says otherwise.
    const demo = {
      project: 'wwis-demo',
      number: 1,
      oneOff: false,
      oomKilled: false,
      restartCount: 0,
      restarting: false,
      memoryLimitBytes: 0,
      ports: [],
      networks: ['wwis-demo_default'],
    };

    expect(names.map((name) => toContainerInfo(inspectItem(name)))).toEqual([
      // Lost port 18080 to admin (spec §13 A7): never started, so no start or finish time; exit code 128.
      // Times are rounded down: web was created at 23:59:27.283873595.
      expected({
        ...demo,
        id: web.Id,
        name: 'wwis-demo-web-1',
        service: 'web',
        createdMs: at('23:59:27.283'),
        status: 'created',
        exitCode: 128,
        error: web.State.Error,
        hasHealthcheck: false,
        // The port it asked for, since it never got it.
        ports: [{ host: 18080, container: 80, protocol: 'tcp' }],
      }),
      expected({
        ...demo,
        id: admin.Id,
        name: 'wwis-demo-admin-1',
        service: 'admin',
        createdMs: at('23:59:26.880'),
        startedMs: at('23:59:27.691'),
        status: 'running',
        exitCode: 0,
        hasHealthcheck: true,
        healthcheckTest: ['CMD', 'wget', '-q', '-O', '/dev/null', 'http://127.0.0.1/'],
        health: { status: 'healthy', failingStreak: 0, lastOutput: '', lastExitCode: 0 },
        // Bound on 0.0.0.0 and ::, listed once.
        ports: [{ host: 18080, container: 80, protocol: 'tcp' }],
      }),
      // Port 6379 is exposed, not published.
      expected({
        ...demo,
        id: cache.Id,
        name: 'wwis-demo-cache-1',
        service: 'cache',
        createdMs: at('23:59:26.897'),
        startedMs: at('23:59:28.874'),
        status: 'running',
        exitCode: 0,
        hasHealthcheck: true,
        healthcheckTest: ['CMD', 'redis-cli', 'ping'],
        health: { status: 'healthy', failingStreak: 0, lastOutput: 'PONG\n', lastExitCode: 0 },
      }),
      expected({
        ...demo,
        id: db.Id,
        name: 'wwis-demo-db-1',
        service: 'db',
        createdMs: at('23:59:26.882'),
        startedMs: at('23:59:27.985'),
        status: 'running',
        exitCode: 0,
        hasHealthcheck: true,
        healthcheckTest: ['CMD', 'false'],
        health: { status: 'unhealthy', failingStreak: 25, lastOutput: '', lastExitCode: 1 },
      }),
      expected({
        ...demo,
        id: hog.Id,
        name: 'wwis-demo-hog-1',
        service: 'hog',
        createdMs: at('23:59:26.853'),
        startedMs: at('23:59:28.286'),
        finishedMs: at('23:59:28.559'),
        status: 'exited',
        exitCode: 137,
        oomKilled: true,
        hasHealthcheck: false,
        memoryLimitBytes: 16 * 1024 * 1024,
      }),
      // Restarted 5 times (spec §13 A8); the times are those of its last run.
      expected({
        ...demo,
        id: worker.Id,
        name: 'wwis-demo-worker-1',
        service: 'worker',
        createdMs: at('23:59:26.864'),
        startedMs: at('23:59:31.991'),
        finishedMs: at('23:59:32.174'),
        status: 'exited',
        exitCode: 1,
        restartCount: 5,
        hasHealthcheck: false,
      }),
    ]);
  });

  it('[FR-M3] ports are the bound ones while there are any, else the requested ones, each listed once', () => {
    // Running, with a random host port that Docker bound to 32768.
    const bound = containerInfo('wwis-demo-admin-1', (item) => {
      item.HostConfig.PortBindings = {
        '80/tcp': [{ HostIp: '', HostPort: '' }],
        '53/udp': [{ HostIp: '127.0.0.1', HostPort: '5353' }],
      };
      item.NetworkSettings.Ports = {
        '80/tcp': [
          { HostIp: '0.0.0.0', HostPort: '32768' },
          { HostIp: '::', HostPort: '32768' },
        ],
        '443/tcp': null,
        '53/udp': [{ HostIp: '127.0.0.1', HostPort: '5353' }],
      };
    });
    // Never started: the random host port was never bound, so it is left out.
    const requested = containerInfo('wwis-demo-web-1', (item) => {
      item.HostConfig.PortBindings = {
        '80/tcp': [{ HostIp: '', HostPort: '18080' }],
        '443/tcp': [{ HostIp: '', HostPort: '' }],
      };
    });

    expect(bound.ports).toEqual([
      { host: 32768, container: 80, protocol: 'tcp' },
      { host: 5353, container: 53, protocol: 'udp' },
    ]);
    expect(requested.ports).toEqual([{ host: 18080, container: 80, protocol: 'tcp' }]);
  });

  it('[FR-T2] a healthcheck turned off with ["NONE"], or with an empty test, counts as no healthcheck', () => {
    const infos = [['NONE'], []].map((test) =>
      containerInfo('wwis-demo-cache-1', (item) => {
        item.Config.Healthcheck = { Test: test };
        delete item.State.Health;
      }),
    );

    expect(infos.map(({ hasHealthcheck, healthcheckTest }) => ({ hasHealthcheck, healthcheckTest }))).toEqual([
      { hasHealthcheck: false, healthcheckTest: undefined },
      { hasHealthcheck: false, healthcheckTest: undefined },
    ]);
  });

  it("[NFR-7] missing optional fields (no healthcheck, no ports) don't throw", () => {
    const created = '2026-12-12T23:59:26.853667694Z';
    const labels = { [PROJECT]: 'wwis-demo', [SERVICE]: 'bare' };
    // Only what toContainerInfo needs.
    const bare = { Id: 'bare', Created: created, Config: { Labels: labels } };
    // Every other field present with an unexpected type.
    const odd = {
      Id: 'odd',
      Name: 42,
      Created: created,
      RestartCount: '5',
      State: {
        Status: null,
        ExitCode: '1',
        OOMKilled: 'true',
        Error: 7,
        Restarting: 1,
        StartedAt: 'soon',
        FinishedAt: null,
        Health: 'healthy',
      },
      Config: { Labels: { ...labels, [NUMBER]: 'one', [ONEOFF]: 'yes' }, Healthcheck: { Test: 'CMD true' } },
      HostConfig: { Memory: '16m', PortBindings: { '80/tcp': [{ HostIp: '', HostPort: 'any' }] } },
      NetworkSettings: { Ports: { '80/tcp': 'bound' }, Networks: ['default'] },
    };
    const empty: ContainerInfo = {
      id: 'bare',
      name: '',
      project: 'wwis-demo',
      service: 'bare',
      number: 0,
      oneOff: false,
      createdMs: at('23:59:26.853'),
      status: '',
      oomKilled: false,
      restartCount: 0,
      restarting: false,
      hasHealthcheck: false,
      memoryLimitBytes: 0,
      ports: [],
      networks: [],
      dependsOn: [],
    };
    // A healthcheck that hasn't run yet.
    const noChecksYet = containerInfo('wwis-demo-docs-1', (item) => {
      item.State.Health = { Status: 'starting', FailingStreak: 0, Log: [] };
    });

    expect(toContainerInfo(bare)).toEqual(empty);
    expect(toContainerInfo(odd)).toEqual({ ...empty, id: 'odd' });
    expect(noChecksYet.health).toEqual({ status: 'starting', failingStreak: 0 });
  });

  it('[NFR-7] returns null for an item without an Id, a Created time or both Compose labels, without throwing', () => {
    const created = '2026-12-12T23:59:26.853667694Z';
    const labels = { [PROJECT]: 'wwis-demo', [SERVICE]: 'db' };
    const items: unknown[] = [
      null,
      42,
      'container',
      [],
      {},
      { Created: created, Config: { Labels: labels } },
      { Id: 7, Created: created, Config: { Labels: labels } },
      { Id: 'x', Config: { Labels: labels } },
      { Id: 'x', Created: 'yesterday', Config: { Labels: labels } },
      { Id: 'x', Created: created },
      { Id: 'x', Created: created, Config: { Labels: null } },
      { Id: 'x', Created: created, Config: { Labels: { [PROJECT]: 'wwis-demo' } } },
      { Id: 'x', Created: created, Config: { Labels: { [SERVICE]: 'db' } } },
    ];

    expect(items.map((item) => toContainerInfo(item))).toEqual(items.map(() => null));
  });

  it('[FR-D5] toContainerInfo reads dependsOn from the label: api → db, web → admin and cache, the rest none', () => {
    const dependsOnByService = Object.fromEntries(
      fixtureContainers()
        .filter((container) => !container.oneOff)
        .map((container) => [container.service, container.dependsOn]),
    );

    expect(dependsOnByService).toEqual({
      admin: [],
      api: [{ service: 'db', condition: 'service_healthy', restart: false }],
      cache: [],
      db: [],
      docs: [],
      hog: [],
      oneshot: [],
      web: [
        { service: 'admin', condition: 'service_healthy', restart: false },
        { service: 'cache', condition: 'service_started', restart: false },
      ],
      worker: [],
    });
  });

  it('[NFR-7] toContainerInfo sets skippedDependencies only when an entry of the label was skipped', () => {
    // Every depends_on label in the fixtures can be read.
    expect(fixtureContainers().filter((container) => 'skippedDependencies' in container)).toEqual([]);

    const unknownCondition = containerInfo('wwis-demo-api-1', (item) => {
      item.Config.Labels[DEPENDS_ON] = 'db:service_ready:false,cache:service_started:false';
    });
    expect(unknownCondition.dependsOn).toEqual([{ service: 'cache', condition: 'service_started', restart: false }]);
    expect(unknownCondition.skippedDependencies).toBe(1);
  });
});

describe('groupProjects', () => {
  it('[FR-P1] groupProjects groups the fixture containers into wwis-demo with 9 services', () => {
    const projects = groupProjects(fixtureContainers());

    expect(projects.map(({ name }) => name)).toEqual(['wwis-demo']);
    expect(projects[0].services.map(({ name, containers }) => [name, containers.map((c) => c.name)])).toEqual(
      DEMO_SERVICES.map((service) => [service, [`wwis-demo-${service}-1`]]),
    );
    expect(serviceNamed(projects[0], 'db').containers).toEqual([containerInfo('wwis-demo-db-1')]);
    expect(groupProjects(fixtureContainers(emptyInspectRaw))).toEqual([]);
  });

  it('[FR-P1] groupProjects lists every project once, ordered by name, with its services ordered by name', () => {
    const shop = (service: string) =>
      containerInfo('wwis-demo-api-1', (item) => {
        item.Id = `shop-${service}`;
        item.Name = `/shop-${service}-1`;
        item.Config.Labels[PROJECT] = 'shop';
        item.Config.Labels[SERVICE] = service;
      });
    const containers = [shop('orders'), containerInfo('wwis-demo-db-1'), shop('cart'), containerInfo('wwis-demo-api-1')];

    expect(groupProjects(containers).map(({ name, services }) => [name, services.map((s) => s.name)])).toEqual([
      ['shop', ['cart', 'orders']],
      ['wwis-demo', ['api', 'db']],
    ]);
  });

  it('[FR-P2] ignores the plain container and the one-off container', () => {
    const plain = inspectItem('wwis-plain');
    const oneOff = containerInfo('wwis-oneoff');
    const scratch = containerInfo('wwis-oneoff', (item) => {
      item.Config.Labels[PROJECT] = 'scratch';
    });
    const grouped = groupProjects(fixtureContainers()).flatMap((project) =>
      project.services.flatMap((service) => service.containers.map(({ id }) => id)),
    );

    // No Compose labels: not a project's container.
    expect(toContainerInfo(plain)).toBeNull();
    // Made by `docker compose run`: a container of oneshot, without a container number.
    expect(oneOff).toMatchObject({ project: 'wwis-demo', service: 'oneshot', oneOff: true, number: 0 });
    expect(grouped).toHaveLength(9);
    expect(grouped).not.toContain(oneOff.id);
    expect(grouped).not.toContain(plain.Id);
    // A project with only one-off containers isn't listed.
    expect(groupProjects([scratch])).toEqual([]);
  });

  it('[FR-T1] a scaled service keeps one entry per container, ordered by container number', () => {
    const replica = (number: number) =>
      containerInfo('wwis-demo-worker-1', (item) => {
        item.Id = `worker-${number}`;
        item.Name = `/wwis-demo-worker-${number}`;
        item.Config.Labels[NUMBER] = String(number);
      });
    const project = projectOf(replica(10), replica(2), ...fixtureContainers(), replica(3));

    expect(project.services).toHaveLength(9);
    // By number, not as text: 10 comes last.
    expect(serviceNamed(project, 'worker').containers.map(({ name, number }) => [name, number])).toEqual([
      ['wwis-demo-worker-1', 1],
      ['wwis-demo-worker-2', 2],
      ['wwis-demo-worker-3', 3],
      ['wwis-demo-worker-10', 10],
    ]);
  });
});

describe('projectStatus', () => {
  it('[FR-P1] project status is the worst of its services (error > blocked > starting > ok)', () => {
    const containers = fixtureContainers();
    const demo = projectOf(...containers);
    const db = containerInfo('wwis-demo-db-1');
    const api = containerInfo('wwis-demo-api-1');
    // Without api and web, which were created and never started, every container has started or finished;
    // their problems show through findings.
    const settled = projectOf(...containers.filter(({ service }) => service !== 'api' && service !== 'web'));

    expect([
      projectStatus(settled, []),
      projectStatus(demo, []),
      projectStatus(demo, [finding(api, 'blocked')]),
      // The demo once its findings are known: db unhealthy, api blocked by it (spec §10).
      projectStatus(demo, [finding(api, 'blocked'), finding(db, 'error')]),
      projectStatus(demo, [finding(db, 'error'), finding(api, 'blocked')]),
    ]).toEqual(['ok', 'starting', 'blocked', 'error', 'error']);
  });

  it('[FR-P1] a service is starting while a container is created, waiting for its first healthy check, or restarting', () => {
    const cache = containerInfo('wwis-demo-cache-1');
    const starting = [
      containerInfo('wwis-demo-api-1'),
      containerInfo('wwis-demo-docs-1', (item) => {
        item.State.Health = { Status: 'starting', FailingStreak: 0, Log: [] };
      }),
      containerInfo('wwis-demo-worker-1', (item) => {
        item.State.Status = 'restarting';
        item.State.Restarting = true;
      }),
    ];
    // Unhealthy (an error through its finding, FR-D2), exited, killed, and running without a healthcheck.
    const notStarting = [
      containerInfo('wwis-demo-db-1'),
      containerInfo('wwis-demo-oneshot-1'),
      containerInfo('wwis-demo-hog-1'),
      containerInfo('wwis-demo-worker-1', (item) => {
        item.State.Status = 'running';
      }),
    ];

    expect(starting.map((container) => projectStatus(projectOf(cache, container), []))).toEqual(
      starting.map(() => 'starting'),
    );
    expect(notStarting.map((container) => projectStatus(projectOf(cache, container), []))).toEqual(
      notStarting.map(() => 'ok'),
    );
  });

  it("[FR-P1] warnings, info, resolved findings and other projects' findings don't change the status", () => {
    const cache = containerInfo('wwis-demo-cache-1');
    const docs = containerInfo('wwis-demo-docs-1');
    // Another project's container of a service with the same name.
    const shopCache = containerInfo('wwis-demo-cache-1', (item) => {
      item.Id = 'shop-cache';
      item.Config.Labels[PROJECT] = 'shop';
    });
    const project = projectOf(cache, docs);
    const ignored = [
      finding(docs, 'warning'),
      finding(cache, 'info'),
      finding(cache, 'error', at('23:59:40.000')),
      finding(shopCache, 'error'),
    ];

    expect(projectStatus(project, [finding(cache, 'error')])).toBe('error');
    expect(ignored.map((one) => projectStatus(project, [one]))).toEqual(ignored.map(() => 'ok'));
  });
});
