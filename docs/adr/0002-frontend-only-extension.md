# 0002. Ship a frontend-only extension

- Status: Accepted
- Date: 2026-12-11
- Related: spec §6, FR-T5, NFR-1, NFR-2; ADR-0003, ADR-0005

## Context

A Docker Desktop extension can have up to three parts: a frontend shown in a dashboard tab, an optional backend that runs as containers in the Docker Desktop VM, and optional executables installed on the host. The frontend can run `docker` CLI commands, call the extension's backend, or call those executables through the Extensions SDK.

The extension needs to read container state, events, stats and logs for Compose projects. It doesn't need to store data, call external services or change anything.

## Decision

Version 0.1 is a frontend-only extension: a React app that reads Docker through the Extensions SDK client. No backend container and no host executables.

## Alternatives considered

- **A backend service (for example in Go) with access to the Docker Engine API socket.** Gives typed API access, a stream that survives the tab being closed, and history kept beyond what the daemon remembers. Costs: a second language and build, a larger image, a service with access to the Docker socket (a broader security surface), and more to test. None of the 0.1 requirements need it.
- **Host executables.** Useful for host-only tools; nothing here needs host access beyond the Docker CLI the SDK already provides.

## Consequences

- One codebase, one language, a small image and a small security surface.
- History is limited to what the daemon still has: past events plus `docker inspect` timestamps. FR-T5 reflects this: older phases are rebuilt from inspect data and marked "approximate".
- Nothing runs while the tab is closed, so the timeline starts from what Docker can still tell us when the tab opens.
- Revisit if persistent history, alerts while the tab is closed, or heavier processing become requirements. The gateway interface ([ADR-0005](0005-pure-domain-core-behind-a-docker-gateway.md)) lets a backend be added without changing the domain logic or the UI.
