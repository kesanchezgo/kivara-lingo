/**
 * Pins two content-script fixes from the post-61bf3e2 review.
 *
 *  1. ShadowHost.mount applies `all: initial` BEFORE the positional styles.
 *     It used to be the LAST assignment, and the shorthand wiped every
 *     non-inherited property below it: the host mounted `position: static`,
 *     `z-index: auto`, `pointer-events: auto` (measured on a real page
 *     through getComputedStyle). Nothing overlaid the video, which is why
 *     the closed-root overlay guard never engaged.
 *
 *  2. The intercepted adapter's poll survives `showNativeSubtitles()`.
 *     App.tsx toggles native captions with Alt+C. The old handler called
 *     `stopPolling()`, and the adapter has no re-arm path, so the interval
 *     went to zero and the overlay froze on its first subtitle — while
 *     the video kept playing.
 *
 * Neither case can live in a DOM assertion alone for 2 (the timer is the
 * contract), so the poll check is a timer-count assertion: the interval
 * must remain armed through the cycle.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { ShadowHost } from '../../src/content/shadow-host';
import { createInterceptedAdapter } from '../../src/content/platform-adapters/intercepted-adapter';

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('ShadowHost.mount', () => {
  it('mounts the overlay host so it actually overlays the page', () => {
    const host = ShadowHost.mount(document.body, { isOverlay: true });
    const el = host.hostElement;
    // The failure this pins: these read `static` / `auto` / `auto` before
    // `all: initial` was moved above the block.
    expect(el.style.position).toBe('absolute');
    expect(el.style.zIndex).toBe('2147483647');
    expect(el.style.left).toBe('0px');
    expect(el.style.top).toBe('0px');
    expect(el.style.width).toBe('100%');
    expect(el.style.height).toBe('100%');
  });

  it('mounts the main host fixed, zero-height, click-through', () => {
    const main = ShadowHost.mount(document.body);
    const el = main.hostElement;
    expect(el.style.position).toBe('fixed');
    expect(el.style.height).toBe('0px');
    expect(el.style.pointerEvents).toBe('none');
    expect(el.style.zIndex).toBe('2147483647');
  });

  /**
   * The other half of the same shorthand: `all: initial` is INLINE, so it also
   * beats the `font-family` declared on `:host` above it and resets the host's
   * own stack to the UA default (a serif face). Anything that merely inherits —
   * nodes with no `.kvl-ui` and no font utility of their own, which is exactly
   * PlayerTopBar and LanguageMismatchNotice — then renders in Times. The stack
   * has to be re-declared BELOW the host, and form controls need naming too:
   * the UA stylesheet gives them their own `font:` shorthand, so they never
   * inherit it from a parent.
   */
  it('keeps the Kivara font stack below the host, where `all: initial` cannot reach', () => {
    const { hostElement, shadowRoot, reactRoot } = ShadowHost.mount(document.body);
    expect(hostElement.style.all).toBe('initial');

    const button = document.createElement('button');
    const label = document.createElement('span');
    button.appendChild(label);
    reactRoot.appendChild(button);

    for (const node of [reactRoot, button, label]) {
      const where = node.tagName.toLowerCase();
      const family = getComputedStyle(node).fontFamily;
      expect(family, `${where} lost the Kivara stack`).toContain('Kivara Inter');
      expect(family, `${where} fell back to the UA default font`).not.toBe('initial');
    }

    // None of those nodes carries `.kvl-ui`, so it is this rule — declared in
    // the baseline stylesheet, below `:host` — that hands them the stack.
    const baseline = shadowRoot.querySelector('style[data-kivara-lingo="baseline"]');
    expect(baseline?.textContent).toContain('font-family: var(--kvl-font-sans)');
  });
});

describe('the intercepted adapter poll survives native-subtitle toggles', () => {
  it('keeps the poll interval armed through hide→show cycles', () => {
    vi.useFakeTimers();
    const adapter = createInterceptedAdapter({
      platform: 'netflix',
      hideNativeCss: '.watch-video--player-view + div',
      getVideo: () => null,
    });

    expect(vi.getTimerCount(), 'the poll interval never started').toBeGreaterThan(0);

    // App.tsx toggles native captions with Alt+C: show → hide → show.
    // The regression was `showNative()` calling `stopPolling()`, which
    // cleared the interval and never re-armed it, so subsequent cues
    // never reached the overlay.
    adapter.hideNativeSubtitles();
    adapter.showNativeSubtitles();
    adapter.hideNativeSubtitles();
    adapter.showNativeSubtitles();

    expect(vi.getTimerCount(), 'the poll interval was cleared and never re-armed').toBeGreaterThan(0);

    // destroy() is the ONE place the timer is allowed to go — the
    // complement of this pin.
    adapter.destroy?.();
    expect(vi.getTimerCount()).toBe(0);
  });
});
