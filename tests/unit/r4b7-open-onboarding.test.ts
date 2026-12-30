/**
 * R4B.7: the SW's OPEN_ONBOARDING handler and the untouched OPEN_URL allowlist.
 *
 * The repeat-setup button lives in a content script, where window.open of a
 * chrome-extension:// URL is blocked. OPEN_URL must stay strictly http(s) so
 * a page message cannot open arbitrary internal extension pages; the dedicated
 * OPEN_ONBOARDING takes no URL from the caller and always builds its own.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const listeners: Array<(message: unknown, sender: unknown, sendResponse: (r: unknown) => void) => boolean | void> = [];
let create: ReturnType<typeof vi.fn>;

function makeChrome() {
  create = vi.fn(async () => ({}));
  return {
    runtime: {
      onMessage: { addListener: (fn: (m: unknown, s: unknown, r: (r: unknown) => void) => void) => listeners.push(fn) },
      onConnect: { addListener: vi.fn() },
      onInstalled: { addListener: vi.fn() },
      onStartup: { addListener: vi.fn() },
      id: 'test-extension-id',
      getURL: (p: string) => `chrome-extension://test/${p}`,
      sendMessage: vi.fn(),
      lastError: null,
    },
    storage: {
      sync: { get: vi.fn(async () => ({})) },
      local: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}) },
      session: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}), remove: vi.fn(async () => {}) },
      onChanged: { addListener: vi.fn() },
    },
    alarms: { create: vi.fn(async () => {}), clear: vi.fn(async () => {}), onAlarm: { addListener: vi.fn() } },
    tabs: { query: vi.fn(async () => []), create, onRemoved: { addListener: vi.fn() }, sendMessage: vi.fn() },
    declarativeNetRequest: { updateSessionRules: vi.fn(async () => {}) },
    commands: { onCommand: { addListener: vi.fn() }, getAll: vi.fn((cb: (r: unknown[]) => void) => cb?.([])) },
    offscreen: { createDocument: vi.fn(async () => {}), closeDocument: vi.fn(async () => {}) },
    tabCapture: { getMediaStreamId: vi.fn() },
    tts: { speak: vi.fn() },
    i18n: { getUILanguage: () => 'es' },
  };
}

vi.stubGlobal('chrome', makeChrome());
await import('../../src/background/service-worker');

const send = (message: unknown) => new Promise<unknown>((resolve) => {
  let answered = false;
  for (const listener of listeners) {
    const ret = listener(message, {}, (response) => { answered = true; resolve(response); });
    if (ret === true && !answered) return;
  }
  if (!answered) resolve(undefined);
});

afterEach(() => {
  vi.stubGlobal('chrome', makeChrome());
});

const tabsCreate = () => vi.mocked(chrome.tabs.create as unknown as ReturnType<typeof vi.fn>);

describe('R4B.7 OPEN_ONBOARDING', () => {
  it('opens exactly src/onboarding/index.html and answers ok', async () => {
    const reply = await send({ type: 'OPEN_ONBOARDING', url: 'chrome-extension://evil/other.html' });
    expect(reply).toEqual({ ok: true });
    expect(tabsCreate()).toHaveBeenCalledWith({ url: 'chrome-extension://test/src/onboarding/index.html' });
  });

  it('answers ok:false if tabs.create rejects', async () => {
    tabsCreate().mockRejectedValueOnce(new Error('tabs boom'));
    expect(await send({ type: 'OPEN_ONBOARDING' })).toEqual({ ok: false, error: 'tabs boom' });
  });

  it('OPEN_URL still rejects chrome-extension:// URLs', async () => {
    const reply = await send({ type: 'OPEN_URL', url: 'chrome-extension://test/src/onboarding/index.html' });
    expect(reply).toMatchObject({ ok: false });
    expect(tabsCreate()).not.toHaveBeenCalled();
  });
});
