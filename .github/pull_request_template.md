## What and why

<!-- One or two sentences on what changes and why. -->

Closes #

## Requirements

<!-- Specification IDs this pull request implements or changes, for example FR-D1, NFR-3. -->

## How it was verified

<!-- Tests added or changed, and any contract tests, browser tests or manual checks run. -->

## Checklist

- [ ] Tests were written first and are named with their requirement IDs
- [ ] No test was weakened, skipped or removed to make it pass
- [ ] If behaviour changed: `docs/spec.md` updated in a separate `spec:` commit
- [ ] If a design decision changed: a decision record added in `docs/adr/`
- [ ] Docker access is still limited to `ps`, `inspect`, `events`, `stats` and `logs`
- [ ] If fixtures changed: regenerated with `scripts/capture-fixtures.mjs`, not edited by hand
- [ ] CI is green
