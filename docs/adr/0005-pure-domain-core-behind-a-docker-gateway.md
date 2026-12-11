# 0005. Pure domain core behind a Docker gateway

- Status: Accepted
- Date: 2026-12-11
- Related: spec §6, §7, NFR-6, NFR-7; ADR-0002, ADR-0003, ADR-0006

## Context

Most of the value is in the logic: turning raw events and inspect data into timelines, and timelines into findings with the root cause first. That logic must be easy to test exhaustively, independent of Docker Desktop, React or the clock. The same logic is also the natural core for a later MCP server (spec §11), which would run in Node, not in Docker Desktop.

## Decision

Split the code into layers with a one-way dependency:

- `domain/`: pure TypeScript functions and types. No React, MUI, SDK, timers, `Date.now()` or I/O; the current time is passed in as `nowMs`.
- `docker/`: a `DockerGateway` interface with three implementations:
  - `DdClientGateway`, inside Docker Desktop, through the SDK;
  - `FakeDockerGateway`, replaying recorded fixtures with a controllable clock, for tests and for running the UI in a normal browser (`?fake=<set>`);
  - `NodeCliGateway`, running the real `docker` CLI from Node, for contract tests.
  All three use the same command builder.
- `state/`: a store that calls the gateway and the domain functions and exposes snapshots to React through `useSyncExternalStore`.
- `ui/`: React components that only read snapshots and send user intents.

## Alternatives considered

- **Logic inside React components and hooks.** Quicker to start, but hard to test without rendering, and impossible to reuse outside the UI.
- **A state library (Redux, Zustand).** Reasonable, but the state is one project snapshot with a reducer; a small store with `useSyncExternalStore` is enough and has no dependency.

## Consequences

- Most tests are fast unit tests over pure functions with recorded data. Coverage targets (NFR-6) are realistic: 90 % in `domain/`.
- The UI can be developed and tested end-to-end in a normal browser with the fake gateway, without Docker Desktop.
- A backend ([ADR-0002](0002-frontend-only-extension.md)) or an MCP server can reuse `domain/` unchanged.
- Slight overhead: an interface and a fake to maintain, kept honest by contract tests ([ADR-0006](0006-test-against-recorded-docker-output.md)).
