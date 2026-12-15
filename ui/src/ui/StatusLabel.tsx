// A project's status (FR-P1) as a small label: the status in words, on a tint of its theme colour, so it is never shown
// by colour alone (NFR-4).
import type { ProjectStatus } from '../domain/types';
import { Label, type LabelColour } from './Label';

/** The theme colour of each status. */
const COLOUR: Record<ProjectStatus, LabelColour> = {
  error: 'error',
  blocked: 'warning',
  starting: 'info',
  ok: 'success',
};

export function StatusLabel({ status }: { status: ProjectStatus }) {
  return <Label colour={COLOUR[status]}>{status}</Label>;
}
