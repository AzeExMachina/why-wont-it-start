import { describe, expect, it } from 'vitest';
import { demo, eventsOf, ruleContext } from '../../../test/demoStack';
import type { Finding } from '../../types';
import { portConflict } from './portConflict';

/** The finding for web with this State.Error. */
function withError(error: string | undefined): Finding | null {
  return portConflict(ruleContext({ ...demo('web'), error }));
}

describe('portConflict', () => {
  it('[FR-D3] the port-conflict container is found, with port 18080 parsed from the error', () => {
    const web = demo('web');
    const [create] = eventsOf(web);

    // Spec §13 A7: web lost port 18080 to admin and stays created, with only a create event.
    expect(web.error).toMatch(/Bind for 0\.0\.0\.0:18080 failed: port is already allocated$/);
    expect(eventsOf(web).map(({ kind }) => kind)).toEqual(['create']);
    expect(portConflict(ruleContext(web))).toEqual({
      ruleId: 'FR-D3',
      severity: 'error',
      service: 'web',
      containerId: web.id,
      title: "web can't use port 18080",
      explanation: "Another container or program already uses port 18080, so Docker couldn't start web.",
      nextStep: 'Free port 18080 or publish a different host port.',
      evidence: [
        { label: 'Error', value: web.error },
        { label: 'Port', value: '18080' },
      ],
      rootCause: false,
      sinceMs: create.timeMs,
    });
    // With its events lost (A4), backfill's created span starts at Created.
    expect(portConflict(ruleContext(web, { events: [] }))).toMatchObject({ ruleId: 'FR-D3', sinceMs: web.createdMs });
  });

  it('[FR-D3] reads the port of the first IPv4 or IPv6 address in the texts Docker gives for a port in use', () => {
    const cases: [string, string][] = [
      ['Bind for [::]:5432 failed: port is already allocated', '5432'],
      ['listen tcp4 0.0.0.0:8443: bind: address already in use', '8443'],
      ['listen tcp6 [::1]:9000: bind: address already in use', '9000'],
      [
        'Ports are not available: exposing port TCP 127.0.0.1:3000 -> 0.0.0.0:0: listen tcp 127.0.0.1:3000: bind: ' +
          'An attempt was made to access a socket in a way forbidden by its access permissions.',
        '3000',
      ],
    ];

    for (const [error, port] of cases) {
      expect(withError(error), error).toMatchObject({
        title: `web can't use port ${port}`,
        explanation: `Another container or program already uses port ${port}, so Docker couldn't start web.`,
        nextStep: `Free port ${port} or publish a different host port.`,
        evidence: [
          { label: 'Error', value: error },
          { label: 'Port', value: port },
        ],
      });
    }
  });

  it('[FR-D3] without a port from 1 to 65535 in the error, the texts speak of "its port"', () => {
    for (const error of [
      'driver failed programming external connectivity: port is already allocated',
      'Bind for 0.0.0.0:0 failed: port is already allocated',
      'Bind for 0.0.0.0:70000 failed: port is already allocated',
    ]) {
      expect(withError(error), error).toMatchObject({
        ruleId: 'FR-D3',
        title: "web can't use its port",
        explanation: "Another container or program already uses a port that web publishes, so Docker couldn't start web.",
        nextStep: 'Free the port or publish a different host port.',
        evidence: [{ label: 'Error', value: error }],
      });
    }
  });

  it('[FR-D3] other errors, a different case and no error are not a port conflict', () => {
    expect(withError(undefined)).toBeNull();
    expect(withError('OCI runtime create failed: exec: "nope": executable file not found in $PATH')).toBeNull();
    expect(withError('Bind for 0.0.0.0:18080 failed: PORT IS ALREADY ALLOCATED')).toBeNull();
  });
});
