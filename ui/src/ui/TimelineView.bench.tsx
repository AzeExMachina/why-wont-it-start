// Benchmark of the timeline view (NFR-3, docs/testing.md "Performance"): the work of a clock tick, which comes every
// second while the Timeline tab is shown (FR-T4), with 50 containers of one service as in demo/many.yaml. It runs on
// the real project store, the fake gateway and the recorded fixtures, with cache scaled to 50 containers in memory.
// Run it with `npm run bench` in ui/. jsdom lays nothing out, so the times compare versions of the view; they aren't
// the times of Docker Desktop's Chromium, which the performance check records.
import { DockerMuiV6ThemeProvider } from '@docker/docker-mui-theme';
import { act, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { disposeStores, memoryStorage, storeOnFixtures, withCacheScaledTo } from '../test/storeOnFixtures';
import { TimelineView } from './TimelineView';

afterEach(() => {
  disposeStores();
  vi.useRealTimers();
});

test('[NFR-3] a clock tick of the timeline, with cache scaled to 50 containers (58 rows)', async ({ bench }) => {
  vi.useFakeTimers();
  const { store, now } = await storeOnFixtures({ fixtures: await withCacheScaledTo(50), storage: memoryStorage('wwis-demo') });
  await store.start();
  render(
    <DockerMuiV6ThemeProvider>
      <TimelineView store={store} now={now} />
    </DockerMuiV6ThemeProvider>,
  );
  expect(screen.getAllByRole('group', { name: /^cache #\d+$/ })).toHaveLength(50);

  await bench('a clock tick', async () => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
  }).run();
});
