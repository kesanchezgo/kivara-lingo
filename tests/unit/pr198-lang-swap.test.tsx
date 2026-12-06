/**
 * The language pair must move atomically (PR #198 follow-up, the audit's
 * preventive note).
 *
 * `LangStep.swap` — and its "the picked language is already in the other slot"
 * branch — fire BOTH setters inside ONE click. `Onboarding` wired them as
 * `setTranslate({ ...translate, … })` from the render's snapshot, so the second
 * write restored the field the first one had just changed (the exact stale
 * closure that broke AIStep's provider pick). Today `canSwap` is false because
 * only `en` is learnable and only `es` speaks, so the branch is unreachable —
 * the defect would ship the day a second language opens.
 *
 * The mock of the language registry below IS that day: it opens the pair, which
 * is the only state in which the swap can be exercised at all.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('sonner', () => ({ toast: vi.fn(), Toaster: () => null }));
vi.mock('webext-bridge/options', () => ({ sendMessage: vi.fn() }));
vi.mock('webext-bridge/content-script', () => ({ sendMessage: vi.fn(), onMessage: vi.fn() }));
vi.mock('../../src/shared/languages', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/shared/languages')>();
  return {
    ...real,
    // A second language is open for both slots: the pair is swappable.
    canLearn: (code: string) => code === 'en' || code === 'es',
    canSpeak: (code: string) => code === 'en' || code === 'es',
  };
});

import { Onboarding } from '../../src/onboarding/Onboarding';
import { useKivaraStore } from '../../src/shared/use-kivara-store';
import { t } from '../../src/shared/i18n';
import {
  DEFAULT_AI, DEFAULT_ANKI_MAPPING, DEFAULT_CAPTURE, DEFAULT_CLEANUP, DEFAULT_ONBOARDING,
  DEFAULT_PANEL_POSITION, DEFAULT_SHORTCUTS, DEFAULT_STUDY, DEFAULT_SUBTITLE_STYLES,
  DEFAULT_TELEMETRY, DEFAULT_TRANSLATE, DEFAULT_TTS, DEFAULT_VIP,
} from '../../src/shared/store';

function resetStore(): void {
  const current = useKivaraStore.getState();
  useKivaraStore.setState({
    ...current,
    enabled: true,
    isDarkMode: true,
    mode: 'learning',
    subtitleStyles: { ...DEFAULT_SUBTITLE_STYLES },
    ankiMapping: { ...DEFAULT_ANKI_MAPPING, fieldSources: {} },
    capture: { ...DEFAULT_CAPTURE },
    cleanup: { ...DEFAULT_CLEANUP },
    // The pair the wizard opens with: English → Spanish.
    translate: { ...DEFAULT_TRANSLATE, sourceLang: 'en', targetLanguage: 'es' },
    study: { ...DEFAULT_STUDY },
    ai: { ...DEFAULT_AI },
    vip: { ...DEFAULT_VIP },
    tts: { ...DEFAULT_TTS },
    panelPosition: DEFAULT_PANEL_POSITION,
    onboarding: { ...DEFAULT_ONBOARDING },
    telemetry: { ...DEFAULT_TELEMETRY },
    shortcuts: { ...DEFAULT_SHORTCUTS },
  }, true);
}

beforeEach(() => {
  vi.stubGlobal('chrome', {
    runtime: {
      sendMessage: async () => ({}),
      onMessage: { addListener() {}, removeListener() {} },
      onConnect: { addListener() {}, removeListener() {} },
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
    tabs: { query: async () => [], sendMessage: async () => ({}), create: vi.fn(), onRemoved: { addListener() {} } },
    commands: { getAll: async () => [], onCommand: { addListener() {} } },
    action: {},
  });
  useKivaraStore.persist?.clearStorage?.();
  resetStore();
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.textContent = '';
});

describe('the onboarding language swap', () => {
  it('moves BOTH slots in one click, never collapsing them', async () => {
    render(<Onboarding />);
    // welcome → lang
    fireEvent.click(screen.getByTestId('onboarding-next'));

    const swap = await waitFor(() => {
      const button = screen.queryByTitle(t('onb.swapLangs'));
      expect(button, 'the swap is offered once the reversed pair is open').toBeTruthy();
      return button!;
    });
    expect(useKivaraStore.getState().translate).toMatchObject({ sourceLang: 'en', targetLanguage: 'es' });

    fireEvent.click(swap);

    await waitFor(() => {
      const tr = useKivaraStore.getState().translate;
      // With the closure-based wiring the second write undid the first and the
      // pair collapsed onto one language.
      expect(tr.sourceLang).toBe('es');
      expect(tr.targetLanguage).toBe('en');
    });
    const tr = useKivaraStore.getState().translate;
    expect(tr.sourceLang).not.toBe(tr.targetLanguage);
  });
});
