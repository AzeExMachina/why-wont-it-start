// The header, always visible (FR-P4).
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';

export function Header() {
  return (
    <Box component="header">
      <Typography variant="h3" component="h1">
        Why won't it start?
      </Typography>
      <Typography variant="body1" color="text.secondary">
        See how your compose stack came up, and why parts of it didn't.
      </Typography>
    </Box>
  );
}
