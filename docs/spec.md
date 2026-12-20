# Why Won't It Start? — Specification

A Docker Desktop extension that shows, for any Docker Compose project, **how the stack came up over time** and **why parts of it didn't**.

| | |
|---|---|
| Document | Source of truth for *what* the extension does. Design reasoning: [decision records](adr/README.md). Verification: [testing strategy](testing.md). Order of work: [roadmap](roadmap.md). |
| Owner | Davide Aldegheri |
| Status | Draft 0.1 · 11 Dec 2026 |
| Extension title | Why Won't It Start? |
| Image name | `davidealdegheri/why-wont-it-start` |
| Target version | 0.1.0 |

**How this document is used.** Every requirement has a stable ID (`FR-T3`, `NFR-2`, …) that is never renumbered; a removed requirement is marked "Removed" and keeps its number. Tests name the requirement they prove (`it('[FR-T3] marks each restart', …)`). A change in behaviour starts here, in its own `spec:` commit, then moves to the tests, then to the code.

---

## 1. Problem

When `docker compose up` leaves a stack half-broken, finding out why means jumping between `docker compose ps`, `docker logs`, `docker inspect` and guesswork: which service failed first, which one is waiting on which, what keeps restarting, and what the exit code means. Docker Desktop shows each container's current state, but not **the order in which things happened** or **the root cause**.

## 2. Goals and non-goals

**Goals (v0.1)**
1. Pick a Compose project and see a live **startup timeline**: one row per service with its phases (created, starting, healthy, unhealthy, exited, restarting) and events.
2. Get a short list of **findings** in plain language, root cause first: crash loops, failing healthchecks, port conflicts, out-of-memory kills, services blocked by a dependency, and more.
3. See the evidence for each finding (exit code and its meaning, healthcheck output, error text, last log lines) without leaving the tab.
4. A live **map** of the project's services, grouped by network, with dependencies and CPU/memory, rendered smoothly.

**Goals (v0.2)**
5. A **3D view** of the map, with a floor for each network, so it shows at a glance which services share a network, and which depend on a service they share no network with.

**Non-goals (v0.1)**
- Changing anything: no start, stop, restart or delete. The extension is read-only (NFR-1, [ADR-0004](adr/0004-read-only-by-design.md)).
- Image pull or build failures (no container exists yet, so there is nothing to observe).
- Kubernetes, Swarm, remote Docker contexts.
- A backend container. 0.1 is frontend-only ([ADR-0002](adr/0002-frontend-only-extension.md)).
- Marketplace listing: new Marketplace submissions are paused by Docker at the time of writing. The extension is distributed through Docker Hub and installed with `docker extension install` ([ADR-0009](adr/0009-distribute-through-docker-hub.md)).

## 3. Users and scenarios

| ID | As a… | I want to… | So that… |
|---|---|---|---|
| US-1 | developer running a Compose stack | see which service failed first | I fix the root cause, not the symptoms |
| US-2 | developer | understand an exit code or failing healthcheck in plain language | I know where to look next |
| US-3 | developer | see that a service is waiting on another one | I stop debugging the wrong service |
| US-4 | developer | read the last log lines of a failing service in place | I don't switch to the terminal |
| US-5 | developer | watch the stack come up live | I see slow or flapping services as it happens |
| US-6 | developer | see how services connect and how busy they are | I understand the stack at a glance |

## 4. Functional requirements

Acceptance criteria use Given / When / Then. "The demo stack" is the Compose project in §10.

### 4.1 Projects (FR-P)

- **FR-P1 — List projects.** List every Compose project that has at least one container, running or stopped, grouped by the label `com.docker.compose.project`. Each entry shows the project name, number of services and overall status (the worst status of its services, ordered: error > blocked > starting > ok). A service is `error` when one of its containers has a finding of severity `error`, else `blocked` when one has a finding of severity `blocked`, else `starting` when one of its containers is `created` (never started), running with health `starting`, or restarting, else `ok`. Findings of severity `warning` or `info`, and resolved findings (FR-D11), don't change the status.
  - *Given* the demo stack exists, *when* the extension opens, *then* `wwis-demo` is listed with 9 services and status "error".
- **FR-P2 — Ignore non-project containers.** Containers without `com.docker.compose.project`, and one-off containers (`com.docker.compose.oneoff=True`, created by `docker compose run`), are not listed.
- **FR-P3 — Remember the selection.** The last selected project is restored on the next visit when it still exists. Stored in `localStorage` inside try/catch; failure to store is silent.
- **FR-P4 — Empty state.** With no Compose projects, show a short explanation and the command `docker compose up -d` as a hint. The header "Why won't it start?" is always visible.
- **FR-P5 — Live project list.** The list updates when containers of any project are created or destroyed, within 2 seconds.

### 4.2 Timeline (FR-T)

- **FR-T1 — Rows.** One row per service. A scaled service (several containers) shows one sub-row per container, labelled `#1`, `#2`… from `com.docker.compose.container-number`.
- **FR-T2 — Phases.** Each container row is a sequence of phases, each with a start and end time:
  `created` (exists, never started) · `starting` (running, healthcheck not yet passed) · `running` (running, no healthcheck) · `healthy` · `unhealthy` · `exited` (with exit code) · `oom-killed` · `removed`.
  Each phase has a colour from the theme **and** a text label; status is never shown by colour alone.
- **FR-T3 — Markers.** Events are marked on the row: start, exit (with code), restart, OOM, health change, stop/kill. Hover or keyboard focus shows the time and details. Every event of the row's timeline is a marker except `create` and `destroy`, which open the `created` and `removed` phases that show them. A `start` after the first is marked as a restart (FR-T9). Each marker can be reached with the Tab key. The details of an exit are its code and its meaning (FR-D9): `Exit code 1 — application error`.
- **FR-T4 — Time axis.** The axis runs from the earliest container creation in the project to now and moves with time. Zoom presets: since project start (default), last 15 min, last 5 min, last 1 min. Each preset is a window that ends now; the last 15, 5 and 1 min start that long before now, even when the project is younger. The axis is labelled with the local times at which the window starts and ends, and moves every second. Only what is in the window is drawn (NFR-3): spans and markers outside it are left out, and a span that crosses an edge is cut at it.
- **FR-T5 — History (backfill).** When a project is selected, past events since its earliest container creation are loaded. Where events are missing (the daemon keeps only recent history, A4), the phases before the first event are derived from `docker inspect` timestamps (`Created`, `State.StartedAt`, `State.FinishedAt`, `State.Health`) and marked "approximate". The details are in §7, "Backfill".
- **FR-T6 — Live updates.** New events for the selected project appear within 1 second. Past events and the live stream overlap, and a reconnect resumes from the time of the last event (FR-C1), so the same event can arrive twice and an older event can arrive after a newer one: an event already applied changes nothing, and each event is placed by its time.
- **FR-T7 — Durations.** Rows show key durations in words: "healthy after 40 s", "ran 3 s before exiting", "waiting for 2 min". Each is shown when it applies, in this order, with the duration in words of §7 (`formatDuration`):
  - `healthy after 40 s`: the time from the container's first start to its first `healthy` event, as FR-D8 reads it (`firstStartMs`, `firstHealthyMs`), so it is known from the events only.
  - `ran 3 s before exiting`: when the current phase is `exited` or `oom-killed`, the time from the start of its last run to that exit. The last run starts with the first of the `starting`, `running`, `healthy` and `unhealthy` spans that come one after the other just before the exit.
  - `waiting for 2 min`: when the current phase is `created` (not started yet) or `starting` (healthcheck not passed yet), the time from the start of that phase to now.
- **FR-T8 — Table view.** A toggle shows the same data as an accessible table (service, container, current phase, since, restarts, last exit code). Tests use it to read the timeline. One row per container, in the order of the timeline's rows: its service; its name; its current phase (§7, "Findings"), followed by `approximate` when that span is (FR-T5); since, the local time at which that phase began; its restarts (FR-T9); and its last exit code with its meaning, as the findings show it (§7, "Findings"), or nothing when it has none.
- **FR-T9 — Restarts.** A restart is any start of a container after its first start. The row shows the restart count. When the events of earlier starts are lost (A4), the count is at least Docker's `RestartCount`.

### 4.3 Findings (FR-D)

Each finding has: rule ID, severity (`error`, `blocked`, `warning`, `info`), service and container, title, a plain-language explanation, evidence, and a suggested next step. Next steps are text only; the extension never runs them.

