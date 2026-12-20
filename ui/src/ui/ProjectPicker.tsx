// The project picker (FR-P1, FR-P3, FR-P4): lists the Compose projects from the project store, each with its number of
// services and its status, and selects the one chosen through the store, which saves it. With no projects, it explains
// how to start one instead.
import Box from '@mui/material/Box';
import FormControl from '@mui/material/FormControl';
import InputLabel from '@mui/material/InputLabel';
import MenuItem from '@mui/material/MenuItem';
import Select, { type SelectChangeEvent } from '@mui/material/Select';
import Typography from '@mui/material/Typography';
import { useId } from 'react';
import type { ProjectStore, ProjectSummary } from '../state/projectStore';
import { useProjectStore } from '../state/useProjectStore';
import { StatusLabel } from './StatusLabel';

const services = (count: number): string => `${count} ${count === 1 ? 'service' : 'services'}`;

/** A project as an entry of the list: its name, number of services and status (FR-P1). */
function ProjectEntry({ project, withServices }: { project: ProjectSummary; withServices: boolean }) {
  return (
    <Box component="span" sx={{ display: 'flex', alignItems: 'center', gap: 1, width: '100%' }}>
      <Box component="span" sx={{ flexGrow: 1 }}>
        {project.name}
      </Box>
      {withServices && (
        <Typography component="span" variant="body2" color="text.secondary">
          {services(project.services)}
        </Typography>
      )}
      <StatusLabel status={project.status} />
    </Box>
  );
}

/** What shows when there are no Compose projects (FR-P4). */
function NoProjects() {
  return (
    <Box>
      <Typography>No Compose projects yet. Start one, and it shows up here:</Typography>
      <Typography component="code" sx={{ fontFamily: 'monospace' }}>
        docker compose up -d
      </Typography>
    </Box>
  );
}

export function ProjectPicker({ store }: { store: ProjectStore }) {
  const { projects, selected } = useProjectStore(store, 'projects', 'selected');
  const labelId = useId();

  if (projects === undefined) {
    return <Typography color="text.secondary">Reading the Compose projects…</Typography>;
  }
  if (projects.length === 0) return <NoProjects />;

  // A selected project that has gone from the list (FR-P5) shows as none chosen.
  const value = projects.some(({ name }) => name === selected) ? selected : '';
  const choose = (event: SelectChangeEvent): void => {
    void store.select(event.target.value);
  };

  return (
    <FormControl size="small" sx={{ minWidth: 320 }}>
      <InputLabel id={labelId}>Project</InputLabel>
      <Select
        labelId={labelId}
        label="Project"
        value={value}
        onChange={choose}
        renderValue={(name) => {
          const project = projects.find((candidate) => candidate.name === name);
          return project === undefined ? '' : <ProjectEntry project={project} withServices={false} />;
        }}
      >
        {projects.map((project) => (
          <MenuItem key={project.name} value={project.name}>
            <ProjectEntry project={project} withServices />
          </MenuItem>
        ))}
      </Select>
    </FormControl>
  );
}
