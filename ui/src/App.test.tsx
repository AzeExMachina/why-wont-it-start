// The app shell (spec §6): the header, the project picker, the Timeline and Map tabs and the findings area, on the real
// project store with the fake gateway and the recorded fixtures (src/test/storeOnFixtures.ts).
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import App from './App';
import { disposeStores, memoryStorage, storeOnFixtures } from './test/storeOnFixtures';

const PROJECT = 'wwis-demo';

const header = (): HTMLElement => screen.getByRole('heading', { level: 1, name: "Why won't it start?" });

describe('App', () => {
  afterEach(() => {
    disposeStores();
    vi.unstubAllGlobals();
  });

  it(`[FR-P4] always shows the header "Why won't it start?"`, async () => {
    const { store } = await storeOnFixtures({ fixtures: 'empty' });
    render(<App store={store} />);
    // While the project list is read...
    expect(header()).toBeVisible();

    await act(async () => {
      await store.start();
    });

    // ...and once it says there are no Compose projects.
    expect(screen.getByText('docker compose up -d')).toBeVisible();
    expect(header()).toBeVisible();
  });

  it('[NFR-4] renders inside the Docker MUI theme without accessibility violations', async () => {
    // Docker Desktop injects these theme options into the extension's page.
    // A distinctive background shows that the app took its theme from them.
    vi.stubGlobal('__ddMuiV6Themes', {
      light: { palette: { mode: 'light', background: { default: '#f4f4f6' } } },
      dark: { palette: { mode: 'dark', background: { default: '#1e1f24' } } },
    });
    // The whole shell: the saved project is chosen again, so the tabs and the findings area show.
    const { store } = await storeOnFixtures({ storage: memoryStorage(PROJECT) });
    await store.start();

    const { container } = render(<App store={store} />);

    expect(screen.getByRole('tablist')).toBeVisible();
    expect(document.body).toHaveStyle({ backgroundColor: '#f4f4f6' });
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[§6] the app has Timeline and Map tabs and a findings area', async () => {
    const { store } = await storeOnFixtures({ storage: memoryStorage(PROJECT) });
    await store.start();
    const user = userEvent.setup();
    render(<App store={store} />);

    // The picker, with the saved project chosen again (FR-P3).
    expect(screen.getByRole('combobox', { name: /^Project/ })).toHaveTextContent(PROJECT);

    // Two tabs, the timeline first and shown.
    const tabs = within(screen.getByRole('tablist')).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Timeline', 'Map']);
    const timeline = screen.getByRole('tab', { name: 'Timeline' });
    const map = screen.getByRole('tab', { name: 'Map' });
    expect(timeline).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: 'Timeline' })).toBeVisible();
    expect(screen.queryByRole('tabpanel', { name: 'Map' })).not.toBeInTheDocument();

    // A click shows the map instead.
    await user.click(map);
    expect(map).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: 'Map' })).toBeVisible();
    expect(screen.queryByRole('tabpanel', { name: 'Timeline' })).not.toBeInTheDocument();

    // So does the keyboard: ArrowLeft moves to the timeline's tab, Enter shows it (NFR-4).
    await user.keyboard('{ArrowLeft}');
    expect(timeline).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(timeline).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: 'Timeline' })).toBeVisible();

    // The findings area sits beside the tabs, whichever one is shown.
    expect(screen.getByRole('region', { name: 'Findings' })).toBeVisible();
    await user.click(map);
    expect(screen.getByRole('region', { name: 'Findings' })).toBeVisible();
  });

  it('[FR-T1] the Timeline tab shows the chosen project, one row per service', async () => {
    const { store, now } = await storeOnFixtures({ storage: memoryStorage(PROJECT) });
    await store.start();
    render(<App store={store} now={now} />);

    // The timeline of wwis-demo, with the time of the store's clock (FR-T4): a row for each of its 9 services.
    const timeline = screen.getByRole('tabpanel', { name: 'Timeline' });
    const services = within(timeline).getByRole('list', { name: 'Services' });
    expect(within(services).getAllByRole('group')).toHaveLength(9);
    expect(within(services).getByRole('group', { name: 'worker' })).toBeVisible();
  });

  it("[FR-D10] the findings area shows the chosen project's findings, root cause first", async () => {
    const { store, now } = await storeOnFixtures({ storage: memoryStorage(PROJECT) });
    await store.start();
    render(<App store={store} now={now} />);

    // The eight findings of wwis-demo, a card each, db's first.
    const cards = within(screen.getByRole('region', { name: 'Findings' })).getAllByRole('article');
    expect(cards).toHaveLength(8);
    expect(cards[0]).toHaveAccessibleName('db is unhealthy');
  });
});
