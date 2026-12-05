/**
 * `localStorage` is the wrong store for a content script.
 *
 * In MV3 a content script shares the HOST PAGE's origin, so `localStorage`
 * writes to `youtube.com` / `netflix.com`: the value is invisible to the
 * Options page, does not travel across platforms, leaves a Kivara-named key on
 * a third-party origin and disappears when the user clears site data. Three
 * places did it:
 *
 *   · `ui/sounds.ts` read a dead `kvl:sounds` flag (every real caller already
 *     gates on `study.sounds` in the synced store);
 *   · CardsTab's docked preview (`kvl:cards.previewOpen`);
 *   · SubtitleOverlay's first-run hint (`kvl:hoverHintSeen`).
 *
 * The last two now use `chrome.storage.local` through `createChromeLocalStore`,
 * keeping the same key names; the flag reader is gone. This pins both halves:
 * the store really writes/reads the extension area, and no UI module reads
 * `localStorage` again.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Storage = {
  get: (keys: string | string[]) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
};

function stubChrome(storage: Storage): void {
  vi.stubGlobal('chrome', {
    runtime: { sendMessage: () => {}, lastError: null },
    storage: { local: storage, onChanged: { addListener: () => {} } },
    i18n: { getUILanguage: () => 'es' },
  });
}

/** Fresh module graph, so the store's cached value/hydration do not leak. */
async function freshPrefs() {
  vi.resetModules();
  return import('../../src/shared/ui-prefs');
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the per-device UI preferences', () => {
  it('persist to chrome.storage.local under their legacy keys', async () => {
    const written: Array<Record<string, unknown>> = [];
    stubChrome({
      get: async () => ({}),
      set: async (items) => { written.push(items); },
    });
    const { cardsPreviewOpenStore, hoverHintSeenStore } = await freshPrefs();

    cardsPreviewOpenStore.set(true);
    await cardsPreviewOpenStore.flush();
    hoverHintSeenStore.set(true);
    await hoverHintSeenStore.flush();

    expect(written).toContainEqual({ 'kvl:cards.previewOpen': true });
    expect(written).toContainEqual({ 'kvl:hoverHintSeen': true });
  });

  it('hydrate from chrome.storage.local (the Options page and every tab see the same value)', async () => {
    stubChrome({
      get: async (keys) => ({ [Array.isArray(keys) ? keys[0] : keys]: true }),
      set: async () => {},
    });
    const { cardsPreviewOpenStore, hoverHintSeenStore } = await freshPrefs();

    expect(cardsPreviewOpenStore.get()).toBe(false);
    expect(hoverHintSeenStore.get()).toBe(false);
    await cardsPreviewOpenStore.hydrate();
    await hoverHintSeenStore.hydrate();
    expect(cardsPreviewOpenStore.get()).toBe(true);
    expect(hoverHintSeenStore.get()).toBe(true);
  });

  it('stay in memory (never throw) without an extension runtime', async () => {
    vi.stubGlobal('chrome', undefined);
    const { cardsPreviewOpenStore } = await freshPrefs();
    cardsPreviewOpenStore.set(true);
    await cardsPreviewOpenStore.flush();
    expect(cardsPreviewOpenStore.get()).toBe(true);
  });
});

describe('content-script UI modules', () => {
  const MODULES = [
    'src/ui/sounds.ts',
    'src/app/components/tabs/CardsTab.tsx',
    'src/content/ui/SubtitleOverlay.tsx',
  ];

  it('never read or write localStorage', () => {
    // Property access, not the bare word: these modules explain WHY they avoid
    // it, and a comment is not a call.
    const usage = /localStorage\s*[.[]/;
    const offenders = MODULES.filter((rel) =>
      usage.test(readFileSync(path.join(process.cwd(), rel), 'utf8')));
    expect(offenders, "the site's origin storage is not ours").toEqual([]);
  });
});
