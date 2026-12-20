# Why Won't It Start?

A Docker Desktop extension that shows, for any Docker Compose project, how the stack came up over time and why parts of it didn't.

![The demo stack coming up: the timeline fills in live, and the findings name the root cause first](docs/demo.gif)

## What it does

Pick a Compose project, and the extension shows:

- **A live startup timeline**: one row per service, with its phases (created, starting, running, healthy, unhealthy, exited, out of memory…) and its events, durations in words ("healthy after 40 s") and its restart count. A table view shows the same data.
- **Findings in plain language, root cause first**: crash loops, failing healthchecks, port conflicts, out-of-memory kills, services blocked by a dependency, weak dependencies, exits with an error and slow starts. Each one gives its evidence (the exit code in words, the healthcheck output, the error text) and a suggested next step.
- **The last log lines** of a container, from a timeline row, a finding or the map, without leaving the tab.
- **A live map** of the services, grouped by network, with their dependencies and their CPU and memory.
- **The map in 3D**, with a floor for each network. Each service is a block on the floor of its first network: it stands while it runs and lies flat when it's down. A pillar joins it to the floors of its other networks. So you can see at a glance which services share a network, and which ones depend on a service they share no network with: that arrow is red and says `no shared network`. Drag to turn the view and scroll to zoom, or use the view's buttons. A list beside the view selects services with the keyboard.

<table>
  <tr>
    <td width="64%"><img src="docs/timeline.png" alt="The startup timeline of the demo stack"></td>
    <td width="36%" rowspan="2"><img src="docs/findings.png" alt="The findings of the demo stack, root cause first, in a column beside the timeline and the map"></td>
  </tr>
  <tr>
    <td><img src="docs/map.png" alt="The service map of the demo stack"></td>
  </tr>
</table>

<table>
  <tr>
    <td width="50%"><img src="docs/3d-net.png" alt="The 3D map of the networks demo: three floors, one for each network, a pillar from metrics to the two floors above it, and a red arrow from shop to api, which share no network"></td>
    <td width="50%"><img src="docs/3d-demo.png" alt="The 3D map of the demo stack on its one network: running services stand as blocks, the ones that are down lie flat"></td>
  </tr>
</table>

## Install

You need Docker Desktop with extensions turned on (Settings → Extensions). The extension isn't in the Extensions Marketplace yet, because Docker has paused new submissions, so install it from Docker Hub:

```powershell
docker extension install davidealdegheri/why-wont-it-start:0.2.0
```

If Docker Desktop refuses it, turn off **"Allow only extensions distributed through the Docker Marketplace"** in Settings → Extensions and run the command again. "Why Won't It Start?" then appears under Extensions in Docker Desktop's sidebar. To remove it: `docker extension rm davidealdegheri/why-wont-it-start`.

## Try it with the demo stack

The repository has a Compose stack, [`demo/compose.yaml`](demo/compose.yaml), with one broken service for each finding. It uses small public images and needs port 18080 free.

```powershell
git clone https://github.com/azeexmachina/why-wont-it-start.git
cd why-wont-it-start
docker compose -f demo/compose.yaml up -d
```

`docker compose up` reports errors: that is the point of the demo. Open the extension and choose `wwis-demo`. Within a minute you should see:

| Service | What happens | Finding |
|---|---|---|
| `db` | never becomes healthy | unhealthy, the root cause of `api` |
| `api` | waits for `db` and never starts | blocked by `db` |
| `worker` | exits with code 1 and restarts 5 times | crash loop |
| `web` | loses port 18080 to `admin` | port conflict, and a weak dependency on `cache` |
| `hog` | runs out of its 16 MB of memory | out of memory |
| `oneshot` | exits once with code 2 | exited with an error |
| `docs` | becomes healthy after about 40 s | slow start |
| `cache`, `admin` | start normally | none |

To clean up: `docker compose -f demo/compose.yaml down -v`.

### The networks demo, for the 3D map

[`demo/networks.yaml`](demo/networks.yaml) is a smaller project on three networks, `app`, `data` and `edge`, for the 3D view. It publishes no ports, so it runs beside the demo stack.

