/**
 * PR #173 — ONE shared MutationObserver for the whole owned-chrome layer.
 *
 * Netflix mounts and removes its controls constantly, and three surfaces watch
 * for that: the tray's native-control probes, the native-popup yield and the
 * skip pill. Four independent observers on `document`-wide mutations meant
 * every DOM tick ran four query sweeps, each scheduling a React render. This
 * module coalesces them: ONE observer, notifications grouped per animation
 * frame and never faster than 150 ms — and it never watches TEXT-NODE
 * mutations, which fire on every player OSD update (the 10 Hz render this
 * PR removes).
 */

type DomWatcher = () => void;

const watchers = new Set<DomWatcher>();
/** Minimum spacing between sweeps, ms. Netflix needs presence, not immediacy. */
const THROTTLE_MS = 150;

let observer: MutationObserver | null = null;
let frame: number | null = null;
let timer: number | null = null;
let lastRun = 0;

function run(): void {
  frame = null;
  if (timer !== null) {
    window.clearTimeout(timer);
    timer = null;
  }
  lastRun = Date.now();
  for (const watcher of [...watchers]) {
    try {
      watcher();
    } catch (err) {
      console.warn('[Kivara Lingo] DOM watcher threw', err);
    }
  }
}

function frameOf(callback: () => void): number {
  return typeof window.requestAnimationFrame === 'function'
    ? window.requestAnimationFrame(callback)
    : window.setTimeout(callback, 16);
}

function cancelFrameOf(handle: number): void {
  if (typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(handle);
  else window.clearTimeout(handle);
}

function schedule(): void {
  if (frame !== null) return;
  frame = frameOf(() => {
    frame = null;
    const elapsed = Date.now() - lastRun;
    if (elapsed >= THROTTLE_MS) {
      run();
      return;
    }
    // Inside the throttle window: one trailing run, not one per mutation.
    if (timer === null) {
      timer = window.setTimeout(() => {
        timer = null;
        run();
      }, THROTTLE_MS - elapsed);
    }
  });
}

function stopWhenIdle(): void {
  if (watchers.size > 0 || !observer) return;
  observer.disconnect();
  observer = null;
  if (frame !== null) {
    cancelFrameOf(frame);
    frame = null;
  }
  if (timer !== null) {
    window.clearTimeout(timer);
    timer = null;
  }
}

/** Test seam (pr173): the single shared instance, or null when nobody watches. */
export function __sharedDomObserver(): MutationObserver | null {
  return observer;
}

/**
 * Subscribe `watcher` to coalesced DOM changes over `document.body`.
 * Returns the unsubscribe — the last one disconnects the observer, so a
 * teardown leaves nothing watching the page.
 */
export function onDomChanged(watcher: DomWatcher): () => void {
  if (typeof MutationObserver !== 'function' || typeof document === 'undefined' || !document.body) {
    return () => {};
  }
  watchers.add(watcher);
  if (!observer) {
    observer = new MutationObserver(schedule);
    // childList + subtree is enough: controls arrive and leave as NODES.
    observer.observe(document.body, { childList: true, subtree: true });
  }
  return () => {
    watchers.delete(watcher);
    stopWhenIdle();
  };
}
