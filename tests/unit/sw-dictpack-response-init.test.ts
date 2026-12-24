/**
 * The Yomitan pack download must not die constructing a placeholder.
 *
 * Regression (measured on the real pack CDN with Chrome 158): the install path
 * opened with
 *
 *   let res: Response = new Response(null, { status: 0 });
 *
 * and Chromium rejects any status outside [200, 599] — the constructor threw,
 * the handler never reached the fetch, and every pack install failed with a raw
 * `TypeError: Failed to construct 'Response'…` in the UI. A failing fetch now
 * answers with its own message instead.
 *
 * The stub is Chrome-faithful on purpose: `Response` here is a subclass that
 * refuses out-of-range statuses exactly like the browser does. Against the old
 * code this test fails before `respond` is ever called.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const listeners: Array<(msg: unknown, sender: unknown, respond: (r: unknown) => void) => void> = [];

vi.mock('../../src/shared/net-guard', async (original) => {
  const real = await original<typeof import('../../src/shared/net-guard')>();
  return { ...real, fetchGuarded: vi.fn(async () => { throw new Error('Failed to fetch'); }) };
});

const noop = () => {};
const asyncNoop = async () => undefined;
const event = () => ({ addListener: noop, removeListener: noop, hasListener: () => false });
let runtimeSendMessage: ReturnType<typeof vi.fn>;
let tabsSendMessage: ReturnType<typeof vi.fn>;

function installChrome(): void {
  runtimeSendMessage = vi.fn(asyncNoop);
  tabsSendMessage = vi.fn(asyncNoop);
  const store = new Map<string, unknown>();
  const localGet = vi.fn(async (keys?: unknown) => {
    if (typeof keys === 'string') return { [keys]: store.get(keys) };
    return Object.fromEntries(store);
  });
  vi.stubGlobal('chrome', {
    runtime: {
      id: 'test-extension-id',
      getURL: (p: string) => `chrome-extension://test/${p}`,
      getManifest: () => ({ version: '0.0.0', name: 'test' }),
      onMessage: { addListener: (fn: never) => listeners.push(fn) },
      onConnect: event(),
      onInstalled: event(),
      onStartup: event(),
      onSuspend: event(),
      sendMessage: runtimeSendMessage,
      lastError: null,
    },
    storage: {
      sync: { get: async () => ({}), set: asyncNoop, remove: asyncNoop, onChanged: event() },
      local: { get: localGet, set: asyncNoop, remove: asyncNoop, onChanged: event(), QUOTA_BYTES: 1 << 20 },
      session: { get: async () => ({}), set: asyncNoop },
      onChanged: event(),
    },
    tabs: { query: async () => [], sendMessage: tabsSendMessage, onUpdated: event(), onRemoved: event(), get: asyncNoop },
    declarativeNetRequest: { updateSessionRules: asyncNoop, updateEnabledRulesets: asyncNoop, getSessionRules: async () => [] },
    alarms: { create: asyncNoop, clear: asyncNoop, onAlarm: event() },
    i18n: { getUILanguage: () => 'es', getMessage: (k: string) => k },
    permissions: { contains: async () => false, request: async () => false, getAll: async () => ({ origins: [] }) },
    scripting: { executeScript: async () => [], registerContentScripts: asyncNoop },
    action: { setBadgeText: asyncNoop, setBadgeBackgroundColor: asyncNoop },
    commands: { onCommand: event() },
    contextMenus: { create: asyncNoop, removeAll: asyncNoop, onClicked: event() },
    cookies: { get: async () => null, getAll: async () => [] },
    notifications: { create: asyncNoop },
    offscreen: { createDocument: asyncNoop, closeDocument: asyncNoop },
    webNavigation: { onCommitted: event(), onHistoryStateUpdated: event() },
  });
}

async function waitFor(predicate: () => boolean, tries = 60): Promise<void> {
  for (let i = 0; i < tries; i += 1) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('waitFor timed out');
}

const PACK_URL = 'https://pub-c3d38cca4dc2403b88934c56748f5144.r2.dev/releases/latest/kty-en-es.zip';
const RealResponse = globalThis.Response;

beforeEach(() => {
  listeners.length = 0;
  installChrome();
  // Chrome's own rule: the status must sit in [200, 599].
  class ChromiumResponse extends RealResponse {
    constructor(body?: BodyInit | null, init?: ResponseInit) {
      const status = init?.status;
      if (typeof status === 'number' && (status < 200 || status > 599)) {
        throw new TypeError("Failed to construct 'Response': The status provided is outside the range [200, 599].");
      }
      super(body, init);
    }
  }
  vi.stubGlobal('Response', ChromiumResponse);
  vi.resetModules();
});

afterEach(() => {
  vi.stubGlobal('Response', RealResponse);
  vi.unstubAllGlobals();
});

describe('INSTALL_DICT_PACK_FROM_URL', () => {
  it('answers a failed download with an error instead of throwing on a placeholder', async () => {
    await import('../../src/background/service-worker');
    const listener = listeners.at(-1);
    expect(listener, 'the worker registered its message listener').toBeTypeOf('function');

    const respond = vi.fn();
    listener!({ type: 'INSTALL_DICT_PACK_FROM_URL', url: PACK_URL }, { id: 'test-extension-id' }, respond);

    await waitFor(() => respond.mock.calls.length > 0);
    const answer = respond.mock.calls[0]?.[0] as { ok: boolean; error?: string };
    expect(answer.ok).toBe(false);
    // The FETCH's own message, not a validation refusal: the handler got past
    // the placeholder AND the URL check, which is exactly what used to throw.
    expect(answer.error).toContain('Failed to fetch');
  });

  it('emits DICT_PACK_PROGRESS through runtime.sendMessage for chrome-extension:// senders with a tabId', async () => {
    await import('../../src/background/service-worker');
    const listener = listeners.at(-1);
    expect(listener).toBeTypeOf('function');
    runtimeSendMessage.mockClear();
    tabsSendMessage.mockClear();
    const respond = vi.fn();
    listener!(
      { type: 'INSTALL_DICT_PACK_FROM_URL', url: PACK_URL },
      {
        id: 'test-extension-id',
        url: 'chrome-extension://test-extension-id/src/onboarding/index.html',
        tab: { id: 7 },
      },
      respond,
    );
    await waitFor(() => respond.mock.calls.length > 0);
    expect(runtimeSendMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'DICT_PACK_PROGRESS', url: PACK_URL, stage: 'downloading',
    }));
    expect(tabsSendMessage).not.toHaveBeenCalled();
  });

  it('emits DICT_PACK_PROGRESS through tabs.sendMessage for content-script senders', async () => {
    await import('../../src/background/service-worker');
    const listener = listeners.at(-1);
    expect(listener).toBeTypeOf('function');
    runtimeSendMessage.mockClear();
    tabsSendMessage.mockClear();
    const respond = vi.fn();
    listener!(
      { type: 'INSTALL_DICT_PACK_FROM_URL', url: PACK_URL },
      { id: 'test-extension-id', url: 'https://www.netflix.com/watch/1', tab: { id: 7 } },
      respond,
    );
    await waitFor(() => respond.mock.calls.length > 0);
    expect(tabsSendMessage).toHaveBeenCalledWith(7, expect.objectContaining({
      type: 'DICT_PACK_PROGRESS', url: PACK_URL, stage: 'downloading',
    }));
    expect(runtimeSendMessage).not.toHaveBeenCalled();
  });
});
