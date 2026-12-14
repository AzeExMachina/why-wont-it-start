import { explainExitCode } from '../../exitCodes';
import type { ContainerTimeline, Finding, Phase, PhaseSpan } from '../../types';
import type { RuleContext } from '../types';

/** One evidence row, left out when its value is undefined. */
export type EvidenceRow = [label: string, value: string | undefined];

/** The texts and time a rule gives; the rest of a Finding comes from the context. */
export type FindingFields = Pick<Finding, 'ruleId' | 'severity' | 'title' | 'explanation' | 'nextStep' | 'sinceMs'>;

/** The finding of the context's container, with the evidence rows that have a value. Rules leave rootCause false. */
export function finding({ container }: RuleContext, fields: FindingFields, rows: EvidenceRow[]): Finding {
  return {
    ...fields,
    service: container.service,
    containerId: container.id,
    evidence: rows.flatMap(([label, value]) => (value === undefined ? [] : [{ label, value }])),
    rootCause: false,
  };
}

/** The phase of the timeline's last span: the container's current phase. */
export function currentPhase(timeline: ContainerTimeline): Phase | undefined {
  return timeline.spans.at(-1)?.phase;
}

/** When the container's current phase began, or its creation time when its timeline has no spans. */
export function currentPhaseStart({ container, timeline }: RuleContext): number {
  return timeline.spans.at(-1)?.fromMs ?? container.createdMs;
}

/** An exit code with its meaning (FR-D9): "1 — application error". */
export function exitCodeText(code: number, oomKilled: boolean): string {
  return `${code} — ${explainExitCode(code, { oomKilled })}`;
}

/** A span opened by an exit, `exited` or `oom-killed`, that has an exit code. */
export function isExitWithCode(span: PhaseSpan | undefined): span is PhaseSpan & { exitCode: number } {
  return (span?.phase === 'exited' || span?.phase === 'oom-killed') && span.exitCode !== undefined;
}

/** The exit code of the timeline's last exit that has one, with its meaning, or undefined when there is none. */
export function lastExitCodeText(timeline: ContainerTimeline): string | undefined {
  const span = timeline.spans.findLast(isExitWithCode);
  return span === undefined ? undefined : exitCodeText(span.exitCode, span.phase === 'oom-killed');
}