| Rule | Title | Triggers when | Severity | Evidence | Suggested next step |
|---|---|---|---|---|---|
| **FR-D1** Crash loop | "`worker` keeps crashing" | ≥ 3 exits with non-zero code in the last 5 min, or `State.RestartCount` ≥ 3 with a non-zero `State.ExitCode` | error | number of exits in the last 5 min, restarts (FR-T9), last exit code + meaning (FR-D9) | "Read the error in the logs: the process exits right after starting." |
| **FR-D2** Unhealthy | "`db` is unhealthy" | current phase (FR-T2) is `unhealthy` | error | healthcheck command (`Config.Healthcheck.Test`), failing streak, output and exit code of the last check (output trimmed to 500 chars) | "Run the healthcheck yourself: `docker exec <container> <command>`" |
| **FR-D3** Port conflict | "`web` can't use port 18080" | `State.Error` matches `port is already allocated`, `address already in use` or `bind:` | error | error text, port number parsed from it | "Free port 18080 or publish a different host port." |
| **FR-D4** Out of memory | "`hog` ran out of memory" | `State.OOMKilled` is true, or an `oom` event came after the container's last `start` | error | memory limit (`HostConfig.Memory`, "no limit" if 0), exit code + meaning | "Raise the memory limit (`mem_limit`) or fix the memory use." |
| **FR-D5** Blocked by dependency | "`api` is waiting for `db`" | container was never started and one of its dependencies doesn't meet its condition (`service_healthy` → not healthy; `service_started` → not running; `service_completed_successfully` → not exited with 0) | blocked | dependency, condition, dependency's current phase, link to the dependency's own finding | "Fix `db` first; `api` starts once `db` is healthy." |
| **FR-D6** Weak dependency | "`web` doesn't wait for `cache` to be ready" | a dependency has a healthcheck but the condition is `service_started` | info | dependency, condition | "Use `condition: service_healthy` so `web` waits for `cache`." |
| **FR-D7** Exited with error | "`oneshot` exited with code 2" | stopped with an exit code ≠ 0, or never started and Docker set one (128 after a port conflict, §13 A7; 127 when the command doesn't exist); not restarting, not stopped on purpose (`docker stop` or `kill`), not already covered by FR-D1, FR-D3 or FR-D4 | error | exit code + meaning, `State.Error` if set | "Read the error in the logs." |
| **FR-D8** Slow start | "`docs` took 40 s to become healthy" | time from start to first `healthy` > 30 s (constant `SLOW_START_MS = 30000`) | warning | duration | "Expected for heavy services; otherwise check start-up work." |

Findings carry no log lines: each finding opens the log peek of its container (FR-L1), which shows its last 50 lines. The exact texts, evidence and times of the rules are in §7, "Findings".

- **FR-D9 — Exit codes in words.** Exit codes are explained: 0 success · 1 application error · 2 misuse / usage error · 125 Docker couldn't run the container · 126 command can't be executed (permissions) · 127 command not found · 128+n, for n from 1 to 64, killed by signal n, with names for 130 (SIGINT, Ctrl+C), 134 (SIGABRT), 137 (SIGKILL: out of memory when Docker reports an out-of-memory kill, otherwise `docker kill` or stop timeout), 139 (SIGSEGV, crash), 143 (SIGTERM, normal stop). Any other code, 128 included: "exited with code N". The exact texts are in §7, "Exit codes".
- **FR-D10 — Order.** Findings are ordered: root causes first (a finding of severity `error` is a root cause when an FR-D5 finding points to its service), then by severity (error, blocked, warning, info), then by time, oldest first.
- **FR-D11 — Live and resolved.** Findings are recomputed when events arrive, and when Docker fails to start a container of the selected project, which it sends no event for (§13 A7; §8, "Recheck"). A finding whose trigger no longer holds moves to a collapsed "Resolved" list with the time it resolved.
- **FR-D12 — Healthy project.** With no live findings (resolved ones stay in the collapsed "Resolved" list, FR-D11) and every container ready (healthy, running without a healthcheck, or exited with code 0), show "Everything started" and the time the last service became ready.

### 4.4 Logs (FR-L)

- **FR-L1 — Log peek.** From a timeline row, a map node or a finding, open a drawer with the container's last 50 log lines, with timestamps, stdout and stderr merged in time order. A timeline row opens the peek of its container, a finding the peek of its `containerId`. The drawer is titled with the container's name (`wwis-demo-worker-1`) and shows the lines as Docker writes them, each starting with its time in UTC, in a monospace font. While they are read it shows `Reading the logs…`; a container without output shows `No log lines.`; a failed `logs` command shows an alert in the drawer with the command name and its stderr (FR-C3). The lines are read once each time the peek opens: it doesn't follow the logs (§8, "Log peek").
- **FR-L2 — Copy.** A button copies the shown lines to the clipboard (`navigator.clipboard.writeText`), each followed by a line break, as Docker prints them; it is disabled while there are no lines. When copying fails (the call rejects, or the page has no clipboard), the drawer shows `Couldn't copy the log lines.`

### 4.5 Map (FR-M) — should-have for 0.1

- **FR-M1 — Layout.** One node per service, grouped by network (a service on several networks sits in its first network alphabetically, with a badge listing the others). A group is one or more columns of at most 5 services. Within a group, dependencies are placed before (above, or in a column to the left of) the services that depend on them. Layout is deterministic: the same project gives the same positions. The details are in §7, "Map layout".
  - The map view draws the layout on a canvas: each group with its network's name at its top (`no network` for the group without one), and each node in its box. The map keeps the layout's size, scaled down to the width of its area when the area is narrower, never enlarged. The canvas has `devicePixelRatio` pixels for each CSS pixel, so it stays sharp.
  - A transparent button lies over each node, in a list named `Services on the map`, in the order of the layout's nodes: a click on a node is a click on its button, the Tab key reaches each node, and its focus ring shows around the node. The canvas is hidden from assistive technology; the buttons say what it shows (FR-M3).
  - While the history of the project is read (FR-T5), the map shows `Reading the history of wwis-demo…`, as the timeline does.
- **FR-M2 — Edges.** An arrow for each `depends_on`, from the service to the one it depends on, labelled with its condition; dashed for `service_started`. Each arrow is a straight line between the centres of its two nodes, cut at their borders, with its head at the dependency's node and its condition written at its middle. Arrows are drawn under the nodes.
- **FR-M3 — Node content.** Service name, phase (colour + text), published ports, CPU %, memory used. The node pulses gently in proportion to CPU use.
  - A node is a box with a 1 px border in the colour of its first container's phase, the colour the timeline gives that phase (FR-T2), and these lines of text, each left out when it would be empty: the service's name; its phase; its ports; its CPU and memory, `CPU 4.5 % · 6.9 MiB`; and `also on admin_net, public` for its other networks (FR-M1).
  - Its **phase** is the current phase (§7, "Findings") of each of its containers, by number, each phase once, joined with ` / `: `healthy`, or `healthy / exited` for a scaled service whose second container has exited. A container whose timeline has no spans is `unknown`.
  - Its **ports** are the published ports (`ports`) of its containers, each once, by host port, written `18080:80`, followed by `/udp` or another protocol when it isn't `tcp`, and joined with `, `.
  - Its **CPU** and **memory** are the sums over those of its containers that have stats (FR-M4): the CPU in percent with one decimal, rounded down (`4.5 %`), and the memory used in the unit of FR-D4's memory limit (`6.9 MiB`). The line is left out when none of its containers has stats.
  - Its button is named with the same in words, then its arrows: `cache, healthy, no ports, CPU 4.5 %, memory 6.9 MiB`, or `web, created, port 18080:80, no stats, depends on admin (service_healthy) and cache (service_started)`. In order: the name; the phase; `port …`, `ports …` for several, or `no ports`; `CPU …, memory …`, or `no stats`; `also on …`, when it has other networks; `depends on …`, when it has arrows (FR-M2), each dependency by name with its condition. A list is joined with `, `, and ` and ` before its last item. The name reads the latest samples; the canvas draws the values of FR-M4, which move between the two latest.
  - The **pulse** is a halo around the node's box, as wide on each side as `MAP_PULSE_MAX_PX` × min(CPU, 100) / 100 × (1 − cos(2π × `now` / `MAP_PULSE_MS`)) / 2, with `MAP_PULSE_MAX_PX = 8`, `MAP_PULSE_MS = 2000`, `now` the clock's time in ms and CPU the value the node draws: it grows and shrinks every 2 s. There is none without stats, at 0 %, or when the user prefers reduced motion (`prefers-reduced-motion: reduce`).
- **FR-M4 — Stats.** CPU, memory and network are sampled every 2 s, only while the Map tab is visible, with at most one sampling command in flight. The canvas animates at display rate (target 60 fps) by interpolating between the two latest samples of each container. The details are in §8, "Stats".
  - While the Map tab is shown, the map is drawn again at each animation frame (`requestAnimationFrame`); while it is hidden, and once the map is gone, no frame is drawn or asked for.
  - A frame draws each container's CPU and memory at the clock's time `now`, from its two latest samples (§8, "Stats"): `previous + (latest − previous) × f`, where `f = (now − latest.atMs) / (latest.atMs − previous.atMs)`, kept between 0 and 1. So the values move from the previous sample to the latest over the time between them, starting when the latest arrives. A container without `previous`, or whose `latest` isn't later than it, has the values of `latest`.
- **FR-M5 — Details.** Clicking a node selects the same service in the timeline and offers the log peek.
  - Activating a node, with a click or with Enter or Space on its button, selects its service, in place of the one selected before: its node's border becomes 3 px wide in the theme's primary colour, and its button is pressed (`aria-pressed`). Under the map, `Selected: api` and a `Logs` button for each of its containers (named `Logs of api`, or `Logs of cache #1`, `Logs of cache #2` … for a scaled service, FR-T1) open the container's log peek (FR-L1). In the timeline, the service's entry is marked as current (`aria-current`, with a highlighted background), and scrolled into view when the Timeline tab is shown.
  - Choosing another project clears the selection. The selection belongs to the page: the project store doesn't keep it (§8).
- **FR-M6 — Honest legend.** The legend says: "Arrows show dependencies, not traffic. Docker reports network use per container, not between containers." It is shown under the map.

### 4.6 Connection (FR-C)

- **FR-C1 — Reconnect.** If the live event stream ends unexpectedly, show "Reconnecting to Docker…" and retry with backoff 1 s, 2 s, 4 s … up to 30 s, resuming from the time of the last event received. The text shows between the header and the project picker, whether or not a project is chosen, while the store's `connection` is `reconnecting`: from the end of either `docker events` stream, the project list's or the selected project's, until every stream is back (§8, "Reconnect"). It is announced as a status, and the rest of the page stays as it was.
- **FR-C2 — Clean up.** Switching project closes the previous event stream and stops stats sampling. (Docker Desktop also kills these processes when the extension tab closes.)
- **FR-C3 — Errors.** A failed Docker command shows a non-blocking alert with the command name and its stderr; the rest of the UI keeps working. Each error the store keeps (§8, "Errors") is an alert between the header and the project picker, after the reconnect text (FR-C1), oldest first, titled with the command's name, `docker inspect failed`, above its stderr as Docker wrote it; a failed `logs` command shows in the log peek instead (FR-L1). An alert goes when its command next succeeds, and a `docker stats failed` alert also when stats sampling stops (§8, "Stats"). Its `Close` button hides it while the command keeps failing with the same stderr: the store renews the error at each failure, and the recheck (§8) runs `inspect` every 2 s. The alert shows again when the command fails with another stderr, or fails again after a success.

### 4.7 3D map (FR-M7–FR-M12) — should-have for 0.2

The Map tab can also show the project in 3D, as a building with a floor for each network: each service stands on the floor of its first network, and a pillar joins it to the floors of its other networks. So the 3D view shows which services share a network, which the 2D map shows only as badges (FR-M1). The 2D map stays the default and the fallback. The geometry is in §7, "3D map layout"; the reasoning in [ADR-0013](adr/0013-show-the-map-in-3d-with-a-floor-for-each-network.md).

- **FR-M7 — 2D or 3D.** Above the map, on the right, a group of two toggle buttons named `Map view` chooses `2D` or `3D`: the chosen one is pressed (`aria-pressed`), and each shows an icon and its text. `2D` is chosen at first.
  - The choice is remembered for the next visit in `localStorage`, under `wwis.mapView`, as `2d` or `3d`, inside try/catch; failing to read or store it is silent, as for FR-P3.
  - Switching keeps the selected service (FR-M5). The `Selected:` row and the legend (FR-M6) stay under the map in both views.
  - The 3D view's code is loaded, and the 3D view made, the first time the map is shown with `3D` chosen (NFR-2, NFR-3): a choice remembered from an earlier visit loads nothing while the Timeline tab is shown. Until the code is ready, the map's area shows a progress spinner and `Loading the 3D view…`, announced as a status.
  - While the Map tab is hidden, the 3D view draws nothing and stats aren't sampled, as for the 2D map (FR-M4).
- **FR-M8 — Floors and blocks.** The 3D view draws the project's 3D layout (§7) on a transparent canvas, in the theme's colours, so it follows light and dark mode:
  - each **floor** as a thin translucent plate at its height, with its network's name (`no network` for the floor without one) written on the plate at its front left corner;
  - each **service** as a block `MAP3D_BLOCK = 112` units square, centred on its cell and standing on its floor: `MAP3D_BLOCK_HEIGHT = 64` high while its first container runs (current phase `starting`, `running`, `healthy` or `unhealthy`), and lying flat, `MAP3D_DOWN_HEIGHT = 8` high, otherwise, so a service that is down looks down from any angle. It has the colour of its first container's phase, the timeline's (FR-T2);
  - above each block, its **label**: the lines of its 2D node (FR-M3), its phase in words among them, turned to face the camera and drawn over everything else, so no floor hides it;
  - for a service on several networks, a **pillar** from the top of its block up to the highest floor of its networks, and a **pad**, a flat ring as wide as the block, where the pillar meets each of its other networks' floors;
  - its **pulse** (FR-M3) as a flat ring on its floor around the block, as wide beyond the block's edge as the 2D halo; none without stats, at 0 % or with reduced motion;
  - the **selected** service's block (FR-M5) outlined in the theme's primary colour, and the block under the pointer, or whose list button has focus (FR-M11), outlined in the text colour.
- **FR-M9 — Arrows between floors.** An arrow for each dependency (FR-M2), dashed for `service_started`, with its head at the dependency.
  - When the two services share a floor, the arrow runs on the lowest floor they share: an arc from where the service is on that floor (the centre of the top of its block, or of its pad) to where the dependency is, with its top midway between its ends and `MAP3D_ARC_HEIGHT = 48` above the higher of them, and its condition written at its top. They share a floor when they share a network, and when neither has one: both then stand on the floor without a network (§7, "3D map layout").
  - When they share no floor, the arrow is a straight line from the centre of the top of the service's block to the centre of the top of the dependency's, in the theme's error colour, and its label, written at its middle, adds the fact: `service_started · no shared network`. In the networks demo (§10), `shop`'s arrow to `api` is drawn this way.
  - Under the 3D view, the legend (FR-M6) adds: "Each floor is a network. A pillar joins a service to its other networks."
- **FR-M10 — Camera.** The first view looks at the centre of the layout from 45° to the right of the front and 35° above the floors, from far enough that every floor fits in the view. The details are in §7, "3D camera".
  - Dragging on the view turns it around that centre: sideways, and up and down between 15° and 80° above the floors. The mouse wheel or a pinch zooms, from half to four times the first distance. The view doesn't pan.
  - Every move can also be made with single clicks (WCAG 2.2, 2.5.7). In the bottom right corner of the view, on a raised surface that stays readable over the scene, three groups of icon buttons: `Zoom in` and `Zoom out` (by 1.25 times); `Rotate left` and `Rotate right` (by 45°), `Tilt up` and `Tilt down` (by 15°); and `Reset view`, back to the first view. Each button has its name as accessible name and as tooltip, is at least 24 × 24 CSS pixels (WCAG 2.2, 2.5.8), and is disabled at its limit.
  - The icons are Material Symbols (Outlined), made like the app's other icons (`ui/icons.tsx`): `grid_view` and `view_in_ar` for `2D` and `3D` (FR-M7); `add`, `remove`, `rotate_left`, `rotate_right`, `expand_less`, `expand_more` and `fit_screen` for the view's buttons.
  - Over the view, the pointer is an open hand, a closed hand while dragging, and a pointing hand over a block.
  - A button's move eases over 300 ms. With `prefers-reduced-motion: reduce`, it happens at once, and a drag stops as soon as the pointer stops.
  - Under the view, a hint: `Drag to rotate · Scroll to zoom · Click a block to select it`.
  - The view is as wide as its area beside the list (FR-M11), and ¾ as high as it is wide, between 360 and 640 px.
- **FR-M11 — Services list and selection.** On the left of the 3D view, or above it when the map's area is narrower than 600 px, a visible list named `Services on the map` holds a button for each service, in the order of the 3D layout's blocks. Each shows the service's name and, under it, its phase in words beside a dot in the phase's colour. Its accessible name is that of the service's 2D button (FR-M3), and it is pressed (`aria-pressed`) for the selected service. The list scrolls when it is taller than the view.
  - Activating a list button, or clicking a block (a press and release less than 4 px apart, so a drag selects nothing), selects the service as FR-M5 says: `Selected: api`, its `Logs` buttons, and its entry marked in the timeline.
  - Focus on a list button, or the pointer over it, outlines its block (FR-M8); the pointer over a block highlights its list button. So the list and the scene can always be matched.
- **FR-M12 — Without WebGL.** When the 3D view can't get a WebGL 2 context, or loses the one it has, the map shows the 2D view with an info alert above it: `The 3D view needs WebGL, which isn't available here, so the map is shown in 2D.` `2D` is then pressed, since the 2D view is the one shown, and the `3D` button is disabled, with the same sentence as its tooltip. The remembered choice (FR-M7) doesn't change, so the 3D view comes back where WebGL works.

## 5. Non-functional requirements

- **NFR-1 — Read-only.** The extension only runs these Docker CLI subcommands: `ps`, `inspect`, `events`, `stats`, `logs`. The command builder rejects anything else (tested).
- **NFR-2 — Private.** No network calls other than the local Docker CLI through the Extensions SDK. No telemetry, no accounts. Code the app loads later, such as the 3D view's (FR-M7), comes from the extension's own files in its image, not from the network.
- **NFR-3 — Performance.** Works with projects of up to 50 containers: timeline and map keep 60 fps on a typical laptop; JS work per animation frame under 8 ms; one stats process at a time. The 3D view (FR-M7) meets the same targets with 50 services: it updates its objects in place from frame to frame instead of rebuilding them, and its code isn't part of the first load.
- **NFR-4 — Look and accessibility.** Uses the official Docker MUI theme (`DockerMuiV6ThemeProvider`, MUI v6), works in light and dark mode, meets WCAG AA contrast, is usable with the keyboard, never relies on colour alone.
- **NFR-5 — Platforms.** Docker Desktop on Windows (primary development platform), macOS and Linux.
- **NFR-6 — Code quality.** TypeScript `strict`. The `domain/` folder has no imports from React, MUI or the Extensions SDK. Line coverage ≥ 90 % in `domain/` and ≥ 80 % overall.
- **NFR-7 — Robust parsing.** Malformed or unexpected CLI output never crashes the UI: bad lines are skipped and counted, and the count is visible in a debug panel. A bad line is one that can't be read: not JSON, or JSON without the fields the parser needs (for `docker events`, see "Event lines" in §7). Blank lines and well-formed output the extension doesn't use, such as the healthchecks' `exec_*` events, are dropped without being counted, so the count shows only real problems. The debug panel is hidden until its `Debug` button opens it, and lists the counts the store keeps (§8, "Skipped input"): `Skipped event lines`, `Skipped inspect items`, `Skipped dependencies` and `Skipped stats lines`, each with its number.
- **NFR-8 — Packaging.** The image passes `docker extension validate` and declares every required label (§9).
- **NFR-9 — Recorded fixtures.** Unit and component tests run on real Docker output that `scripts/capture-fixtures.mjs` records from the demo stack (§10, [ADR-0006](adr/0006-test-against-recorded-docker-output.md)): a `wwis-demo` set with the demo's containers, one plain container and one one-off container, a `wwis-net` set with the networks demo's containers (§10), and an `empty` set. The fixtures are public, so the script keeps only the captured containers' events and removes personal data before writing: the values of `com.docker.compose.project.working_dir`, `com.docker.compose.project.config_files` and `com.docker.compose.project.environment_file` become `/redacted` wherever they appear, `Config.Env` keeps only `PATH`, and no file contains a local path.

## 6. Architecture

Frontend-only extension: a React app that Docker Desktop shows in a dashboard tab and that talks to Docker through the Extensions SDK client (`@docker/extension-api-client`).

The reasoning behind this design is in the decision records: frontend only ([0002](adr/0002-frontend-only-extension.md)), Docker CLI through the SDK ([0003](adr/0003-docker-cli-through-the-extensions-sdk.md)), read-only ([0004](adr/0004-read-only-by-design.md)), pure domain core behind a gateway ([0005](adr/0005-pure-domain-core-behind-a-docker-gateway.md)), recorded fixtures and contract tests ([0006](adr/0006-test-against-recorded-docker-output.md)), DOM timeline and canvas map ([0007](adr/0007-dom-timeline-canvas-map.md)), React 18, MUI v6 and Vite ([0008](adr/0008-react-18-mui-6-docker-theme-vite.md)), stand-in theme options outside Docker Desktop ([0010](adr/0010-stand-in-docker-theme-outside-docker-desktop.md)), the 3D map ([0013](adr/0013-show-the-map-in-3d-with-a-floor-for-each-network.md)) and how it is tested ([0014](adr/0014-test-the-3d-map-without-a-gpu.md)).

```
┌───────────────────────────── Docker Desktop tab ─────────────────────────────┐
│  ui/  (React + MUI v6 + Docker theme)                                         │
│   Header · ProjectPicker · Tabs[Timeline | Map] · FindingsPanel · LogsDrawer  │
│                     ▲ subscribe / getSnapshot                                 │
│  state/ projectStore  ── runs ──▶ domain/ (pure TypeScript)                   │
│                     │              events · projects · dependencies ·         │
│                     │              timeline reducer · backfill · findings ·   │
│                     │              exit codes · stats · map layout            │
│                     ▼                                                         │
│  docker/ DockerGateway (interface)                                            │
│     ├─ DdClientGateway  → ddClient.docker.cli.exec(...)  (inside Desktop)    │
│     ├─ FakeDockerGateway → replays fixtures             (tests, browser e2e) │
│     └─ NodeCliGateway   → child_process docker ...      (contract tests)     │
└───────────────────────────────────────────────────────────────────────────────┘
```

**Rules**
- `domain/` is pure: input data in, data out, no I/O, no clock (time is passed in). This is where most tests live.
- `docker/commands.ts` builds every command as `{ cmd, args }`. All three gateways use it, so contract tests prove the same commands the extension runs.
- The SDK cannot chain commands or use pipes in one call, so multi-step reads (ids → inspect) are separate calls.
- Outside Docker Desktop (no `window.ddClient`) or with `?fake=<fixture-set>` in the URL, the app runs in **fake mode**: it uses `FakeDockerGateway`. This powers the browser e2e tests and lets the UI be developed in a normal browser. `docker/selectGateway.ts` chooses the gateway once, when the page loads: the fixture set that `?fake=` names, else `wwis-demo` when there is no `window.ddClient`, else `DdClientGateway` on `createDockerDesktopClient()`.
  - In fake mode the store, the views and the fake read one clock. It reads the end of the set's capture window (`untilSec` in its `meta.json`) when the page loads, and moves with the browser's clock from there, as in the component tests: the app sees the stack as Docker answered at the end of the capture, so the findings and their order are those of the golden test (FR-D10). A set without `meta.json`, such as `empty`, uses the browser's clock.
  - A `?fake=` that names no fixture set shows `No fixture set named "<name>". Sets: empty, wwis-demo, wwis-net.` in place of the app, and reads nothing.
- Docker Desktop injects the theme options that `DockerMuiV6ThemeProvider` reads (`window.__ddMuiV6Themes`). Outside Docker Desktop, the tests and fake mode define stand-in options (MUI's default light and dark palettes) before rendering, and never overwrite injected ones ([ADR-0010](adr/0010-stand-in-docker-theme-outside-docker-desktop.md)).

**Folder layout**
```
docker-why-is-not-starting-extension/
├─ README.md · CONTRIBUTING.md · CHANGELOG.md · LICENSE · CLAUDE.md
├─ docs/        spec.md · testing.md · roadmap.md · adr/
├─ .github/workflows/ci.yml
├─ Dockerfile · metadata.json · icon.svg
├─ demo/compose.yaml            # the scenarios in §10
├─ demo/many.yaml               # 50 containers, for NFR-3
├─ demo/networks.yaml           # three networks, for the 3D map (§10)
├─ scripts/capture-fixtures.mjs # records real Docker output into fixtures
└─ ui/
   ├─ index.html · package.json · tsconfig.json · vite.config.ts
   ├─ vitest.contract.config.ts · playwright.config.ts
   ├─ src/
   │  ├─ main.tsx · App.tsx
   │  ├─ domain/   types.ts events.ts projects.ts dependencies.ts timeline.ts
   │  │            backfill.ts exitCodes.ts stats.ts layout.ts layout3d.ts
   │  │            findings/ engine.ts rules/*.ts
   │  ├─ docker/   gateway.ts commands.ts ddClientGateway.ts fakeGateway.ts
   │  ├─ state/    projectStore.ts useProjectStore.ts useStatsSampler.ts
   │  ├─ ui/       Header ProjectPicker TimelineView TimelineTable FindingsPanel
   │  │            LogsDrawer MapView ReconnectBanner ...
   │  └─ test/     setup.ts fixtures/wwis-demo/...
   ├─ contract/    nodeCliGateway.ts *.contract.test.ts
   └─ e2e/         *.spec.ts
```

## 7. Data model (TypeScript, `domain/types.ts`)

```ts
export type Phase =
  | 'created' | 'starting' | 'running' | 'healthy' | 'unhealthy'
  | 'exited' | 'oom-killed' | 'removed';

export type EventKind =
  | 'create' | 'start' | 'die' | 'restart' | 'oom' | 'kill' | 'stop'
  | 'destroy' | 'health';

export interface DockerEvent {        // one parsed `docker events` line
  kind: EventKind;
  containerId: string;
  project: string;                    // com.docker.compose.project
  service: string;                    // com.docker.compose.service
  timeMs: number;                     // from timeNano, ms precision
  exitCode?: number;                  // die
  health?: 'starting' | 'healthy' | 'unhealthy';
  raw: string;                        // original line, for debugging
}

export type DependencyCondition =
  | 'service_started' | 'service_healthy' | 'service_completed_successfully';

export interface Dependency { service: string; condition: DependencyCondition; restart: boolean; }

export interface ContainerInfo {      // from `docker inspect`
  id: string; name: string; project: string; service: string;
  number: number; oneOff: boolean;
  createdMs: number; startedMs?: number; finishedMs?: number;
  status: string;                     // State.Status
  exitCode?: number; oomKilled: boolean; error?: string; restartCount: number;
  restarting: boolean;
  hasHealthcheck: boolean; healthcheckTest?: string[];
  health?: { status: string; failingStreak: number; lastOutput?: string; lastExitCode?: number };
  memoryLimitBytes: number;           // 0 = no limit
  ports: { host: number; container: number; protocol: string }[];
  networks: string[];
  dependsOn: Dependency[];
  skippedDependencies?: number;       // depends_on entries that couldn't be read (NFR-7)
}

export type ProjectStatus = 'error' | 'blocked' | 'starting' | 'ok';   // FR-P1

export interface Service {            // one Compose service of a project
  name: string;                       // com.docker.compose.service
  containers: ContainerInfo[];        // ordered by number (FR-T1)
}

export interface Project {            // one Compose project, without one-off containers
  name: string;                       // com.docker.compose.project
  services: Service[];                // ordered by name
}

export interface PhaseSpan { phase: Phase; fromMs: number; toMs?: number; exitCode?: number; approximate?: boolean; }

export interface ContainerTimeline {
  containerId: string; service: string; number: number;
  spans: PhaseSpan[]; markers: DockerEvent[];
  firstStartMs?: number; firstHealthyMs?: number; restarts: number;
}

export type Severity = 'error' | 'blocked' | 'warning' | 'info';

export interface Finding {
  ruleId: 'FR-D1' | 'FR-D2' | 'FR-D3' | 'FR-D4' | 'FR-D5' | 'FR-D6' | 'FR-D7' | 'FR-D8';
  severity: Severity; service: string; containerId: string;
  title: string; explanation: string; nextStep: string;
  evidence: { label: string; value: string }[];
  rootCause: boolean; blockedBy?: string;     // service name
  sinceMs: number; resolvedMs?: number;
}

export interface StatsSample {
  containerId: string; atMs: number;
  cpuPercent: number; memBytes: number; memLimitBytes: number;
  netRxBytes: number; netTxBytes: number;
}

export interface MapGroup {           // one network's columns, with its name in a header on top (FR-M1)
  network?: string;                   // left out for the group of services without a network
  x: number; y: number; width: number; height: number;
}

export interface MapNode {            // one service (FR-M1)
  service: string;
  network?: string;                   // the network of its group
  otherNetworks: string[];            // badges, by name
  x: number; y: number;               // top-left corner, in CSS pixels
  width: number; height: number;
}

export interface MapEdge {            // one depends_on (FR-M2)
  from: string;                       // the service that depends
  to: string;                         // the service it depends on: the arrow points here
  condition: DependencyCondition;
  dashed: boolean;                    // true for service_started
}

export interface MapLayout { groups: MapGroup[]; nodes: MapNode[]; edges: MapEdge[]; width: number; height: number; }

export interface MapFloor {           // one network's floor in the 3D map (FR-M8)
  network?: string;                   // left out for the floor of services without a network
  level: number;                      // 0 at the bottom
  x: number; z: number;               // its plate's left and front edges on the ground plan
  width: number; depth: number;
}

export interface MapBlock {           // one service in the 3D map (FR-M8)
  service: string;
  level: number;                      // the floor it stands on: its first network's
  levels: number[];                   // the floors of all its networks, from the bottom; level is the first
  x: number; z: number;               // the centre of its cell on the ground plan
}

export interface MapLink {            // one depends_on in the 3D map (FR-M9)
  from: string;                       // the service that depends
  to: string;                         // the service it depends on: the arrow points here
  condition: DependencyCondition;
  dashed: boolean;                    // true for service_started
  level?: number;                     // the lowest floor both services are on; left out when they share none
}

export interface MapLayout3d {
  floors: MapFloor[]; blocks: MapBlock[]; links: MapLink[];
  width: number; depth: number;       // the ground plan
  height: number;                     // from the lowest floor to the highest
}
```

**Event lines** (`domain/events.ts`). `parseEventLine` reads one line of `docker events --format {{json .}}` (shape in §13 A9) and returns a `DockerEvent` or `null`; `parseEventLines` reads many and returns `{ events, skipped }`.
- `Action` `create`, `start`, `die`, `restart`, `oom`, `kill`, `stop` and `destroy` give the `EventKind` of the same name. `health_status: starting`, `health_status: healthy` and `health_status: unhealthy` give `health` with that status (Docker sends only the last two, A1).
- `project` and `service` come from the labels `com.docker.compose.project` and `com.docker.compose.service`. `timeMs` is `timeNano` in whole milliseconds, rounded down. `exitCode` is `Actor.Attributes.exitCode` as a number, on `die` only; it is left out when the attribute isn't a whole number.
- Every other line gives `null`. Only bad lines count as skipped (NFR-7): a line that isn't a JSON object with a string `Type`, a string `Action`, an `Actor` with a string `ID` and an object `Attributes`, and a numeric `timeNano`. Blank lines, events of other types, other actions (`exec_create: …`, `exec_start: …`, `exec_die`, `health_status` with another status, `pause`, …) and containers without both Compose labels are dropped without being counted.
- Events of one-off containers are kept: they are dropped where a project's containers are known (FR-P2).

**Inspect items** (`domain/projects.ts`). `toContainerInfo` reads one item of `docker inspect` output and returns a `ContainerInfo`, or `null` for an item that isn't an object with a string `Id`, a `Created` time and both labels `com.docker.compose.project` and `com.docker.compose.service` (the plain container gives `null`).
- `name` is `Name` without its leading `/`. `number` is the label `com.docker.compose.container-number`; one-off containers have none and get 0. `oneOff` is true when the label `com.docker.compose.oneoff` is `True`.
- Times are in whole milliseconds, rounded down: `createdMs` from `Created`, `startedMs` from `State.StartedAt`, `finishedMs` from `State.FinishedAt`. Docker gives the zero time `0001-01-01T00:00:00Z` to a container that never started or never stopped; the field is then left out.
- `status`, `exitCode`, `oomKilled` and `restarting` are `State.Status`, `State.ExitCode`, `State.OOMKilled` and `State.Restarting` as Docker reports them, so a container that never started has exit code 0, or 128 when it lost its port (A7). `error` is `State.Error`, left out when empty. `restartCount` is `RestartCount`.
- When `Config.Healthcheck.Test` is a non-empty array other than `["NONE"]` (a healthcheck turned off with `disable: true`), `hasHealthcheck` is true and `healthcheckTest` is that array as is, `CMD` or `CMD-SHELL` included. `health` is read from `State.Health`: `Status`, `FailingStreak`, and the `Output` (as is) and `ExitCode` of the last entry of `Log` (Docker keeps the last five checks, oldest first), left out while `Log` is empty.
- `memoryLimitBytes` is `HostConfig.Memory`.
- `ports` are the published ports: the bindings in `NetworkSettings.Ports` while the container has any, otherwise the ones it asks for in `HostConfig.PortBindings`, so `web`, which lost its port, still shows 18080 (A7). A port bound on both IPv4 and IPv6 is listed once. A port that is exposed but not published (`"6379/tcp": null`), or whose host port isn't a whole number (a random host port not bound yet), is left out.
- `networks` are the names in `NetworkSettings.Networks`.
- `dependsOn` is the label `com.docker.compose.depends_on` read by `parseDependsOn` (see "Dependencies"); `skippedDependencies` is the number of entries it skipped, left out when there are none.
- Any other field that is missing or has an unexpected type is left out, or takes its empty value (`""`, `0`, `false`, `[]`) where `ContainerInfo` requires one (NFR-7).

**Dependencies** (`domain/dependencies.ts`). `parseDependsOn(label?: string)` reads the label `com.docker.compose.depends_on` (A2) and returns `{ dependencies, skipped }`.
- The label is a comma-separated list of `service:condition:restart` entries, such as `admin:service_healthy:false,cache:service_started:false` on `web`. An entry gives a `Dependency` when it has exactly three parts separated by `:`: a non-empty service name, one of the conditions `service_started`, `service_healthy` and `service_completed_successfully`, and `true` or `false` for `restart`.
- Any other entry, such as one with an unknown condition, is skipped and counted (NFR-7). A missing label, or an empty one (`""`, a service without dependencies), gives no dependencies and skips nothing.
- Dependencies are ordered by service name: the order of the entries in the label isn't documented, and findings (FR-D5, FR-D6) and the map (FR-M1, FR-M2) must not depend on it.

**Projects** (`domain/projects.ts`). `groupProjects` groups containers into projects and services by their labels and leaves out one-off containers (FR-P2), so a project with only one-off containers isn't listed. Projects and services are ordered by name, a service's containers by `number` (FR-T1). `projectStatus(project, findings)` gives the project's status (FR-P1), matching findings to the project's containers by `containerId`.

**Exit codes** (`domain/exitCodes.ts`). `explainExitCode(code, { oomKilled })` returns the meaning of an exit code in words (FR-D9). `oomKilled` says whether Docker reported an out-of-memory kill: `State.OOMKilled`, or an `oom` event before the `die` (A9). It changes only the text for 137: without it, nothing points to memory.

| Code | Text |
|---|---|
| 0 | `success` |
| 1 | `application error` |
| 2 | `misuse / usage error` |
| 125 | `Docker couldn't run the container` |
| 126 | `command can't be executed (permissions)` |
| 127 | `command not found` |
| 130 | `killed by signal 2 (SIGINT, Ctrl+C)` |
| 134 | `killed by signal 6 (SIGABRT)` |
| 137, `oomKilled` | `killed by signal 9 (SIGKILL): out of memory` |
| 137, not `oomKilled` | `killed by signal 9 (SIGKILL): docker kill or stop timeout` |
| 139 | `killed by signal 11 (SIGSEGV, crash)` |
| 143 | `killed by signal 15 (SIGTERM, normal stop)` |
| any other from 129 to 192 | `killed by signal n`, where n is the code minus 128 |
| any other | `exited with code N` |

- 128 isn't a signal (n would be 0). Docker sets it on a container it couldn't start, such as `web` after its port conflict (A7), but a process can also exit with 128 (`git` does on a fatal error), so it gets the generic text; `State.Error` says when Docker couldn't start the container (FR-D3, FR-D7).
- Linux signals go up to 64, so codes from 193 to 255 aren't read as signals: 255 is usually a process that called `exit(-1)`. Negative codes, codes above 255 and codes that aren't whole numbers also get the generic text. `explainExitCode` never throws (NFR-7).

**Timelines** (`domain/timeline.ts`). `applyEvent(state, event, container)` returns the `ContainerTimeline` of `container` (a `ContainerInfo`) with one more event: `state` is its timeline so far, or `undefined` before its first event. It returns a new timeline and never changes `state`. An event of another container changes nothing. `buildTimelines(events, containers)` returns one timeline per container, in the order of `containers`, built by applying that container's events. Events of containers that aren't in `containers` (the plain container, one-off containers, containers that no longer exist) are dropped. A container without events gets a timeline with no spans and no markers, for backfill to fill (FR-T5).
- `markers` are all the container's events, ordered by `timeMs`; events with the same time keep the order they were applied in. An event equal in every field to one already in `markers` changes nothing (FR-T6).
- `spans` are rebuilt from the markers, in order, so the result doesn't depend on the order events arrive in (FR-T6). Each span ends where the next one starts (`toMs`); the last one stays open. Events open these phases:
  - `create` opens `created`.
  - `start` opens `starting` when the container has a healthcheck (`hasHealthcheck`), otherwise `running`.
  - `health` opens the phase of its status (`starting`, `healthy` or `unhealthy`), unless that phase is already open, or the open span is `exited`, `oom-killed` or `removed`: Docker runs healthchecks only while the container runs. With no span open yet (the container's earlier events are lost, A4) it opens its phase.
  - `die` opens `exited` with the event's exit code, or `oom-killed` with it when there is an `oom` event between the last `start` and the `die` (A9). A `die` without an exit code (NFR-7) opens the phase without one.
  - `destroy` opens `removed`.
  - `oom`, `kill`, `stop` and `restart` open nothing; they are markers only. Docker also sends `die` when a container stops and `start` when it starts again (A8).
- `restarts` is the number of `start` events after the first one (FR-T9): 5 for `worker`, which started 6 times (A8). `firstStartMs` is the time of the first `start` event and `firstHealthyMs` the time of the first `health` event with status `healthy`; each is left out until there is one.

`formatDuration(ms)` gives a duration in words (FR-T7): whole seconds under a minute (`0 s` to `59 s`), whole minutes under an hour (`1 min` to `59 min`), then hours and minutes (`1 h`, `1 h 5 min`); hours keep counting past a day (`26 h 5 min`). Each unit is rounded down, like times elsewhere in this section: 40.4 s gives `40 s`, 2 min 59 s gives `2 min`. A negative duration, or one that isn't a finite number, gives `0 s`; `formatDuration` never throws (NFR-7).

**Backfill** (`domain/backfill.ts`). `backfillTimeline(container, events)` returns the timeline of `container` (a `ContainerInfo`) built from its events as `buildTimelines` builds it, with spans derived from `docker inspect` placed before the first span the events open, for the history the daemon no longer has (FR-T5, A4). Events of other containers are dropped. Derived spans have `approximate: true`; spans opened by events don't have the field. It is pure and takes the events, not a timeline, so it can be run again whenever the container's events or its inspect data change.
- **Derived phases.** `created` from `createdMs`; from `startedMs`, the phase a `start` event opens (`starting` or `running`); from `finishedMs`, when it is after `startedMs`, `exited` with `exitCode`, or `oom-killed` with it when `oomKilled`. A container that never started has `created` only.
- **No events.** The spans are the derived ones, the last one open. A container that still runs (no `finishedMs` after `startedMs`) shows its health status from `startedMs` instead of the `start` phase, when `health.status` is `starting`, `healthy` or `unhealthy`: nothing says when the status changed, so its span starts at the earliest time it can.
- **With events.** Docker takes an inspect time when a change begins and sends the event when the change is done: in the capture, `Created`, `StartedAt` and `FinishedAt` are 0.08 s to 0.34 s earlier than the matching `create`, `start` and `die` events. So backfill never compares an inspect time with the event of the same change. Instead, the event that opens the first span, at time T, says which changes came before it, and the derived spans of those changes end at T:
  - `create`: nothing is missing, so no span is derived.
  - `start`: `created`, from `createdMs` to T.
  - `health` or `die`: `created`, then the `start` phase from `startedMs` to T, when `startedMs` is before T. A `startedMs` after T is of a later run: the first event belongs to an earlier run, whose start `docker inspect` no longer has, and no span is derived.
  - `destroy`: all the derived spans, the last one ending at T, when `finishedMs` is before T (or `startedMs` is missing); otherwise none.
  - Events that open no span (only `oom`, `kill`, `stop` or `restart`) count as no events for the spans.
- A derived span that would end at or before its start is left out, so missing or out-of-order inspect times never give an empty or negative span (NFR-7).
- `markers`, `firstStartMs` and `firstHealthyMs` come from the events only. `State.StartedAt` is the latest start, not the first (`worker`), and `State.Health.Log` keeps only the last five checks (`docs` became healthy 15 s before its oldest one), so without the events FR-T7's "healthy after" and FR-D8 aren't known for a container. `restarts` is the larger of the events' count and `restartCount` (FR-T9).

**Findings** (`domain/findings/`). `runRules(project, timelines, nowMs)` returns the findings of a project (FR-D). It runs every rule on every container of `project`, in the order of its services and their containers, and the rules of a container in the order of their IDs. A container's timeline is the one in `timelines` with its `containerId`; a container without one gets `backfillTimeline(container, [])`. Each rule (`domain/findings/rules/`) is a pure function of a context (the container, its timeline, the project, all the timelines and `nowMs`) that returns a `Finding` or `null`, so a rule gives at most one finding per container. Rules set `rootCause` to false; `sortFindings` sets root causes and the order (FR-D10).
- Texts are plain text: the backticks in the FR-D table are formatting only. Below, service names such as `worker` and `db` stand for the container's service, or for the dependency's in FR-D5 and FR-D6, `18080` for the parsed port, and `wwis-demo-db-1` for the container's `name`. `service` and `containerId` are the container's.
- The container's **current phase** is the phase of the last span of its timeline. The **last exit code** is the `exitCode` of its last `exited` or `oom-killed` span that has one, explained (FR-D9) with `oomKilled` true when that span is `oom-killed`. An exit code is shown as the code, ` — ` and its meaning: `1 — application error`.
- `sinceMs` is when the problem began, as far as the data says: for FR-D1 the time of the oldest exit it counts, for FR-D4 the time of the `oom` event, for FR-D8 `firstStartMs`; otherwise, or without one, the start (`fromMs`) of the timeline's last span, or `createdMs` when the timeline has no spans.
- **FR-D1.** An exit counts when it is a `die` event with a non-zero exit code and its time is at or after `nowMs` minus 5 minutes (`CRASH_LOOP_WINDOW_MS = 300000`); later times count too, since Docker's clock and the browser's can differ. The rule triggers at 3 such exits (`CRASH_LOOP_EXITS = 3`), or when `restartCount` is at least 3 and `exitCode` isn't 0 (Docker sets it to 0 while the container runs). Title `worker keeps crashing`; explanation `worker exits with an error each time it starts.`; next step `Read the error in the logs: the process exits right after starting.` Evidence: `Exits in the last 5 min`, the count, left out when 0; `Restarts`, the timeline's `restarts`; `Last exit code`, left out when there is none.
- **FR-D2.** Triggers when the current phase is `unhealthy`. Title `db is unhealthy`; explanation `db is running, but its healthcheck fails, so services that wait for db to be healthy don't start.`; next step `Run the healthcheck yourself: docker exec wwis-demo-db-1 false`. Evidence: `Healthcheck`, the command; `Failing streak`, `health.failingStreak`; `Last check exit code`, `health.lastExitCode`; `Last check output`, `health.lastOutput` with white space removed from both ends, cut to its first 500 characters followed by `…` when longer (`HEALTH_OUTPUT_MAX = 500`), and `(no output)` when nothing is left. Each is left out when inspect doesn't have it.
  - The command is `healthcheckTest` after its first element. After `CMD`, it is the arguments joined with spaces, an argument that is empty or contains white space wrapped in single quotes, and the next step runs it as is: `docker exec wwis-demo-db-1 false`. After `CMD-SHELL`, it is the shell command as is, and the next step runs it with `sh -c`: `docker exec wwis-demo-db-1 sh -c 'pg_isready -U app'`. Without a `CMD` or `CMD-SHELL` test, the `Healthcheck` evidence is left out and the next step is `Run the healthcheck yourself with docker exec.`
- **FR-D3.** Triggers when `error` contains `port is already allocated`, `address already in use` or `bind:`, case as written. The port is the one of the first address with a port in `error`, IPv4 (`0.0.0.0:18080`) or IPv6 in brackets (`[::]:18080`), when it is from 1 to 65535. Title `web can't use port 18080`; explanation `Another container or program already uses port 18080, so Docker couldn't start web.`; next step `Free port 18080 or publish a different host port.` Without a port: `web can't use its port`, `Another container or program already uses a port that web publishes, so Docker couldn't start web.` and `Free the port or publish a different host port.` Evidence: `Error`, `error` as is; `Port`, left out without one.
- **FR-D4.** Triggers when `oomKilled` is true, or when the timeline has an `oom` event with no `start` event after it. Title `hog ran out of memory`; explanation `hog needed more memory than it may use, so the kernel killed its process.`; next step `Raise the memory limit (mem_limit) or fix the memory use.` Evidence: `Memory limit`, `memoryLimitBytes` in the largest of B, KiB, MiB, GiB and TiB that gives at least 1, with at most one decimal, rounded down, without a trailing `.0` (`16 MiB`, `1.5 GiB`), or `no limit` when 0; `Exit code`, the exit code of the last span when it is `exited` or `oom-killed`, explained with `oomKilled` true, left out otherwise (a process inside the container was killed and the container still runs).
- **Dependencies (FR-D5, FR-D6).** A dependency's containers are the containers of its service in the project, and their phases come from their timelines in the context. Both rules go through the container's `dependsOn` in order (by service name) and report the first dependency that triggers them, since a rule gives one finding per container.
- **FR-D5.** Triggers when the container's current phase is `created` (it never started) and a dependency doesn't meet its condition. A dependency meets its condition when each of its containers does: `service_healthy` when its current phase is `healthy`; `service_started` when it is `starting`, `running`, `healthy` or `unhealthy` (the container runs); `service_completed_successfully` when it is `exited` with exit code 0. A dependency without containers in the project doesn't meet its condition. `blockedBy` is the dependency's service; the findings panel links to that service's findings through it. Title `api is waiting for db`; explanation `api starts only once db is healthy, so it hasn't started yet.`; next step `Fix db first; api starts once db is healthy.` For the other conditions, `is healthy` becomes `is running` (`service_started`) or `has exited with code 0` (`service_completed_successfully`). Evidence: `Dependency`, `db`; `Condition`, the condition as written in the label (`service_healthy`); `Dependency phase`, the current phase of the first of the dependency's containers, by `number`, that doesn't meet the condition, `unknown` when its timeline has no spans, or `no container`.
- **FR-D6.** Triggers when a dependency's condition is `service_started` and one of the dependency's containers has a healthcheck (`hasHealthcheck`). Title `web doesn't wait for cache to be ready`; explanation `cache has a healthcheck, but web waits only for cache to start, so web can start before cache is ready.`; next step `Use condition: service_healthy so web waits for cache.` Evidence: `Dependency`, `cache`; `Condition`, `service_started`.
- **FR-D7.** The container's **exit code** here is the `exitCode` of its last span when that span is `exited` or `oom-killed`, and `exitCode` from inspect when its current phase is `created`: Docker sets it on a container it couldn't start, 128 after a port conflict (A7), 127 when the command doesn't exist. In any other phase the container has none, so a container that runs again has no finding. Triggers when the exit code is there and isn't 0, `restarting` is false, the timeline has no `kill` or `stop` event after its last `start` event (someone stopped the container: `docker stop` gives exit code 143, or 137 after its timeout), and FR-D1, FR-D3 and FR-D4 give no finding for the container. Title `oneshot exited with code 2`; explanation `oneshot stopped with an error and isn't restarted.` When the current phase is `created`: title `web couldn't start (exit code 127)`; explanation `Docker couldn't start web.` Next step `Read the error in the logs.` Evidence: `Exit code`, the code and its meaning, explained with `oomKilled` true when the span is `oom-killed`; `Error`, `error` as is, left out when there is none.
- **FR-D8.** Triggers when the timeline has `firstStartMs` and `firstHealthyMs`, and `firstHealthyMs` is more than 30 s after `firstStartMs` (`SLOW_START_MS = 30000`). Both come from the events only (see "Backfill"), so a container whose start events are lost has no FR-D8 finding. Below, `40 s` is that time in words (`formatDuration`, FR-T7). Title `docs took 40 s to become healthy`; explanation `The healthcheck of docs passed for the first time 40 s after docs started, and services that wait for docs to be healthy wait as long.`; next step `Expected for heavy services; otherwise check start-up work.` Evidence: `Time to healthy`, `40 s`.
- **Order (FR-D10).** `sortFindings(findings)` takes live findings (without `resolvedMs`), such as the result of `runRules`, and returns them in the FR-D10 order, each a copy with `rootCause` set: true for a finding of severity `error` whose service is the `blockedBy` of an FR-D5 finding in the list, false for every other. Only errors are root causes: a service that waits itself (FR-D5) isn't the cause, so when `c` waits for `b` and `b` waits for `a`, the errors of `a` are. Root causes come first, then the other findings by severity (`error`, `blocked`, `warning`, `info`); each group is ordered by `sinceMs`, oldest first, and findings equal in all three keep their order in `findings`. It doesn't change `findings`.
- **Resolved (FR-D11).** `diffFindings(previous, next, nowMs)` returns the findings after a new run of the rules: `next`, the live findings, in their order, then the findings of `previous` that have no match in `next`, each with `resolvedMs`: `nowMs` for a finding that was live, its own for one already resolved. A match is a finding with the same `ruleId` and `containerId`, so a finding that holds again comes back live and its resolved copy is dropped. A resolved finding keeps the other fields it had when it was last live. Resolved findings are ordered by `resolvedMs`, newest first, then in their order in `previous`. `previous` is the result of the last `diffFindings` (`[]` at first). It doesn't change its arguments.
- **Ready (FR-D12).** `readySinceMs(project, timelines)` returns when the last container of `project` became ready, or `undefined` while one of them isn't ready (and for a project without containers). A container is ready when its current phase is `healthy`, `running`, or `exited` with exit code 0 (a job that finished), and became ready at the start (`fromMs`) of its last span. Timelines are matched as in `runRules`.

**Stats lines** (`domain/stats.ts`). `parseStatsLine(line, nowMs)` reads one line of `docker stats --no-stream --format {{json .}}` (fields in §13 A6) and returns a `StatsSample` taken at `nowMs`, or `null` (FR-M3, FR-M4).
- `containerId` is `Container`, the id as the command was given it: §8 gives full ids, so it matches `ContainerInfo.id`. `ID` (a short id), `Name`, `BlockIO`, `MemPerc` and `PIDs` aren't read. `atMs` is `nowMs`.
- `cpuPercent` is the number before the `%` of `CPUPerc`: `4.50%` gives 4.5. It can be above 100 when a container uses several CPUs.
- `memBytes` and `memLimitBytes` are the two sizes of `MemUsage`, separated by `/` (used / limit); `netRxBytes` and `netTxBytes` are the two sizes of `NetIO` (received / sent). A `MemUsage` with one size (Windows containers report no limit) gives a limit of 0.
- A size is a number followed by its unit, as Docker writes them: `B`; the decimal units `kB`, `MB`, `GB`, `TB` and `PB` (powers of 1000), which Docker uses for `NetIO`; the binary units `KiB`, `MiB`, `GiB`, `TiB` and `PiB` (powers of 1024), which it uses for `MemUsage`. Docker writes the number with Go's `%g`, so a size just under 1000 of a decimal unit, such as 999.7 kB, is written `1e+03kB`; the exponent is read. Sizes are rounded to the nearest whole byte: `6.941MiB` gives 7278166.
- A value that can't be read gives 0, and the line still gives a sample (NFR-7): `--`, which Docker writes for a container whose stats it can't read (`-- / --` for `MemUsage`), an empty or missing field, a field that isn't a string, or a number without one of the units above.
- A blank line gives `null`. Any other line that isn't a JSON object with a non-empty string `Container` gives `null` and is a bad line, which the caller counts (NFR-7). `parseStatsLine` never throws.

**Map layout** (`domain/layout.ts`). `layoutProject(project)` returns the `MapLayout` of a project: where the map draws each group and service (FR-M1) and which arrows it draws (FR-M2), in CSS pixels from the top-left corner; the map view scales it to fit. It reads only the names, networks and dependencies of the project's services, never the order they are listed in, so the same project always gives the same layout. It doesn't change `project`.
- **A service's networks and dependencies** are those of its first container by `number`: Compose creates the containers of a service from the same configuration. A service without containers has neither.
- **Groups.** A service sits in the group of its first network by name; its other networks are its `otherNetworks`, by name. Groups are ordered by network name. Services without a network (`network_mode: service:…` or `container:…`) share one last group, without `network`. A node's `network` is its group's.
- **Order in a group.** Services are placed one at a time: next comes the first service by name whose dependencies in the same group are all placed already, so a dependency always comes before the services that depend on it. When no service is ready, which only a dependency cycle gives (Compose refuses cycles, but a label can still hold one, NFR-7), the first service by name not yet placed comes next. Dependencies in other groups don't change the order. In the demo, the order is `admin`, `cache`, `db`, `api`, `docs`, `hog`, `oneshot`, `web`, `worker`.
- **Columns.** A group fills its columns in that order, top to bottom, `MAP_ROWS = 5` services to a column, then the next column to the right. Columns are numbered from 0 across all groups, left to right. The node in column c and row r (both from 0) is `MAP_NODE_WIDTH = 200` by `MAP_NODE_HEIGHT = 88`, at x = `MAP_MARGIN` + c × (`MAP_NODE_WIDTH` + `MAP_COLUMN_GAP`) and y = `MAP_MARGIN` + `MAP_HEADER_HEIGHT` + r × (`MAP_NODE_HEIGHT` + `MAP_ROW_GAP`), with `MAP_MARGIN = 16`, `MAP_HEADER_HEIGHT = 32` (room for the network name), `MAP_COLUMN_GAP = 64` and `MAP_ROW_GAP = 24`. In the demo, `admin` to `docs` fill column 0 and `hog` to `worker` column 1.
- **Sizes.** A group starts at the x of its first column and at y = `MAP_MARGIN`, and holds its header and its columns: for k columns and n services in its first, tallest column, its width is k × `MAP_NODE_WIDTH` + (k − 1) × `MAP_COLUMN_GAP` and its height `MAP_HEADER_HEIGHT` + n × `MAP_NODE_HEIGHT` + (n − 1) × `MAP_ROW_GAP`. The layout's `width` and `height` are those of the smallest box holding every group, plus `MAP_MARGIN` on each side: 496 × 600 for the demo. A project without services gives no groups, nodes or edges, and a size of 0 × 0.
- **Edges.** One edge for each dependency of each service (FR-M2), `from` the service `to` its dependency, with the dependency's condition, and `dashed` true for `service_started`. A dependency on the service itself, or on a service without a node (no containers in the project), gives no edge.
- **Order of the result.** `groups` in their order; `nodes` by column, then by row; `edges` in the order of their `from` node, then by the name of `to`.

**3D map layout** (`domain/layout3d.ts`). `layoutProject3d(project)` returns the `MapLayout3d` of a project (FR-M8, FR-M9): its floors, where each service stands, and on which floor each arrow runs, in map units, the 3D view's world units (see "Axes"). Like `layoutProject`, it reads only the names, networks and dependencies of the services (those of their first containers by `number`), never the order they are listed in, so the same project always gives the same layout, and it doesn't change `project`.
- **Axes.** In map units y is up, and on the ground plan x runs from left to right and z from the front to the back, as the first view (FR-M10) sees them. Three.js's z axis runs the other way, towards the viewer, so the 3D view places the point (x, y, z) of the layout and of its scene (`mapScene3d`) at (x, y, −z) in its world. Without that, the view would be a mirror image: seen from the front, the first column would be on the right.
- **Floors.** One floor for each network of the project's services, ordered by name from the bottom (`level` 0), and a last floor on top, without `network`, when a service has no network. The floor at `level` L lies at the height L × `MAP3D_FLOOR_GAP`, with `MAP3D_FLOOR_GAP = 160`. The layout's `height` is (number of floors − 1) × `MAP3D_FLOOR_GAP`.
- **Levels.** A service's `levels` are the levels of its networks, from the bottom (the top floor's for a service without a network). Its `level`, the floor its block stands on, is the lowest of them: the floor of its first network by name, the network of its group in the 2D map (FR-M1).
- **Order.** Services are ordered by their `levels`, compared one level at a time from the bottom, a list that is the start of a longer one coming first, so services on the same networks stay together. Services with the same `levels` are ordered as the services of a 2D group are ("Map layout", "Order in a group"), dependencies first.
- **Cells.** The services fill a grid of square cells, `MAP3D_CELL = 160` wide, with ⌈√n⌉ columns for n services, row by row from the front, each row from left to right. The service in place i (from 0) is in column i mod ⌈√n⌉ and row ⌊i / ⌈√n⌉⌋, and the centre of its cell is at x = (column + ½) × `MAP3D_CELL`, z = (row + ½) × `MAP3D_CELL`. Every floor uses the same grid, so pillars stand straight. `width` is the number of columns × `MAP3D_CELL`, `depth` the number of rows × `MAP3D_CELL`.
- **Plates.** A floor's plate is the smallest rectangle that holds the cells of every service whose `levels` include the floor: `x` and `z` are the left and front edges of those cells, `width` and `depth` their extent.
- **Links.** One link for each dependency of each service, `from` the service `to` its dependency, with the dependency's condition, `dashed` true for `service_started`, and `level` the lowest level in both services' `levels`, left out when they share none. Two services without a network share the top floor's level, so their link runs on the floor without a network. A dependency on the service itself, or on a service without a block (no containers in the project), gives no link.
- **Order of the result.** `floors` from the bottom; `blocks` in the order of their places; `links` in the order of their `from` block, then by the name of `to`. A project without services gives no floors, blocks or links, and a size of 0 × 0 × 0.
- **Examples.** The demo has one network, `wwis-demo_default`: one floor, the 2D order (`admin`, `cache`, `db`, `api`, `docs`, `hog`, `oneshot`, `web`, `worker`), a 3 × 3 grid, 480 × 480 × 0. The networks demo (§10) has the floors `wwis-net_app`, `wwis-net_data` and `wwis-net_edge`, from the bottom; the order `cache`, `api`, `metrics`, `proxy`, `db`, `shop`, in a 3 × 2 grid, 480 × 320 × 320; `metrics` stands on `wwis-net_app` with the levels 0, 1 and 2; the plate of `wwis-net_data` covers columns 1 and 2 (`x` 160, `width` 320, `depth` 320); and the link from `shop` to `api` has no level.

**3D camera** (`ui/mapCamera3d.ts`). Where the 3D view is seen from (FR-M10), in map units ("Axes"). It is pure, so the renderer and the browser tests work out where a block is on screen with the same functions (ADR-0014).
- **View.** A view is a target; an `azimuth`, the camera's angle to the right of the front; an `elevation`, its angle above the floors; and a `distance` from the target. The camera stands at target + distance × (cos elevation × sin azimuth, sin elevation, −cos elevation × cos azimuth), looks at the target and stays upright: at azimuth 0 it is straight in front of the target, at 90° straight to its right. Its field of view is `MAP3D_FOV = 35°` high, and as wide as the view's aspect (its width over its height) makes it.
- **First view.** The target is the centre of the layout's box, (width / 2, height / 2, depth / 2); the azimuth is 45° and the elevation 35°. The distance is r / sin(f / 2), where r = √(width² + height² + depth²) / 2 is the radius of the ball around the box, and f the narrower of the field of view's two angles: at that distance the ball just fits in the view, so every floor stays in view at any azimuth and elevation. A layout without services is seen as one of a single cell, `MAP3D_CELL` × 0 × `MAP3D_CELL`. The networks demo, in a 4:3 view: target (240, 160, 160), r ≈ 329.85, distance ≈ 1096.91.
- **Moves.** `Rotate right` adds 45° to the azimuth and `Rotate left` takes 45° from it: the camera goes round the target to its right or its left, so the building is seen turning the way the icon's arrow turns, clockwise from above for `Rotate right`. `Tilt up` adds 15° to the elevation and `Tilt down` takes 15° from it: the camera rises, to see the floors more from above, or comes down. `Zoom in` divides the distance by 1.25, `Zoom out` multiplies it by 1.25. `Reset view` gives the first view.
- **Limits.** The elevation stays from 15° to 80°, and the distance from half to four times the first distance. The azimuth has none, and isn't brought back within a turn. A step that would pass a limit stops at it: `Tilt down` from 20° gives 15°. A move is available unless the view is at its limit: during a button's move, the view that move goes to, which the next press steps from ("Easing"), so a button is disabled as soon as a press reaches its limit; otherwise the view the camera is at, after a drag or the wheel too. `Tilt up` at 80°, `Tilt down` at 15°, `Zoom in` at half the first distance, `Zoom out` at four times it; the rotations and `Reset view` always are. The view's buttons of moves that aren't available are disabled (FR-M10).
- **Dragging and zooming.** A drag turns the view as Three.js's `OrbitControls` do: the building follows the pointer, so a drag to the right moves the camera to its left (the azimuth decreases), a drag up lowers it, and a drag as long as the view is high turns it a whole turn. The wheel and a pinch zoom as `OrbitControls` do. Both keep to the limits. Without reduced motion, a drag slows to a stop after the pointer stops (`OrbitControls`' damping); with it, it stops at once.
- **Easing.** A button's move goes from the view the camera is at to the move's view in `MAP3D_MOVE_MS = 300` ms: t ms after the press, the azimuth, the elevation and the distance are each start + (end − start) × e(t / 300), with e(s) = s² × (3 − 2s), slow at both ends; from 300 ms on, the view is the move's. A button pressed during a move steps from that move's view, so two quick presses of `Rotate right` turn 90°, and its move starts from where the camera is then. `Reset view` turns the shorter way round to the first view's azimuth, to the left when both ways are as long. A drag or the wheel stops a move where the camera is. With reduced motion, a move gives its view at once.
- **Layout and size.** When the layout's box changes size, as for another project, the view becomes the new layout's first view, at once. When the view's aspect changes, the target and the angles stay, and the distance keeps its ratio to the first distance, which follows the aspect.
- **Screen points and picking (FR-M11).** `screenPoint(view, point, size)` gives where a point of the map is in a view `size` CSS pixels wide and high, from its top left corner. The 3D renderer's `pick(point)` gives the service of the first block met by the line from the camera through a point of the view, in CSS pixels from its top left corner; plates, pillars, pads, arrows and labels don't stop the line, so a point on an empty plate gives nothing.
- **Pointer.** A release of the main button on a block less than 4 CSS pixels from its press (`MAP3D_CLICK_PX = 4`) selects the block's service (FR-M5), as its list button does; any other press is a drag, and selects nothing. The pointer is `grab` over the view, `grabbing` from a press to its release, and `pointer` over a block while no button is pressed.

## 8. Docker commands

All commands run through `ddClient.docker.cli.exec(cmd, args)` (non-streaming) or with `{ stream: { onOutput, onError, onClose, splitOutputLines: true } }` (streaming). A stream is closed with `.close()` on the value `exec` returns.

| Purpose | `cmd` | `args` | Mode | When |
|---|---|---|---|---|
| Find Compose containers | `ps` | `-a -q --no-trunc --filter label=com.docker.compose.project` | once | on open, on create/destroy events |
| Container details | `inspect` | `<id> <id> …` | once | after `ps`; after create, start, die and health_status events for that container; every 2 s for the selected project's containers that are `created` |
| Past events | `events` | `--since <unixSec> --until <unixSec> --filter type=container --filter label=com.docker.compose.project=<p> --format json` | once | on project select |
| Live events | `events` | `--since <unixSec> --filter type=container --filter label=com.docker.compose.project=<p> --format json` | stream | while a project is selected |
| Project list changes | `events` | `--filter type=container --filter label=com.docker.compose.project --filter event=create --filter event=destroy --format json` | stream | always |
| Stats | `stats` | `--no-stream --format json <id> …` | once, every 2 s | while the Map tab is visible, for the selected project's running containers |
| Logs | `logs` | `--tail 50 --timestamps <id>` | once | log peek |

`--format json` is the Docker CLI's name for the template `{{json .}}` (Docker CLI 23.0 and later): the output is the same, and no argument needs quoting (A5, [ADR-0011](adr/0011-ask-docker-for-json-with-format-json.md)).

**Command builders** (`docker/commands.ts`). Each row of the table has a builder that returns a `DockerCommand`, `{ cmd, args }`: `cmd` is the subcommand and `args` its arguments as in the table, one array element per argument. No argument holds a space or a quote, so every gateway passes `args` as they are, whether or not a shell reads them on the way to `docker` (A5).
- `listContainerIdsCommand()`, `inspectCommand(ids)`, `pastEventsCommand(project, sinceSec, untilSec)`, `liveEventsCommand(project, sinceSec)`, `projectListEventsCommand()`, `statsCommand(ids)` and `logsCommand(id, tail)` build the rows in the order of the table. Ids keep the order they are given in. `tail` is the number of lines: 50 for the log peek (FR-L1).
- `sinceSec` and `untilSec` are Unix times in seconds and need not be whole, such as the time of the last event received (FR-C1) divided by 1000. `--since` and `--until` take them in whole seconds, rounded down: a resumed stream may then get the events of that second again, which change nothing (FR-T6).
- A builder throws instead of building a command that reads something else, or more than it was asked for: for a project name or container id that doesn't start with an ASCII letter or digit and continue with only ASCII letters, digits, `_`, `.` and `-` (Docker's rule for container names, which Compose project names and container ids follow), so no value can be read as an option or split into several arguments; for an empty list of ids, since `docker stats` without ids reads every running container on the machine and `docker inspect` without ids fails; for a time that isn't a finite number of at least 0; and for a `tail` that isn't a whole number of at least 0. A gateway asked about no containers returns an empty result without running a command.
- Every builder passes its command through `assertReadOnly(command)`, which throws unless `cmd` is exactly `ps`, `inspect`, `events`, `stats` or `logs` (NFR-1), and throws when an argument contains `|`, `;`, `&&` or a line break, which a shell would read as the start of another command.

**Gateway** (`docker/gateway.ts`). `DockerGateway` runs the commands of the table for the rest of the app (§6, [ADR-0005](adr/0005-pure-domain-core-behind-a-docker-gateway.md)). Each method builds its command with the builder of its row, so every gateway refuses the values the builders refuse: a method that returns a promise rejects, `liveEvents` throws.
- `listContainerIds()` gives the ids `ps` prints. `inspect(ids)` gives the items of `docker inspect` as parsed JSON. `pastEvents(project, sinceSec, untilSec)` and `stats(ids)` give the lines of their output as Docker writes them, without blank lines, for `domain/` to read (NFR-7). `logs(id, tail)` gives the output of `docker logs` as is: the lines of the container's stdout and stderr, which Docker prints on its own two streams, in the order Docker prints them (FR-L1).
- `liveEvents(filter, handlers)` starts a stream, the live events of `filter.project` from `filter.sinceSec`, or with `filter.projectListOnly` the project-list changes, and returns `{ close() }` at once; no handler is called before it has returned. `handlers.onLine` gets each line. `handlers.onEnd` is called once when the stream ends without `close()`: with `'error'`, and a detail when there is one, when Docker or the command fails (FR-C1); with `'closed'` when the command ends normally. After `close()`, no handler is called.
- A command that fails rejects with a `DockerCommandError`, which holds the subcommand (`command`, such as `inspect`) and its stderr (FR-C3). A stream whose command fails ends with `onEnd('error', stderr)`.

**Docker Desktop gateway** (`docker/ddClientGateway.ts`). `DdClientGateway` runs the commands with `ddClient.docker.cli.exec` of the Extensions SDK client it is given: `createDockerDesktopClient()` inside Docker Desktop, a hand-written stand-in in tests. It passes the builder's `cmd` and `args` as they are.
- The methods other than `liveEvents` run their command once, with `exec(cmd, args)`. `listContainerIds`, `pastEvents` and `stats` give the lines of `stdout` that aren't blank; `inspect` gives `stdout` parsed as JSON.
- `logs` gets the container's stdout and stderr apart, as `stdout` and `stderr`, and gives their lines merged in time order (FR-L1). Each line starts with its time (`--timestamps`), which Docker writes in UTC with nine decimals, so the texts compare as the times do. Each stream keeps its order, a line of stdout comes first when two times are equal, and each line ends with a line break, as Docker prints it.
- A command fails when `exec` rejects. Docker Desktop rejects with the command's result (A11): the `DockerCommandError` holds its `stderr`, or, for a rejection without a string `stderr`, its `message`, or else the rejection as text.
- `liveEvents` runs `exec(cmd, args, { stream: { onOutput, onError, onClose, splitOutputLines: true } })`, so the SDK reports the output one line at a time. A line of stdout goes to `onLine` as is; the lines of stderr are kept. `onClose` with code 0 ends the stream with `onEnd('closed')`; with any other code, with `onEnd('error', stderr)`: the kept lines joined with line breaks, or no detail when there are none. `onError` ends it with `onEnd('error')` and the error's text, read as for a rejection. Only the first end counts. `close()` calls `close()` on the value `exec` returned. What the SDK reports before `exec` has returned reaches the handlers right after `liveEvents` has returned; after `close()`, nothing does.

**Fake gateway** (`docker/fakeGateway.ts`). `FakeDockerGateway` answers from a recorded fixture set (NFR-9) as Docker answered at the end of the capture, and replays the set's events on a clock it is given: `now()`, a time in milliseconds that moves with the timers (Vitest's fake timers in tests). `loadFixtureSet(name)` reads the set in `ui/src/test/fixtures/<name>/`, only when it is asked for.
- `listContainerIds` gives the ids of `ids.txt`, in their order, that the label filter of `ps` keeps: those whose item in `inspect.json` has the label `com.docker.compose.project`, so not `wwis-plain`. `inspect` gives the items of `inspect.json` of the ids asked, and `stats` the lines of `stats.jsonl` of the ids asked, both in the order asked; the capture has stats lines for running containers only. `logs` gives the last `tail` lines of `logs/<service>-<number>.txt`, or of `logs/<name>.txt` for a container without a number (the plain and one-off containers).
- Events are the lines of `events.jsonl` that the command's filters keep, in their order. `pastEvents` gives the lines of the project (its label) from `sinceSec` to `untilSec`, both rounded down to whole seconds and both included, compared with `timeNano` as Docker does: so an event later in the second `untilSec` is left out. `liveEvents` sends the lines of the project from `sinceSec` whose time (`timeNano` in whole milliseconds) has come by `now()` right after it returns, then each later one when the clock reaches its time. With `projectListOnly` it sends only the `create` and `destroy` lines of containers with the label `com.docker.compose.project`, from the time it opens.
- `failNext(command, stderr)` makes the next call that runs `command` (`ps`, `inspect`, `events`, `stats` or `logs`) fail, and only that call: a method rejects with a `DockerCommandError`, a stream ends with `onEnd('error', stderr)`. A call about no containers runs no command, so it leaves the failure for the next one. `endStream()` ends every open stream with `onEnd('error')`, as when Docker stops; a stream opened afterwards works again (FR-C1).

**Project store** (`state/projectStore.ts`). `createProjectStore({ gateway, now, storage })` runs the commands of the table for the UI and keeps what they give in one snapshot ([ADR-0005](adr/0005-pure-domain-core-behind-a-docker-gateway.md)): the project list, the selected project with its timelines and findings, the open log peek, and the stats of its running containers while the map samples them. `gateway` is a `DockerGateway`, `now()` the time in milliseconds, and `storage` (`getItem`, `setItem`) keeps the selected project: `window.localStorage` in the app, a stand-in in tests. The store has `subscribe(listener)`, which returns a function that removes the listener, `getSnapshot()`, `start()`, `select(project)`, `showLogs(containerId)`, `hideLogs()`, `startStats()`, `stopStats()` and `dispose()`. `useProjectStore(store)` (`state/useProjectStore.ts`) gives a component the snapshot through React's `useSyncExternalStore`. `useProjectStore(store, ...parts)`, such as `useProjectStore(store, 'project', 'findings')`, gives it only those parts of the snapshot, and renders it again only when one of them changes (NFR-3). Each component of the UI asks for the parts it shows, so a stats sample renders again only what shows stats.

```ts
export interface ProjectSummary { name: string; services: number; status: ProjectStatus; }   // FR-P1

export interface LogPeek {              // FR-L1
  containerId: string;
  lines?: string[];                     // left out while they are read, and after a failure
  error?: string;                       // the stderr of a failed `logs` command (FR-C3)
}

export interface StatsPair {            // FR-M4: what the map interpolates between
  previous?: StatsSample;               // the container's sample before `latest`; left out after its first
  latest: StatsSample;
}

export interface ProjectStoreSnapshot {
  projects?: ProjectSummary[];          // by name; left out until the list is first read
  selected?: string;                    // the selected project's name
  project?: Project;                    // the selected project, from the latest inspect
  timelines: ContainerTimeline[];       // one per container of `project`, in its order
  findings: Finding[];                  // live, then resolved (FR-D11)
  connection: 'live' | 'reconnecting';  // FR-C1
  errors: { command: string; stderr: string; atMs: number }[];                  // FR-C3
  skipped: { eventLines: number; inspectItems: number; dependencies: number; statsLines: number };  // NFR-7
  logs?: LogPeek;                       // the open log peek; left out when none is open (FR-L1)
  stats?: Record<string, StatsPair>;    // by container id; left out while no sample is kept (FR-M4)
}
```

- **Snapshot.** `getSnapshot()` gives the same object until something in it changes, then a new one, and each listener is called once for each new snapshot. In a new snapshot, each part that is equal in value to the same part of the one before is that same object: a stats sample changes `stats` alone (NFR-3).
- **Containers.** The store keeps the latest `ContainerInfo` (`toContainerInfo`) of each container `ps` lists. `projects` and `project` are grouped from them with `groupProjects`. A project's `status` is `projectStatus` with the findings of `runRules(project, [], now())`, which read inspect alone; the selected project's, once its backfill is done, uses `findings`.
- **start()** opens the project-list stream (`liveEvents` with `projectListOnly`), then reads the list: `listContainerIds`, then `inspect` of those ids. Then it restores the selection (FR-P3): when `storage.getItem('wwis.selectedProject')` names a project in `projects`, it selects it as `select` does; otherwise nothing is selected. A `storage` that throws is treated as empty, silently. `start()` returns a promise that settles when this is done; it never rejects.
- **select(project)** saves the name with `storage.setItem('wwis.selectedProject', project)` (a throw is ignored), closes the live stream of the project selected before (FR-C2), drops its events and findings, and sets `selected`. `timelines` and `findings` stay empty until the backfill is done (FR-T5): `inspect` of the project's containers and `pastEvents(project, sinceSec, untilSec)` run together, `sinceSec` being the earliest `createdMs` of its containers and `untilSec` the time of the call, both in seconds. Then the timelines and findings are built as for live events, and the live stream opens from `untilSec` (`liveEvents({ project, sinceSec: untilSec })`). `select` returns a promise that settles once the live stream is open; it never rejects. Selecting the selected project again does nothing. A project without containers has no past events to read. What arrives for a selection that is no longer the current one is dropped.
- **Live events (FR-T6).** The store keeps the selected project's events, past and live, read with `parseEventLines`. An event equal in every field to one kept (where past and live events overlap, or a resumed stream sends it again) is dropped; any other is kept, and `timelines` and `findings` are rebuilt: `timelines` are `backfillTimeline(container, events)` for each container of `project`, with its kept events, and `findings` are `diffFindings(findings, sortFindings(runRules(project, timelines, now())), now())`. Events of a container not in `project` yet are kept for when it joins: its `create` event comes before its inspect. Findings are rebuilt only when something arrives, never on a timer (FR-D11).
- **Inspect refresh.** A `create`, `start`, `die` or `health` event that the live stream brings and the store keeps asks for an `inspect` of its container (§8 table), for what events don't carry: `State.Error`, `State.OOMKilled`, `RestartCount`, `State.Health` (FR-D2, FR-D3, FR-D4, FR-D7). Past events don't: the backfill has just inspected every container. One such `inspect` runs at a time, for every container asked for since the previous one began. Its items replace the details of the same containers, a new container joins its service, and `timelines` and `findings` are rebuilt.
- **Recheck (FR-D3, FR-D7, FR-D11).** Docker sends no event when it fails to start a container: one that loses its port stays `created` with only its `create` event (§13 A7), and only its details change (`State.Error`, `ExitCode` 128); one whose command doesn't exist is expected to do the same, with 127. Compose starts a container once its dependencies meet their conditions, which can be long after its `create` event (`web` waits for `admin` to be healthy, 2.6 s in the capture, §10), so the inspect refresh after that event comes too early. So, 2 s after the backfill is done and every 2 s after that (`CREATED_RECHECK_MS = 2000`), the store inspects again, in one `inspect`, the containers of `project` whose latest details have `status` `created`; with none, no command runs. A recheck that is due while an inspect refresh runs is skipped, so there is one such `inspect` at a time and at most one recheck every 2 s, however many containers there are (NFR-3). Items that give the same `ContainerInfo` as the ones kept change nothing, so findings still change only when something does (FR-D11); other items are taken as those of an inspect refresh. Selecting another project and `dispose()` stop the rechecks (FR-C2).
- **Project list (FR-P5).** A line on the project-list stream reads the list again, as `start()` does. One read runs at a time; lines that come during one ask for one more after it. A container that `ps` no longer lists leaves `projects` and `project`, with its timeline, and its findings become resolved (FR-D11); a new one joins them.
- **Reconnect (FR-C1).** `docker events` without `--until` doesn't end by itself, so a stream that ends (`onEnd`, for either reason) is opened again after a delay: 1 s (`RECONNECT_MIN_MS = 1000`), then twice the previous delay, at most 30 s (`RECONNECT_MAX_MS = 30000`). A reopened stream is back once it sends a line or has stayed open for 2 s (`RECONNECT_SETTLE_MS = 2000`); its next delay is then 1 s again. `connection` is `'reconnecting'` from the end of a stream until every stream is back, then `'live'`. The live stream resumes from the latest `timeMs` of the kept events, in seconds (from `untilSec` without one); the events it sends again are dropped (FR-T6). The project-list stream has no `--since`, so when it is back the list is read again.
- **Errors (FR-C3).** When `listContainerIds`, `inspect`, `pastEvents` or `stats` rejects with a `DockerCommandError`, `errors` holds its `command` (`ps`, `inspect`, `events` or `stats`), its `stderr` and the time, in place of an earlier error of the same command; the next success of that command removes it. The store goes on with what it has: a failed list keeps the list it had (none at first: `projects` is then empty), a failed inspect keeps the details it had, failed past events leave the timelines to inspect and live events, and a failed `stats` keeps the samples it had. A stream that ends shows in `connection`, not in `errors`.
- **Skipped input (NFR-7).** `eventLines` counts the lines that `parseEventLines` skips in past and live events since `start()`, each time one is read. `inspectItems` is the number of items of the latest list's `inspect` that give no `ContainerInfo`, `dependencies` the sum of `skippedDependencies` of the containers the store keeps, and `statsLines` counts the lines of `stats` output that give no sample (`parseStatsLine`), each time a sample is read.
- **Log peek (FR-L1, FR-C3).** `showLogs(containerId)` opens the log peek of a container of `project`: `logs` becomes `{ containerId }`, then `logs(containerId, 50)` runs (`LOG_PEEK_LINES = 50`). Its output gives `lines`: its lines as Docker writes them, without their line breaks, and none for an empty output. When it rejects, `error` is the `stderr` of the `DockerCommandError`; `errors` doesn't change, since the drawer shows it. Each `showLogs` reads once, also for the container already shown: the peek doesn't follow the logs. `showLogs` returns a promise that settles once the read has ended; it never rejects. `hideLogs()` leaves `logs` out. A read that ends after `hideLogs()`, another `showLogs`, `select` or `dispose()` is dropped. `showLogs` of a container that isn't in `project` does nothing, and selecting another project hides the peek (FR-C2).
- **Stats (FR-M4, FR-C2, NFR-3).** `startStats()` samples the stats of the selected project's running containers at once, then every 2 s (`STATS_INTERVAL_MS = 2000`), until `stopStats()` or `dispose()`. `startStats()` while sampling runs, and `stopStats()` while it doesn't, do nothing.
  - A sample is one `stats(ids)` of the containers of `project` whose latest details have `status` `running`, in the order of `project`; with none, no command runs and `stats` is left out. Docker gives a container that doesn't run a sample of zeros, and fails the whole command when one of its ids no longer exists, so only running containers are asked for.
  - One `stats` runs at a time (NFR-3): a sample that is due while one runs is skipped, so a call that takes 3 s skips one tick. A call counts until it ends, also after `stopStats()`, `startStats()` or `select`.
  - The output's lines are read with `parseStatsLine(line, now())`, `now()` taken when the output arrives. The samples replace `stats`: each container with a sample has it as `latest`, and its `latest` before it as `previous`, left out when it had none. A container without a sample in the output, such as one that has stopped, leaves `stats`. Lines that give no sample are counted (`statsLines`, "Skipped input").
  - A failed `stats` is an error as for the other commands ("Errors"), and `stats` keeps the samples it had.
  - `stopStats()` leaves `stats` out and removes a `stats` error, since nothing shows them any more. Selecting another project leaves `stats` out (FR-C2); while sampling runs, its next sample reads the new project's containers. A sample that ends after `stopStats()`, `select` or `dispose()` is dropped.
  - `useStatsSampler(store, active)` (`state/useStatsSampler.ts`) calls `startStats()` while `active` is true and the component is mounted, and `stopStats()` when `active` turns false or the component unmounts. The map view uses it, with `active` true while its tab is shown; it reads `stats` from the snapshot.
- **dispose()** closes the streams, stops the timers and drops what is still on its way; no listener is called afterwards.

## 9. Packaging

**`metadata.json`**
```json
{
  "icon": "icon.svg",
  "ui": {
    "dashboard-tab": {
      "title": "Why Won't It Start?",
      "root": "/ui",
      "src": "index.html"
    }
  }
}
```

**`Dockerfile`**
```dockerfile
FROM --platform=$BUILDPLATFORM node:24-alpine AS ui-builder
WORKDIR /ui
COPY ui/package.json ui/package-lock.json ./
RUN npm ci
COPY ui/ ./
RUN npm run build

FROM alpine:3
LABEL org.opencontainers.image.title="Why Won't It Start?" \
      org.opencontainers.image.description="See how your Compose stack came up, and why parts of it didn't." \
      org.opencontainers.image.vendor="Davide Aldegheri" \
      com.docker.desktop.extension.api.version=">= 0.3.3" \
      com.docker.desktop.extension.icon="https://raw.githubusercontent.com/azeexmachina/why-wont-it-start/main/icon.svg" \
      com.docker.extension.screenshots='[{"alt":"Startup timeline","url":"https://raw.githubusercontent.com/azeexmachina/why-wont-it-start/main/docs/timeline.png"},{"alt":"Findings, root cause first","url":"https://raw.githubusercontent.com/azeexmachina/why-wont-it-start/main/docs/findings.png"},{"alt":"Live service map","url":"https://raw.githubusercontent.com/azeexmachina/why-wont-it-start/main/docs/map.png"}]' \
      com.docker.extension.detailed-description="<p>Pick a Compose project and see a live startup timeline, plain-language findings (crash loops, failing healthchecks, port conflicts, out-of-memory kills, blocked dependencies) and a live service map. Read-only.</p>" \
      com.docker.extension.publisher-url="https://davidealdegheri.dev" \
      com.docker.extension.changelog="<p>0.2.0: a 3D view of the service map, with a floor for each network.</p>" \
      com.docker.extension.categories="utility-tools"
COPY metadata.json icon.svg ./
COPY --from=ui-builder /ui/build ui
```

Required labels (checked by a test, NFR-8): `org.opencontainers.image.title`, `org.opencontainers.image.description`, `org.opencontainers.image.vendor`, `com.docker.desktop.extension.api.version`, `com.docker.desktop.extension.icon`, `com.docker.extension.screenshots`, `com.docker.extension.detailed-description`, `com.docker.extension.publisher-url`, `com.docker.extension.changelog`.

The icon and the screenshots are served from the `main` branch of the repository, `azeexmachina/why-wont-it-start` on GitHub: each URL names a file in it (`icon.svg`, and the screenshots `docs/timeline.png` and `docs/map.png`, 1280 px wide, and `docs/findings.png`, 1280 px tall, since the findings are a column beside the timeline and the map). The changelog label describes the version being released: the `version` of `ui/package.json`, which is also the newest entry of `CHANGELOG.md`. Both are checked by a test (NFR-8).

**Vite settings that matter for packaging:** `base: './'` (Docker Desktop loads the UI from `/ui`, so asset paths must be relative), `build.outDir: 'build'`, dev server on port 3000 with `strictPort: true` (the hot-reload command points at `http://localhost:3000`).

## 10. Demo stack (`demo/compose.yaml`)

The demo reproduces one scenario per finding. It uses small public images only.

```yaml
name: wwis-demo

services:
  cache:          # S1 healthy within seconds
    image: redis:7-alpine
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 2s
      timeout: 2s
      retries: 5

  docs:           # S2 slow start (like OnlyOffice): healthy after ~40 s
    image: busybox:1.36
    command: ["sh", "-c", "sleep 40 && touch /tmp/ready && sleep 3600"]
    healthcheck:
      test: ["CMD", "test", "-f", "/tmp/ready"]
      interval: 5s
      timeout: 2s
      retries: 3
      start_period: 60s

  db:             # S3 never becomes healthy
    image: busybox:1.36
    command: ["sleep", "3600"]
    healthcheck:
      test: ["CMD", "false"]
      interval: 3s
      timeout: 2s
      retries: 3

  api:            # S4 blocked: waits for db to be healthy
    image: busybox:1.36
    command: ["sleep", "3600"]
    depends_on:
      db:
        condition: service_healthy

  worker:         # S5 crash loop, exit code 1
    image: busybox:1.36
    command: ["sh", "-c", "echo 'worker: REDIS_URL is not set' >&2; exit 1"]
    restart: on-failure:5

  web:            # S6 weak dependency on cache; S7 loses port 18080 to admin
    image: nginx:1.27-alpine
    ports: ["18080:80"]
    depends_on:
      cache:
        condition: service_started
      admin:      # start after admin holds the port, so the conflict comes last
        condition: service_healthy

  admin:          # S7 holds port 18080
    image: nginx:1.27-alpine
    ports: ["18080:80"]
    healthcheck:
      test: ["CMD", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1/"]
      interval: 2s
      timeout: 2s
      retries: 3

  hog:            # S8 out of memory
    image: busybox:1.36
    command: ["sh", "-c", "tail /dev/zero"]
    mem_limit: 16m
    memswap_limit: 16m   # no swap, so the kill happens quickly

  oneshot:        # S9 exits once with code 2, no restart
    image: busybox:1.36
    command: ["sh", "-c", "echo 'migration failed: table users already exists' >&2; exit 2"]
```

Run with `docker compose -f demo/compose.yaml up -d`. **The command is expected to report errors**: that is the point of the demo. Compose stops starting services at its first failure (§13 A10), so `web` waits for `admin` to be healthy: the port conflict then comes about two seconds after the other services have started instead of racing them, and `admin` always holds the port.

| Scenario | Service | Expected after ~60 s | Finding |
|---|---|---|---|
| S1 | cache | healthy in a few seconds | none |
| S2 | docs | starting, then healthy at ~40 s | FR-D8 |
| S3 | db | unhealthy | FR-D2 (root cause of S4) |
| S4 | api | created, never started | FR-D5 blocked by db |
| S5 | worker | exited after several restarts, code 1 | FR-D1 |
| S6 | web | created, never started (it loses the port, S7) | FR-D6 |
| S7 | admin, web | `admin` holds port 18080; `web` starts once `admin` is healthy and fails | FR-D3 on `web` |
| S8 | hog | oom-killed, code 137 | FR-D4 |
| S9 | oneshot | exited, code 2 | FR-D7 |

`demo/many.yaml` (for NFR-3): one service `filler` using `busybox:1.36`, `command: ["sleep", "3600"]`, `deploy.replicas: 50`, project name `wwis-many`.

### Networks demo (`demo/networks.yaml`)

For the 3D map (FR-M7–FR-M12): a project on three networks, with one service that depends on a service it shares no network with. It uses small public images only and publishes no ports, so it runs beside the main demo.

```yaml
name: wwis-net

networks:
  app: {}
  data: {}
  edge: {}

services:
  cache:          # N1 on app only
    image: redis:7-alpine
    networks: [app]
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 2s
      timeout: 2s
      retries: 5

  db:             # N2 on data only
    image: busybox:1.36
    command: ["sleep", "3600"]
    networks: [data]
    healthcheck:
      test: ["CMD", "true"]
      interval: 2s
      timeout: 2s
      retries: 3

  api:            # N3 on app and data, so it reaches cache and db
    image: busybox:1.36
    command: ["sleep", "3600"]
    networks: [app, data]
    depends_on:
      cache:
        condition: service_healthy
      db:
        condition: service_healthy

  proxy:          # N4 on edge and app, in front of api
    image: nginx:1.27-alpine
    networks: [edge, app]
    depends_on:
      api:
        condition: service_started

  metrics:        # N5 on every network
    image: busybox:1.36
    command: ["sleep", "3600"]
    networks: [app, data, edge]

  shop:           # N6 on edge only, but calls api, which isn't on edge
    image: busybox:1.36
    command: ["sh", "-c", "wget -q -O /dev/null http://api/ || exit 1"]
    networks: [edge]
    depends_on:
      api:
        condition: service_started
```

Run with `docker compose -f demo/networks.yaml up -d`. Compose names the networks after the project: `wwis-net_app`, `wwis-net_data` and `wwis-net_edge`.

| Scenario | Service | Networks | Expected after ~30 s | Finding |
|---|---|---|---|---|
| N1 | cache | app | healthy | none |
| N2 | db | data | healthy | none |
| N3 | api | app, data | running | none |
| N4 | proxy | edge, app | running | none |
| N5 | metrics | app, data, edge | running | none |
| N6 | shop | edge | exited, code 1, `wget: bad address 'api'` (A13) | FR-D7; its arrow to `api` says `no shared network` (FR-M9) |

## 11. Release scope

| Version | Contents |
|---|---|
| 0.1.0 must-have | FR-P, FR-T, FR-D, FR-L, FR-C, all NFRs |
| 0.1.0 should-have | FR-M (map). Ship 0.1.0 without it if it slips, and add it in 0.2.0 |
| 0.2.0 should-have | FR-M7–FR-M12 (3D map) and the networks demo (§10) |
| Later | MCP server that reuses `domain/` so coding agents can ask "why is `api` not starting?" and get the findings; optional write actions (restart a service) behind an explicit confirm; a finding for a service that depends on one it shares no network with, which the 3D map draws (FR-M9) |

## 12. Definition of done for 0.1.0

- Every FR in the must-have row has at least one passing test named with its ID (traceability table in the [testing strategy](testing.md#traceability)).
- Contract tests pass against the demo stack on Windows.
- Browser e2e tests pass in fake mode.
- The [manual acceptance checklist](testing.md#manual-acceptance) passes inside Docker Desktop on Windows.
- CI is green on the release commit.
- `docker extension validate davidealdegheri/why-wont-it-start:0.1.0` passes.
- Image pushed to Docker Hub for `linux/amd64` and `linux/arm64`; README has install instructions and a GIF.

**0.2.0** is done on the same terms, with `:0.2.0`, and when also:
- every FR from FR-M7 to FR-M12 has at least one passing test named with its ID;
- the browser tests with software WebGL ([ADR-0014](adr/0014-test-the-3d-map-without-a-gpu.md)) pass in CI, screenshots included;
- the manual checklist's rows for the 3D map pass inside Docker Desktop on Windows, in light and dark mode, and A13 and A14 (§13) are confirmed.

## 13. Assumptions to confirm

These were believed true, then checked against real output captured from the demo stack ([ADR-0006](adr/0006-test-against-recorded-docker-output.md)) before any domain logic was written (roadmap item 0.7). The capture (`ui/src/test/fixtures/wwis-demo/`) ran on Docker Desktop 4.102.0 for Windows, Docker Engine 29.10.1, Compose 5.8.1, on 13 Dec 2026. Each row says what was confirmed or corrected.

| ID | Assumption | Result |
|---|---|---|
| A1 | `health_status` events carry the new status in `Action` | Corrected: `Action` is `health_status: healthy` or `health_status: unhealthy`. There is no `health_status: starting` event: a container with a healthcheck is `starting` from its `start` event until its first `health_status` event. |
| A2 | Compose stores dependencies on the container | Confirmed: label `com.docker.compose.depends_on` with `service:condition:restart`, e.g. `db:service_healthy:false` on `api`. Several dependencies are separated by commas: `admin:service_healthy:false,cache:service_started:false` on `web`. A service without dependencies has the label set to `""`. |
| A3 | `die` events carry the exit code | Confirmed: `Actor.Attributes.exitCode` as a string, e.g. `"137"`. `exec_die` events carry one too, for the healthcheck command. |
| A4 | How far back `docker events --since` reaches | Corrected: the daemon keeps only its last 256 events, of every container and every type. Healthchecks add three events per check (`exec_create`, `exec_start`, `exec_die`), so with the demo stack running, `--since` reached back only about 55 s, less than the capture's 75 s wait, and had already lost the `create` events of every captured container. Backfill from `inspect` (FR-T5) covers most of a project's history, not only old projects. The capture script records events live for this reason. |
| A5 | `--format {{json .}}` quoting through `ddClient.docker.cli.exec` on Windows | Avoided: the builders use `--format json`, the CLI's name for `{{json .}}` ([ADR-0011](adr/0011-ask-docker-for-json-with-format-json.md)), so no argument holds a space or a quote. With Node's `execFile` and an argument array (no shell) on Windows, `{{json .}}` works as one argument without extra quotes; the SDK docs quote it (`"{{json .}}"` in their `info` example), which suggests that Docker Desktop passes the arguments through a shell. The whole path is checked inside Docker Desktop at the manual acceptance. |
| A6 | `docker stats --format {{json .}}` fields | Confirmed: `BlockIO` ("5.16MB / 12.3kB"), `CPUPerc` ("0.00%"), `Container` (the id or name as given), `ID` (the 12-character short id), `MemPerc` ("0.14%"), `MemUsage` ("22.61MiB / 15.57GiB"), `Name`, `NetIO` ("2.45kB / 126B"), `PIDs` ("25"), all strings. |
| A7 | Port conflict error text on Docker Desktop | Confirmed: `State.Error` is `failed to set up container networking: driver failed programming external connectivity on endpoint wwis-demo-web-1 (…): Bind for 0.0.0.0:18080 failed: port is already allocated`. The container that lost the port stays in `State.Status` `created` with `ExitCode` 128, a zero `StartedAt` and only a `create` event. |
| A8 | Automatic restarts and events | Confirmed: each automatic restart emits `die` then `start`, and no `restart` event. `worker` (`on-failure:5`) has 6 `start` and 6 `die` events and `RestartCount` 5, so FR-T9 counts the starts after the first. |
| A9 | JSON event line shape | Confirmed, with one more field: `{"Type":"container","Action":…,"Actor":{"ID":…,"Attributes":{…}},"scope":"local","time":…,"timeNano":…}`. `time` (seconds) and `timeNano` are numbers; `timeNano` has 19 digits, more than a JavaScript number holds exactly, so `JSON.parse` rounds it to a multiple of 256 ns, which keeps millisecond precision. `Attributes` holds every container label plus `image`, `name` and, on `die`, `exitCode`. `--filter type=container` also returns `exec_create: <command>`, `exec_start: <command>` and `exec_die` for every healthcheck run (345 of the 384 lines in the capture); they aren't `EventKind`s. `oom` comes before `die`. |
| A10 | Compose `up` with an unhealthy dependency | Confirmed: `api` is created and never started (only a `create` event; `StartedAt` is `0001-01-01T00:00:00Z`). Compose stops waiting and starting at its first failure: in the capture, `web`'s port conflict ended the wait for `db` (`condition "service_healthy" of service "db" not reached: interrupted by the failure of Container wwis-demo-web-1`). Before `web` waited for `admin` (§10), the conflict raced the other starts, and in one run `docs`, `hog` and `oneshot` stayed `created`. |
| A11 | `ddClient.docker.cli.exec` rejects with the command's result (`stdout`, `stderr`, `code`) when the command fails | Not confirmed yet: the SDK's types don't say what a failed command gives. `DdClientGateway` reads its `stderr` and falls back to its `message` (§8, "Docker Desktop gateway"). Checked inside Docker Desktop at the manual acceptance (FR-C3). |
| A12 | Docker reports every out-of-memory kill (`State.OOMKilled` and the `oom` event) | Confirmed on Docker Desktop, which runs containers with the `cgroupfs` cgroup driver. Corrected for Docker Engine with the `systemd` driver, the default on cgroup v2 hosts that run systemd, such as the CI runners: systemd removes a container's cgroup as soon as its last process dies, sometimes before containerd reads the kill from it, and Docker then reports neither (containerd v2.4.2). On a GitHub runner, 71 of 320 kills were lost with `systemd` and none of 320 with `cgroupfs`. Such a container has only exit code 137, which gives FR-D7, not FR-D4. The contract job runs Docker Engine with `cgroupfs`, as Docker Desktop does. |
| A13 | busybox `wget` reports a host name that none of the container's networks resolves as `wget: bad address 'api'`, and exits with code 1 | Confirmed at the capture of the `wwis-net` set (`ui/src/test/fixtures/wwis-net/`; Docker Desktop 4.103.0 for Windows, Docker Engine 29.10.2, Compose 5.8.1, 18 Dec 2026): `shop`'s only log line is `wget: bad address 'api'`, and it is `exited` with `ExitCode` 1, no `State.Error` and no restart. Every other service of the networks demo is as §10 expects after 30 s: `cache` and `db` healthy, `api`, `proxy` and `metrics` running. |
| A14 | Docker Desktop's extension view can create a WebGL 2 context on a machine with GPU acceleration | Confirmed at the manual acceptance of 0.2.0 (roadmap 6.10), on Docker Desktop 4.103.0 for Windows, Docker Engine 29.10.2: the 3D view starts inside Docker Desktop's extension tab, in its light and dark themes. Three.js's `WebGLRenderer`, which draws it, asks for WebGL 2 only, so the view gets a WebGL 2 context. Where it can't, FR-M12 applies; that fallback is tested in a browser without WebGL (`noWebGL.spec.ts`), not inside Docker Desktop. |

## 14. Glossary

- **Project**: a Compose application, identified by `com.docker.compose.project`.
- **Service**: an entry under `services:`; identified by `com.docker.compose.service`.
- **Container**: one running instance of a service.
- **Finding**: a diagnosis produced by one of the FR-D rules.
- **Backfill**: rebuilding past phases when the timeline opens.
- **Fixture**: real Docker output recorded from the demo stack and replayed in tests.
- **Floor**: in the 3D map, the plane of one network (FR-M8).
- **Block**: in the 3D map, a service, standing on the floor of its first network (FR-M8).
- **Pillar**, **pad**: in the 3D map, what joins a service on several networks to the floors of its other networks, and where it meets each of them (FR-M8).
