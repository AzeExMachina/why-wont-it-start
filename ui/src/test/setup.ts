import '@testing-library/jest-dom/vitest';
import 'vitest-canvas-mock';
import { cleanup } from '@testing-library/react';
import { afterEach, expect, vi } from 'vitest';
import * as axeMatchers from 'vitest-axe/matchers';
// Brings the package's declaration of the global `__ddMuiV6Themes` into scope.
import type {} from '@docker/docker-mui-theme';

expect.extend(axeMatchers);

// vitest-axe 0.1.0 declares its matcher on the global `Vi` namespace, which
// current Vitest no longer reads, so the type is declared here instead.
declare module 'vitest' {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- merging requires Vitest's exact type parameters
  interface Matchers<R, T> {
    toHaveNoViolations(): R;
  }
}

// Testing Library only cleans up on its own when Vitest globals are enabled.
afterEach(() => {
  cleanup();
});

// Testing Library moves fake timers in its async steps only when it finds a `jest` global, which Vitest doesn't
// define; without this, a user-event call under vi.useFakeTimers() waits forever.
(globalThis as Record<string, unknown>).jest = { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) };

// jsdom lays nothing out, so it has no ResizeObserver and no Element.scrollIntoView, which Docker Desktop's Chromium
// has. These stand-ins report no size and scroll nothing; a test that needs a size stubs its own (MapView.test.tsx).
// Tests in the node environment have no DOM at all, and need neither.
if (typeof Element === 'function') {
  if (typeof (globalThis as Partial<typeof globalThis>).ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class ResizeObserverStandIn implements ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
  }
  if (typeof (Element.prototype as Partial<Element>).scrollIntoView !== 'function') {
    Element.prototype.scrollIntoView = function scrollIntoView(): void {};
  }
}

// Docker Desktop injects the theme options that DockerMuiV6ThemeProvider reads
// into the extension's page. Tests run without Docker Desktop, so they get a
// stand-in with MUI's default light and dark palettes (ADR-0010).
globalThis.__ddMuiV6Themes = {
  light: { palette: { mode: 'light' } },
  dark: { palette: { mode: 'dark' } },
};
