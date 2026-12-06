/**
 * PR #198 — points 7 and 8: the settings cards that lied and the dialog that
 * lost its focus ring.
 *
 *   7. the compatible-endpoint card rendered an `href=""` link (a reload button
 *      pretending to be "get key"), and `isPackInstalled` matched by substring,
 *      so importing a user pack called "EN" marked most of the catalogue as
 *      installed;
 *   8. the vocabulary dialog's step body kept its scroll offset between steps,
 *      `CheckQuestion` lost the stage-swap animation, and Tab could not wrap
 *      inside the closed root because the focused control was filtered out by
 *      `offsetParent === null`.
 */
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';

vi.mock('sonner', () => ({ toast: vi.fn(), Toaster: () => null }));
vi.mock('webext-bridge/content-script', () => ({ sendMessage: vi.fn(), onMessage: vi.fn() }));

import { AiByokSection } from '../../src/app/components/tabs/AiByokSection';
import { DictPacksSection } from '../../src/app/components/tabs/DictPacksSection';
import { VocabCheck } from '../../src/content/ui/VocabCheck';
import { VocabTestDialog } from '../../src/content/ui/VocabTestDialog';
import { PortalContainerProvider } from '../../src/ui/portal';
import { __registerShadowRootForTests } from '../../src/content/shadow-host';
import { useKivaraStore } from '../../src/shared/use-kivara-store';
import { DEFAULT_AI } from '../../src/shared/store';
import { t } from '../../src/shared/i18n';
import { COMMITTED_BANK, withGlosses } from '../../src/shared/study/vocabCheck';
import { buildEstimator, type StudyWords } from '../../src/shared/study/wordStatus';
import type { DictPackRow } from '../../src/shared/dict-types';

vi.setConfig({ testTimeout: 30_000 });

const GLOSSED = withGlosses(COMMITTED_BANK, (word) => `gloss of ${word}`);
const words: StudyWords = { features: (key) => ({ key }) };
const estimate = buildEstimator({
  marks: {},
  profile: { selfLevel: null, vocabTest: null },
  anki: {},
  l1: 'es',
  words,
  now: 1_700_000_000_000,
});

/** A user pack, shaped like the rows `LIST_DICT_PACKS` returns. */
function pack(title: string): DictPackRow {
  return {
    id: `id-${title}`,
    title,
    revision: '1',
    format: 3,
    sourceLang: 'en',
    targetLang: 'es',
    termCount: 10,
  } as DictPackRow;
}

function chromeStub(packs: DictPackRow[]): Record<string, unknown> {
  return {
    runtime: {
      // The packs section is callback-based, so the stub has to answer through it.
      sendMessage: (message: unknown, callback?: (reply: unknown) => void) => {
        if (callback && (message as { type?: string } | undefined)?.type === 'LIST_DICT_PACKS') {
          callback({ ok: true, packs });
        }
        return undefined;
      },
      lastError: null,
      getURL: (p: string) => p,
      id: 'test',
    },
    storage: {
      sync: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      session: { get: async () => ({}), remove: async () => {} },
      onChanged: { addListener() {}, removeListener() {} },
    },
    i18n: { getUILanguage: () => 'es' },
    permissions: { contains: async () => true, getAll: async () => ({ origins: [], permissions: [] }) },
    tabs: { query: async () => [], sendMessage: async () => ({}), onCreated: { addListener() {} } },
    action: {},
  };
}

