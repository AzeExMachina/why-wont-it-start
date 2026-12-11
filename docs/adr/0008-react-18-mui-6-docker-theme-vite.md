# 0008. React 18, MUI v6, the Docker theme and Vite

- Status: Accepted
- Date: 2026-12-11
- Related: NFR-4, NFR-8, spec §9

## Context

Docker Desktop's own UI is written in React with Material UI. Docker publishes an official MUI theme for extensions, `@docker/docker-mui-theme`, which recommends `DockerMuiV6ThemeProvider` because Docker Desktop primarily supports MUI v6 (with legacy v5 support). Docker's design guidelines ask extensions to look like part of Docker Desktop and to work in light and dark mode; other UI frameworks are possible but mean replicating Docker's look by hand and following every theme change.

Docker Desktop loads an extension's UI from a folder inside the image (`/ui` in `metadata.json`), so asset paths must be relative.

## Decision

- **React 18** with **TypeScript** in strict mode.
- **MUI v6** inside `DockerMuiV6ThemeProvider`, with `CssBaseline`.
- **Vite** as the build tool, configured with `base: './'`, `build.outDir: 'build'`, and the dev server on port 3000 with `strictPort` (the port the hot-reload command points at).
- **Vitest** with jsdom and Testing Library for unit and component tests; **Playwright** for browser end-to-end tests.

## Alternatives considered

- **React 19.** Newer, but the Docker theme package's support for it is uncertain and it adds nothing the extension needs. Revisit when the theme declares support.
- **Another UI kit or plain CSS.** Docker advises against it for the reasons above.
- **Create React App or webpack.** CRA is no longer maintained; Vite is faster and integrates with Vitest.

## Consequences

- The extension matches Docker Desktop's look, including dark mode, with little effort.
- Versions are pinned to what the theme supports; peer-dependency conflicts are resolved toward the theme's requirements and noted in `CONTRIBUTING.md`.
- Revisit when the Docker theme supports newer MUI or React versions.
