import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { selectGateway } from './docker/selectGateway';
import { createProjectStore, type ProjectStoreStorage } from './state/projectStore';
import { defineStandInTheme } from './ui/standInTheme';

// localStorage is read inside each call, so a page where even reading it throws is handled where the store already
// ignores storage errors (FR-P3).
const storage: ProjectStoreStorage = {
  getItem: (key) => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
};

// Outside Docker Desktop nothing injects the theme options, so the stand-in comes first (ADR-0010).
defineStandInTheme();

const root = createRoot(document.getElementById('root')!);

// Docker Desktop's gateway, or the fake one in fake mode (spec §6). The store and the views read the same clock.
selectGateway().then(
  ({ gateway, now }) => {
    const store = createProjectStore({ gateway, now, storage });
    void store.start();
    root.render(
      <StrictMode>
        <App store={store} now={now} />
      </StrictMode>,
    );
  },
  (error: unknown) => {
    // A ?fake= that names no fixture set: its message, in place of the app.
    root.render(<p role="alert">{error instanceof Error ? error.message : String(error)}</p>);
  },
);
