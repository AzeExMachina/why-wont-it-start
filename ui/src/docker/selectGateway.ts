// Which gateway the app reads Docker through, chosen once when the page loads (spec §6): in fake mode, a fake on the
// fixture set that ?fake= names, or on wwis-demo outside Docker Desktop; inside it, the Docker Desktop gateway.
import { createDockerDesktopClient } from '@docker/extension-api-client';
import { DdClientGateway } from './ddClientGateway';
import { FakeDockerGateway, fixtureSetNames, loadFixtureSet, type FixtureSet } from './fakeGateway';
import type { DockerGateway } from './gateway';

/** The set fake mode reads outside Docker Desktop when the URL names none. */
const DEFAULT_FIXTURE_SET = 'wwis-demo';

export interface SelectedGateway {
  gateway: DockerGateway;
  /** The time in milliseconds: the clock the store, the views and a fake gateway read. */
  now: () => number;
}

const browserNow = (): number => Date.now();

/**
 * Fake mode's clock (§6): the end of the set's capture window now, moving with the browser's clock from there, so the
 * app sees the stack as Docker answered at the end of the capture. A set without meta.json reads the browser's clock.
 */
function captureClock(set: FixtureSet): () => number {
  const untilSec = set.meta === undefined ? undefined : (JSON.parse(set.meta) as { untilSec?: unknown }).untilSec;
  if (typeof untilSec !== 'number') return browserNow;
  const startMs = untilSec * 1000;
  const loadedMs = Date.now();
  return () => startMs + (Date.now() - loadedMs);
}

/**
 * The gateway for this page and the clock to read with it. Rejects, having read nothing, when `?fake=` names no fixture
 * set; the error's message says which sets there are.
 */
export async function selectGateway(): Promise<SelectedGateway> {
  const named = new URLSearchParams(window.location.search).get('fake');
  // Docker Desktop injects its client into the extension's page; createDockerDesktopClient() reads it from there.
  const insideDesktop = Boolean((window as { ddClient?: unknown }).ddClient);
  if (named === null && insideDesktop) {
    return { gateway: new DdClientGateway(createDockerDesktopClient()), now: browserNow };
  }

  const name = named ?? DEFAULT_FIXTURE_SET;
  const names = fixtureSetNames();
  if (!names.includes(name)) throw new Error(`No fixture set named "${name}". Sets: ${names.join(', ')}.`);
  const set = await loadFixtureSet(name);
  const now = captureClock(set);
  return { gateway: new FakeDockerGateway(set, { now }), now };
}
