// The log peek (FR-L1, FR-L2, FR-C3): a drawer with a container's last log lines, as the project store reads them when a
// timeline row or a finding asks (§8, "Log peek"), and a button that copies them. It reads the store's snapshot and
// sends it the intent to close (ADR-0005).
import Alert from '@mui/material/Alert';
import AlertTitle from '@mui/material/AlertTitle';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Drawer from '@mui/material/Drawer';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { useId, useState } from 'react';
import { LOG_PEEK_LINES, type LogPeek, type ProjectStore } from '../state/projectStore';
import { useProjectStore } from '../state/useProjectStore';
import { CloseIcon, CopyIcon } from './icons';

const MONOSPACE = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';

/** The lines as Docker prints them: each followed by a line break (FR-L2). */
const asPrinted = (lines: readonly string[]): string => lines.map((line) => `${line}\n`).join('');

/** What the peek holds: the lines, or why there are none (FR-L1, FR-C3). */
function PeekContent({ peek }: { peek: LogPeek }) {
  if (peek.error !== undefined) {
    return (
      <Alert severity="error">
        <AlertTitle>docker logs failed</AlertTitle>
        <Box sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{peek.error}</Box>
      </Alert>
    );
  }
  if (peek.lines === undefined) return <Typography color="text.secondary">Reading the logs…</Typography>;
  if (peek.lines.length === 0) return <Typography color="text.secondary">No log lines.</Typography>;
  return (
    <Box
      component="pre"
      sx={{
        m: 0,
        fontFamily: MONOSPACE,
        fontSize: 12,
        lineHeight: 1.6,
        whiteSpace: 'pre-wrap',
        overflowWrap: 'anywhere',
      }}
    >
      {peek.lines.join('\n')}
    </Box>
  );
}

export function LogsDrawer({ store }: { store: ProjectStore }) {
  const { project, logs } = useProjectStore(store);
  const kindId = useId();
  const nameId = useId();
  // The last peek stays in the drawer while it slides out; a new one clears a failed copy.
  const [shown, setShown] = useState<LogPeek | undefined>(logs);
  const [copyFailed, setCopyFailed] = useState(false);
  if (logs !== undefined && logs !== shown) {
    setShown(logs);
    setCopyFailed(false);
  }
  const peek = logs ?? shown;

  const container = project?.services
    .flatMap(({ containers }) => containers)
    .find(({ id }) => id === peek?.containerId);
  const lines = peek?.lines ?? [];

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(asPrinted(lines));
      setCopyFailed(false);
    } catch {
      // No clipboard (not a secure context), or no permission to write to it (FR-L2).
      setCopyFailed(true);
    }
  }

  return (
    <Drawer
      anchor="right"
      open={logs !== undefined}
      onClose={() => store.hideLogs()}
      slotProps={{
        paper: {
          role: 'dialog',
          'aria-modal': true,
          'aria-labelledby': `${kindId} ${nameId}`,
          sx: { width: { xs: '100%', sm: 720 } },
        },
      }}
    >
      {peek !== undefined && (
        <>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start', p: 2, borderBottom: 1, borderColor: 'divider' }}>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography variant="overline" component="p" id={kindId} color="text.secondary">
                Logs
              </Typography>
              <Typography variant="h6" component="h2" id={nameId} sx={{ overflowWrap: 'anywhere' }}>
                {container?.name ?? peek.containerId}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                The last {LOG_PEEK_LINES} lines, stdout and stderr, with their times in UTC.
              </Typography>
            </Box>
            <Button startIcon={<CopyIcon />} disabled={lines.length === 0} onClick={() => void copy()}>
              Copy
            </Button>
            <IconButton aria-label="Close" onClick={() => store.hideLogs()}>
              <CloseIcon />
            </IconButton>
          </Stack>
          <Stack spacing={2} sx={{ p: 2 }}>
            {copyFailed && <Alert severity="warning">Couldn&apos;t copy the log lines.</Alert>}
            <PeekContent peek={peek} />
          </Stack>
        </>
      )}
    </Drawer>
  );
}
