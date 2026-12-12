# 0010. Stand in for Docker Desktop's theme options outside Docker Desktop

- Status: Accepted
- Date: 2026-12-12
- Related: NFR-4, spec §6; ADR-0005, ADR-0006, ADR-0008

## Context

[ADR-0008](0008-react-18-mui-6-docker-theme-vite.md) wraps the app in `DockerMuiV6ThemeProvider` from `@docker/docker-mui-theme`. The package (0.0.13) ships no theme values. The provider reads light and dark MUI `ThemeOptions` from a global, `window.__ddMuiV6Themes`, that Docker Desktop injects into the extension's page. When the global is missing, the provider throws `TypeError: Cannot read properties of undefined (reading 'light')` and nothing renders.

Three places run the UI without Docker Desktop:
- unit and component tests in jsdom (every test that renders `App`);
- the Vite dev server in a normal browser, which spec §6 and the testing strategy promise in fake mode (`?fake=<set>`);
- the Playwright end-to-end tests, which use that fake mode (roadmap 4.1).

Docker's real theme options can only be read from a running Docker Desktop (the extension's DevTools). A JSON copy would lose any function-valued style overrides, and the values can change with each Docker Desktop release.

## Decision

1. `App` always renders inside `DockerMuiV6ThemeProvider` with `CssBaseline`, as ADR-0008 says. There is no fallback branch in `App`, so inside Docker Desktop the real theme is the only path.
2. Wherever the UI runs without Docker Desktop, whatever starts it defines `window.__ddMuiV6Themes` first, with a stand-in: MUI's default light and dark palettes. An existing value is never overwritten.
   - **Tests:** `ui/src/test/setup.ts` defines the stand-in for every test. A test that must show the app really uses the injected options (the NFR-4 test in `App.test.tsx`) replaces it with distinctive values through `vi.stubGlobal` and checks that `CssBaseline` applied them.
   - **Normal browser and Playwright:** `main.tsx` defines the stand-in when the global is undefined, together with the fake gateway selection in roadmap 4.1. The stand-in then moves from `setup.ts` to a module that both use.
3. Tests don't mock `@docker/docker-mui-theme`.

## Alternatives considered

- **A fallback theme inside `App`** (use MUI's `ThemeProvider` when the global is missing). This adds a code path that never runs inside Docker Desktop, and the tests would cover the fallback instead of the Docker path.
- **Record Docker Desktop's real theme options as a fixture.** Closer to what users see, but the recording is manual and outside `capture-fixtures.mjs`, it loses function-valued overrides, and it goes stale with Docker Desktop releases. jsdom can't check colour contrast anyway. Worth revisiting if Playwright should check contrast against Docker's real colours.
- **Mock `@docker/docker-mui-theme` in tests.** This hides whether `App` uses the provider correctly, and it doesn't help the browser or Playwright.

## Consequences

- Inside Docker Desktop nothing changes: the app uses Docker's theme in light and dark mode.
- Tests prove that the app takes its theme from what Docker Desktop injects and applies it with `CssBaseline`. They can't prove Docker's actual colours or their contrast. The NFR-4 row of the manual acceptance checklist (both Docker Desktop themes) covers that.
- Until roadmap 4.1, the dev server renders only inside Docker Desktop (the hot-reload loop, roadmap 0.5). A normal browser shows a blank page with the error above.
- If a later version of the package ships its own default values, or changes the name or shape of the global, this record is revisited.
- Spec §6 gets one line: outside Docker Desktop the app also defines the stand-in theme options (separate `spec:` commit once this record is accepted).