```powershell
docker compose -f demo/networks.yaml up -d
```

Choose `wwis-net`, open the Map tab and choose `3D`. After about 30 s:

| Service | Networks | What happens |
|---|---|---|
| `cache` | `app` | becomes healthy |
| `db` | `data` | becomes healthy |
| `api` | `app`, `data` | runs, so it reaches `cache` and `db` |
| `proxy` | `edge`, `app` | runs, in front of `api` |
| `metrics` | all three | runs; its pillar reaches every floor |
| `shop` | `edge` | calls `api`, which isn't on `edge`, so it exits with code 1 (`wget: bad address 'api'`). Its arrow to `api` is red: `no shared network` |

To clean up: `docker compose -f demo/networks.yaml down -v`.

## What it reads

The extension is read-only: it never starts, stops, restarts or removes anything. It runs only these Docker CLI commands, through Docker Desktop's Extensions SDK, and the code refuses any other ([ADR-0004](docs/adr/0004-read-only-by-design.md)):

| Command | What for |
|---|---|
| `docker ps` | finding the Compose containers |
| `docker inspect` | their state, healthchecks, ports, networks and dependencies |
| `docker events` | the timeline, past and live |
| `docker stats` | CPU and memory on the map, only while the map is shown |
| `docker logs` | the last 50 lines, when you open a log peek |

It makes no other network calls: no telemetry, no accounts. The 3D view's code comes from the extension's own image, and is loaded only when the map is first shown in 3D.

## Known limits

- **No image pull or build failures.** Until a container exists there is nothing to observe, so a stack that fails while pulling or building shows nothing.
- **Arrows show dependencies, not traffic.** Docker reports network use per container, not between containers, so the map draws `depends_on`, not who talks to whom, in 2D and in 3D.
- **The 3D view needs WebGL 2.** Where the extension can't get a WebGL 2 context, or loses it, the map stays in 2D, says why, and turns off the `3D` button. Your choice of 3D is kept, so the 3D view comes back where WebGL works.
- **Old history is approximate.** Docker keeps only its last 256 events, and healthchecks use them up quickly. Older phases are rebuilt from `docker inspect` and marked "approximate", and the time a service took to become healthy is known only while its start event is still there.
- **Compose on the local Docker only.** Kubernetes, Swarm and remote Docker contexts aren't supported.

## Documentation

| Document | What it covers |
|---|---|
| [Specification](docs/spec.md) | What the extension does: requirements with stable IDs, architecture, data model, Docker commands, packaging, the demo stack |
| [Decision records](docs/adr/README.md) | Why the design looks the way it does, with the alternatives considered |
| [Testing strategy](docs/testing.md) | Test layers, recorded fixtures, contract tests, the acceptance checklist, and requirement-to-test traceability |
| [Roadmap](docs/roadmap.md) | Milestones toward 0.1.0 and 0.2.0 |
| [Changelog](CHANGELOG.md) | What changed in each version |
| [Contributing](CONTRIBUTING.md) | Development setup, workflow, release process, troubleshooting |

## How this is built

- **Spec first.** Behaviour is defined in the [specification](docs/spec.md) before it's built. Every requirement has a stable ID, and a change in behaviour starts as a `spec:` commit.
- **Decisions on record.** Significant design choices are written up as [decision records](docs/adr/README.md), with the alternatives and trade-offs.
- **Tests first, against real Docker output.** Every requirement is proved by tests named with its ID. Unit tests replay output recorded from a real Docker installation; contract tests run the same commands against a live Docker, in CI as well ([testing strategy](docs/testing.md)).
- **AI-assisted implementation, human-owned design.** Code is written by me and with Claude Code under written rules ([CLAUDE.md](CLAUDE.md)): one roadmap item at a time, tests before code, tests never weakened to pass, Docker access read-only and enforced in code, decision records proposed by the agent but accepted only by the maintainer. Every change is reviewed and merged through a pull request with CI.

## License

[Apache-2.0](LICENSE)
