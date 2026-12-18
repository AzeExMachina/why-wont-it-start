# Roadmap

Work by milestone: version 0.1.0 (M0–M5), then 0.2.0 (M6). Each item is a GitHub issue in the milestone of the same name, with its tests listed before its implementation; requirement IDs refer to the [spec](spec.md). Items marked *manual* are done by hand outside the codebase.

| Milestone | Goal |
|---|---|
| M0 · Setup | A packaged extension that installs in Docker Desktop, a demo stack with one failure per finding, real Docker output recorded as fixtures with the spec's assumptions confirmed, and CI on every pull request. |
| M1 · Domain logic | Pure TypeScript that turns Docker output into per-container timelines and plain-language findings, proven against the recorded fixtures. |
| M2 · Docker access | Read-only command builders, the gateway implementations, and contract tests against a real Docker locally and in CI. |
| M3 · State and UI | The store and every view: project picker, startup timeline and table, findings, log peek, connection status, and the live map. |
| M4 · Browser end-to-end tests | The real UI tested end to end in a browser with the fake gateway, locally and in CI. |
| M5 · Acceptance and release | Acceptance inside Docker Desktop, the performance check, release documentation, and version 0.1.0 published on Docker Hub. |
| M6 · 3D map | A 3D view of the map beside the 2D one, with a floor for each network, tested without a GPU and in a browser with software WebGL, and released as 0.2.0. |

## M0 · Setup

A packaged extension that installs in Docker Desktop, a demo stack with one failure per finding, real Docker output recorded as fixtures with the spec's assumptions confirmed, and CI on every pull request.

| Item | Requirements |
|---|---|
| 0.3 Scaffold the UI and the test harness | FR-P4 (header), NFR-4, NFR-6 |
| 0.4 Package it as an extension | NFR-8, spec §9 |
| 0.5 Hot-reload loop *(manual)* | [ADR-0008](adr/0008-react-18-mui-6-docker-theme-vite.md) |
| 0.6 Demo stack | spec §10 |
| 0.7 Capture fixtures and confirm assumptions | spec §13 (A1–A10), NFR-7; [ADR-0006](adr/0006-test-against-recorded-docker-output.md) |
| 0.8 Continuous integration | NFR-6, NFR-8; [testing strategy](testing.md) |

## M1 · Domain logic

Pure TypeScript that turns Docker output into per-container timelines and plain-language findings, proven against the recorded fixtures.

| Item | Requirements |
|---|---|
| 1.1 Types and event parser | spec §7, FR-T3, FR-T6, NFR-7, A1, A3, A9 |
| 1.2 Containers and projects | FR-P1, FR-P2, A2, A7 |
| 1.3 Dependencies | FR-D5, FR-D6, A2 |
| 1.4 Exit codes in words | FR-D9 |
| 1.5 Timeline reducer | FR-T1, FR-T2, FR-T3, FR-T7, FR-T9, A8 |
| 1.6 Backfill from inspect | FR-T5, A4 |
| 1.7 Findings engine and rules D1–D4 | FR-D1, FR-D2, FR-D3, FR-D4, FR-D9 |
| 1.8 Rules D5–D8, ordering and resolved findings | FR-D5, FR-D6, FR-D7, FR-D8, FR-D10, FR-D11, FR-D12 |
| 1.9 Stats parser | FR-M3, FR-M4, A6 |
| 1.10 Map layout | FR-M1, FR-M2 |

## M2 · Docker access

Read-only command builders, the gateway implementations, and contract tests against a real Docker locally and in CI.

| Item | Requirements |
|---|---|
| 2.1 Command builders and read-only allowlist | spec §8, NFR-1, NFR-2 |
| 2.2 Gateway interface and fake gateway | spec §6 |
| 2.3 Docker Desktop gateway | spec §8, FR-C1, FR-C2, FR-C3, A5 |
| 2.4 Contract tests against real Docker | spec §8, A1–A10 |

## M3 · State and UI

