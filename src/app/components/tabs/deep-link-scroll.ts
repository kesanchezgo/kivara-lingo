/**
 * Bring a deep-linked Settings section into view.
 *
 * Two things make a one-shot `scrollIntoView` useless here, and both were
 * measured on the real Options page:
 *
 *  1. the section's DOM only exists once its accordion is open, and the deep
 *     link opens that accordion in the SAME commit — the first frames report no
 *     target at all, it appears ~150 ms in;
 *  2. when it does appear the panel cannot scroll YET: the accordion's content
 *     is still growing, so `scrollHeight === clientHeight` and the call moves
 *     nothing. The panel only becomes scrollable ~40 ms later.
 *
 * The page therefore asked for a scroll at 171 ms — on the right element,
 * with the right options — and `scrollTop` stayed 0, leaving the row expanded
 * 1261 px below the fold.
 *
 * "In view" is judged against the SCROLL CONTAINER, not the window: the panel
 * is a fixed-height card inside a full-page background, so a row can sit at
 * y=1261 on a 1400 px-tall window and still be clipped by the card. Measuring
 * against the window declares that landed and scrolls nothing.
 *
 * The loop keeps re-asking until the target is inside the container, staying
 * quiet while its own smooth scroll is moving the element (so the animation is
 * not restarted every frame), and gives up inside a budget. The move itself is
 * `scrollInsidePanel`: bounded to `.kvl-scroll`, never the host page.
 */
import { scrollInsidePanel } from './scroll-inside-panel';

export interface ScrollDeps {
  /** `document.getElementById`, injectable so the retry can be unit tested. */
  find: (id: string) => Element | null;
  /** Visible box of the element's scroll container, or null when there is none. */
  containerBoxOf: (target: Element) => { top: number; height: number } | null;
  /** Fallback visible box when nothing scrolls (the window). */
  windowBox: () => { top: number; height: number };
  raf: (cb: () => void) => number;
  cancel: (id: number) => void;
  /** Give up this long after the first attempt. */
  budgetMs: number;
  now: () => number;
  /** Scroll the target inside the panel's own scroller (test seam). */
  scroll: (target: Element, block: 'start') => void;
}

/** Top edge within this many px above the box counts as landed. */
const LANDED_TOLERANCE_PX = 8;

function defaultContainerBox(target: Element): { top: number; height: number } | null {
  let node = target.parentElement;
  while (node && node !== document.documentElement) {
    const style = getComputedStyle(node);
    if (style.overflowY === 'auto' || style.overflowY === 'scroll') {
      return { top: node.getBoundingClientRect().top, height: node.clientHeight };
    }
    node = node.parentElement;
  }
  return null;
}

/**
 * Scroll `#kivara-section-<section>` into view, retrying while the panel cannot
 * scroll yet. Returns a disposer; calling it cancels the pending frame.
 */
export function scrollSectionIntoView(
  section: string,
  overrides: Partial<ScrollDeps> = {},
): () => void {
  const deps: ScrollDeps = {
    find: (id) => document.getElementById(id),
    containerBoxOf: defaultContainerBox,
    windowBox: () => ({ top: 0, height: window.innerHeight }),
    raf: (cb) => window.requestAnimationFrame(cb),
    cancel: (id) => window.cancelAnimationFrame(id),
    budgetMs: 1200,
    now: () => performance.now(),
    scroll: (target, block) => scrollInsidePanel(target as HTMLElement, block),
    ...overrides,
  };

  const startedAt = deps.now();
  let handle = 0;
  let stopped = false;
  /** Last top we asked about: equal again means the request moved nothing. */
  let lastTop: number | undefined;

  const attempt = (): void => {
    if (stopped) return;
    const target = deps.find(`kivara-section-${section}`);
    if (target) {
      const top = Math.round(target.getBoundingClientRect().top);
      const box = deps.containerBoxOf(target) ?? deps.windowBox();
      const landed = top >= box.top - LANDED_TOLERANCE_PX && top < box.top + box.height;
      if (landed) return;
      // Only re-ask when the previous request changed nothing: a smooth scroll
      // in flight is already moving it, and re-asking restarts the animation.
      if (top === lastTop) deps.scroll(target, 'start');
      lastTop = top;
    }
    if (deps.now() - startedAt > deps.budgetMs) return;
    handle = deps.raf(attempt);
  };

  handle = deps.raf(attempt);
  return () => {
    stopped = true;
    deps.cancel(handle);
  };
}
