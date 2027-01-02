// @vitest-environment jsdom
/**
 * The keyboard of a phone covers the bottom of the page without telling the layout:
 * the planner reads it from `visualViewport`, and keeps the button to press above it.
 */
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeyboardInset } from '@/hooks/useKeyboardInset';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Panel() {
  const panel = useRef<HTMLElement>(null);
  useKeyboardInset(panel);
  return <section ref={panel}><form><input /><button type="submit">ok</button></form></section>;
}

/** A page of 600 px, whole on screen. */
const view = Object.assign(new EventTarget(), { height: 600, offsetTop: 0, scale: 1 });
const screen = (change: Partial<{ height: number; offsetTop: number; scale: number }>, event = 'resize') => {
  Object.assign(view, change);
  view.dispatchEvent(new Event(event));
};
let root: Root;
let brought: string[];
const covered = () => document.querySelector('section')!.style.getPropertyValue('--keyboard') || '0px';

beforeEach(() => {
  Object.assign(view, { height: 600, offsetTop: 0, scale: 1 });
  vi.stubGlobal('visualViewport', view);
  const frame = document.body.appendChild(document.createElement('div'));
  frame.getBoundingClientRect = () => ({ bottom: 600 }) as DOMRect;
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get: () => frame });
  brought = [];
  Element.prototype.scrollIntoView = function (this: Element) { brought.push(this.textContent!); };
  root = createRoot(frame);
  act(() => root.render(<Panel />));
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  delete (HTMLElement.prototype as { offsetParent?: unknown }).offsetParent;
  delete (Element.prototype as Partial<Element>).scrollIntoView;
  vi.unstubAllGlobals();
});

describe('useKeyboardInset', () => {
  it('says how much the keyboard covers, and nothing once it is closed', () => {
    expect(covered()).toBe('0px');
    screen({ height: 340 });
    expect(covered()).toBe('260px');
    // The browser slid the page up to show the field: less of its bottom is covered.
    screen({ offsetTop: 50 }, 'scroll');
    expect(covered()).toBe('210px');
    screen({ height: 600, offsetTop: 0 });
    expect(covered()).toBe('0px');
  });

  it('is not fooled by the address bar, nor by a page zoomed in with two fingers', () => {
    screen({ height: 520 });
    expect(covered()).toBe('0px');
    screen({ height: 300, scale: 2 });
    expect(covered()).toBe('0px');
  });

  it('brings back the button of the form being typed in, and only then', () => {
    screen({ height: 340 });
    expect(brought).toEqual([]);
    screen({ height: 600 });
    document.querySelector('input')!.focus();
    screen({ height: 340 });
    expect(brought).toEqual(['ok']);
  });
});
