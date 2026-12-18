// Which gateway the app reads Docker through (spec §6): DdClientGateway on the client Docker Desktop injects as
// window.ddClient, or, in fake mode, FakeDockerGateway on a recorded fixture set, named by ?fake= in the URL.
import { afterEach, describe, expect, it, vi } from 'vitest';
import demoEventsRaw from '../test/fixtures/wwis-demo/events.jsonl?raw';
import demoIdsRaw from '../test/fixtures/wwis-demo/ids.txt?raw';
import demoInspectRaw from '../test/fixtures/wwis-demo/inspect.json?raw';
import demoMetaRaw from '../test/fixtures/wwis-demo/meta.json?raw';
import { listContainerIdsCommand } from './commands';
import { DdClientGateway } from './ddClientGateway';
import { FakeDockerGateway, loadFixtureSet } from './fakeGateway';
import { selectGateway } from './selectGateway';

const nonBlank = (raw: string): string[] => raw.split('\n').filter((line) => line !== '');

const PLAIN_ID = (() => {
  const plain = (JSON.parse(demoInspectRaw) as { Id: string; Name: string }[]).find(({ Name }) => Name === '/wwis-plain');
  if (plain === undefined) throw new Error('the capture has no container named wwis-plain');
  return plain.Id;
})();

/** What `ps` gives on each fixture set (§8, "Fake gateway"): the ids of its ids.txt but the plain container's. */
const IDS_OF_SET: Record<string, string[]> = {
  'wwis-demo': nonBlank(demoIdsRaw).filter((id) => id !== PLAIN_ID),
  empty: [],
};

// The wwis-demo capture window (meta.json).
const { sinceSec: SINCE_SEC, untilSec: UNTIL_SEC } = JSON.parse(demoMetaRaw) as { sinceSec: number; untilSec: number };
const SINCE_MS = SINCE_SEC * 1000;
const UNTIL_MS = UNTIL_SEC * 1000;

/** The lines of the demo project in the capture: all of them but wwis-plain's, which have no Compose label. */
const DEMO_PROJECT_LINES = nonBlank(demoEventsRaw).filter(
  (line) =>
    (JSON.parse(line) as { Actor: { Attributes: Record<string, string> } }).Actor.Attributes[
      'com.docker.compose.project'
    ] === 'wwis-demo',
);

/** A time of the browser's clock, two days after the capture. */
const BROWSER_MS = Date.UTC(2026, 11, 15, 12, 0, 0);

/** The ids the stand-in client's `ps` prints. */
const DESKTOP_IDS = ['a'.repeat(64), 'b'.repeat(64)];

/**
 * A hand-written stand-in for the Extensions SDK client that Docker Desktop injects into the extension's page as
 * `window.ddClient`: the part a gateway uses, `docker.cli.exec`, where every command prints DESKTOP_IDS.
 */
