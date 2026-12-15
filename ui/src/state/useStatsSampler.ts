// The stats sampler (spec §8, "Stats"; FR-M4): while `active` (the map's tab is shown) and the component is mounted,
// the project store samples the selected project's running containers every 2 s. The samples are in its snapshot.
import { useEffect } from 'react';
import type { ProjectStore } from './projectStore';

export function useStatsSampler(store: ProjectStore, active: boolean): void {
  useEffect(() => {
    if (!active) return;
    store.startStats();
    return () => store.stopStats();
  }, [store, active]);
}
