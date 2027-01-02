/** A `ref` for what a tap has just opened: it may be below the edge of its panel. */
export const bringIntoView = (el: HTMLElement | null) => { el?.scrollIntoView?.({ block: 'nearest' }); };
