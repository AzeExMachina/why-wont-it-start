import { parseDependsOn } from './dependencies';
import type { ContainerInfo, Finding, Project, ProjectStatus } from './types';

const PROJECT_LABEL = 'com.docker.compose.project';
const SERVICE_LABEL = 'com.docker.compose.service';
const NUMBER_LABEL = 'com.docker.compose.container-number';
const ONEOFF_LABEL = 'com.docker.compose.oneoff';
const DEPENDS_ON_LABEL = 'com.docker.compose.depends_on';

/** Docker's time for a container that never started or never stopped. */
const ZERO_TIME_MS = Date.parse('0001-01-01T00:00:00Z');

type Json = Record<string, unknown>;
type Port = ContainerInfo['ports'][number];

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The value as an object, or an empty one: a missing object has no fields. */
function fieldsOf(value: unknown): Json {
  return isRecord(value) ? value : {};
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function integerOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}

/** A string of digits as a number, as Docker writes port numbers and container numbers. */
function wholeNumber(value: unknown): number | undefined {
  return typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : undefined;
}

/** A Docker time in whole milliseconds, rounded down; undefined for the zero time or text that isn't a time. */
function timeMs(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const ms = Date.parse(value);
  return Number.isNaN(ms) || ms === ZERO_TIME_MS ? undefined : ms;
}

/** `Config.Healthcheck.Test`, unless there is none or it is turned off with `["NONE"]`. */
function healthcheckTestOf(healthcheck: unknown): string[] | undefined {
  const test = fieldsOf(healthcheck).Test;
  if (!Array.isArray(test) || test.length === 0) return undefined;
  if (!test.every((part): part is string => typeof part === 'string')) return undefined;
  return test.length === 1 && test[0] === 'NONE' ? undefined : test;
}

/** `State.Health`, with the output and exit code of the last check Docker kept. */
function healthOf(health: unknown): ContainerInfo['health'] {
  if (!isRecord(health)) return undefined;
  const log = Array.isArray(health.Log) ? health.Log : [];
  const last = fieldsOf(log.at(-1));
  const lastExitCode = integerOf(last.ExitCode);
  return {
    status: textOf(health.Status),
    failingStreak: integerOf(health.FailingStreak) ?? 0,
    ...(typeof last.Output === 'string' ? { lastOutput: last.Output } : {}),
    ...(lastExitCode === undefined ? {} : { lastExitCode }),
  };
}

/** The published ports of a port map such as `{"80/tcp": [{"HostIp": "::", "HostPort": "18080"}]}`, each once. */
function portsOf(portMap: unknown): Port[] {
  const ports: Port[] = [];
  for (const [key, bindings] of Object.entries(fieldsOf(portMap))) {
    const [containerPort, protocol] = key.split('/');
    const container = wholeNumber(containerPort);
    if (container === undefined || protocol === undefined || !Array.isArray(bindings)) continue;
    for (const binding of bindings) {
      const host = wholeNumber(fieldsOf(binding).HostPort);
      const known = ports.some((port) => port.host === host && port.container === container && port.protocol === protocol);
      if (host !== undefined && !known) ports.push({ host, container, protocol });
    }
  }
  return ports;
}

/** The ports Docker bound while there are any, else the ones the container asks for. */
function publishedPorts(networkSettings: Json, hostConfig: Json): Port[] {
  const bound = portsOf(networkSettings.Ports);
  return bound.length > 0 ? bound : portsOf(hostConfig.PortBindings);
}

