// @vitest-environment jsdom
/**
 * The home and method pages link to the project's Instagram account — REAL pages +
 * I18nProvider, map and navigation faked. The address is written out here on purpose:
 * a typo in the constant would send visitors to somebody else's account.
 */
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
    React.createElement('a', { href, ...rest }, children),
}));
vi.mock('next/dynamic', () => ({ default: () => () => null }));
vi.mock('@/components/TopNav', () => ({ default: () => null }));
vi.mock('@/components/PlaceSearch', () => ({ default: () => null }));
vi.mock('@/hooks/useTraceNetwork', () => ({ useTraceNetwork: () => ({}) }));
vi.mock('@/lib/maplibre', () => ({ loadMaplibre: () => new Promise(() => {}) }));
vi.mock('@/lib/cdn-cache', async (orig) => ({
  ...(await orig<typeof import('@/lib/cdn-cache')>()),
  fetchCommunityStats: () => new Promise(() => {}),
  getPmtilesUrl: () => new Promise(() => {}),
}));

import HomePage from '@/app/page';
import MethodePage from '@/app/methode/page';
import { I18nProvider } from '@/lib/i18n';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

describe('Instagram link', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it.each([['home', HomePage], ['method', MethodePage]])('%s page links to the account', async (_name, Page) => {
    await act(async () => {
      root.render(React.createElement(I18nProvider, null, React.createElement(Page)));
    });
    const links = host.querySelectorAll<HTMLAnchorElement>('[data-testid="instagram-link"]');
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute('href')).toBe('https://www.instagram.com/chemins.communs/');
    expect(links[0].textContent?.trim()).toBe('Instagram');
    expect(links[0].target).toBe('_blank');
    expect(links[0].rel).toBe('noopener noreferrer');
  });
});
