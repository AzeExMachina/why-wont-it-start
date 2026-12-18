// The data model of spec §7. Pure types: no React, MUI, SDK or I/O.

export type Phase =
  | 'created' | 'starting' | 'running' | 'healthy' | 'unhealthy'
  | 'exited' | 'oom-killed' | 'removed';

export type EventKind =
  | 'create' | 'start' | 'die' | 'restart' | 'oom' | 'kill' | 'stop'
  | 'destroy' | 'health';

export interface DockerEvent {        // one parsed `docker events` line
  kind: EventKind;
  containerId: string;
  project: string;                    // com.docker.compose.project
  service: string;                    // com.docker.compose.service
  timeMs: number;                     // from timeNano, ms precision
  exitCode?: number;                  // die
  health?: 'starting' | 'healthy' | 'unhealthy';
  raw: string;                        // original line, for debugging
}

export type DependencyCondition =
  | 'service_started' | 'service_healthy' | 'service_completed_successfully';

export interface Dependency { service: string; condition: DependencyCondition; restart: boolean; }

export interface ContainerInfo {      // from `docker inspect`
  id: string; name: string; project: string; service: string;
  number: number; oneOff: boolean;
  createdMs: number; startedMs?: number; finishedMs?: number;
  status: string;                     // State.Status
  exitCode?: number; oomKilled: boolean; error?: string; restartCount: number;
  restarting: boolean;
  hasHealthcheck: boolean; healthcheckTest?: string[];
  health?: { status: string; failingStreak: number; lastOutput?: string; lastExitCode?: number };
  memoryLimitBytes: number;           // 0 = no limit
  ports: { host: number; container: number; protocol: string }[];
  networks: string[];
  dependsOn: Dependency[];
  skippedDependencies?: number;       // depends_on entries that couldn't be read (NFR-7)
}

export type ProjectStatus = 'error' | 'blocked' | 'starting' | 'ok';   // FR-P1

export interface Service {            // one Compose service of a project
  name: string;                       // com.docker.compose.service
  containers: ContainerInfo[];        // ordered by number (FR-T1)
}

export interface Project {            // one Compose project, without one-off containers
  name: string;                       // com.docker.compose.project
  services: Service[];                // ordered by name
}

export interface PhaseSpan { phase: Phase; fromMs: number; toMs?: number; exitCode?: number; approximate?: boolean; }

export interface ContainerTimeline {
  containerId: string; service: string; number: number;
  spans: PhaseSpan[]; markers: DockerEvent[];
  firstStartMs?: number; firstHealthyMs?: number; restarts: number;
}

export type Severity = 'error' | 'blocked' | 'warning' | 'info';

export interface Finding {
  ruleId: 'FR-D1' | 'FR-D2' | 'FR-D3' | 'FR-D4' | 'FR-D5' | 'FR-D6' | 'FR-D7' | 'FR-D8';
  severity: Severity; service: string; containerId: string;
  title: string; explanation: string; nextStep: string;
  evidence: { label: string; value: string }[];
  rootCause: boolean; blockedBy?: string;     // service name
  sinceMs: number; resolvedMs?: number;
}

export interface StatsSample {
  containerId: string; atMs: number;
  cpuPercent: number; memBytes: number; memLimitBytes: number;
  netRxBytes: number; netTxBytes: number;
}

export interface MapGroup {           // one network's columns, with its name in a header on top (FR-M1)
  network?: string;                   // left out for the group of services without a network
  x: number; y: number; width: number; height: number;
}

export interface MapNode {            // one service (FR-M1)
  service: string;
  network?: string;                   // the network of its group
  otherNetworks: string[];            // badges, by name
  x: number; y: number;               // top-left corner, in CSS pixels
  width: number; height: number;
}

export interface MapEdge {            // one depends_on (FR-M2)
  from: string;                       // the service that depends
  to: string;                         // the service it depends on: the arrow points here
  condition: DependencyCondition;
  dashed: boolean;                    // true for service_started
}

export interface MapLayout { groups: MapGroup[]; nodes: MapNode[]; edges: MapEdge[]; width: number; height: number; }

export interface MapFloor {           // one network's floor in the 3D map (FR-M8)
  network?: string;                   // left out for the floor of services without a network
  level: number;                      // 0 at the bottom
  x: number; z: number;               // its plate's left and front edges on the ground plan
  width: number; depth: number;
}

export interface MapBlock {           // one service in the 3D map (FR-M8)
  service: string;
  level: number;                      // the floor it stands on: its first network's
  levels: number[];                   // the floors of all its networks, from the bottom; level is the first
  x: number; z: number;               // the centre of its cell on the ground plan
}

export interface MapLink {            // one depends_on in the 3D map (FR-M9)
  from: string;                       // the service that depends
  to: string;                         // the service it depends on: the arrow points here
  condition: DependencyCondition;
  dashed: boolean;                    // true for service_started
  level?: number;                     // the lowest floor both services are on; left out when they share none
}

export interface MapLayout3d {
  floors: MapFloor[]; blocks: MapBlock[]; links: MapLink[];
  width: number; depth: number;       // the ground plan
  height: number;                     // from the lowest floor to the highest
}
