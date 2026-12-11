# 0003. Read Docker through the CLI via the Extensions SDK

- Status: Accepted
- Date: 2026-12-11
- Related: spec §8, FR-T6, FR-C1, assumptions A1–A10; ADR-0002, ADR-0006

## Context

With no backend ([ADR-0002](0002-frontend-only-extension.md)), the frontend's way to Docker is the Extensions SDK client. It offers `ddClient.docker.cli.exec(cmd, args)`, which runs a `docker` CLI command and returns its output, and a streaming form with `onOutput`, `onError` and `onClose` callbacks, closed by calling `close()` on the returned value. Each call runs one command: no pipes, no chaining.

## Decision

Read everything through `docker` CLI commands run with the SDK: `ps`, `inspect`, `events`, `stats` and `logs`, using `--format {{json .}}` wherever the command supports it. Every command is built in one module (`docker/commands.ts`) as a command name plus an argument array.

## Alternatives considered

- **The Docker Engine API over the socket.** Typed JSON responses and no output parsing, but it needs a backend with socket access, which ADR-0002 rules out for 0.1.
- **The deprecated SDK helpers (`window.ddClient.listContainers()` and similar).** Deprecated by Docker in favour of `ddClient.docker`.

## Consequences

- The CLI's output format becomes the contract we depend on. It's less formally specified than the Engine API, so the formats are captured from a real Docker installation and checked by contract tests ([ADR-0006](0006-test-against-recorded-docker-output.md)). Spec §13 lists the assumptions to confirm, including how `--format {{json .}}` is quoted through the SDK on Windows (A5).
- Multi-step reads (ids, then inspect) are separate calls, composed in code.
- The live event stream can end (for example when Docker restarts); FR-C1 defines reconnecting with backoff, resuming from the last event time.
- Because every command goes through one builder, the read-only rule ([ADR-0004](0004-read-only-by-design.md)) can be enforced and tested in one place.
