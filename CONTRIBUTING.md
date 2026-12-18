# Contributing

Thanks for looking at the project. Before changing behaviour, read the [specification](docs/spec.md) and the [decision records](docs/adr/README.md); for tests, the [testing strategy](docs/testing.md).

## Prerequisites

- Docker Desktop, latest version, with extensions enabled. To install a locally built extension, turn off **"Allow only extensions distributed through the Docker Marketplace"** in Settings → Extensions.
- Node.js LTS (24 or newer), Git, and optionally the GitHub CLI (`gh`).
- Line endings are set by `.gitattributes` (LF everywhere, CRLF only for `.bat` and `.cmd`). For repositories without one, `git config --global core.autocrlf input` is a safe default.

## Repository layout

```
docs/          specification, decision records, testing strategy, roadmap
demo/          Compose stacks that reproduce each finding (compose.yaml) and a 50-container load (many.yaml)
scripts/       capture-fixtures.mjs: records real Docker output for tests
ui/            the extension's React app, its tests (src/, contract/, e2e/) and fixtures
Dockerfile, metadata.json, icon.svg   extension packaging
```

The full layout and the reasons behind it are in [spec §6](docs/spec.md#6-architecture).

## Develop in a browser

```powershell
cd ui
npm ci
npm run dev
```

Open `http://localhost:3000/?fake=wwis-demo` to run the full UI against recorded fixtures, without Docker Desktop ([ADR-0005](docs/adr/0005-pure-domain-core-behind-a-docker-gateway.md)), or `?fake=empty` for a machine without Compose projects. Outside Docker Desktop the page uses `wwis-demo` when the URL names no set. The clock starts at the end of the capture, so the app sees the stack as Docker answered then ([spec §6](docs/spec.md#6-architecture)).

## Run inside Docker Desktop

```powershell
docker extension validate .\metadata.json
docker build -t davidealdegheri/why-wont-it-start:dev .
docker extension validate davidealdegheri/why-wont-it-start:dev
docker extension install davidealdegheri/why-wont-it-start:dev     # first time
docker extension update davidealdegheri/why-wont-it-start:dev      # after each rebuild
```

Hot reload while developing (dev server on port 3000):

```powershell
cd ui; npm run dev                                                   # terminal 1
docker extension dev ui-source davidealdegheri/why-wont-it-start:dev http://localhost:3000
docker extension dev debug davidealdegheri/why-wont-it-start:dev    # DevTools for the tab
docker extension dev reset davidealdegheri/why-wont-it-start:dev    # back to the packaged UI
```

## Demo stack

```powershell
docker compose -f demo/compose.yaml up -d      # reports errors on purpose
docker compose -p wwis-demo ps -a
docker compose -f demo/compose.yaml down -v
```

The expected state of each service is in [spec §10](docs/spec.md#10-demo-stack-democomposeyaml).

## Fixtures

```powershell
node scripts/capture-fixtures.mjs
```

Records real Docker output from the demo stack into `ui/src/test/fixtures/`, with local paths and environment values redacted. Fixtures are never edited by hand: re-run the script and review the diff like code.

## Tests

The commands, layers and conventions are in the [testing strategy](docs/testing.md). In short: `npm test` for unit and component tests, `npm run test:contract` with the demo stack running, `npm run e2e` for browser tests (first run: `npx playwright install chromium`), all from `ui/`.

## Workflow

1. **Spec first.** A change in behaviour starts as an edit to `docs/spec.md` in its own commit (`spec: …`). Requirement IDs are never renumbered; removed ones are marked "Removed".
2. **Decisions.** A significant design decision gets a decision record in `docs/adr/` with status Proposed. The maintainer accepts or rejects it. Accepted records aren't edited; a changed decision gets a new record that supersedes the old one.
3. **One issue, one branch, one pull request.** Branches: `step/<item>-<slug>` for roadmap items, `fix/<slug>` for bugs.
4. **Tests first**, named with the requirement ID; never weakened to pass. A bug starts as a failing test.
5. **Commits** follow [Conventional Commits](https://www.conventionalcommits.org/): `feat`, `fix`, `test`, `refactor`, `docs`, `spec`, `ci`, `build`, `chore`. Reference the issue with `Closes #N`.
6. **Pull requests** need green CI and a reviewed diff. They're squash-merged.

## Dependency notes

Versions follow [ADR-0008](docs/adr/0008-react-18-mui-6-docker-theme-vite.md): React 18 and MUI v6, as supported by Docker's MUI theme. Peer-dependency adjustments are recorded here.

- **Three.js** (`three`, and `@types/three` at the same release) draws the 3D map ([ADR-0013](docs/adr/0013-show-the-map-in-3d-with-a-floor-for-each-network.md)). Both are pinned with `~` to 0.187, so only patch releases come in. Three.js breaks things between minor releases (see its migration guide), so moving both to a new release is a pull request of its own, with nothing else in it.

## Release

```powershell
docker login
docker buildx create --use                       # once
docker buildx build --platform linux/amd64,linux/arm64 `
  -t davidealdegheri/why-wont-it-start:<version> `
  -t davidealdegheri/why-wont-it-start:latest --push .
docker extension validate davidealdegheri/why-wont-it-start:<version>
```

Then tag `v<version>`, create the GitHub release with the changelog entry, and check a clean install with `docker extension install davidealdegheri/why-wont-it-start:<version>`. Distribution is through Docker Hub while new Marketplace submissions are paused ([ADR-0009](docs/adr/0009-distribute-through-docker-hub.md)).

## Troubleshooting

| Problem | Fix |
|---|---|
| `docker extension install` refuses the image | Settings → Extensions: turn off "Allow only extensions distributed through the Docker Marketplace". Or install with `-f`. |
| The tab is blank | Open DevTools with `docker extension dev debug …`. 404s on `/assets/…` mean Vite's `base` isn't `'./'`; also check the build was copied to `/ui`. |
| Hot reload shows nothing | The dev server must be on port 3000 (`strictPort`). Run `docker extension dev reset …` and set `ui-source` again. |
| `docker events` or `docker stats` rejects `--format json` | The Docker CLI is older than 23.0, which added `--format json` ([ADR-0011](docs/adr/0011-ask-docker-for-json-with-format-json.md)): update Docker Desktop. |
| `npm ci` fails in `docker build` | `ui/package-lock.json` is missing or out of date: run `npm install` in `ui/` and commit the lock file. |
| `hog` isn't killed in the demo | Check that `mem_limit` and `memswap_limit` are both 16m; lower them if needed and update spec §10. |
| Contract tests sometimes find FR-D7 for `hog` instead of FR-D4 | Docker Engine with the `systemd` cgroup driver loses some out-of-memory kills (spec §13 A12). Run the tests on Docker Desktop, or set `"exec-opts": ["native.cgroupdriver=cgroupfs"]` in `/etc/docker/daemon.json` and restart Docker, as CI does. |
| Changes don't appear in Docker Desktop | Rebuild the image and run `docker extension update …`, or use hot reload. |
| Contract tests are skipped | Docker isn't reachable from the terminal, or the demo stack isn't running. |
