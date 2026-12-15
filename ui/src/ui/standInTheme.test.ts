// The theme options that stand in for Docker Desktop's outside it (spec §6, ADR-0010): fake mode in a normal browser,
// the browser e2e tests and the component tests define them before rendering.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineStandInTheme } from './standInTheme';

describe('defineStandInTheme', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("[§6] outside Docker Desktop, defines stand-in theme options: MUI's default light and dark palettes", () => {
    vi.stubGlobal('__ddMuiV6Themes', undefined);

    defineStandInTheme();

    expect(globalThis.__ddMuiV6Themes).toEqual({
      light: { palette: { mode: 'light' } },
      dark: { palette: { mode: 'dark' } },
    });
  });

  it('[§6] never overwrites the theme options Docker Desktop injected', () => {
    const injected = {
      light: { palette: { mode: 'light' as const, background: { default: '#f4f4f6' } } },
      dark: { palette: { mode: 'dark' as const, background: { default: '#1e1f24' } } },
    };
    vi.stubGlobal('__ddMuiV6Themes', injected);

    defineStandInTheme();

    expect(globalThis.__ddMuiV6Themes).toBe(injected);
    expect(globalThis.__ddMuiV6Themes).toEqual({
      light: { palette: { mode: 'light', background: { default: '#f4f4f6' } } },
      dark: { palette: { mode: 'dark', background: { default: '#1e1f24' } } },
    });
  });
});