The store and every view: project picker, startup timeline and table, findings, log peek, connection status, and the live map.

| Item | Requirements |
|---|---|
| 3.1 Project store | FR-P1, FR-P3, FR-P5, FR-T5, FR-T6, FR-C1, FR-C2, FR-C3, NFR-7 |
| 3.2 App shell and project picker | FR-P1, FR-P3, FR-P4, NFR-4 |
| 3.3 Timeline view and table | FR-T1 … FR-T9, NFR-3, NFR-4 |
| 3.4 Findings panel | FR-D1 … FR-D12 |
| 3.5 Logs drawer | FR-L1, FR-L2 |
| 3.6 Live status, reconnect banner and errors | FR-C1, FR-C3, NFR-7 |
| 3.7 Stats sampler | FR-M4, NFR-3 |
| 3.8 Map view | FR-M1 … FR-M6, NFR-3, NFR-4 |

## M4 · Browser end-to-end tests

The real UI tested end to end in a browser with the fake gateway, locally and in CI.

| Item | Requirements |
|---|---|
| 4.1 Fake mode and Playwright tests | spec §6 (fake mode), FR-P, FR-T, FR-D, FR-L, FR-M |

## M5 · Acceptance and release

Acceptance inside Docker Desktop, the performance check, release documentation, and version 0.1.0 published on Docker Hub.

| Item | Requirements |
|---|---|
| 5.1 Manual acceptance *(manual)* | all must-have requirements, spec §12, [checklist](testing.md#manual-acceptance) |
| 5.2 Performance check *(manual)* | NFR-3 |
| 5.3 Release polish | spec §12, NFR-6, NFR-8 |
| 5.4 Publish *(manual)* | spec §12, NFR-5, [ADR-0009](adr/0009-distribute-through-docker-hub.md) |

## M6 · 3D map

A 3D view of the map beside the 2D one, with a floor for each network, tested without a GPU and in a browser with software WebGL, and released as 0.2.0.

| Item | Requirements |
|---|---|
| 6.1 Spec and decision records for the 3D map | FR-M7–FR-M12, spec §7 and §10; [ADR-0013](adr/0013-show-the-map-in-3d-with-a-floor-for-each-network.md), [ADR-0014](adr/0014-test-the-3d-map-without-a-gpu.md) |
| 6.2 Networks demo and its fixture set | spec §10, NFR-9, A13 |
| 6.3 3D layout | FR-M8, FR-M9, spec §7 |
| 6.4 Map renderers with a lifecycle | FR-M1–FR-M6; [ADR-0013](adr/0013-show-the-map-in-3d-with-a-floor-for-each-network.md) |
| 6.5 3D scene | FR-M3, FR-M8, FR-M9 |
| 6.6 Three.js renderer | FR-M8, FR-M9, NFR-3, NFR-4 |
| 6.7 Camera and picking | FR-M10, FR-M11 |
| 6.8 2D/3D switch, services list and fallback | FR-M4, FR-M5, FR-M7, FR-M10, FR-M11, FR-M12, NFR-4 |
| 6.9 Browser tests with software WebGL | FR-M7–FR-M12, NFR-2; [ADR-0014](adr/0014-test-the-3d-map-without-a-gpu.md) |
| 6.10 Acceptance and performance *(manual)* | FR-M7–FR-M12, NFR-3, A14 |
| 6.11 Release 0.2.0 | spec §12 |

## Later

Not part of 0.2.0. Each one starts with a spec section and a decision record.

- **MCP server**: the domain logic as a shared package, exposed to coding agents through a small MCP server (tools such as `list_projects`, `explain_project` and `service_timeline`), packaged as an image and proposed to Docker's MCP registry ([ADR-0005](adr/0005-pure-domain-core-behind-a-docker-gateway.md)).
- **No shared network finding**: a finding for a service that depends on one it shares no network with, which the 3D map already draws (FR-M9).
- **Optional actions**: for example "restart service" behind an explicit confirmation, which would supersede [ADR-0004](adr/0004-read-only-by-design.md).
