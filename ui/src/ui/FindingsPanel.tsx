// The findings panel (FR-D1–FR-D12, NFR-4): a card for each live finding of the chosen project, in the FR-D10 order the
// store gives, root causes marked; "Everything started" when there are none and every container is ready (FR-D12);
// and the resolved findings in a collapsed section, each with the time it resolved (FR-D11). It reads the project
// store's snapshot (ADR-0005). Findings carry no log lines (§4.3): each card opens the log peek of its container (FR-L1).
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import type SvgIcon from '@mui/material/SvgIcon';
import Typography from '@mui/material/Typography';
import { Fragment, useId, useState } from 'react';
import { readySinceMs } from '../domain/findings/engine';
import type { ContainerTimeline, Finding, Project, Severity } from '../domain/types';
import type { ProjectStore } from '../state/projectStore';
import { useProjectStore } from '../state/useProjectStore';
import { ErrorIcon, ExpandIcon, InfoIcon, WaitingIcon, WarningIcon } from './icons';
import { Label, type LabelColour } from './Label';
import { LogsButton } from './LogsButton';
import { TimeOfDay } from './TimeOfDay';

/** Each severity's theme colour and icon, shown with its name, never alone (NFR-4). */
const SEVERITY: Record<Severity, { colour: LabelColour; Icon: typeof SvgIcon }> = {
  error: { colour: 'error', Icon: ErrorIcon },
  blocked: { colour: 'warning', Icon: WaitingIcon },
  warning: { colour: 'warning', Icon: WarningIcon },
  info: { colour: 'info', Icon: InfoIcon },
};

function SeverityLabel({ severity }: { severity: Severity }) {
  const { colour, Icon } = SEVERITY[severity];
  return (
    <Label colour={colour} icon={<Icon fontSize="inherit" />}>
      {severity}
    </Label>
  );
}

