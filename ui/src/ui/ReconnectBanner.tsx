// The reconnect banner (FR-C1): "Reconnecting to Docker…" while the store's connection is reconnecting, from the end of
// a `docker events` stream until every stream is back (§8, "Reconnect"). It reads the project store's snapshot
// (ADR-0005).
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import type { ProjectStore } from '../state/projectStore';
import { useProjectStore } from '../state/useProjectStore';

export function ReconnectBanner({ store }: { store: ProjectStore }) {
  const { connection } = useProjectStore(store, 'connection');
  // The status region stays in the page, so screen readers announce the text when it appears in it. Empty, it takes no
  // room, not even the spacing of the stack it sits in.
  return (
    <Box role="status" sx={{ '&:empty': { mt: 0 } }}>
      {connection === 'reconnecting' && (
        // The region around it is the status: the alert itself isn't another live region.
        <Alert severity="warning" role="none">
          Reconnecting to Docker…
        </Alert>
      )}
    </Box>
  );
}
