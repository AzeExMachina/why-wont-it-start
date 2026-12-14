// The project store's snapshot for a component (spec §8, "Project store"): it renders again when the snapshot changes.
import { useSyncExternalStore } from 'react';
import type { ProjectStore, ProjectStoreSnapshot } from './projectStore';

export function useProjectStore(store: ProjectStore): ProjectStoreSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}