/** A finding's evidence, label and value, as a description list. */
function Evidence({ evidence }: { evidence: Finding['evidence'] }) {
  return (
    <Box
      component="dl"
      sx={{
        display: 'grid',
        gridTemplateColumns: 'max-content minmax(0, 1fr)',
        columnGap: 2,
        rowGap: 0.5,
        m: 0,
        typography: 'body2',
      }}
    >
      {evidence.map(({ label, value }) => (
        <Fragment key={label}>
          <Box component="dt" sx={{ color: 'text.secondary' }}>
            {label}
          </Box>
          {/* Healthcheck output can span lines (FR-D2). */}
          <Box component="dd" sx={{ m: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {value}
          </Box>
        </Fragment>
      ))}
    </Box>
  );
}

interface FindingCardProps {
  finding: Finding;
  /** The card's id: the target of the links of the findings that wait for its service (FR-D5). */
  id: string;
  /** The level of its title among the panel's headings. */
  heading: 'h3' | 'h4';
  /** For a finding blocked by another service (FR-D5), the id of that service's first card, when it has one. */
  blockedByCardId?: string;
  /** Opens the log peek of the finding's container (FR-L1). */
  onShowLogs: () => void;
}

/**
 * One finding: its severity, title, explanation, evidence and next step, when it resolved, and a button that opens the
 * logs of its container (FR-D, FR-D11, FR-L1).
 */
function FindingCard({ finding, id, heading, blockedByCardId, onShowLogs }: FindingCardProps) {
  const titleId = `${id}-title`;
  const { severity, rootCause, title, explanation, evidence, nextStep, blockedBy, resolvedMs, service } = finding;
  return (
    // tabIndex -1: following a link to the card (FR-D5) can move the focus to it.
    <Card
      component="article"
      variant="outlined"
      id={id}
      tabIndex={-1}
      aria-labelledby={titleId}
      sx={(theme) => ({ borderLeft: 4, borderLeftColor: theme.palette[SEVERITY[severity].colour].main })}
    >
      <CardContent>
        <Stack spacing={1}>
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
            <SeverityLabel severity={severity} />
            {rootCause && (
              <Label colour="error" bold>
                Root cause
              </Label>
            )}
          </Stack>
          <Typography variant="subtitle1" component={heading} id={titleId} sx={{ fontWeight: 'bold' }}>
            {title}
          </Typography>
          <Typography variant="body2">{explanation}</Typography>
          {blockedBy !== undefined && blockedByCardId !== undefined && (
            <Typography variant="body2">
              <Link href={`#${blockedByCardId}`}>See {blockedBy}&apos;s finding</Link>
            </Typography>
          )}
          {evidence.length > 0 && <Evidence evidence={evidence} />}
          <Typography variant="body2">
            <strong>Next step:</strong> {nextStep}
          </Typography>
          {resolvedMs !== undefined && (
            <Typography variant="body2" color="text.secondary">
              Resolved at <TimeOfDay ms={resolvedMs} />
            </Typography>
          )}
          <Box>
            <LogsButton name={service} onClick={onShowLogs} />
          </Box>
        </Stack>
      </CardContent>
    </Card>
  );
}

/** What shows when no finding is live: "Everything started" once every container is ready (FR-D12). */
function NoLiveFindings({ project, timelines }: { project: Project; timelines: ContainerTimeline[] }) {
  const readyMs = readySinceMs(project, timelines);
  if (readyMs === undefined) return <Typography color="text.secondary">No findings so far.</Typography>;
  return (
    <Alert severity="success" role="status">
      Everything started. The last service became ready at <TimeOfDay ms={readyMs} />.
    </Alert>
  );
}

/** The resolved findings, newest first, behind a button that shows and hides them (FR-D11). */
function ResolvedFindings({ findings, cardIdOf, showLogs }: {
  findings: Finding[];
  cardIdOf: (finding: Finding) => string;
  showLogs: (containerId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  return (
    <Box>
      <Typography component="h3" variant="subtitle2">
        <Button
          color="inherit"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen((wasOpen) => !wasOpen)}
          startIcon={<ExpandIcon sx={{ transform: open ? 'rotate(180deg)' : undefined }} />}
          sx={{ textTransform: 'none' }}
        >
          Resolved ({findings.length})
        </Button>
      </Typography>
      {/* Always in the page, for the button's aria-controls; filled only while open. */}
      <Box id={listId}>
        {open && (
          <Stack spacing={2} sx={{ pt: 1 }}>
            {findings.map((finding) => (
              <FindingCard
                key={cardIdOf(finding)}
                finding={finding}
                id={cardIdOf(finding)}
                heading="h4"
                onShowLogs={() => showLogs(finding.containerId)}
              />
            ))}
          </Stack>
        )}
      </Box>
    </Box>
  );
}

export function FindingsPanel({ store }: { store: ProjectStore }) {
  const { project, timelines, findings } = useProjectStore(store, 'project', 'timelines', 'findings');
  const idPrefix = useId();
  // A finding keeps its ruleId and containerId while it is live and once resolved (FR-D11).
  const cardIdOf = ({ ruleId, containerId }: Finding): string => `${idPrefix}-${ruleId}-${containerId}`;

  const live = findings.filter(({ resolvedMs }) => resolvedMs === undefined);
  const resolved = findings.filter(({ resolvedMs }) => resolvedMs !== undefined);
  const cardOfService = (service: string): string | undefined => {
    const first = live.find((candidate) => candidate.service === service);
    return first === undefined ? undefined : cardIdOf(first);
  };
  const showLogs = (containerId: string): void => void store.showLogs(containerId);

  return (
    <Stack spacing={2} sx={{ pt: 1 }}>
      {live.map((finding) => (
        <FindingCard
          key={cardIdOf(finding)}
          finding={finding}
          id={cardIdOf(finding)}
          heading="h3"
          blockedByCardId={finding.blockedBy === undefined ? undefined : cardOfService(finding.blockedBy)}
          onShowLogs={() => showLogs(finding.containerId)}
        />
      ))}
      {/* Until the history is read (FR-T5), nothing is known about readiness. */}
      {live.length === 0 && project !== undefined && timelines.length > 0 && (
        <NoLiveFindings project={project} timelines={timelines} />
      )}
      {resolved.length > 0 && <ResolvedFindings findings={resolved} cardIdOf={cardIdOf} showLogs={showLogs} />}
    </Stack>
  );
}
