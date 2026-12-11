# 0006. Test against recorded Docker output, plus contract tests

- Status: Accepted
- Date: 2026-12-11
- Related: spec §10, §13, NFR-7; [testing strategy](../testing.md); ADR-0003, ADR-0005

## Context

The extension depends on the exact shape of `docker` CLI output ([ADR-0003](0003-docker-cli-through-the-extensions-sdk.md)): event `Action` strings, label formats, error texts, stats units. Some of these aren't fully documented (spec §13 lists them). Tests written against output we *imagine* would encode our assumptions and pass while the real extension fails.

Docker provides an end-to-end test helper for extensions, but it's experimental and its CI action only supports macOS runners.

## Decision

1. **Record real output.** A script (`scripts/capture-fixtures.mjs`) runs the demo Compose stack (spec §10), records `events`, `inspect`, `stats` and `logs` output into `ui/src/test/fixtures/`, and redacts local paths and environment values. Fixtures are never edited by hand; they're regenerated.
2. **Confirm assumptions before writing logic.** The first capture is used to confirm or correct every assumption in spec §13.
3. **Unit and component tests use the fixtures** through `FakeDockerGateway`.
4. **Contract tests run the same commands against a real Docker** through `NodeCliGateway`, on the developer's machine and in CI, and check that the parsers and rules produce the expected results from live output.
5. **Browser end-to-end tests** run the real UI in a normal browser with the fake gateway (Playwright).
6. **A short manual acceptance pass** inside Docker Desktop before each release covers what only Docker Desktop can show.

## Alternatives considered

- **Hand-written mocks.** Fast to write, but they encode assumptions and drift silently from real Docker.
- **Docker's extension e2e helper.** Experimental and macOS-only in CI; would be the only test of the real tab, but too narrow and fragile to build on. Can be added later for a smoke test.
- **Manual testing only.** Doesn't scale to eight finding rules and their edge cases.

## Consequences

- Tests reflect real Docker behaviour, and a Docker change that breaks parsing shows up as a failing contract test, not a user bug.
- Fixtures must be recaptured when the demo stack or Docker's output changes; the capture is one command.
- Contract tests need Docker, so they run separately (`npm run test:contract`) and in a dedicated CI job.
