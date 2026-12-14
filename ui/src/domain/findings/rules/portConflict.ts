import type { Finding } from '../../types';
import type { RuleContext } from '../types';
import { currentPhaseStart, finding } from './common';

/** The texts in State.Error that say a port is in use (FR-D3), matched case as written. */
const PORT_IN_USE = ['port is already allocated', 'address already in use', 'bind:'];

/** An IPv4 address, or an IPv6 address in brackets, with a port: `0.0.0.0:18080`, `[::]:18080`. */
const ADDRESS_WITH_PORT = /(?:\d{1,3}(?:\.\d{1,3}){3}|\[[0-9A-Fa-f:.]*\]):(\d+)/;

const LAST_PORT = 65535;

/** The port of the first address with a port in the error, or undefined when it isn't from 1 to 65535. */
function portOf(error: string): number | undefined {
  const match = ADDRESS_WITH_PORT.exec(error);
  const port = match === null ? undefined : Number(match[1]);
  return port !== undefined && port >= 1 && port <= LAST_PORT ? port : undefined;
}

/** FR-D3, port conflict: State.Error says that a port the container publishes is in use (spec §7, "Findings"). */
export function portConflict(ctx: RuleContext): Finding | null {
  const { service, error } = ctx.container;
  if (error === undefined || !PORT_IN_USE.some((text) => error.includes(text))) return null;

  const port = portOf(error);
  const texts =
    port === undefined
      ? {
          title: `${service} can't use its port`,
          explanation: `Another container or program already uses a port that ${service} publishes, so Docker couldn't start ${service}.`,
          nextStep: 'Free the port or publish a different host port.',
        }
      : {
          title: `${service} can't use port ${port}`,
          explanation: `Another container or program already uses port ${port}, so Docker couldn't start ${service}.`,
          nextStep: `Free port ${port} or publish a different host port.`,
        };
  return finding(
    ctx,
    { ruleId: 'FR-D3', severity: 'error', ...texts, sinceMs: currentPhaseStart(ctx) },
    [
      ['Error', error],
      ['Port', port === undefined ? undefined : String(port)],
    ],
  );
}
