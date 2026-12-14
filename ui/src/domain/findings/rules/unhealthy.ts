import type { Finding } from '../../types';
import type { RuleContext } from '../types';
import { currentPhase, currentPhaseStart, finding } from './common';

/** The longest healthcheck output shown, in characters (FR-D2). */
export const HEALTH_OUTPUT_MAX = 500;

/** A healthcheck command: as the evidence shows it, and as `docker exec` runs it. */
interface HealthcheckCommand {
  shown: string;
  exec: string;
}

/** A CMD argument as a shell reads it: wrapped in single quotes when it is empty or contains white space. */
function quoted(argument: string): string {
  return argument === '' || /\s/.test(argument) ? `'${argument}'` : argument;
}

/** The command of Config.Healthcheck.Test, or undefined without a CMD or CMD-SHELL test. */
function healthcheckCommand(test: string[] | undefined): HealthcheckCommand | undefined {
  const [form, ...rest] = test ?? [];
  if (form === 'CMD') {
    const command = rest.map(quoted).join(' ');
    return { shown: command, exec: command };
  }
  if (form === 'CMD-SHELL') {
    const command = rest.join(' ');
    return { shown: command, exec: `sh -c '${command}'` };
  }
  return undefined;
}

/** The last check's output without white space at both ends, cut to HEALTH_OUTPUT_MAX characters. */
function outputText(output: string | undefined): string | undefined {
  if (output === undefined) return undefined;
  const characters = Array.from(output.trim());
  if (characters.length === 0) return '(no output)';
  if (characters.length <= HEALTH_OUTPUT_MAX) return characters.join('');
  return `${characters.slice(0, HEALTH_OUTPUT_MAX).join('')}…`;
}

/** FR-D2, unhealthy: the container's current phase is `unhealthy` (spec §7, "Findings"). */
export function unhealthy(ctx: RuleContext): Finding | null {
  const { container, timeline } = ctx;
  if (currentPhase(timeline) !== 'unhealthy') return null;

  const { service, name, health } = container;
  const command = healthcheckCommand(container.healthcheckTest);
  return finding(
    ctx,
    {
      ruleId: 'FR-D2',
      severity: 'error',
      title: `${service} is unhealthy`,
      explanation: `${service} is running, but its healthcheck fails, so services that wait for ${service} to be healthy don't start.`,
      nextStep:
        command === undefined
          ? 'Run the healthcheck yourself with docker exec.'
          : `Run the healthcheck yourself: docker exec ${name} ${command.exec}`,
      sinceMs: currentPhaseStart(ctx),
    },
    [
      ['Healthcheck', command?.shown],
      ['Failing streak', health === undefined ? undefined : String(health.failingStreak)],
      ['Last check exit code', health?.lastExitCode === undefined ? undefined : String(health.lastExitCode)],
      ['Last check output', outputText(health?.lastOutput)],
    ],
  );
}
