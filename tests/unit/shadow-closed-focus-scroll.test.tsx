/**
 * Two deep-link / focus hand-offs that only work when the panel is a CLOSED
 * shadow root (the side panel on YouTube/Netflix):
 *
 *   1. VipSection's "Add key" looked the key row up with
 *      `document.getElementById`, which sees nothing inside a closed root — the
 *      button did neither scroll nor focus. It goes through refs now;
 *   2. SettingsTab read `window.location.hash` RAW as a deep link, so a
 *      streaming URL's `#t=30s` expanded a section and ran 1200 ms of scroll
 *      retries for a target that was never ours, and the retry's
 *      `document.getElementById` could not find the section inside the root
 *      either.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/react';
import { sendMessage } from 'webext-bridge/content-script';
import { __registerShadowRootForTests } from '../../src/content/shadow-host';
import { DEFAULT_VIP } from '../../src/shared/store';
import { useKivaraStore } from '../../src/shared/use-kivara-store';

type ScrollCall = { section: string; find?: (id: string) => Element | null };
const scrollCalls = vi.hoisted(() => [] as ScrollCall[]);

// The scroll loop is exercised on its own in deep-link-scroll.test.ts; here the
// wiring is what matters: whether it runs at all and what its `find` resolves.
vi.mock('../../src/app/components/tabs/deep-link-scroll', () => ({
  scrollSectionIntoView: (section: string, overrides: { find?: (id: string) => Element | null } = {}) => {
    scrollCalls.push({ section, find: overrides.find });
    return () => {};
  },
}));

import { VipSection } from '../../src/app/components/tabs/VipSection';
import { SettingsTab } from '../../src/app/components/tabs/SettingsTab';

function mountClosedRoot(): { host: HTMLElement; root: ShadowRoot; mount: HTMLElement } {
  const host = document.createElement('div');
  host.id = 'kivara-lingo-host';
  document.body.appendChild(host);
  const root = host.attachShadow({ mode: 'closed' });
  __registerShadowRootForTests(host, root);
  const mount = document.createElement('div');
  root.appendChild(mount);
  return { host, root, mount };
}

const LOCATION_START = window.location.href;

/** happy-dom refuses a cross-origin `history.replaceState`; this is its seam. */
function setLocation(url: string): void {
  (window as unknown as { happyDOM: { setURL: (u: string) => void } }).happyDOM.setURL(url);
}

beforeEach(() => {
  scrollCalls.length = 0;
  useKivaraStore.setState({ vip: { ...DEFAULT_VIP, enabled: true } });
  vi.stubGlobal('chrome', {
    runtime: { sendMessage: () => {}, lastError: null },
    storage: {
      session: { get: async () => ({}), remove: async () => {} },
      local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
    },
    i18n: { getUILanguage: () => 'es' },
  });
});

afterEach(() => {
  setLocation(LOCATION_START);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.textContent = '';
});

describe('"Add key" inside a closed shadow root', () => {
  it('focuses the key field of the source the row is about', async () => {
    vi.mocked(sendMessage).mockImplementation((async (type: string) => {
      if (type === 'ENRICH_SOURCE_HEALTH') {
        return {
          unsplash: { state: 'error', lastError: 'HTTP 401 Unauthorized', code: 'unauthorized', at: Date.now() },
        };
      }
      return {};
    }) as unknown as typeof sendMessage);

    const { root, mount } = mountClosedRoot();
    render(<VipSection />, { container: mount });

    const { t } = await import('../../src/shared/i18n');
    const button = await vi.waitFor(() => {
      const found = [...root.querySelectorAll('button')]
        .find((b) => b.getAttribute('title') === t('vipx.addKey'));
      expect(found).toBeTruthy();
      return found as HTMLButtonElement;
    });

    // The premise of the bug: the row's id is invisible to the page.
    expect(document.getElementById('kivara-vip-unsplash-key')).toBeNull();
    const row = root.querySelector<HTMLElement>('#kivara-vip-unsplash-key');
    expect(row, 'the row lives inside the root').not.toBeNull();

    button.click();
    const input = row!.querySelector('input');
    expect(input).not.toBeNull();
    expect(root.activeElement, 'the field takes the focus').toBe(input);
  });
});

describe('Settings deep links on a streaming page', () => {
  it('ignores the site hash entirely', async () => {
    setLocation('https://www.youtube.com/watch?v=x#t=30s');
    const { root, mount } = mountClosedRoot();
    render(<SettingsTab />, { container: mount });
    await vi.waitFor(() => expect(root.querySelector('input[type="search"]')).not.toBeNull());

    // No section comes from the site URL: nothing is expanded, nothing scrolls.
    expect(scrollCalls).toEqual([]);
    const permHeader = [...root.querySelectorAll<HTMLElement>('#kivara-section-perm button[aria-expanded]')];
    expect(permHeader.every((b) => b.getAttribute('aria-expanded') !== 'true')).toBe(true);
  });

  it('follows an extension hash and finds the section inside the closed root', async () => {
    setLocation('chrome-extension://test/src/options/index.html#perm');
    const { root, mount } = mountClosedRoot();
    render(<SettingsTab />, { container: mount });
    await vi.waitFor(() => expect(scrollCalls.length).toBeGreaterThan(0));

    expect(scrollCalls[0].section).toBe('perm');
    const target = scrollCalls[0].find!('kivara-section-perm');
    expect(target, 'the retry must resolve the id inside the panel').not.toBeNull();
    // And it is the real section of THIS tree, not something on the page.
    expect(target!.getRootNode()).toBe(root);
    expect(document.getElementById('kivara-section-perm')).toBeNull();
  });
});