function standInDdClient() {
  const stdout = DESKTOP_IDS.map((id) => `${id}\n`).join('');
  const exec = vi.fn<(cmd: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>>(
    async () => ({ code: 0, stdout, stderr: '' }),
  );
  return { docker: { cli: { exec } } };
}

/** Puts the page at this query string, such as `?fake=empty`, or `''` for none. */
function openPage(search: string): void {
  window.history.replaceState(null, '', `/${search}`);
}

describe('selectGateway', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    openPage('');
  });

  it('[§6] uses DdClientGateway when window.ddClient exists and there is no ?fake=', async () => {
    const client = standInDdClient();
    vi.stubGlobal('ddClient', client);
    openPage('');

    const { gateway } = await selectGateway();

    expect(gateway).toBeInstanceOf(DdClientGateway);
    // It runs its commands with the client Docker Desktop injected.
    expect(await gateway.listContainerIds()).toEqual(DESKTOP_IDS);
    const { cmd, args } = listContainerIdsCommand();
    expect(client.docker.cli.exec).toHaveBeenCalledWith(cmd, args);
  });

  it('[§6] uses FakeDockerGateway with the named set for ?fake=wwis-demo or ?fake=empty', async () => {
    for (const set of ['wwis-demo', 'empty']) {
      // Outside Docker Desktop, and inside it, where ?fake= wins over window.ddClient.
      for (const insideDesktop of [false, true]) {
        vi.unstubAllGlobals();
        const client = standInDdClient();
        if (insideDesktop) vi.stubGlobal('ddClient', client);
        openPage(`?fake=${set}`);

        const { gateway } = await selectGateway();

        expect(gateway, `?fake=${set}, inside Docker Desktop: ${insideDesktop}`).toBeInstanceOf(FakeDockerGateway);
        expect(await gateway.listContainerIds(), `?fake=${set}, inside Docker Desktop: ${insideDesktop}`).toEqual(
          IDS_OF_SET[set],
        );
        expect(client.docker.cli.exec).not.toHaveBeenCalled();
      }
    }
  });

  it('[§6] uses FakeDockerGateway with wwis-demo when window.ddClient is missing', async () => {
    openPage('');
    expect('ddClient' in window).toBe(false);

    const { gateway } = await selectGateway();

    expect(gateway).toBeInstanceOf(FakeDockerGateway);
    expect(await gateway.listContainerIds()).toEqual(IDS_OF_SET['wwis-demo']);
  });

  it("[§6] in fake mode, the clock starts at the end of the set's capture and moves with the browser's clock", async () => {
    // The browser's clock reads the start of the capture, so only a clock at its end has reached all its events.
    vi.useFakeTimers({ toFake: ['Date'], now: SINCE_MS });
    openPage('?fake=wwis-demo');

    const { gateway, now } = await selectGateway();

    expect(now()).toBe(UNTIL_MS);
    vi.setSystemTime(SINCE_MS + 1500);
    expect(now()).toBe(UNTIL_MS + 1500);

    // The fake reads the same clock: its live stream sends every event of the capture right after it opens.
    const lines: string[] = [];
    const stream = gateway.liveEvents(
      { project: 'wwis-demo', sinceSec: SINCE_SEC },
      { onLine: (line) => lines.push(line), onEnd: () => {} },
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    stream.close();
    expect(lines).toEqual(DEMO_PROJECT_LINES);
  });

  it('[§6] ?fake=wwis-net uses the wwis-net set', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: BROWSER_MS });
    openPage('?fake=wwis-net');

    const { gateway, now } = await selectGateway();

    expect(gateway).toBeInstanceOf(FakeDockerGateway);
    // ps lists the containers of the networks demo (spec §10), and inspect gives theirs.
    const items = (await gateway.inspect(await gateway.listContainerIds())) as {
      Config: { Labels: Record<string, string> };
    }[];
    expect(items.map(({ Config }) => Config.Labels['com.docker.compose.project'])).toEqual(Array(6).fill('wwis-net'));
    expect(items.map(({ Config }) => Config.Labels['com.docker.compose.service']).sort()).toEqual([
      'api', 'cache', 'db', 'metrics', 'proxy', 'shop',
    ]);
    // The clock starts at the end of the wwis-net capture.
    const { meta } = await loadFixtureSet('wwis-net');
    const { untilSec } = JSON.parse(meta ?? '{}') as { untilSec?: number };
    expect(untilSec, 'meta.json of wwis-net has untilSec').toEqual(expect.any(Number));
    expect(now()).toBe((untilSec ?? Number.NaN) * 1000);
  });

  it("[§6] a set without meta.json (empty) reads the browser's clock", async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: BROWSER_MS });
    openPage('?fake=empty');

    const { now } = await selectGateway();

    expect(now()).toBe(BROWSER_MS);
    vi.setSystemTime(BROWSER_MS + 1500);
    expect(now()).toBe(BROWSER_MS + 1500);
  });

  it('[§6] a ?fake= that names no fixture set rejects with an error naming it and the sets, and reads nothing', async () => {
    const client = standInDdClient();
    vi.stubGlobal('ddClient', client);

    for (const name of ['nope', '']) {
      openPage(`?fake=${name}`);
      await expect(selectGateway(), `?fake=${name}`).rejects.toMatchObject({
        message: `No fixture set named "${name}". Sets: empty, wwis-demo, wwis-net.`,
      });
    }
    expect(client.docker.cli.exec).not.toHaveBeenCalled();
  });
});
