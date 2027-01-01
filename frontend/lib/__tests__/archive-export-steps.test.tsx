// @vitest-environment jsdom
/**
 * The full-archive steps quote the buttons of Strava and Garmin — REAL /strava page +
 * I18nProvider, in both languages. The labels are written out here on purpose, as read
 * on 2027-01-01 in the official help pages:
 *   Strava  https://support.strava.com/fr/articles/15401919 (and /en-us/)
 *   Garmin  https://support.garmin.com/fr-FR/?faq=W1TvTPW8JZ6LfJSfK512Q8 (and /en-US/)
 * If a site renames a button, re-read its help page, then change the copy AND this file.
 */
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
    React.createElement('a', { href, ...rest }, children),
}));

import StravaPage from '@/app/strava/page';
import { I18nProvider } from '@/lib/i18n';
import fr from '@/lib/translations/fr';
import en from '@/lib/translations/en';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const OFFICIAL = {
  fr: {
    strava: ['strava.com', "pas dans l'appli", '« Paramètres »', '« Mon compte »',
      '« Télécharger votre compte »', '« Démarrer »', '« Demander le téléchargement »'],
    garmin: ['garmin.com', '« Gestion des données »', '« Exporter vos données »',
      "« Demander l'export des données »", '48 heures', '30 jours'],
    garminUrl: 'https://www.garmin.com/fr-FR/account/datamanagement/exportdata',
    oneRide: { strava: ['« Exporter au format GPX »', "« Exporter l'original »"], garmin: ['« Exporter en GPX »'] },
  },
  en: {
    strava: ['strava.com', 'not in the app', '"Settings"', '"My Account"',
      '"Download your account"', '"Get Started"', '"Request download"'],
    garmin: ['garmin.com', '"Account Data Management"', '"Export Your Data"',
      '"Request Data Export"', '48 hours', '30 days'],
    garminUrl: 'https://www.garmin.com/en-US/account/datamanagement/exportdata',
    oneRide: { strava: ['"Export GPX"', '"Export Original"'], garmin: ['"Export to GPX"'] },
  },
} as const;
const DICT: Record<'fr' | 'en', Record<string, string>> = { fr, en };

/** Every label is there, in the order the rider meets it. */
function expectInOrder(text: string, labels: readonly string[]) {
  let from = 0;
  for (const label of labels) {
    const at = text.indexOf(label, from);
    expect(at, `${label} missing or out of order in: ${text}`).toBeGreaterThanOrEqual(0);
    from = at + label.length;
  }
}

describe.each(['fr', 'en'] as const)('full-archive steps match the official help (%s)', (locale) => {
  let host: HTMLDivElement;
  let root: Root;
  const q = (sel: string) => host.querySelector<HTMLElement>(sel)!;

  beforeEach(async () => {
    localStorage.clear();
    localStorage.setItem('ct_locale', locale);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root.render(React.createElement(I18nProvider, null, React.createElement(StravaPage)));
    });
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    localStorage.clear();
  });

  it('Strava: same buttons, and the link opens the page that has them', () => {
    const steps = q('[data-testid="archive-steps"]');
    expectInOrder(steps.textContent ?? '', OFFICIAL[locale].strava);
    expect(steps.querySelector('a')!.getAttribute('href')).toBe('https://www.strava.com/account');
    expect(q('[data-testid="archive-export-link"]').getAttribute('href')).toBe('https://www.strava.com/account');
  });

  it('Garmin: same buttons and delay, and the link opens the page in the same language', () => {
    expectInOrder(q('[data-testid="archive-garmin-help"] p').textContent ?? '', OFFICIAL[locale].garmin);
    expect(q('[data-testid="garmin-help-export-link"]').getAttribute('href')).toBe(OFFICIAL[locale].garminUrl);
  });

  it('a single ride: same export buttons', () => {
    expectInOrder(DICT[locale]['strava.quick.strava.s2'], OFFICIAL[locale].oneRide.strava);
    expectInOrder(DICT[locale]['strava.quick.garmin.s2'], OFFICIAL[locale].oneRide.garmin);
  });
});
