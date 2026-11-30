/**
 * PR #179 — the service worker must survive webext-bridge's tab-less port.
 *
 * `webext-bridge@6.0.1`'s background listener reads `sender.tab.id` unguarded
 * (`dist/background.js:161`); the content-script entry connects with an EMPTY
 * endpointName, so a port whose sender has no tab (an extension page, a
 * torn-down tab) makes the listener throw inside Chrome's event dispatch:
 *
 *   Error in event handler: TypeError: Cannot read properties of undefined
 *   (reading 'id')
 *
 * `src/background/bridge-connect-guard.ts` wraps `runtime.onConnect.addListener`
 * so that boundary throws once, as a debug line, and never takes the worker (or
 * the other listeners) down with it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

type Listener = (port: unknown) => void;

afterEach(() => {
  vi.restoreAllMocks();
  delete (globalThis as { chrome?: unknown }).chrome;
});

describe('PR #179 · the onConnect guard', () => {
  it('swallows a listener throw, keeps every other listener running and reports once', async () => {
    const registered: Listener[] = [];
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        onConnect: {
          addListener: (listener: Listener) => {
            registered.push(listener);
          },
        },
      },
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // Fresh module graph: the guard patches the chrome object we just faked.
    vi.resetModules();
    await import('../../src/background/bridge-connect-guard');

    // What webext-bridge does: a listener that reads sender.tab.id unguarded.
    chrome.runtime.onConnect.addListener((port) => {
      const tabId = (port as { sender: { tab?: { id: string } } }).sender.tab!.id;
      void tabId;
    });
    // One of ours, registered after it.
    const ours = vi.fn();
    chrome.runtime.onConnect.addListener(ours);

    const tablessPort = { name: JSON.stringify({ endpointName: '', fingerprint: 'uid::x' }), sender: {} };
    for (const listener of registered) {
      expect(() => listener(tablessPort), 'no exception escapes the port dispatch').not.toThrow();
    }

    expect(ours, 'every other listener still runs').toHaveBeenCalledWith(tablessPort);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('bridge port connected without a tab');

    // A second tab-less port does not spam the console.
    for (const listener of registered) listener(tablessPort);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('passes a healthy port through untouched', async () => {
    const registered: Listener[] = [];
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        onConnect: {
          addListener: (listener: Listener) => {
            registered.push(listener);
          },
        },
      },
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    vi.resetModules();
    await import('../../src/background/bridge-connect-guard');

    const healthy = vi.fn();
    chrome.runtime.onConnect.addListener(healthy);
    const port = { name: 'popup', sender: { tab: { id: 7 } } };
    for (const listener of registered) listener(port);
    expect(healthy).toHaveBeenCalledWith(port);
    expect(warn).not.toHaveBeenCalled();
  });
});
