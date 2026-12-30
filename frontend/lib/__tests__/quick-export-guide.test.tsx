// @vitest-environment jsdom
/**
 * The contribution page leads with the two-minute path (a few recent rides,
 * per platform) instead of the days-long full archive. Drives the REAL
 * QuickExportGuide and checks every step it can show is translated.
 */
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { describe, it, expect, afterEach } from 'vitest';

import QuickExportGuide, {
  QUICK_EXPORT_PLATFORMS,
  QUICK_EXPORT_STEPS,
} from '@/components/QuickExportGuide';
import { I18nProvider } from '@/lib/i18n';
import fr from '@/lib/translations/fr';
import en from '@/lib/translations/en';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

describe('QuickExportGuide', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  const mount = async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(React.createElement(I18nProvider, null, React.createElement(QuickExportGuide)));
    });
  };
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    container?.remove();
  });

  const steps = () =>
    Array.from(container.querySelectorAll('[data-testid="quick-export-steps"] li')).map((li) => li.textContent);
  const tab = (p: string) => container.querySelector<HTMLButtonElement>(`[data-testid="quick-export-tab-${p}"]`)!;

  it('shows the Strava single-ride steps first', async () => {
    await mount();
    expect(tab('strava').getAttribute('aria-selected')).toBe('true');
    expect(steps()).toHaveLength(QUICK_EXPORT_STEPS.strava);
    expect(steps().join(' ')).toContain('strava.com');
  });

  it('switches the steps with the platform tab', async () => {
    await mount();
    act(() => tab('garmin').click());
    expect(tab('garmin').getAttribute('aria-selected')).toBe('true');
    expect(tab('strava').getAttribute('aria-selected')).toBe('false');
    expect(steps()).toHaveLength(QUICK_EXPORT_STEPS.garmin);
    expect(steps().join(' ')).toContain('connect.garmin.com');
  });

  it('has every platform name and step translated in French and English', () => {
    for (const dict of [fr, en] as Record<string, string>[]) {
      for (const p of QUICK_EXPORT_PLATFORMS) {
        expect(dict[`strava.quick.${p}.name`], p).toBeTruthy();
        for (let i = 1; i <= QUICK_EXPORT_STEPS[p]; i++) {
          expect(dict[`strava.quick.${p}.s${i}`], `${p} step ${i}`).toBeTruthy();
        }
        // No step beyond the declared count is left orphaned.
        expect(dict[`strava.quick.${p}.s${QUICK_EXPORT_STEPS[p] + 1}`]).toBeUndefined();
      }
    }
  });
});
