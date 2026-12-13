import { DockerMuiV6ThemeProvider } from '@docker/docker-mui-theme';
import Box from '@mui/material/Box';
import CssBaseline from '@mui/material/CssBaseline';
import Typography from '@mui/material/Typography';

export default function App() {
  return (
    <DockerMuiV6ThemeProvider>
      <CssBaseline />
      <Box component="header">
        <Typography variant="h3" component="h1">
          Why won't it start?
        </Typography>
        <Typography variant="body1" color="text.secondary">
          See how your compose stack came up, and why parts of it didn't.
        </Typography>
      </Box>
    </DockerMuiV6ThemeProvider>
  );
}
