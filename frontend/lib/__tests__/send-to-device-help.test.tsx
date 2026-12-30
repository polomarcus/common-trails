// @vitest-environment jsdom
/**
 * « Put the route on my watch or GPS »: the file first, then the steps of one
 * brand. Drives the real dialog and checks that every step it can show exists
 * in both languages.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import SendToDeviceHelp, { BRANDS, stepKeys } from '@/components/planner/SendToDeviceHelp';
import { I18nProvider } from '@/lib/i18n';
import fr from '@/lib/translations/fr';
import en from '@/lib/translations/en';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

describe('SendToDeviceHelp', () => {
  let container: HTMLDivElement;
  let opener: HTMLButtonElement;
  let root: Root;
  const onDownload = vi.fn();
  const onClose = vi.fn();

  beforeEach(async () => {
    vi.clearAllMocks();
    opener = document.createElement('button');
    container = document.createElement('div');
    document.body.append(opener, container);
    root = createRoot(container);
    await act(async () => {
      root.render(
        <I18nProvider>
          <SendToDeviceHelp onDownload={onDownload} onClose={onClose} returnFocusTo={() => opener} />
        </I18nProvider>,
      );
    });
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    opener.remove();
  });

  const get = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
  const click = (id: string) => act(() => get(id).click());

  it('is a named dialog that takes the focus and gives it back', () => {
    const dialog = get('send-to-device');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toBe(fr['planner.device.title']);
    expect(dialog.contains(document.activeElement)).toBe(true);
    act(() => root.unmount());
    expect(document.activeElement).toBe(opener);
    root = createRoot(container);
  });

  it('closes with Escape, the cross and a click outside, not with a click inside', () => {
    act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(onClose).toHaveBeenCalledTimes(1);
    click('send-to-device-close');
    expect(onClose).toHaveBeenCalledTimes(2);
    click('send-to-device-garmin');
    expect(onClose).toHaveBeenCalledTimes(2);
    click('send-to-device');
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('downloads the file with the function given, and stays open', () => {
    click('send-to-device-gpx');
    expect(onDownload).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows no steps before a brand is chosen, then those of the brand', () => {
    expect(get('send-to-device-steps')).toBeNull();
    for (const brand of BRANDS) {
      click(`send-to-device-${brand.id}`);
      expect(get(`send-to-device-${brand.id}`).getAttribute('aria-pressed')).toBe('true');
      expect(container.querySelectorAll('[aria-pressed="true"]')).toHaveLength(1);
      const shown = Array.from(get('send-to-device-steps').querySelectorAll('li'), (li) => li.textContent);
      expect(shown).toEqual(brand.blocks.flatMap((block) => stepKeys(brand, block)).map((key) => (fr as Record<string, string>)[key]));
    }
  });

  it('links to the maker’s help, and says when it is in English', () => {
    click('send-to-device-coros');
    expect(get('send-to-device-help').textContent).toBe(fr['planner.device.helpEnglish']);
    click('send-to-device-polar');
    expect(get('send-to-device-help').textContent).toBe(fr['planner.device.help']);
    expect(get('send-to-device-help').getAttribute('href')).toBe('https://support.polar.com/fr/how-to-import-route');
    expect(get('send-to-device-help').getAttribute('rel')).toContain('noopener');
  });

  it('has every step, heading and note in French and in English', () => {
    for (const texts of [fr, en] as Record<string, string>[]) {
      const used = BRANDS.flatMap((brand) => [
        ...(brand.note ? [`planner.device.${brand.id}.note`] : []),
        ...brand.blocks.flatMap((block) => [`planner.device.on.${block.heading}`, ...stepKeys(brand, block)]),
      ]);
      for (const key of used) expect(texts[key], key).toBeTruthy();
      // And no step written but never shown.
      const steps = Object.keys(texts).filter((key) => /^planner\.device\..+\.s\d+$/.test(key));
      expect(steps.filter((key) => !used.includes(key))).toEqual([]);
    }
  });
});
