# Testing strategy

How the extension is verified, and how each requirement in the [spec](spec.md) is traced to the tests that prove it. The reasoning behind this approach is in [ADR-0006](adr/0006-test-against-recorded-docker-output.md).

## Principles

- **Tests first.** Every change follows red → green → refactor: write the tests, run them and see them fail for the expected reason, write the least code that passes, then tidy up with the tests green.
- **Tests name their requirement.** Test titles start with the spec ID they prove: `it('[FR-D2] reports an unhealthy service', …)`. The [traceability table](#traceability) is built from these IDs.
- **Tests are never weakened to pass.** No loosened assertions, no `.skip` or `.todo`, no mocking the code under test. If a test looks wrong, that's a question about the spec, settled with a `spec:` change first.
- **Bugs start as failing tests.** A bug report becomes a test that reproduces it, then the fix.
- **Real Docker output, not imagined output.** Tests use output recorded from a real Docker installation; contract tests check the same commands against a live one.
- **Every commit is green.** CI runs on every pull request; `main` stays releasable.

## Layers

| Layer | Tool | Location | Uses Docker? | Runs |
|---|---|---|---|---|
| Unit | Vitest | `ui/src/domain`, `ui/src/docker` | No: recorded fixtures and mocks | `npm test`, CI |
| Component | Vitest, Testing Library, jsdom, axe | `ui/src/ui`, `ui/src/state` | No: `FakeDockerGateway` | `npm test`, CI |
| Contract | Vitest (Node) | `ui/contract` | Yes: the real `docker` CLI and the demo stack | `npm run test:contract`, CI job with Docker Engine |
| Browser end-to-end | Playwright | `ui/e2e` | No: the real UI in a browser with the fake gateway | `npm run e2e`, CI |
| Manual acceptance | Checklist below | Docker Desktop | Yes | Before each release |

Docker's own extension test helper (`@docker/extension-test-helper`) is experimental and its CI action runs only on macOS, so the real Docker Desktop tab is covered by the manual checklist instead.

## Fixtures

`scripts/capture-fixtures.mjs` records real Docker output from a demo stack ([spec §10](spec.md#10-demo-stack-democomposeyaml)) into `ui/src/test/fixtures/<set>/`:

| File | Content |
|---|---|
| `events.jsonl` | `docker events --format {{json .}}` for the capture window, limited to the captured containers |
| `ids.txt` | the captured container ids: the demo stack's, and in `wwis-demo` one plain container and one one-off container |
| `inspect.json` | `docker inspect` of those containers |
| `stats.jsonl` | one `docker stats --no-stream --format {{json .}}` sample |
| `logs/<service>-<n>.txt` | `docker logs --tail 50 --timestamps` per container, stdout and stderr in the order Docker prints them; the plain and one-off containers use their container name (`wwis-plain.txt`, `wwis-oneoff.txt`) |
| `compose-up.txt` | stderr of `docker compose up`, which is expected to report errors for `wwis-demo` |
| `meta.json` | capture window, Docker version, capture date |

Before writing, the script redacts the Compose working directory, config file and environment file paths, and drops environment variables other than `PATH`. Fixtures go into a public repository.

Sets: `wwis-demo` (the demo stack, `node scripts/capture-fixtures.mjs`), `wwis-net` (the networks demo, `node scripts/capture-fixtures.mjs --set wwis-net --wait 30 --down`) and `empty` (no containers, written with `wwis-demo`). Fixtures are never edited by hand; when the demo stack or Docker's output changes, the script is run again and the diff is reviewed like code.

The first capture confirms or corrects every assumption in [spec §13](spec.md#13-assumptions-to-confirm) before any domain logic is written.

## Fake gateway and fake mode

`FakeDockerGateway` serves a fixture set through the same interface as the real gateway ([ADR-0005](adr/0005-pure-domain-core-behind-a-docker-gateway.md)): ids, inspect data, past events, a live event stream replayed on a controllable clock, stats and logs. It can also inject failures (`failNext`) and end the live stream (`endStream`) to test FR-C1 and FR-C3.

The app uses it automatically outside Docker Desktop, or with `?fake=<set>` in the URL. `npm run dev` and `http://localhost:3000/?fake=wwis-demo` show the full UI in a normal browser.

## Contract tests

`ui/contract/` runs the production command builder through `NodeCliGateway` against a real Docker and checks that the whole pipeline produces the expected results from live output.

The suite brings up the demo stack itself, the way the capture script does ([ADR-0012](adr/0012-contract-tests-bring-up-the-demo-stack.md)). It takes the stack down, opens its live event stream, runs `docker compose up -d`, waits 75 s and leaves the stack running. The daemon keeps only its last 256 events (spec §13 A4), so a stack started earlier would already have lost the events the findings need. Then:

- the demo project is found with its 9 services (FR-P1);
- the live event stream gives the same findings as the golden fixture test (FR-D);
- the past events and backfill, as the app loads them on project select (FR-T5), give the same findings except `docs`' slow start (FR-D8), whose start event the daemon has dropped by then;
- a short-lived probe container produces create, start and die events on the live stream within 10 s (FR-T6);
- stats parse to numbers (FR-M3); logs contain the expected lines (FR-L1).

Findings are compared by rule, service and root cause: root causes first, then each severity in order. The order by time within a severity isn't compared, because Compose starts the services without dependencies at the same time, and the order they fail in changes from run to run.

The compose commands and the probe container run in the test setup only, never through `docker/commands.ts`. The suite skips itself with a clear message when Docker isn't reachable. In CI it runs on a Linux runner with Docker Engine; differences between Docker Engine and Docker Desktop (for example error texts) are recorded in spec §13. The job first switches the Engine to the `cgroupfs` cgroup driver, the one Docker Desktop uses. With the runner's default, `systemd`, Docker loses some out-of-memory kills, and `hog` then gets FR-D7 instead of FR-D4 (A12). Run the suite on Docker Desktop, or on an Engine set up the same way.

## Browser end-to-end tests

Playwright runs the Vite dev server and drives the real UI in Chromium with the fake gateway:

- `demo.spec.ts`: choose the demo project; findings appear in the golden order; the table view lists 9 services; the worker's logs contain the expected error; the map shows its canvas and legend.
- `empty.spec.ts`: the empty state.
- `keyboard.spec.ts`: the whole flow using only the keyboard (NFR-4).

## Coverage

`npm run coverage` enforces line coverage of at least 90 % in `ui/src/domain/` and 80 % overall (NFR-6). Coverage is a guardrail against forgotten branches, not a target: cases from the spec matter more than the number.

## Performance

NFR-3 is checked before each release with `demo/many.yaml` (50 containers):

1. `docker compose -f demo/many.yaml up -d`
2. Open the extension with DevTools (`docker extension dev debug davidealdegheri/why-wont-it-start:dev`) and select `wwis-many`.
3. Record 10 s in the Performance panel on the Timeline tab and 10 s on the Map tab.
4. Pass: about 60 fps, no long tasks over 50 ms after the first load, scripting under 8 ms per frame.

A function found to be slow gets a `vitest bench` benchmark that stays in the repository (`*.bench.ts(x)`, run with `npm run bench`). `TimelineView.bench.tsx` times a clock tick of the timeline with cache scaled to 50 containers: jsdom lays nothing out, so its times compare versions of the code, not Docker Desktop's.

## Manual acceptance

Run inside Docker Desktop on Windows before each release, with a fresh demo stack:

```powershell
docker compose -f demo/compose.yaml down -v
docker build -t davidealdegheri/why-wont-it-start:dev .
docker extension update davidealdegheri/why-wont-it-start:dev
docker compose -f demo/compose.yaml up -d
```

| Req | Check |
|---|---|
| FR-P1 | `wwis-demo` listed with 9 services, status error |
| FR-P2 | a plain `docker run` container doesn't appear |
| FR-P3 | after reopening Docker Desktop, `wwis-demo` is still selected |
| FR-P4 | after `docker compose -p wwis-demo down`, the empty state appears |
| FR-P5 | after `up -d` again, the project reappears within 2 s |
| FR-T1, FR-T2 | 9 rows, phases with text labels |
| FR-T5 | after closing and reopening the tab, history is rebuilt |
| FR-T6 | `docs` turns healthy live at about 40 s |
| FR-T7, FR-T9 | "healthy after …" on `docs`, a restart count on `worker` |
| FR-T8 | the table view matches the timeline |
| FR-D1–FR-D8 | the 8 findings, root cause first |
| FR-D11 | `docker compose -p wwis-demo stop db`, then `up -d`: findings update and resolved ones move to Resolved |
| FR-L1, FR-L2 | logs open from a row and from a finding; copy works |
| FR-M1–FR-M6 | the map shows groups, arrows, live CPU and memory, and the legend |
| FR-C1 | after restarting the Docker engine, the banner shows, then the view goes live again |
| NFR-4 | readable in both Docker Desktop's light and dark themes |

Every failure found here becomes a failing automated test first, then a fix.

## Commands

All run in `ui/`.

| Command | What it does |
|---|---|
| `npm test` | unit and component tests |
| `npm run test:watch` | the same, re-running on change |
| `npm run coverage` | tests with coverage thresholds |
| `npm run bench` | the benchmarks (`*.bench.ts(x)`) |
| `npm run test:contract` | contract tests against real Docker; they recreate the demo stack (about 1.5 min) |
| `npm run e2e` | Playwright browser tests (first run: `npx playwright install chromium`) |
| `npm run typecheck` · `npm run lint` | static checks |

## Traceability

| Requirement | Test files |
|---|---|
| FR-P1–FR-P5 | `projects.test.ts`, `projectStore.test.ts`, `ProjectPicker.test.tsx`, `App.test.tsx`, `pipeline.contract.test.ts`, `demo.spec.ts`, `empty.spec.ts` |
| FR-T1–FR-T9 | `events.test.ts`, `timeline.test.ts`, `backfill.test.ts`, `projectStore.test.ts`, `TimelineView.test.tsx`, `TimelineTable.test.tsx` |
| FR-D1–FR-D12 | `dependencies.test.ts`, `exitCodes.test.ts`, `findings/rules/*.test.ts`, `engine.test.ts`, `FindingsPanel.test.tsx`, `pipeline.contract.test.ts` |
| FR-L1, FR-L2 | `projectStore.test.ts`, `LogsDrawer.test.tsx`, `pipeline.contract.test.ts`, `demo.spec.ts` |
| FR-M1–FR-M6 | `stats.test.ts`, `layout.test.ts`, `useStatsSampler.test.ts`, `MapView.test.tsx`, `TimelineView.test.tsx` |
| FR-C1–FR-C3 | `ddClientGateway.test.ts`, `projectStore.test.ts`, `ReconnectBanner.test.tsx`, `ErrorAlerts.test.tsx` |
| NFR-1, NFR-2 | `commands.test.ts`, `privacy.test.ts` |
| NFR-3 | `useStatsSampler.test.ts`, `TimelineView.test.tsx`, `TimelineView.bench.tsx`, the performance check above |
| NFR-4 | axe checks in component tests, `keyboard.spec.ts` |
| NFR-5 | contract tests on Windows and Linux CI, multi-arch image |
| NFR-6 | coverage thresholds |
| NFR-7 | `events.test.ts`, `projects.test.ts`, `stats.test.ts`, `ErrorAlerts.test.tsx` |
| NFR-8 | `packaging.test.ts`, `docker extension validate` |
| NFR-9 | `fixtures.test.ts` |
