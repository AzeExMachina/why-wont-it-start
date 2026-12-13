import type { Dependency, DependencyCondition } from './types';

const CONDITIONS: readonly DependencyCondition[] = ['service_started', 'service_healthy', 'service_completed_successfully'];

function isCondition(value: string): value is DependencyCondition {
  return (CONDITIONS as readonly string[]).includes(value);
}

/** One `service:condition:restart` entry of the label, or undefined when it can't be read. */
function readEntry(entry: string): Dependency | undefined {
  const parts = entry.split(':');
  if (parts.length !== 3) return undefined;
  const [service, condition, restart] = parts;
  if (service === '' || !isCondition(condition)) return undefined;
  if (restart !== 'true' && restart !== 'false') return undefined;
  return { service, condition, restart: restart === 'true' };
}

/**
 * The label `com.docker.compose.depends_on`, such as `admin:service_healthy:false,cache:service_started:false`,
 * as dependencies ordered by service name, with the number of entries that couldn't be read (spec §7, "Dependencies").
 */
export function parseDependsOn(label?: string): { dependencies: Dependency[]; skipped: number } {
  const dependencies: Dependency[] = [];
  let skipped = 0;
  if (label === undefined || label === '') return { dependencies, skipped };
  for (const entry of label.split(',')) {
    const dependency = readEntry(entry);
    if (dependency === undefined) skipped += 1;
    else dependencies.push(dependency);
  }
  dependencies.sort((a, b) => (a.service === b.service ? 0 : a.service < b.service ? -1 : 1));
  return { dependencies, skipped };
}