function mountClosedRoot() {
  const host = document.createElement('div');
  host.id = 'kivara-lingo-host';
  document.body.appendChild(host);
  const root = host.attachShadow({ mode: 'closed' });
  __registerShadowRootForTests(host, root);
  const mount = document.createElement('div');
  root.appendChild(mount);
  return { host, root, mount };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/* ── 7a · No empty "get key" link ─────────────────────────────────────── */

describe('the BYOK provider cards', () => {
  beforeEach(() => {
    vi.stubGlobal('chrome', chromeStub([]));
    useKivaraStore.setState({ ...useKivaraStore.getState(), ai: { ...DEFAULT_AI } }, true);
  });

  it('renders no href="" link, and keeps the real ones', async () => {
    // The compatible provider opens the chip row AND draws its own tile — the
    // tile is the one with an empty `getKeyUrl`.
    useKivaraStore.setState({
      ...useKivaraStore.getState(),
      ai: { ...DEFAULT_AI, provider: 'openai-compatible', baseUrl: 'https://openrouter.ai/api/v1' },
    }, true);
    render(<AiByokSection />);
    await waitFor(() => expect(document.querySelectorAll('a').length).toBeGreaterThan(0));

    // The bug: the openai-compatible tile drew an anchor with `href=""` that
    // navigated the page on click.
    expect(document.querySelectorAll('a[href=""]')).toHaveLength(0);

    // The control: a tile that HAS a key URL keeps its link.
    const links = [...document.querySelectorAll<HTMLAnchorElement>('a')].map((a) => a.getAttribute('href'));
    expect(links).toContain('https://openrouter.ai/keys');
  });
});

/* ── 7b · No substring false positives when detecting installed packs ─── */

describe('the recommended dictionary catalogue', () => {
  const cardFor = (title: string): HTMLElement => {
    const card = [...document.querySelectorAll<HTMLElement>('.kvl-row')]
      .find((row) => row.textContent?.includes(title));
    expect(card, `card for ${title}`).toBeTruthy();
    return card!;
  };

  it('does not mark a pack installed just because a user pack is a substring', async () => {
    vi.stubGlobal('chrome', chromeStub([pack('EN')]));
    render(<DictPacksSection />);
    await waitFor(() => expect(cardFor('Wiktionary EN→ES')).toBeTruthy());

    // "EN".includes-style matching turned every title containing it into
    // "installed"; exact normalized equality is the rule now.
    expect(cardFor('Wiktionary EN→ES').textContent).not.toContain(t('dict.installed'));
    expect(cardFor('Wiktionary EN→EN').textContent).not.toContain(t('dict.installed'));
  });

  it('still marks the pack it really is (control)', async () => {
    vi.stubGlobal('chrome', chromeStub([pack('Wiktionary EN→ES')]));
    render(<DictPacksSection />);
    await waitFor(() => expect(cardFor('Wiktionary EN→ES')).toBeTruthy());

    expect(cardFor('Wiktionary EN→ES').textContent).toContain(t('dict.installed'));
    expect(cardFor('Wiktionary ES→EN').textContent).not.toContain(t('dict.installed'));
  });
});

/* ── 8 · The dialog: scroll, animation and Tab inside a closed root ───── */

describe('the vocabulary check dialog', () => {
  beforeEach(() => {
    vi.stubGlobal('chrome', chromeStub([]));
  });

  it('returns the step body to the top and keeps the question animation', async () => {
    const { root } = mountClosedRoot();
    const mount = root.querySelector('div') as HTMLElement;

    const { container } = render(
      <VocabCheck
        layout="dialog"
        bank={GLOSSED}
        l1="es"
        langName="español"
        before={estimate}
        preview={() => estimate}
        onSave={() => {}}
        seed={7}
      />,
      { container: mount.appendChild(document.createElement('div')) },
    );

    const body = container.querySelector<HTMLElement>('.kvl-scroll')!;
    expect(body).toBeTruthy();
    // Simulate having scrolled down the step.
    body.scrollTop = 240;

    const fakes = new Set(GLOSSED.fakes);
    for (const tile of container.querySelectorAll<HTMLButtonElement>('[data-vocab-grid] button')) {
      if (!fakes.has((tile.textContent ?? '').trim())) fireEvent.click(tile);
    }
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-vocab-next]')!);

    await waitFor(() => expect(container.querySelector('[data-check-word]')).not.toBeNull());
    // The new step starts at the top (its own scroller, same node).
    expect(container.querySelector<HTMLElement>('.kvl-scroll')!.scrollTop).toBe(0);
    // And the question carries the stage-swap animation again.
    expect(container.querySelector<HTMLElement>('[data-check-word]')!.className).toContain('kvl-stage-swap');
  });

  it('wraps Tab inside the closed root even with offsetParent === null', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: 'closed' });
    __registerShadowRootForTests(host, root);
    const mount = document.createElement('div');
    root.appendChild(mount);

    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <VocabTestDialog
          open={open}
          onOpenChange={setOpen}
          bank={GLOSSED}
          l1="es"
          langName="español"
          before={estimate}
          preview={() => estimate}
          onSave={() => {}}
        />
      );
    }

    await act(async () => {
      render(
        <PortalContainerProvider container={mount}>
          <Harness />
        </PortalContainerProvider>,
        { container: mount },
      );
    });

    const dialog = root.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).toBeTruthy();

    // A fixed/portalled subtree can report no offsetParent for the control the
    // user is ON; the old filter then dropped it, `indexOf` answered -1 and Tab
    // jumped back to the FIRST control instead of moving on.
    const buttons = [...dialog.querySelectorAll<HTMLButtonElement>('button:not([disabled])')];
    expect(buttons.length).toBeGreaterThan(2);
    const current = buttons[1];
    const nextControl = buttons[2];
    Object.defineProperty(current, 'offsetParent', { configurable: true, get: () => null });

    current.focus();
    expect(root.activeElement).toBe(current);

    const ev = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true, composed: true });
    await act(async () => { dialog.dispatchEvent(ev); });

    // Tab is consumed AND advances to the NEXT control, inside the window.
    expect(ev.defaultPrevented).toBe(true);
    expect(root.activeElement, 'Tab must not jump back to the first control').not.toBe(buttons[0]);
    expect(root.activeElement).toBe(nextControl);
  });
});
