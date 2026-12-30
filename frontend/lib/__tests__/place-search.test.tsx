// @vitest-environment jsdom
/** The place search of the map, with the keyboard of a phone (no arrow keys). */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import PlaceSearch from '@/components/PlaceSearch';
import { I18nProvider } from '@/lib/i18n';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => vi.unstubAllGlobals());

it('"Search" on the keyboard goes to the first place found', async () => {
  const place = (name: string, coordinates: [number, number]) => ({ geometry: { coordinates }, properties: { name } });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ features: [place('Un', [1, 41]), place('Deux', [2, 42])] }))));
  const onSelect = vi.fn();
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  await act(async () => { root.render(<I18nProvider><PlaceSearch onSelect={onSelect} /></I18nProvider>); });
  const input = container.querySelector('input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'un lieu');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await vi.waitFor(() => expect(container.querySelector('[data-testid="place-search-results"]')).not.toBeNull(), { timeout: 2000 });
  await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  expect(onSelect).toHaveBeenCalledWith(1, 41, expect.stringContaining('Un'));
  await act(async () => root.unmount());
});
