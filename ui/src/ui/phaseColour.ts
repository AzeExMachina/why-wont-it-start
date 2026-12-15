// The colour of each phase (FR-T2), from the theme, so it follows light and dark mode: the timeline's spans and the
// map's nodes (FR-M3) use the same. It always goes with the phase in words: status is never shown by colour alone
// (NFR-4).
import type { Theme } from '@mui/material/styles';
import type { Phase } from '../domain/types';

const PHASE_COLOUR: Record<Phase, (theme: Theme) => string> = {
  created: (theme) => theme.palette.grey[500],
  starting: (theme) => theme.palette.info.main,
  running: (theme) => theme.palette.success.light,
  healthy: (theme) => theme.palette.success.main,
  unhealthy: (theme) => theme.palette.error.main,
  exited: (theme) => theme.palette.warning.main,
  'oom-killed': (theme) => theme.palette.error.dark,
  removed: (theme) => theme.palette.grey[700],
};

export function phaseColour(theme: Theme, phase: Phase): string {
  return PHASE_COLOUR[phase](theme);
}
