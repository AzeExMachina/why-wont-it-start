# CLAUDE.md

Instructions for Claude Code in this repository: "Why Won't It Start?", a Docker Desktop extension.

## Sources of truth
- `docs/spec.md`: what to build. Requirements have stable IDs (FR-…, NFR-…).
- `docs/adr/`: design decisions. Never contradict an Accepted record; propose a new one instead.
- `docs/testing.md`: testing strategy and conventions.
- `.local/plan.md`: the maintainer's working plan (not committed). One step per GitHub issue; the step heading carries the issue number `(#N)` and lists the tests to write first.

## Workflow
- Work on exactly one plan step per session, on its own branch `step/<id>-<slug>` (for example `step/1.5-timeline-reducer`). Don't start the next step unless asked.
- Red → green → refactor. Write the step's tests first, run them and show that they fail for the expected reason. If the maintainer asked to review the tests, stop there and wait. Then write the minimum code to pass, then refactor.
- Test names start with the requirement ID in brackets: `it('[FR-D2] reports an unhealthy service', ...)`.
- Never edit, skip or weaken a test to make it pass: no loosened assertions, no `.skip` or `.todo`, no mocking the code under test. In the green phase, change code, not tests. If a test looks wrong, stop and explain why instead of changing it.
- If the spec is wrong, unclear or contradicted by the fixtures, stop and propose a `spec:` change to `docs/spec.md`. Don't guess.
- A significant design decision (hard to reverse, constrains later work, or would surprise a contributor) needs a decision record: add one to `docs/adr/` with status Proposed, using the template in `docs/adr/README.md`, and stop for review. Never set a record to Accepted.
- After a step: in `ui/` run `npm test`, `npm run typecheck` and `npm run lint`; tick the step's boxes in `.local/plan.md`; commit with the message the step gives and `Closes #N` in the body; push the branch and open a pull request whose title is the commit subject and whose body is `.github/pull_request_template.md` filled in (`Closes #N`, requirement IDs, how it was verified, and the checklist ticked only where true), with `gh pr create --title "…" --body-file <file>`. Never merge, never push to `main`, never commit anything under `.local/`.
- Commit messages follow Conventional Commits (`feat`, `fix`, `test`, `refactor`, `docs`, `spec`, `ci`, `build`, `chore`).

## Architecture rules
- `ui/src/domain` is pure TypeScript: no React, MUI, SDK, timers, `Date.now()` or I/O. Time comes in as `nowMs`.
- Every Docker command is built in `ui/src/docker/commands.ts`. Only `ps`, `inspect`, `events`, `stats` and `logs` are allowed (NFR-1, ADR-0004). Never add commands that change containers.
- Unit and component tests never touch real Docker: use `FakeDockerGateway` and the fixtures. Only `ui/contract` uses real Docker.
- Never edit files in `ui/src/test/fixtures` by hand; regenerate them with `scripts/capture-fixtures.mjs`.
- The UI uses MUI v6 inside `DockerMuiV6ThemeProvider`. Status is never shown by colour alone.

## Commands (run in `ui/`)
`npm test` · `npm run test:watch` · `npm run coverage` · `npm run bench` · `npm run test:contract` · `npm run e2e` · `npm run typecheck` · `npm run lint` · `npm run build` · `npm run dev`

## Environment
Windows, PowerShell, Docker Desktop. Give shell commands in PowerShell syntax.
Image name: `davidealdegheri/why-wont-it-start`. Repository: `azeexmachina/why-wont-it-start`.
