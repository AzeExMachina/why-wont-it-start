# Architecture decision records

Each significant design decision is recorded here as a short, numbered document: the context, the decision, the alternatives that were considered and the consequences. Records are never rewritten after they're accepted. A decision that changes gets a new record that supersedes the old one.

| No. | Decision | Status |
|---|---|---|
| [0001](0001-record-architecture-decisions.md) | Record architecture decisions | Accepted |
| [0002](0002-frontend-only-extension.md) | Ship a frontend-only extension | Accepted |
| [0003](0003-docker-cli-through-the-extensions-sdk.md) | Read Docker through the CLI via the Extensions SDK | Accepted |
| [0004](0004-read-only-by-design.md) | Read-only by design | Accepted |
| [0005](0005-pure-domain-core-behind-a-docker-gateway.md) | Pure domain core behind a Docker gateway | Accepted |
| [0006](0006-test-against-recorded-docker-output.md) | Test against recorded Docker output, plus contract tests | Accepted |
| [0007](0007-dom-timeline-canvas-map.md) | DOM timeline, canvas map | Accepted |
| [0008](0008-react-18-mui-6-docker-theme-vite.md) | React 18, MUI v6, the Docker theme and Vite | Accepted |
| [0009](0009-distribute-through-docker-hub.md) | Distribute through Docker Hub | Accepted |
| [0010](0010-stand-in-docker-theme-outside-docker-desktop.md) | Stand in for Docker Desktop's theme options outside Docker Desktop | Accepted |
| [0011](0011-ask-docker-for-json-with-format-json.md) | Ask the Docker CLI for JSON with `--format json` | Accepted |
| [0012](0012-contract-tests-bring-up-the-demo-stack.md) | Let the contract tests bring up the demo stack and record its events | Accepted |
| [0013](0013-show-the-map-in-3d-with-a-floor-for-each-network.md) | Show the map in 3D, with a floor for each network, drawn with Three.js | Accepted |
| [0014](0014-test-the-3d-map-without-a-gpu.md) | Test the 3D map without a GPU, and in a browser with software WebGL | Accepted |

## Statuses

- **Proposed**: written down, not yet agreed. Only the maintainer moves a record to Accepted.
- **Accepted**: in force.
- **Superseded by NNNN**: replaced by a later record.
- **Rejected**: considered and turned down; kept for the reasoning.

## Template

```markdown
# NNNN. Title in the imperative

- Status: Proposed
- Date: YYYY-MM-DD
- Related: spec requirement IDs, other records

## Context
What forces are at play: requirements, constraints, facts about the platform.

## Decision
What we do, stated plainly.

## Alternatives considered
Each option and why it wasn't chosen.

## Consequences
What becomes easier, what becomes harder, and what would make us revisit this.
```
