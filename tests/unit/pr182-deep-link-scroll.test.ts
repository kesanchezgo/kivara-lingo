/**
 * PR #182 — the deep link must actually bring the section into view.
 *
 * `SettingsTab` opened the accordion and scrolled on the NEXT frame with
 * `getElementById(...)?.scrollIntoView(...)`. On the real Options page that call
 * happens at 171 ms, on the right element, with the right options — and it
 * scrolls nothing, because at that moment the panel cannot scroll yet
 * (`scrollHeight === clientHeight` while the accordion's content grows; it only
 * becomes scrollable ~213 ms in). Result: the page opened on the right tab, row
 * expanded, 1261 px below the fold, `scrollTop` 0.
 *
 * `scrollSectionIntoView` therefore retries until the target is IN VIEW, staying
 * quiet while its own smooth scroll is moving it, and gives up inside a budget.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { scrollSectionIntoView, type ScrollDeps } from '../../src/app/components/tabs/deep-link-scroll';

/**
 * A frame-clock harness. `tops` is the scripted top position per frame: the
 * element's real geometry, including the window where scrolling does nothing
 * because the container is not scrollable yet, is expressed by repeating a
 * value. A call "sticks" by advancing the script one step.
 */
function harness(opts: {
  /** Frames before the target exists at all (`null`). */
  appearsAt: number;
  /** Top positions to walk through; the last value repeats forever. */
  tops: number[];
  /** Frames where a scroll call moves nothing (container not scrollable yet). */
  deadFrames?: number;
  viewportHeight?: number;
  budgetMs?: number;
}) {
  const { appearsAt, tops, deadFrames = 0, viewportHeight = 751, budgetMs = 2000 } = opts;
  const queue: (() => void)[] = [];
  const calls: string[] = [];
  let frame = 0;
  let clock = 0;
  let step = 0;
  /** Inside the dead window a call is accepted but nothing moves. */
  let deadLeft = deadFrames;

  const target = {
    getBoundingClientRect: () => ({ top: tops[Math.min(step, tops.length - 1)] }),
  } as unknown as Element;

  const deps: Partial<ScrollDeps> = {
    containerBoxOf: () => ({ top: 246, height: viewportHeight }),
    // The real window is taller than the panel card, so a window-based test
    // would call the row 'in view' while the card still clips it.
    windowBox: () => ({ top: 0, height: 2000 }),
    find: () => (frame >= appearsAt ? target : null),
    // The panel-scoped move is injected here: `scrollIntoView` is gone from
    // the production path, so the harness owns the "did it stick?" simulation.
    scroll: (_target, block) => {
      calls.push(block);
      if (deadLeft > 0) {
        deadLeft -= 1;
        return; // not scrollable yet: the call changes nothing
      }
      if (step < tops.length - 1) step += 1;
    },
    raf: (cb) => {
      queue.push(cb);
      return queue.length;
    },
    cancel: (id) => {
      queue[id - 1] = () => {};
    },
    budgetMs,
    now: () => clock,
  };

  const pump = (frames = 1) => {
    for (let i = 0; i < frames; i += 1) {
      frame += 1;
      clock += 16;
      const cb = queue.shift();
      cb?.();
    }
  };
  return { deps, calls, pump, queue };
}

describe('PR #182 · scrollSectionIntoView', () => {
  it('keeps asking until the panel can actually scroll, then lands', () => {
    // Target shows up at 8 frames; the first 5 requests do nothing, like the
    // ~40 ms window where the accordion's content is still growing.
    const h = harness({ appearsAt: 8, tops: [1261, 310], deadFrames: 5 });

    scrollSectionIntoView('perm', h.deps);
    h.pump(6);
    expect(h.calls, 'nothing to scroll while the target is absent').toEqual([]);

    h.pump(30);
    expect(
      h.calls.length,
      'one request per dead frame, plus the one that finally stuck',
    ).toBeGreaterThanOrEqual(6);
    expect(h.calls[0], 'same call shape as before').toBe('start');

    // It landed: no further requests, and no frame callback left behind.
    const settled = h.calls.length;
    h.pump(30);
    expect(h.calls.length, 'quiet once in view').toBe(settled);
    expect(h.queue.length, 'loop finished').toBe(0);
  });

  it('stops once the target is in view', () => {
    const h = harness({ appearsAt: 0, tops: [1261, 310], deadFrames: 2 });
    scrollSectionIntoView('perm', h.deps);
    h.pump(30);

    const settled = h.calls.length;
    h.pump(30);
    expect(h.calls.length, 'no more requests after it landed').toBe(settled);
  });

  it('keeps quiet while its own smooth scroll is moving the element', () => {
    // 300 → 280 → 260 ... each frame a different position: a scroll in flight.
    const h = harness({ appearsAt: 0, tops: [1261, 300, 280, 260, 240] });
    scrollSectionIntoView('perm', h.deps);
    h.pump(20);
    // One request to start it, then no re-asking while it moves.
    expect(h.calls.length, 'the animation is not restarted every frame').toBeLessThanOrEqual(2);
  });

  it('gives up inside the budget when nothing can move it', () => {
    const h = harness({ appearsAt: 0, tops: [1261], deadFrames: 9999, budgetMs: 100 });
    scrollSectionIntoView('perm', h.deps);
    h.pump(60);
    expect(h.queue.length, 'no frame callback left behind').toBe(0);
    expect(h.calls.length, 'bounded, not endless').toBeLessThan(15);
  });

  it('stops on dispose', () => {
    const h = harness({ appearsAt: 0, tops: [1261, 310] });
    const stop = scrollSectionIntoView('perm', h.deps);
    h.pump(1);
    stop();
    const settled = h.calls.length;
    h.pump(20);
    expect(h.calls.length).toBe(settled);
  });

  it('is wired into SettingsTab, which no longer scrolls by hand', () => {
    const src = readFileSync(
      path.resolve(process.cwd(), 'src/app/components/tabs/SettingsTab.tsx'),
      'utf8',
    );
    expect(src, 'uses the retrying helper').toContain('scrollSectionIntoView(');
    expect(src, 'and not the one-shot call that scrolled nothing').not.toMatch(/\.scrollIntoView\(/);
  });
});
