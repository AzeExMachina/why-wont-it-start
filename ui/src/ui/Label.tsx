// A small label: a word, and an icon when given, on a tint of a theme colour, so what it says is never shown by colour
// alone (NFR-4). The text keeps the theme's text colour, which stays readable on the light tint in both modes.
import Box from '@mui/material/Box';
import { alpha } from '@mui/material/styles';
import type { ReactNode } from 'react';

export type LabelColour = 'error' | 'warning' | 'info' | 'success';

interface LabelProps {
  colour: LabelColour;
  /** A decorative icon before the text, which says the same. */
  icon?: ReactNode;
  /** Bold text, for a label that stands out from the others. */
  bold?: boolean;
  children: ReactNode;
}

export function Label({ colour, icon, bold = false, children }: LabelProps) {
  return (
    <Box
      component="span"
      sx={(theme) => {
        const main = theme.palette[colour].main;
        return {
          display: 'inline-flex',
          alignItems: 'center',
          gap: 0.5,
          px: 0.75,
          border: 1,
          borderColor: main,
          borderRadius: 1,
          bgcolor: alpha(main, 0.12),
          color: 'text.primary',
          typography: 'caption',
          fontWeight: bold ? 'bold' : undefined,
          lineHeight: '18px',
        };
      }}
    >
      {icon}
      {children}
    </Box>
  );
}