/** One item of `docker inspect` output as a ContainerInfo, or null when it isn't a Compose container (spec §7, "Inspect items"). */
export function toContainerInfo(item: unknown): ContainerInfo | null {
  if (!isRecord(item)) return null;
  const config = fieldsOf(item.Config);
  const labels = fieldsOf(config.Labels);
  const { Id: id } = item;
  const { [PROJECT_LABEL]: project, [SERVICE_LABEL]: service } = labels;
  const createdMs = timeMs(item.Created);
  if (typeof id !== 'string' || createdMs === undefined) return null;
  if (typeof project !== 'string' || typeof service !== 'string') return null;

  const state = fieldsOf(item.State);
  const hostConfig = fieldsOf(item.HostConfig);
  const networkSettings = fieldsOf(item.NetworkSettings);
  const startedMs = timeMs(state.StartedAt);
  const finishedMs = timeMs(state.FinishedAt);
  const exitCode = integerOf(state.ExitCode);
  const error = textOf(state.Error);
  const healthcheckTest = healthcheckTestOf(config.Healthcheck);
  const health = healthOf(state.Health);
  const { dependencies, skipped } = parseDependsOn(textOf(labels[DEPENDS_ON_LABEL]));

  return {
    id,
    name: textOf(item.Name).replace(/^\//, ''),
    project,
    service,
    number: wholeNumber(labels[NUMBER_LABEL]) ?? 0,
    oneOff: labels[ONEOFF_LABEL] === 'True',
    createdMs,
    ...(startedMs === undefined ? {} : { startedMs }),
    ...(finishedMs === undefined ? {} : { finishedMs }),
    status: textOf(state.Status),
    ...(exitCode === undefined ? {} : { exitCode }),
    oomKilled: state.OOMKilled === true,
    ...(error === '' ? {} : { error }),
    restartCount: integerOf(item.RestartCount) ?? 0,
    restarting: state.Restarting === true,
    hasHealthcheck: healthcheckTest !== undefined,
    ...(healthcheckTest === undefined ? {} : { healthcheckTest }),
    ...(health === undefined ? {} : { health }),
    memoryLimitBytes: integerOf(hostConfig.Memory) ?? 0,
    ports: publishedPorts(networkSettings, hostConfig),
    networks: Object.keys(fieldsOf(networkSettings.Networks)),
    dependsOn: dependencies,
    ...(skipped === 0 ? {} : { skippedDependencies: skipped }),
  };
}

/** The map's entries ordered by key, compared as text: the same names always give the same order. */
function byName<T>(map: Map<string, T>): [string, T][] {
  return [...map].sort(([a], [b]) => (a === b ? 0 : a < b ? -1 : 1));
}

/** The containers' projects and services, ordered by name, without one-off containers (FR-P1, FR-P2, FR-T1). */
export function groupProjects(containers: readonly ContainerInfo[]): Project[] {
  const projects = new Map<string, Map<string, ContainerInfo[]>>();
  for (const container of containers) {
    if (container.oneOff) continue;
    const services = projects.get(container.project) ?? new Map<string, ContainerInfo[]>();
    const serviceContainers = services.get(container.service) ?? [];
    serviceContainers.push(container);
    services.set(container.service, serviceContainers);
    projects.set(container.project, services);
  }
  return byName(projects).map(([name, services]) => ({
    name,
    services: byName(services).map(([serviceName, serviceContainers]) => ({
      name: serviceName,
      containers: serviceContainers.sort((a, b) => a.number - b.number),
    })),
  }));
}

/** Created and never started, waiting for its first healthy check, or being restarted by Docker. */
function isStarting(container: ContainerInfo): boolean {
  if (container.status === 'created' || container.restarting) return true;
  return container.status === 'running' && container.health?.status === 'starting';
}

/**
 * The worst status of the project's services (FR-P1). A service takes the worst status of its containers,
 * so the project's is the worst of all its containers'.
 */
export function projectStatus(project: Project, findings: readonly Finding[]): ProjectStatus {
  const containers = project.services.flatMap((service) => service.containers);
  const ids = new Set(containers.map(({ id }) => id));
  const open = findings.filter((finding) => finding.resolvedMs === undefined && ids.has(finding.containerId));
  if (open.some(({ severity }) => severity === 'error')) return 'error';
  if (open.some(({ severity }) => severity === 'blocked')) return 'blocked';
  return containers.some(isStarting) ? 'starting' : 'ok';
}
