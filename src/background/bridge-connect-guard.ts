/**
 * webext-bridge 6.0.1 registers a `runtime.onConnect` listener that reads
 * `incomingPort.sender.tab.id` UNGUARDED (`dist/background.js:161`). The
 * content-script entry opens its persistent port with an EMPTY endpointName
 * (`createPersistentPort()` — `content-script.js:16`), so the listener takes
 * the fallback branch that formats an endpoint out of the sender's tab. When
 * that port arrives from a sender WITHOUT a tab — an extension page, or a tab
 * that is already gone — the read throws INSIDE Chrome's event dispatch:
 *
 *   Error in event handler: TypeError: Cannot read properties of undefined
 *   (reading 'id') at .../service-worker.ts-*.js
 *
 * and the port never reaches the library's connection map. `node_modules` is
 * not ours to patch, so the listener is wrapped HERE, imported BEFORE
 * `webext-bridge/background` (ES module evaluation follows import order): one
 * debug line instead of an uncaught error, and every other `onConnect`
 * listener keeps running.
 */
const bridge = chrome.runtime.onConnect;
const originalAddListener = bridge.addListener.bind(bridge);
let reported = false;

bridge.addListener = ((listener: (port: chrome.runtime.Port) => void) => {
  originalAddListener((port) => {
    try {
      listener(port);
    } catch (err) {
      // One line for the whole session: this is a library boundary, not an
      // error the user can act on.
      if (!reported) {
        reported = true;
        console.warn('[Kivara Lingo] a bridge port connected without a tab; ignored', err);
      }
    }
  });
}) as typeof bridge.addListener;

export {};
