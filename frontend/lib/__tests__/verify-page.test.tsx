// @vitest-environment jsdom
/** The page behind the emailed link: an expired link must not lose where the visitor was going. */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const pushed: string[] = [];
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: (url: string) => { pushed.push(url); } }) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => React.createElement('a', { href, ...rest }, children),
}));

import VerifyMagicLinkPage from '@/app/auth/verify/page';
import { I18nProvider } from '@/lib/i18n';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const open = async (search: string, status: number) => {
  window.history.replaceState(null, '', `/auth/verify${search}`);
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify(status === 200 ? { user_id: 'u-1' } : { detail: 'expired' }), { status }));
  root = createRoot(container);
  await act(async () => { root.render(<I18nProvider><VerifyMagicLinkPage /></I18nProvider>); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};
const retry = () => container.querySelector('[data-testid="verify-back-home"]')?.getAttribute('href');

beforeEach(() => { pushed.length = 0; localStorage.clear(); container = document.createElement('div'); document.body.append(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

it('goes where the link says', async () => {
  await open(`?token=t&redirect=${encodeURIComponent('/map?tracer=1')}`, 200);
  expect(pushed).toEqual(['/map?tracer=1']);
});

it('an expired link: the next one leads to the same place', async () => {
  await open(`?token=t&redirect=${encodeURIComponent('/map?tracer=1')}`, 401);
  expect(retry()).toBe(`/?redirect=${encodeURIComponent('/map?tracer=1')}`);
});

it('an expired link that led nowhere in particular goes home', async () => {
  await open('?token=t', 401);
  expect(retry()).toBe('/');
});
