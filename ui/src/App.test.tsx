import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import App from './App';

describe('App', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it(`[FR-P4] always shows the header "Why won't it start?"`, () => {
    render(<App />);

    expect(
      screen.getByRole('heading', { level: 1, name: "Why won't it start?" }),
    ).toBeVisible();
  });

  it('[NFR-4] renders inside the Docker MUI theme without accessibility violations', async () => {
    // Docker Desktop injects these theme options into the extension's page.
    // A distinctive background shows that the app took its theme from them.
    vi.stubGlobal('__ddMuiV6Themes', {
      light: { palette: { mode: 'light', background: { default: '#f4f4f6' } } },
      dark: { palette: { mode: 'dark', background: { default: '#1e1f24' } } },
    });

    const { container } = render(<App />);

    expect(document.body).toHaveStyle({ backgroundColor: '#f4f4f6' });
    expect(await axe(container)).toHaveNoViolations();
  });
});
