// A failed Docker command (FR-C3): an alert titled with the command's name, `docker inspect failed`, above its stderr
// as Docker wrote it.
import Alert from '@mui/material/Alert';
import AlertTitle from '@mui/material/AlertTitle';
import Box from '@mui/material/Box';

interface CommandErrorAlertProps {
  /** The subcommand that failed: `ps`, `inspect`, `events` or `logs`. */
  command: string;
  stderr: string;
  /** Given, the alert has a Close button that calls it. */
  onClose?: () => void;
}

export function CommandErrorAlert({ command, stderr, onClose }: CommandErrorAlertProps) {
  return (
    <Alert severity="error" onClose={onClose}>
      <AlertTitle>docker {command} failed</AlertTitle>
      <Box sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{stderr}</Box>
    </Alert>
  );
}
