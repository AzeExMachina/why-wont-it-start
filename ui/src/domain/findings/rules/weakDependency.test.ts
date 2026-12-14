import { describe, expect, it } from 'vitest';
import { demo, eventsOf, ruleContext, withOtherContainer } from '../../../test/demoStack';
import type { ContainerInfo, Dependency, DependencyCondition, Finding } from '../../types';
import { weakDependency } from './weakDependency';

/** The finding, which the test needs the rule to give. */
function found(finding: Finding | null): Finding {
  if (finding === null) throw new Error('expected a finding, got null');
  return finding;
}

function dependency(service: string, condition: DependencyCondition): Dependency {
  return { service, condition, restart: false };
}

/** web, waiting for these dependencies instead of admin and cache. */
function webWaitingFor(...dependsOn: Dependency[]): ContainerInfo {
  return { ...demo('web'), dependsOn };
}

describe('weakDependency', () => {
  it('[FR-D6] web → cache is a weak dependency because cache has a healthcheck', () => {
    const web = demo('web');
    const [create] = eventsOf(web);

    // Spec §13 A2: web waits for admin to be healthy, and for cache only to start.
    expect(web.dependsOn).toEqual([dependency('admin', 'service_healthy'), dependency('cache', 'service_started')]);
    expect(demo('cache').hasHealthcheck).toBe(true);
    expect(eventsOf(web).map(({ kind }) => kind)).toEqual(['create']);
    expect(weakDependency(ruleContext(web))).toEqual({
      ruleId: 'FR-D6',
      severity: 'info',
      service: 'web',
      containerId: web.id,
      title: "web doesn't wait for cache to be ready",
      explanation: 'cache has a healthcheck, but web waits only for cache to start, so web can start before cache is ready.',
      nextStep: 'Use condition: service_healthy so web waits for cache.',
      evidence: [
        { label: 'Dependency', value: 'cache' },
        { label: 'Condition', value: 'service_started' },
      ],
      rootCause: false,
      sinceMs: create.timeMs,
    });
  });

  it('[FR-D6] no finding when the dependency has no healthcheck', () => {
    const web = demo('web');
    const cacheWithoutHealthcheck: ContainerInfo = { ...demo('cache'), hasHealthcheck: false };

    expect(weakDependency(withOtherContainer(ruleContext(web), cacheWithoutHealthcheck))).toBeNull();
    // worker has no healthcheck; queue has no container in the project.
    expect(demo('worker').hasHealthcheck).toBe(false);
    expect(weakDependency(ruleContext(webWaitingFor(dependency('worker', 'service_started'))))).toBeNull();
    expect(weakDependency(ruleContext(webWaitingFor(dependency('queue', 'service_started'))))).toBeNull();
    // A dependency with a healthcheck that is waited for until healthy or done is not weak.
    expect(weakDependency(ruleContext(demo('api')))).toBeNull();
    expect(weakDependency(ruleContext(webWaitingFor(dependency('cache', 'service_healthy'))))).toBeNull();
    expect(weakDependency(ruleContext(webWaitingFor(dependency('cache', 'service_completed_successfully'))))).toBeNull();
    // A service without dependencies.
    expect(weakDependency(ruleContext(demo('cache')))).toBeNull();
  });

  it('[FR-D6] reports the first weak dependency, by service name', () => {
    const both = webWaitingFor(dependency('admin', 'service_started'), dependency('cache', 'service_started'));
    const afterOneWithout = webWaitingFor(dependency('api', 'service_started'), dependency('cache', 'service_started'));

    expect(found(weakDependency(ruleContext(both))).evidence).toEqual([
      { label: 'Dependency', value: 'admin' },
      { label: 'Condition', value: 'service_started' },
    ]);
    expect(found(weakDependency(ruleContext(afterOneWithout))).title).toBe("web doesn't wait for cache to be ready");
  });
});
