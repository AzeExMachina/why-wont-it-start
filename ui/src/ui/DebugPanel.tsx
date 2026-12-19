// The debug panel (NFR-7): how much of Docker's output the store couldn't read and skipped (§8, "Skipped input"), behind
// a Debug button that shows and hides it. It reads the project store's snapshot (ADR-0005).
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import { Fragment, useId, useState } from 'react';
import type { ProjectStore } from '../state/projectStore';
import { useProjectStore } from '../state/useProjectStore';
import { ExpandIcon } from './icons';

export function DebugPanel({ store }: { store: ProjectStore }) {
  const { skipped } = useProjectStore(store, 'skipped');
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const counts: [label: string, count: number][] = [
    ['Skipped event lines', skipped.eventLines],
    ['Skipped inspect items', skipped.inspectItems],
    ['Skipped dependencies', skipped.dependencies],
    ['Skipped stats lines', skipped.statsLines],
  ];

  return (
    <Box>
      <Button
        color="inherit"
        size="small"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((wasOpen) => !wasOpen)}
        startIcon={<ExpandIcon sx={{ transform: open ? 'rotate(180deg)' : undefined }} />}
        sx={{ textTransform: 'none' }}
      >
        Debug
      </Button>
      {/* Always in the page, for the button's aria-controls; filled only while open. */}
      <Box id={panelId}>
        {open && (
          <Box
            component="dl"
            sx={{
              display: 'grid',
              gridTemplateColumns: 'max-content minmax(0, 1fr)',
              columnGap: 2,
              rowGap: 0.5,
              m: 0,
              pt: 1,
              typography: 'body2',
            }}
          >
            {counts.map(([label, count]) => (
              <Fragment key={label}>
                <Box component="dt" sx={{ color: 'text.secondary' }}>
                  {label}
                </Box>
                <Box component="dd" sx={{ m: 0 }}>
                  {count}
                </Box>
              </Fragment>
            ))}
          </Box>
        )}
      </Box>
    </Box>
  );
}
