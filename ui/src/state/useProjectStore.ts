// The project store's snapshot for a component (spec §8, "Project store"). Given parts of the snapshot, it gives those
// alone, and the component renders again only when one of them changes: each component asks for the parts it shows, so
// a stats sample renders only what shows stats (NFR-3). Given none, it gives the whole snapshot, and the component
// renders again whenever the snapshot changes.
import { useMemo, useSyncExternalStore } from 'react';
import type { ProjectStore, ProjectStoreSnapshot } from './projectStore';

type Part = keyof ProjectStoreSnapshot;

export function useProjectStore(store: ProjectStore): ProjectStoreSnapshot;
export function useProjectStore<P extends Part>(store: ProjectStore, ...parts: [P, ...P[]]): Pick<ProjectStoreSnapshot, P>;
export function useProjectStore(store: ProjectStore, ...parts: Part[]): Partial<ProjectStoreSnapshot> {
  // The parts as one string, so that a new array of the same parts each render keeps the same reader.
  const names = parts.join(' ');
  const read = useMemo(() => {
    if (names === '') return store.getSnapshot;
    const wanted = names.split(' ') as Part[];
    // The parts last given: the same object while none of them changes, as useSyncExternalStore needs.
    let given: Partial<ProjectStoreSnapshot> | undefined;
    return (): Partial<ProjectStoreSnapshot> => {
      const snapshot = store.getSnapshot();
      const last = given;
      if (last !== undefined && wanted.every((part) => last[part] === snapshot[part])) return last;
      given = Object.fromEntries(wanted.map((part) => [part, snapshot[part]])) as Partial<ProjectStoreSnapshot>;
      return given;
    };
  }, [store, names]);
  return useSyncExternalStore(store.subscribe, read);
}
