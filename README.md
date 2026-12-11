# Why Won't It Start?

A Docker Desktop extension that shows, for any Docker Compose project, how the stack came up over time and why parts of it didn't: a live startup timeline with one row per service, plain-language findings with the root cause first (crash loops, failing healthchecks, port conflicts, out-of-memory kills, services blocked by a dependency), and a live map of the services. It is read-only: it only runs `docker ps`, `inspect`, `events`, `stats` and `logs`.

**Status: work in progress toward 0.1.0.** There is nothing to install yet; progress is tracked in the [roadmap](docs/roadmap.md) and its milestones.

## Documentation

| Document | What it covers |
|---|---|
| [Specification](docs/spec.md) | What the extension does: requirements with stable IDs, architecture, data model, Docker commands, packaging, the demo stack |
| [Decision records](docs/adr/README.md) | Why the design looks the way it does, with the alternatives considered |
| [Testing strategy](docs/testing.md) | Test layers, recorded fixtures, contract tests, the acceptance checklist, and requirement-to-test traceability |
| [Roadmap](docs/roadmap.md) | Milestones toward 0.1.0 |
| [Contributing](CONTRIBUTING.md) | Development setup, workflow, release process, troubleshooting |

## How this is built

- **Spec first.** Behaviour is defined in the [specification](docs/spec.md) before it's built. Every requirement has a stable ID, and a change in behaviour starts as a `spec:` commit.
- **Decisions on record.** Significant design choices are written up as [decision records](docs/adr/README.md), with the alternatives and trade-offs.
- **Tests first, against real Docker output.** Every requirement is proved by tests named with its ID. Unit tests replay output recorded from a real Docker installation; contract tests run the same commands against a live Docker, in CI as well ([testing strategy](docs/testing.md)).
- **AI-assisted implementation, human-owned design.** Code is written by me and with Claude Code under written rules ([CLAUDE.md](CLAUDE.md)): one roadmap item at a time, tests before code, tests never weakened to pass, Docker access read-only and enforced in code, decision records proposed by the agent but accepted only by the maintainer. Every change is reviewed and merged through a pull request with CI.

## License

[Apache-2.0](LICENSE)
