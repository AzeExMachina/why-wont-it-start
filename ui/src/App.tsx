// The app shell (spec §6): the header, the reconnect banner and the alerts of failed commands (FR-C1, FR-C3), and the
// project picker, then, once a project is chosen, the Timeline and Map tabs beside the findings, and the log peek that
// their rows, nodes and cards open (FR-L1); at the foot, the debug panel (NFR-7). The page keeps the service selected
// on the map, which the timeline marks (FR-M5). Components read the project store's snapshot
// and select through it (ADR-0005); whatever renders App creates and starts the store, and gives App the clock the
// store reads.
import { DockerMuiV6ThemeProvider } from '@docker/docker-mui-theme';
import Box from '@mui/material/Box';
import CssBaseline from '@mui/material/CssBaseline';
import Stack from '@mui/material/Stack';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import Typography from '@mui/material/Typography';
import { useId, useState } from 'react';
import type { ProjectStore } from './state/projectStore';
import { useProjectStore } from './state/useProjectStore';
import { DebugPanel } from './ui/DebugPanel';
import { ErrorAlerts } from './ui/ErrorAlerts';
import { FindingsPanel } from './ui/FindingsPanel';
import { Header } from './ui/Header';
import { LogsDrawer } from './ui/LogsDrawer';
import { MapView } from './ui/MapView';
import { ProjectPicker } from './ui/ProjectPicker';
import { ReconnectBanner } from './ui/ReconnectBanner';
import { TimelineView } from './ui/TimelineView';

/** The browser's clock, the one the app's store reads. */
const systemNow = (): number => Date.now();

const VIEWS = [
  { value: 'timeline', label: 'Timeline' },
  { value: 'map', label: 'Map' },
] as const;

type View = (typeof VIEWS)[number]['value'];

interface AppProps {
  store: ProjectStore;
  /** The time in milliseconds: the clock the store reads. */
  now?: () => number;
}

/**
 * The service selected on the map, and a function that selects another (FR-M5). Choosing another project clears it: the
 * selection is set aside while rendering, as soon as the project changes.
 */
function useServiceSelection(project: string): [string | undefined, (service: string) => void] {
  const [selection, setSelection] = useState<{ project: string; service?: string }>({ project });
  if (selection.project !== project) setSelection({ project });
  const service = selection.project === project ? selection.service : undefined;
  return [service, (next) => setSelection({ project, service: next })];
}

/** The chosen project: the Timeline and Map tabs, the findings beside them, and the log peek (FR-L1). */
function Workspace({ store, now, project }: Required<AppProps> & { project: string }) {
  const [view, setView] = useState<View>('timeline');
  const [selectedService, selectService] = useServiceSelection(project);
  const id = useId();
  const tabId = (value: View): string => `${id}-tab-${value}`;
  const panelId = (value: View): string => `${id}-panel-${value}`;
  const findingsId = `${id}-findings`;

  return (
    <Box sx={{ display: 'flex', flexDirection: { xs: 'column', md: 'row' }, gap: 3, alignItems: 'stretch' }}>
      <Box sx={{ flex: 2, minWidth: 0 }}>
        <Tabs value={view} onChange={(_, value: View) => setView(value)}>
          {VIEWS.map(({ value, label }) => (
            <Tab key={value} value={value} label={label} id={tabId(value)} aria-controls={panelId(value)} />
          ))}
        </Tabs>
        {/* Every panel stays in the page for its tab's aria-controls. The timeline is filled only while shown; the map
            stays, and samples and draws only while shown (FR-M4). */}
        {VIEWS.map(({ value }) => (
          <Box key={value} role="tabpanel" id={panelId(value)} aria-labelledby={tabId(value)} hidden={view !== value}>
            {value === 'timeline' && view === value && (
              <TimelineView store={store} now={now} selectedService={selectedService} />
            )}
            {value === 'map' && (
              <MapView
                store={store}
                now={now}
                active={view === value}
                selectedService={selectedService}
                onSelectService={selectService}
              />
            )}
          </Box>
        ))}
      </Box>
      <Box component="section" aria-labelledby={findingsId} sx={{ flex: 1, minWidth: 0 }}>
        <Typography variant="h6" component="h2" id={findingsId}>
          Findings
        </Typography>
        <FindingsPanel store={store} />
      </Box>
      <LogsDrawer store={store} />
    </Box>
  );
}

export default function App({ store, now = systemNow }: AppProps) {
  const { projects, selected } = useProjectStore(store, 'projects', 'selected');
  const choosing = selected === undefined && projects !== undefined && projects.length > 0;

  return (
    <DockerMuiV6ThemeProvider>
      <CssBaseline />
      <Stack spacing={3}>
        <Header />
        <ReconnectBanner store={store} />
        <ErrorAlerts store={store} />
        <ProjectPicker store={store} />
        {choosing && <Typography color="text.secondary">Choose a project to see how it started.</Typography>}
        {selected !== undefined && <Workspace store={store} now={now} project={selected} />}
        <DebugPanel store={store} />
      </Stack>
    </DockerMuiV6ThemeProvider>
  );
}
