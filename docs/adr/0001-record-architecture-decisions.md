# 0001. Record architecture decisions

- Status: Accepted
- Date: 2026-12-11

## Context

The project is built spec-first: [the spec](../spec.md) says *what* the extension does. It doesn't say *why* the design looks the way it does, and those reasons are what get lost first: six months later nobody remembers why there's no backend container or why tests replay recorded output. Part of the implementation is done with an AI coding agent, which makes the reasoning even more important to write down: the agent implements, but design choices must stay deliberate and reviewable.

## Decision

Record every significant decision as an architecture decision record in `docs/adr/`, numbered, using the template in the [index](README.md). A decision is significant when it's hard to reverse, constrains future work, or would surprise a new contributor.

New records start as **Proposed**. Only the maintainer moves them to **Accepted**. Accepted records aren't edited; a changed decision gets a new record that supersedes the old one.

## Alternatives considered

- **Explaining decisions in the spec.** Mixes the stable "what" with the reasoning, and makes the spec long. The spec links to the records instead.
- **Commit messages and pull request descriptions only.** The reasoning exists but is hard to find later.

## Consequences

- Reviewers and new contributors can read the reasoning in one place.
- The agent's instructions (`CLAUDE.md`) require a Proposed record before any change that contradicts an accepted one, so design changes surface for review instead of happening silently in code.
- Small cost: a short document per decision.
