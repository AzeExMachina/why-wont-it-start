# 0004. Read-only by design

- Status: Accepted
- Date: 2026-12-11
- Related: NFR-1, NFR-2, FR-D (next steps); ADR-0003

## Context

Docker extensions run with broad privileges: they can run Docker commands, install executables and access files on the user's machine, and Docker's own documentation notes that Marketplace review isn't a full security audit. Users therefore have to trust an extension before installing it.

A diagnosis tool is tempting to extend with "fix it" buttons (restart a service, free a port). Each such button turns the extension into something that can change or break the user's environment.

## Decision

The extension is read-only. It only runs `ps`, `inspect`, `events`, `stats` and `logs`. The command builder rejects every other subcommand (`assertReadOnly`), and a unit test proves it. Findings suggest next steps as text, for example `docker exec <container> <command>`, and never run them.

## Alternatives considered

- **Action buttons with a confirmation dialog.** More convenient, but it widens what the extension can do on every machine it's installed on, and a wrong click is costly. Listed in spec §11 as a possible later feature, which would need a new decision record that supersedes this one.
- **Read-only by convention only, without enforcement.** Easy to erode one "small" change at a time, especially with an AI agent writing code. Enforcement in one place makes the rule visible and testable.

## Consequences

- The extension is safe to install and easy to explain: "it only reads".
- Users switch to a terminal for fixes; the findings give them the command to run.
- Any new Docker command needs an explicit change to the allowlist and its test, which makes it reviewable.
