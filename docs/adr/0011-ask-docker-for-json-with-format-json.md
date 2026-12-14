# 0011. Ask the Docker CLI for JSON with `--format json`

- Status: Accepted
- Date: 2026-12-14
- Related: spec §8, §13 A5, FR-C3, NFR-1; ADR-0003, ADR-0005, ADR-0006

## Context

[ADR-0003](0003-docker-cli-through-the-extensions-sdk.md) reads Docker through CLI commands with `--format {{json .}}`. The builders in `docker/commands.ts` pass the template as one argument, `{{json .}}`, which holds a space.

All three gateways run the builders' commands, so the contract tests prove the same commands the extension runs (spec §8, [ADR-0005](0005-pure-domain-core-behind-a-docker-gateway.md)). But the gateways don't pass arguments to `docker` the same way:

- `NodeCliGateway` and the capture script use Node's `execFile` or `spawn` with an argument array and no shell. Each element reaches `docker` as it is, so `{{json .}}` works without quotes, and quotes would end up in the output (`"{…}"`).
- `DdClientGateway` uses `ddClient.docker.cli.exec(cmd, args)`. The SDK doesn't say how Docker Desktop passes `args` on. Its documentation quotes the template (`'"{{json .}}"'`), which suggests a shell reads the arguments; a shell would split `{{json .}}` in two.

Assumption A5 was to settle this in step 2.3. A unit test with a stand-in for `ddClient` can't do that: only a run inside Docker Desktop can, on each platform (NFR-5), and Docker Desktop could change it in any release.

Since Docker CLI 23.0, every command that takes `--format` also takes `--format json`, its name for the template `{{json .}}`: the CLI replaces `json` with `{{json .}}` before parsing it, so the output is the same. `docker events --help` and `docker stats --help` list it (Docker CLI 29.10.1, the version of the capture).

## Decision

The builders ask for JSON with `--format json` instead of `--format {{json .}}`. Then no argument a builder returns holds a space, a quote or a character a shell reads, so every gateway passes `args` as they are, and the command is the same whether or not a shell reads it on the way to `docker`.

## Alternatives considered

- **Keep `{{json .}}`, and quote it in `DdClientGateway` only (`"{{json .}}"`).** This follows the SDK documentation, but `DdClientGateway` would then run a command the contract tests don't run. It also relies on how Docker Desktop passes arguments on, which isn't documented and can differ between platforms.
- **Keep `{{json .}}` unquoted, after checking it inside Docker Desktop.** No code changes if it works. But the check holds only for the Docker Desktop version and platform it ran on, and the SDK documentation suggests it fails.

## Consequences

- No argument needs quoting, through any gateway. Assumption A5 no longer needs an answer, and `assertReadOnly` keeps covering what a shell could read.
- `docker/commands.ts` and its test change from `{{json .}}` to `json`. The fixtures stay valid: the output is the same template. The capture script may keep `{{json .}}`, since `execFile` uses no shell.
- The extension needs Docker CLI 23.0 or later (released in February 2023). Docker Desktop includes its own CLI, so this holds for every supported version.
- The contract tests (roadmap item 2.4) prove the output on real Docker, and the manual acceptance in Docker Desktop proves the whole path.
- If a future CLI dropped `--format json`, the builders would go back to the template, and A5 would have to be settled.
