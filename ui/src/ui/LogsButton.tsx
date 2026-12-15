// The button that opens a container's log peek (FR-L1), on a timeline row and on a finding. Its name says whose logs it
// opens, since every row and card has one.
import Button from '@mui/material/Button';
import { LogsIcon } from './icons';

interface LogsButtonProps {
  /** Whose logs it opens: the row's or the finding's service, as the row or card names it. */
  name: string;
  onClick: () => void;
}

export function LogsButton({ name, onClick }: LogsButtonProps) {
  return (
    <Button
      size="small"
      aria-label={`Logs of ${name}`}
      startIcon={<LogsIcon />}
      onClick={onClick}
      sx={{ flexShrink: 0, minWidth: 0, py: 0, textTransform: 'none' }}
    >
      Logs
    </Button>
  );
}
