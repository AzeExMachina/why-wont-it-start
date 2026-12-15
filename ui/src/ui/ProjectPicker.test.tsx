// The project picker (FR-P1, FR-P3, FR-P4, NFR-4): it reads the project store and selects through it. The store is the
// real one, on the fake gateway and the recorded fixtures (src/test/storeOnFixtures.ts).
import { DockerMuiV6ThemeProvider } from '@docker/docker-mui-theme';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import type { ProjectStore } from '../state/projectStore';
import { disposeStores, memoryStorage, OTHER_PROJECT, storeOnFixtures, withOtherProject } from '../test/storeOnFixtures';
import { ProjectPicker } from './ProjectPicker';

const PROJECT = 'wwis-demo';
const SAVED_KEY = 'wwis.selectedProject';

function renderPicker(store: ProjectStore) {
  return render(
    <DockerMuiV6ThemeProvider>
      <ProjectPicker store={store} />
    </DockerMuiV6ThemeProvider>,
  );
}

/** The picker: a combobox labelled "Project", whose name may go on with the chosen project. */
const picker = (): HTMLElement => screen.getByRole('combobox', { name: /^Project/ });
const option = (project: string): HTMLElement => screen.getByRole('option', { name: new RegExp(project) });

/** What a status looks like, apart from its text: its colours. */
function colours(element: HTMLElement): { color: string; backgroundColor: string } {
  const { color, backgroundColor } = getComputedStyle(element);
  return { color, backgroundColor };
}

/** Waits until the list of projects has closed, after a choice or Escape. */
async function listClosed(): Promise<void> {
  await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
}

describe('ProjectPicker', () => {
  afterEach(() => {
    disposeStores();
  });

  it('[FR-P1] the picker lists wwis-demo with "9 services" and status "error"', async () => {
    const { store } = await storeOnFixtures({ fixtures: await withOtherProject() });
    await store.start();
    const user = userEvent.setup();
    renderPicker(store);

    await user.click(picker());
    const options = within(await screen.findByRole('listbox')).getAllByRole('option');

    // One entry per project, by name, each with its number of services and its status. wwis-demo has 9 services (the
    // one-off container isn't one, FR-P2) and errors; wwis-other, a copy of the healthy cache, has 1 and is ok.
    expect(options).toHaveLength(2);
    expect(within(options[0]).getByText(PROJECT)).toBeInTheDocument();
    expect(within(options[0]).getByText('9 services')).toBeInTheDocument();
    expect(within(options[0]).getByText('error')).toBeInTheDocument();
    expect(within(options[1]).getByText(OTHER_PROJECT)).toBeInTheDocument();
    expect(within(options[1]).getByText('1 service')).toBeInTheDocument();
    expect(within(options[1]).getByText('ok')).toBeInTheDocument();
  });

  it('[FR-P4] with the empty fixture set, shows the explanation and "docker compose up -d"', async () => {
    const { store } = await storeOnFixtures({ fixtures: 'empty' });
    renderPicker(store);
    // Until the list has been read, nothing says there are no projects.
    expect(screen.queryByText(/no compose projects/i)).not.toBeInTheDocument();
    expect(screen.queryByText('docker compose up -d')).not.toBeInTheDocument();

    await act(async () => {
      await store.start();
    });

    // A short explanation, and the command as a hint, written as code. There is nothing to pick.
    expect(screen.getByText(/no compose projects/i)).toBeVisible();
    const hint = screen.getByText('docker compose up -d');
    expect(hint).toBeVisible();
    expect(hint.closest('code')).not.toBeNull();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('[FR-P3] choosing a project saves it', async () => {
    const storage = memoryStorage();
    const { store } = await storeOnFixtures({ storage });
    await store.start();
    const user = userEvent.setup();
    const { unmount } = renderPicker(store);
    // Nothing was saved, so nothing is chosen yet.
    expect(picker()).not.toHaveTextContent(PROJECT);

    await user.click(picker());
    await user.click(option(PROJECT));
    await listClosed();

    expect(storage.items.get(SAVED_KEY)).toBe(PROJECT);
    expect(store.getSnapshot().selected).toBe(PROJECT);
    expect(picker()).toHaveTextContent(PROJECT);

    // On the next visit, a new store with the same storage restores it, and the picker shows it chosen.
    unmount();
    const { store: next } = await storeOnFixtures({ storage });
    await next.start();
    renderPicker(next);
    expect(picker()).toHaveTextContent(PROJECT);
  });

  it('[NFR-4] status is shown with text as well as colour; keyboard can open and choose; no axe violations', async () => {
    const storage = memoryStorage();
    const { store } = await storeOnFixtures({ fixtures: await withOtherProject(), storage });
    await store.start();
    const user = userEvent.setup();
    const { container } = renderPicker(store);
    expect(await axe(container)).toHaveNoViolations();

    // The keyboard alone: Tab reaches the picker, ArrowDown opens the list on its first project.
    await user.tab();
    expect(picker()).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    const listbox = await screen.findByRole('listbox');
    await waitFor(() => expect(option(PROJECT)).toHaveFocus());
    expect(await axe(listbox)).toHaveNoViolations();

    // Each status is written out, and the status itself carries a colour that tells error from ok.
    const error = within(option(PROJECT)).getByText('error');
    const ok = within(option(OTHER_PROJECT)).getByText('ok');
    expect(error).toBeVisible();
    expect(ok).toBeVisible();
    expect(colours(error)).not.toEqual(colours(ok));

    // ArrowDown moves to the next project, Enter chooses it, and the focus goes back to the picker.
    await user.keyboard('{ArrowDown}');
    await waitFor(() => expect(option(OTHER_PROJECT)).toHaveFocus());
    await user.keyboard('{Enter}');
    await listClosed();

    expect(store.getSnapshot().selected).toBe(OTHER_PROJECT);
    expect(storage.items.get(SAVED_KEY)).toBe(OTHER_PROJECT);
    expect(picker()).toHaveTextContent(OTHER_PROJECT);
    expect(picker()).toHaveFocus();
    expect(await axe(container)).toHaveNoViolations();
  });
});
