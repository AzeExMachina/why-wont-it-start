# 0012. Let the contract tests bring up the demo stack and record its events

- Status: Accepted
- Date: 2026-12-14
- Related: spec §7 ("Findings", "Backfill"), §10, §13 A4; FR-D, FR-T5, FR-T6, NFR-1; ADR-0004, ADR-0006

## Context

[ADR-0006](0006-test-against-recorded-docker-output.md) adds contract tests: the production commands run against a real Docker, and the parsers and rules must give the expected results from live output. One of them compares the findings of the live demo stack (spec §10) with those of the golden fixture test (`engine.test.ts`): `db` FR-D2 (root cause), `web` FR-D3, `worker` FR-D1, `hog` FR-D4, `oneshot` FR-D7, `api` FR-D5, `docs` FR-D8, `web` FR-D6. The working plan had the developer, or CI, start the demo and wait a minute before running the tests. Two facts make that comparison fail:

- **The daemon forgets.** Docker keeps only its last 256 events, of every container (§13 A4). The demo's healthchecks fill that in about 55 s, so a demo started a minute earlier has lost its first events. FR-D8 is read from events only (§7, "Backfill"), so `docs` has no FR-D8 finding. `worker`'s exits are lost too, so FR-D1 triggers on `RestartCount` alone, and its `sinceMs` becomes the last exit instead of the first. The pipeline run on the recorded fixtures with only their last 256 event lines (reaching back 57 s) gives `db` FR-D2 (root cause), `web` FR-D3, `hog` FR-D4, `oneshot` FR-D7, `worker` FR-D1, `api` FR-D5, `web` FR-D6: no FR-D8, and `worker` after `oneshot`. The result also depends on how long ago the demo was started, and on what else runs on the machine.
- **Compose starts services at the same time.** Services without dependencies start together. In the capture, Docker started `worker`, `hog` and `oneshot` at 27.6 s, 28.5 s and 28.8 s, and they failed at 27.8 s, 28.6 s and 29.1 s. Another run can start them in another order, so the order by time among their FR-D1, FR-D4 and FR-D7 findings isn't fixed, even with every event.

The capture script (`scripts/capture-fixtures.mjs`) already deals with the first fact. It takes the demo down, opens a live `docker events` stream, brings the demo up, waits 75 s and keeps what the stream printed.

## Decision

1. **The suite brings up the demo itself, as the capture does.** Before its tests, `ui/contract/pipeline.contract.test.ts` runs `docker compose -f demo/compose.yaml down -v --remove-orphans`. It then opens the live events of `wwis-demo` through `NodeCliGateway` and runs `docker compose -f demo/compose.yaml up -d`, which is expected to report errors. Finally it waits 75 s, the capture's wait, and closes the stream. It leaves the stack running, as the capture does without `--down`. `npm run test:contract` therefore needs only Docker, and the CI job doesn't start the demo before it.
2. **The test setup is the only place that changes containers.** Compose `down` and `up`, and the FR-T6 probe container (`docker run`, `docker rm -f`), run in the test's own setup with Node's `execFile`. They never go through `docker/commands.ts` or a gateway, so the extension's commands stay limited to `ps`, `inspect`, `events`, `stats` and `logs` (NFR-1, [ADR-0004](0004-read-only-by-design.md)).
3. **Two findings checks.**
   - **Live stream:** timelines are built from the recorded live events and `docker inspect`. They must give the golden findings.
   - **What the app loads on project select (FR-T5):** past events since the earliest container creation, plus backfill. They must give the golden findings without `docs` FR-D8, whose `start` event the daemon has dropped by then (A4).
4. **Findings are compared by rule, service and root cause, by group.** The groups are the root causes first, then each severity in order. Within a group, the order isn't compared: it is by time, which the start race decides. `sortFindings` and its order by time are covered by the unit tests on the fixtures.

## Alternatives considered

- **Start the demo before the tests, as planned.** The early events are lost (A4), so FR-D8 can't be checked against real Docker and the order changes. What is lost depends on when the demo was started and what else runs on the machine, so the expected findings would have to depend on it too.
- **Compare the full order.** It fails whenever Compose starts `worker`, `hog` and `oneshot` in another order than in the capture: a flaky test.
- **Start the demo's services one by one, in a fixed order.** The order would be stable, but the demo would no longer come up the way `docker compose up` brings up a user's stack, and the compose file or the setup would grow a second way of starting it.
- **Keep the history longer.** The limit belongs to the Docker daemon, not to the extension; users run with it too, which is why backfill exists.

## Consequences

- FR-D8 and the full golden set are checked against real Docker, and so is the backfill path, on the history the daemon really keeps. The results no longer depend on when, or whether, the developer started the demo.
- `npm run test:contract` takes the `wwis-demo` stack down, removing its containers and volumes, and brings it up again: about 1.5 minutes, plus image pulls on the first run. Port 18080 must be free, as for the demo itself. The suite leaves the stack running, so it can be looked at afterwards.
- The contract suite runs commands that change containers, confined to its setup in `ui/contract/`. A contributor reading it must not take them as a model for the extension's own commands, which stay in `docker/commands.ts`.
- If Docker changes how many events it keeps, the past-events check finds the FR-D8 it doesn't expect and fails. That is the signal to update §13 A4.
