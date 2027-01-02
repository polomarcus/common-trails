import { useEffect, type RefObject } from 'react';

/** Less than this is the address bar of the browser on the move, not a keyboard. */
const KEYBOARD_MIN_PX = 120;

/**
 * How much of the bottom of its frame the on-screen keyboard covers, kept in `--keyboard`
 * on the element. A phone draws its keyboard over the page without telling the layout: what
 * sits at the bottom, like the button under the field being typed in, goes behind it.
 */
export function useKeyboardInset(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    let last = 0;
    const update = () => {
      const element = ref.current;
      if (!element) return;
      const bottom = element.offsetParent?.getBoundingClientRect().bottom ?? window.innerHeight; // none: fixed on the screen
      // Zoomed in with two fingers: the page is cut too, and there is no keyboard.
      const below = view.scale < 1.05 ? Math.round(bottom - view.offsetTop - view.height) : 0;
      const covered = below > KEYBOARD_MIN_PX ? below : 0;
      if (covered === last) return;
      last = covered;
      element.style.setProperty('--keyboard', `${covered}px`);
      // Little room is left: what sends the form comes before the words above its field.
      const field = document.activeElement;
      if (covered && field instanceof HTMLInputElement && element.contains(field)) {
        field.form?.querySelector('[type="submit"]')?.scrollIntoView({ block: 'nearest' });
      }
    };
    update();
    view.addEventListener('resize', update);
    view.addEventListener('scroll', update);
    return () => {
      view.removeEventListener('resize', update);
      view.removeEventListener('scroll', update);
    };
  }, [ref]);
}
