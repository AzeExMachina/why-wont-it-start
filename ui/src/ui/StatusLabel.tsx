// A project's status (FR-P1) as a small label: the status in words, on a tint of its theme colour, so it is never shown
// by colour alone (NFR-4). The text keeps the theme's text colour, which stays readable on the light tint in both modes.
import Box from '@mui/material/Box';
import { alpha } from '@mui/material/styles';
import type { ProjectStatus } from '../domain/types';

/** The theme colour of each status. */
const COLOUR: Record<ProjectStatus, 'error' | 'warning' | 'info' | 'success'> = {
  error: 'error',
  blocked: 'warning',
  starting: 'info',
  ok: 'success',
};

export function StatusLabel({ status }: { status: ProjectStatus }) {
  return (
    <Box
      component="span"
      sx={(theme) => {
        const main = theme.palette[COLOUR[status]].main;
        return {
          display: 'inline-block',
          px: 0.75,
          border: 1,
          borderColor: main,
          borderRadius: 1,
          bgcolor: alpha(main, 0.12),
          color: 'text.primary',
          typography: 'caption',
          lineHeight: '18px',
        };
      }}
    >
      {status}
    </Box>
  );
}
