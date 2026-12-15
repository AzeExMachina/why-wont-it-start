// Docker Desktop injects the theme options that DockerMuiV6ThemeProvider reads (window.__ddMuiV6Themes) into the
// extension's page. Outside Docker Desktop, in fake mode and in the tests, these stand in for them: MUI's default light
// and dark palettes (spec §6, ADR-0010).
// Brings the package's declaration of the global `__ddMuiV6Themes` into scope.
import type {} from '@docker/docker-mui-theme';

/** Defines the stand-in theme options, unless Docker Desktop has injected its own. */
export function defineStandInTheme(): void {
  if (globalThis.__ddMuiV6Themes !== undefined) return;
  globalThis.__ddMuiV6Themes = {
    light: { palette: { mode: 'light' } },
    dark: { palette: { mode: 'dark' } },
  };
}
