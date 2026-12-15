// The timeline as an accessible table (FR-T8): one row per container, with its current phase, when that began, its
// restarts and its last exit code. The timeline view shows it with its toggle.
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import { lastExitCodeText } from '../domain/findings/rules/common';
import type { ContainerTimeline, Project } from '../domain/types';
import { currentPhaseText } from './timelineText';
import { TimeOfDay } from './TimeOfDay';

const COLUMNS = ['Service', 'Container', 'Phase', 'Since', 'Restarts', 'Last exit code'];

export function TimelineTable({ project, timelines }: { project: Project; timelines: readonly ContainerTimeline[] }) {
  const containers = project.services.flatMap(({ containers }) => containers);
  return (
    <Table size="small" aria-label="Timeline">
      <TableHead>
        <TableRow>
          {COLUMNS.map((column) => (
            <TableCell key={column}>{column}</TableCell>
          ))}
        </TableRow>
      </TableHead>
      <TableBody>
        {containers.map((container) => {
          const timeline = timelines.find(({ containerId }) => containerId === container.id);
          const since = timeline?.spans.at(-1)?.fromMs;
          return (
            <TableRow key={container.id}>
              <TableCell>{container.service}</TableCell>
              <TableCell>{container.name}</TableCell>
              <TableCell>{currentPhaseText(timeline)}</TableCell>
              <TableCell>{since !== undefined && <TimeOfDay ms={since} />}</TableCell>
              <TableCell>{timeline?.restarts ?? container.restartCount}</TableCell>
              <TableCell>{timeline === undefined ? '' : (lastExitCodeText(timeline) ?? '')}</TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
