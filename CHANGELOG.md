# Changelog

Notable changes to Why Won't It Start?, newest first. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [0.2.0] - 2026-12-20

A 3D view of the service map, with a floor for each network.

### Added

- **3D map:** a `2D` / `3D` switch on the Map tab, and the choice is remembered. In 3D, each network is a floor. Each service is a block on the floor of its first network: it stands while it runs and lies flat when it's down. A pillar joins it to the floors of its other networks. Arrows run on the floor two services share. An arrow between services that share no network is a straight red line labelled `no shared network`. The 3D view's code is loaded only when the map is first shown in 3D.
- **Camera:** drag to turn the view and scroll or pinch to zoom. Buttons zoom, rotate, tilt and reset the view with single clicks. Each move eases unless reduced motion is on.
- **Services list** beside the 3D view: a button for each service, with its phase, to select it with the keyboard. Focus on a button outlines its block, and the pointer over a block highlights its button.
- **Without WebGL** the map stays in 2D, with a note that says why.
- **Networks demo:** [`demo/networks.yaml`](demo/networks.yaml), a project on three networks with one service that depends on a service it shares no network with.

### Fixed

- While the map was shown, each stats sample (every 2 s) rendered the whole page again. Now only the map renders again.

## [0.1.0] - 2026-12-17

First release: a Docker Desktop extension that shows how a Compose stack came up and why parts of it didn't.

### Added

- **Projects:** every Compose project with containers, with its number of services and its status, updated live. The last selected project is restored on the next visit.
- **Startup timeline:** one row per container with its phases (created, starting, running, healthy, unhealthy, exited, OOM-killed, removed) and its events, durations in words ("healthy after 40 s") and the restart count. Past phases are rebuilt from `docker inspect` when Docker no longer has the events. Zoom presets from the project's start to the last minute, and a table view of the same data.
- **Findings** in plain language, root cause first: crash loops, unhealthy services, port conflicts, out-of-memory kills, services blocked by a dependency, weak dependencies, exits with an error and slow starts. Each comes with its evidence (exit codes in words, healthcheck output, error text) and a suggested next step. Findings that no longer hold move to a "Resolved" list.
- **Log peek:** the last 50 log lines of a container, from a timeline row, a finding or a map node, with a button to copy them.
- **Service map:** the services grouped by network, arrows for their dependencies, and live CPU and memory.
- **Connection status:** a reconnect notice when the Docker event stream ends, and an alert for each failed Docker command.
- **Read-only by design:** the extension runs only `docker ps`, `inspect`, `events`, `stats` and `logs`, and makes no other network calls.

[0.2.0]: https://github.com/azeexmachina/why-wont-it-start/releases/tag/v0.2.0
[0.1.0]: https://github.com/azeexmachina/why-wont-it-start/releases/tag/v0.1.0
