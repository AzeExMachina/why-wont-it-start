import { describe, expect, it } from 'vitest';
import {
  DEMO_NOW_MS,
  demo,
  demoContainers,
  demoProject,
  demoTimelines,
  ruleContext,
  withContainer,
} from '../../test/demoStack';
import { backfillTimeline } from '../backfill';
import type { ContainerInfo, Finding } from '../types';
import { runRules } from './engine';
import { crashLoop } from './rules/crashLoop';
import { outOfMemory } from './rules/outOfMemory';
import { portConflict } from './rules/portConflict';
import { unhealthy } from './rules/unhealthy';

/** Rules D1–D4, in the order of their IDs. */
const RULES = [crashLoop, unhealthy, portConflict, outOfMemory];

/** Every field of a Finding (spec §7): a finding has no other, such as an action to run. */
const FINDING_FIELDS = [
  'ruleId', 'severity', 'service', 'containerId', 'title', 'explanation', 'nextStep', 'evidence',
  'rootCause', 'blockedBy', 'sinceMs', 'resolvedMs',
];

/** The finding, which the test needs the rule to give. */
function found(finding: Finding | null): Finding {
  if (finding === null) throw new Error('expected a finding, got null');
  return finding;
}

/** Rule and service of each finding, to read the results at a glance. */
function summary(findings: Finding[]): string[] {
  return findings.map(({ ruleId, service }) => `${ruleId} ${service}`);
}

describe('runRules', () => {
  it('[FR-D*] the wwis-demo fixtures give D2 db, D4 hog, D3 web and D1 worker, in the order of the services', () => {
    const findings = runRules(demoProject, demoTimelines, DEMO_NOW_MS);

    expect(summary(findings)).toEqual(['FR-D2 db', 'FR-D4 hog', 'FR-D3 web', 'FR-D1 worker']);
    expect(findings).toEqual([
      found(unhealthy(ruleContext(demo('db')))),
      found(outOfMemory(ruleContext(demo('hog')))),
      found(portConflict(ruleContext(demo('web')))),
      found(crashLoop(ruleContext(demo('worker')))),
    ]);
  });

  it('[FR-D*] the rules of a container run in the order of their IDs', () => {
    const worker: ContainerInfo = {
      ...demo('worker'),
      oomKilled: true,
      error: 'Bind for 0.0.0.0:9000 failed: port is already allocated',
    };
    const findings = runRules(withContainer(demoProject, worker), demoTimelines, DEMO_NOW_MS);

    expect(summary(findings)).toEqual(['FR-D2 db', 'FR-D4 hog', 'FR-D3 web', 'FR-D1 worker', 'FR-D3 worker', 'FR-D4 worker']);
  });

  it('[FR-D*] timelines are matched by containerId; a container without one gets backfillTimeline(container, [])', () => {
    const reversed = [...demoTimelines].reverse();
    const withoutEvents = demoContainers.map((container) => backfillTimeline(container, []));

    expect(runRules(demoProject, reversed, DEMO_NOW_MS)).toEqual(runRules(demoProject, demoTimelines, DEMO_NOW_MS));
    expect(runRules(demoProject, [], DEMO_NOW_MS)).toEqual(runRules(demoProject, withoutEvents, DEMO_NOW_MS));
    // Without events (A4), docker inspect still shows the same four problems.
    expect(summary(runRules(demoProject, [], DEMO_NOW_MS))).toEqual([
      'FR-D2 db', 'FR-D4 hog', 'FR-D3 web', 'FR-D1 worker',
    ]);
  });

  it('[FR-D*] each rule returns null for a healthy container (cache)', () => {
    const cache = demo('cache');

    expect(cache).toMatchObject({ status: 'running', health: { status: 'healthy' }, restartCount: 0, oomKilled: false });
    expect(cache.error).toBeUndefined();
    for (const rule of RULES) expect(rule(ruleContext(cache)), rule.name).toBeNull();
  });

  it('[FR-D*] the next step is text only (contains no instruction to run anything automatically)', () => {
    const findings = [
      ...runRules(demoProject, demoTimelines, DEMO_NOW_MS),
      ...runRules(demoProject, [], DEMO_NOW_MS),
    ];

    expect(findings).toHaveLength(8);
    for (const finding of findings) {
      const label = `${finding.ruleId} ${finding.service}`;
      expect(typeof finding.nextStep, label).toBe('string');
      expect(FINDING_FIELDS, label).toEqual(expect.arrayContaining(Object.keys(finding)));
      for (const { label: name, value } of finding.evidence) expect(typeof value, `${label}: ${name}`).toBe('string');
      expect(finding.rootCause, label).toBe(false);
    }
  });
});
