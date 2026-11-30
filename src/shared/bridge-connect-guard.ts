/**
 * `webext-bridge@6.0.1` connects at IMPORT time: `content-script.js` runs
 * `createPersistentPort()`, and its `connect()` does
 *
 *   port = browser.runtime.connect({ name: … })
 *   port.onMessage.addListener(handleMessage)      // chunk-E2HJRHOS.js
 *
 * with no guard. Two real states break the assumption, and both are fatal
 * because they happen at module scope — the whole UI chunk dies, no overlay
 * mounts, and nothing recovers until the page reloads:
 *
 *  1. the extension was RELOADED under an open tab (granting optional host
 *     permissions does exactly that): `chrome.runtime.id` is gone and
 *     `runtime.connect` throws `Extension context invalidated.`;
 *  2. a context where `runtime.connect` answers with no Port at all, which is
 *     the `Cannot read properties of undefined (reading 'onMessage')` seen on
 *     a Netflix watch page.
 *
 * The polyfill does not wrap `connect` (in `wrapObject`, a function with no
 * metadata is handed back as `value.bind(target)`), so the value is Chrome's
 * own. `node_modules` is not ours to patch, so the seam is here: wrap
 * `runtime.connect` BEFORE anything reaches the bridge and answer both states
 * with one INERT port.
 *
 * The inert port matters beyond "don't throw": `createPersistentPort` re-arms
 * itself from `onDisconnect`, so a real dead Port would reconnect forever
 * against a dead context. The stub never fires its listeners, which ends the
 * loop as well.
 *
 * Callers that can tell an inert port apart (the streaming resolver) use
 * `isInertPort` to fall back to the non-streaming path instead of waiting for
 * a reply that will never come.
 */

/** Brand for the port the guard hands out when no real one exists. */
export const INERT_PORT: symbol = Symbol.for('kivara.bridge.inertPort');

const noop = (): void => {};

/** A `chrome.runtime.Port` that swallows everything and never delivers. */
function inertPort(name: string): chrome.runtime.Port {
  const port = {
    name,
    disconnect: noop,
    postMessage: noop,
    onMessage: { addListener: noop, removeListener: noop, hasListener: () => false },
    onDisconnect: { addListener: noop, removeListener: noop, hasListener: () => false },
  } as unknown as chrome.runtime.Port;
  (port as unknown as Record<symbol, unknown>)[INERT_PORT] = true;
  return port;
}

/** True for the stand-in above — a port that will never answer. */
export function isInertPort(port: unknown): boolean {
  return (
    typeof port === 'object' &&
    port !== null &&
    (port as Record<symbol, unknown>)[INERT_PORT] === true
  );
}

const runtime = (globalThis as { chrome?: typeof chrome }).chrome?.runtime;
if (runtime && typeof runtime.connect === 'function') {
  const originalConnect = runtime.connect.bind(runtime);
  let reported = false;

  const report = (reason?: string): void => {
    if (reported) return;
    reported = true;
    // One line per page: this is a boundary failure the user can fix by
    // reloading, not something to spam on every reconnect tick.
    console.warn(
      `[Kivara Lingo] no bridge port could be opened${reason ? ` (${reason})` : ''}; reload this page to reactivate the extension`,
    );
  };

  runtime.connect = ((...args: Parameters<typeof runtime.connect>) => {
    let reason: string | undefined;
    try {
      const port = originalConnect(...args);
      if (port) return port;
    } catch (err) {
      reason = err instanceof Error ? err.message : String(err);
    }
    report(reason);
    const info = args[0] as { name?: string } | undefined;
    return inertPort(String(info?.name ?? ''));
  }) as typeof runtime.connect;
}

export {};
