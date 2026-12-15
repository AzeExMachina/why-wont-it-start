import { createDockerDesktopClient } from '@docker/extension-api-client';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { DdClientGateway } from './docker/ddClientGateway';
import { createProjectStore, type ProjectStoreStorage } from './state/projectStore';

// localStorage is read inside each call, so a page where even reading it throws is handled where the store already
// ignores storage errors (FR-P3).
const storage: ProjectStoreStorage = {
  getItem: (key) => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
};

// The store and the timeline read the same clock.
const now = (): number => Date.now();
const store = createProjectStore({
  gateway: new DdClientGateway(createDockerDesktopClient()),
  now,
  storage,
});
void store.start();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App store={store} now={now} />
  </StrictMode>,
);
