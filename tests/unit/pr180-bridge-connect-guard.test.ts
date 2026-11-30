/**
 * PR #180 — the content-script UI must survive a `runtime.connect` that yields
 * no Port.
 *
 * `webext-bridge@6.0.1` connects at IMPORT time (`createPersistentPort()` →
 * `chunk-E2HJRHOS.js`) and does `port.onMessage.addListener(...)` with no
 * guard. Two real states break it, both at module scope, so the whole UI chunk
 * dies and nothing recovers until the page reloads:
 *
 *  - the extension was reloaded under an open tab (granting optional host
 *    permissions does exactly that): `chrome.runtime.id` is gone and
 *    `runtime.connect` THROWS `Extension context invalidated.`;
 *  - a context where `runtime.connect` answers `undefined` instead of a Port,
 *    which is the `Cannot read properties of undefined (reading 'onMessage')`
 *    the owner saw on `/watch`.
 *
 * `src/shared/bridge-connect-guard.ts` wraps `runtime.connect` BEFORE anything
 * reaches the bridge and turns both into one inert port.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

type AnyFn = (...args: unknown[]) => unknown;

const installFakeChrome = (connect: AnyFn) => {
  (globalThis as { chrome?: unknown }).chrome = {
    runtime: {
      id: 'pkafehpbjfkkfnjaeombdemckeoohhpb',
      connect,
    },
  };
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  delete (globalThis as { chrome?: unknown }).chrome;
});

describe('PR #180 · the connect guard', () => {
  it('turns an undefined port into an inert one instead of crashing the chunk', async () => {
    const connect = vi.fn(() => undefined);
    installFakeChrome(connect);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    vi.resetModules();
    const { INERT_PORT } = await import('../../src/shared/bridge-connect-guard');
    const guard = await import('../../src/shared/bridge-connect-guard');

    const port = chrome.runtime.connect({ name: 'probe' }) as unknown as Record<string | symbol, unknown>;
    expect(port, 'a port-shaped object is handed back').toBeTruthy();
    expect(port[INERT_PORT], 'and it is marked as inert').toBe(true);
    expect(guard.isInertPort(port), 'isInertPort agrees').toBe(true);

    // Everything webext-bridge does with the port must be safe.
    const listener = vi.fn();
    const typed = port as unknown as chrome.runtime.Port;
    expect(() => typed.onMessage.addListener(listener)).not.toThrow();
    expect(() => typed.onDisconnect.addListener(listener)).not.toThrow();
    expect(() => typed.postMessage({ any: 'thing' })).not.toThrow();
    expect(() => typed.disconnect()).not.toThrow();
    expect(listener, 'an inert port never delivers').not.toHaveBeenCalled();

    // One line for the whole page, not one per reconnect attempt.
    chrome.runtime.connect({ name: 'probe-2' });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('no bridge port');
    expect(String(warn.mock.calls[0]?.[0])).toContain('reload this page');
  });

  it('swallows the "Extension context invalidated" throw and stops the reconnect loop', async () => {
    const connect = vi.fn(() => {
      throw new Error('Extension context invalidated.');
    });
    installFakeChrome(connect);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    vi.resetModules();
    const { isInertPort } = await import('../../src/shared/bridge-connect-guard');

    const port = chrome.runtime.connect({ name: 'probe' });
    expect(isInertPort(port), 'an inert port, not a throw').toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('Extension context invalidated');

    // The retry the bridge schedules on disconnect must not fire itself: the
    // stub never invokes onDisconnect listeners, so no loop.
    const disconnected = vi.fn();
    (port as chrome.runtime.Port).onDisconnect.addListener(disconnected);
    await new Promise((r) => setTimeout(r, 20));
    expect(disconnected).not.toHaveBeenCalled();
  });

  it('leaves a healthy port untouched', async () => {
    const realPort = { name: 'popup', postMessage: vi.fn(), disconnect: vi.fn() };
    installFakeChrome(vi.fn(() => realPort));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    vi.resetModules();
    const { isInertPort } = await import('../../src/shared/bridge-connect-guard');

    expect(chrome.runtime.connect({ name: 'popup' }), 'same object, not a copy').toBe(realPort);
    expect(isInertPort(realPort)).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it('lets the streaming resolver fall back instead of hanging on an inert port', async () => {
    installFakeChrome(vi.fn(() => undefined));
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    vi.resetModules();
    const { openResolveWordStream } = await import('../../src/content/resolve-word-stream');

    const onDisconnected = vi.fn();
    const onMessage = vi.fn();
    const handle = openResolveWordStream(
      { kind: 'resolve-word', token: 'correr', sentence: 'Voy a correr.', sourceLang: 'es' },
      { onMessage, onDisconnected },
    );
    expect(onDisconnected, 'the caller is told streaming is unavailable').toHaveBeenCalledTimes(1);
    expect(onMessage).not.toHaveBeenCalled();
    handle.close();
  });
});
