// The error alerts (FR-C3): an alert for each failed Docker command the store keeps (§8, "Errors"), oldest first, with
// the command's name and its stderr. An alert goes when its command next succeeds. Closing one hides it while the
// command keeps failing with the same stderr: the store renews the error at each failure, as the recheck's inspect
// does every 2 s. It reads the project store's snapshot (ADR-0005); which alerts are closed is the view's own state.
import Stack from '@mui/material/Stack';
import { useState } from 'react';
import type { CommandError, ProjectStore } from '../state/projectStore';
import { useProjectStore } from '../state/useProjectStore';
import { CommandErrorAlert } from './CommandErrorAlert';

export function ErrorAlerts({ store }: { store: ProjectStore }) {
  const { errors } = useProjectStore(store, 'errors');
  /** The stderr of each command whose alert was closed. */
  const [closed, setClosed] = useState<ReadonlyMap<string, string>>(new Map());

  // A closed alert stays closed only while its command fails with the same stderr: once the command succeeds, or
  // fails another way, the next failure shows again.
  const stillFailing = ([command, stderr]: [string, string]): boolean =>
    errors.some((error) => error.command === command && error.stderr === stderr);
  if ([...closed].some((entry) => !stillFailing(entry))) setClosed(new Map([...closed].filter(stillFailing)));

  const shown = errors.filter(({ command, stderr }) => closed.get(command) !== stderr);
  if (shown.length === 0) return null;

  const close = ({ command, stderr }: CommandError): void =>
    setClosed((wasClosed) => new Map(wasClosed).set(command, stderr));
  return (
    <Stack spacing={1}>
      {shown.map((error) => (
        <CommandErrorAlert
          key={error.command}
          command={error.command}
          stderr={error.stderr}
          onClose={() => close(error)}
        />
      ))}
    </Stack>
  );
}
