/**
 * PR #198 — the parity/state audit, points 1, 2, 3, 5 and 6.
 *
 * Each case reproduces the defect it closes:
 *   1. the onboarding AI step wrote the store from a stale closure, so the
 *      provider click that also picks a model ended up with `provider` where it
 *      started (and a compat preset lost its wire format);
 *   2. «Manual» was deleted from the mapping, so the Cards tab auto-detected the
 *      field again on its next pass;
 *   3. the rail's «Words» view was mounted without the capture handler, so «+»
 *      only wrote a status;
 *   5. the slider had no Chromium fill (Firefox-only `::-moz-range-progress`);
 *   6. the quick-access guard omitted `q-autotrack`, `||` resurrected a cleared
 *      shortcut and the AI summary demanded a key even on a keyless loopback.
 */
import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { sendMessage } from 'webext-bridge/content-script';
import { sendMessage as optionsSend } from 'webext-bridge/options';

vi.mock('sonner', () => ({ toast: vi.fn(), Toaster: () => null }));
vi.mock('webext-bridge/options', () => ({ sendMessage: vi.fn() }));
vi.mock('webext-bridge/content-script', () => ({ sendMessage: vi.fn(), onMessage: vi.fn() }));

import { Onboarding } from '../../src/onboarding/Onboarding';
import { MappingStep } from '../../src/onboarding/steps/MappingStep';
import { CardsTab } from '../../src/app/components/tabs/CardsTab';
import { SettingsTab } from '../../src/app/components/tabs/SettingsTab';
import { TranscriptRail, type TranscriptRailProps } from '../../src/content/ui/TranscriptRail';
import { Slider } from '../../src/ui/primitives/controls';
import { __registerShadowRootForTests } from '../../src/content/shadow-host';
import { useKivaraStore } from '../../src/shared/use-kivara-store';
import { buildPreviewData } from '../../src/shared/preview-data';
import { DEFAULT_MODEL_BY_PROVIDER } from '../../src/shared/ai-models';
import { defaultDeckName } from '../../src/shared/study/decks';
import { DEFAULT_SHORTCUT_MAP } from '../../src/shared/shortcuts';
import {
  DEFAULT_AI, DEFAULT_ANKI_MAPPING, DEFAULT_CAPTURE, DEFAULT_CLEANUP, DEFAULT_ONBOARDING,
  DEFAULT_PANEL_POSITION, DEFAULT_SHORTCUTS, DEFAULT_STUDY, DEFAULT_SUBTITLE_STYLES,
  DEFAULT_TELEMETRY, DEFAULT_TRANSLATE, DEFAULT_TTS, DEFAULT_VIP,
} from '../../src/shared/store';
import { t } from '../../src/shared/i18n';
import type { AnkiMapping } from '../../src/shared/types';
import type { StudyBinding } from '../../src/content/ui/study';
import type { SubtitleCue } from '../../src/content/platform-adapters/types';
import type { WordStatus } from '../../src/shared/study/wordStatus';
import { createAnkiMessagesFake } from '../helpers/anki-messages';

vi.setConfig({ testTimeout: 30_000 });

const send = vi.mocked(sendMessage);
const sendOptions = vi.mocked(optionsSend);
/** The deck `deckFor` resolves for English — the wizard's own default. */
const DEFAULT_DECK = defaultDeckName('en');

function chromeStub(): Record<string, unknown> {
  return {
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
    permissions: { contains: async () => true, getAll: async () => ({ origins: [], permissions: [] }), request: async () => true },
    tabs: { query: async () => [], sendMessage: async () => ({}), create: vi.fn(), onRemoved: { addListener() {} } },
    commands: { getAll: async () => [], onCommand: { addListener() {} } },
    action: {},
  };
}

/** The store exactly as a fresh profile has it, optionally with AI/keys set. */
function resetStore(overrides: Partial<ReturnType<typeof useKivaraStore.getState>> = {}): void {
  const current = useKivaraStore.getState();
  useKivaraStore.setState({
    ...current,
    enabled: true,
    subtitlesVisible: true,
    panelOpen: false,
    isDarkMode: true,
    mode: 'learning',
    subtitleStyles: { ...DEFAULT_SUBTITLE_STYLES },
    ankiMapping: { ...DEFAULT_ANKI_MAPPING, fieldSources: {} },
    capture: { ...DEFAULT_CAPTURE },
    cleanup: { ...DEFAULT_CLEANUP },
    translate: { ...DEFAULT_TRANSLATE },
    study: { ...DEFAULT_STUDY },
    ai: { ...DEFAULT_AI },
    vip: { ...DEFAULT_VIP },
    tts: { ...DEFAULT_TTS },
    panelPosition: DEFAULT_PANEL_POSITION,
    onboarding: { ...DEFAULT_ONBOARDING },
    telemetry: { ...DEFAULT_TELEMETRY },
    shortcuts: { ...DEFAULT_SHORTCUTS },
    ...overrides,
  }, true);
}

function ankiFake(fields: string[] = ['word', 'sentence']): void {
  const fake = createAnkiMessagesFake({
    resolve: {
      version: 6,
      // The ACTIVE language's default deck — what `deckFor` resolves, so the
      // step stays on the picker (a list without it switches to "create" mode)
      // — plus a second deck the test can actually SELECT: changing the control
      // to the value it already shows is a no-op and never reaches the store.
      deckNames: [DEFAULT_DECK, 'Deck'],
      modelNames: ['Basic'],
      modelFieldNames: fields,
    },
  });
  const impl = ((type: string, data?: unknown) =>
    fake.send(type, data)) as unknown as typeof sendMessage;
  // The wizard talks to the worker through the OPTIONS bridge, the Cards tab
  // through the content-script one: drive both.
  send.mockImplementation(impl);
  sendOptions.mockImplementation(impl);
}

beforeEach(() => {
  cleanup();
  vi.stubGlobal('chrome', chromeStub());
  send.mockReset();
  sendOptions.mockReset();
  send.mockResolvedValue({} as never);
  sendOptions.mockResolvedValue({} as never);
  resetStore();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/* ── 1 · The onboarding AI step composes its writes ───────────────────── */

const footer = (back = false) =>
  screen.getByTestId(back ? 'onboarding-back' : 'onboarding-next') as HTMLButtonElement;

/** Walk the wizard to the `ai` step: lang → level → anki → mapping → dict → ai. */
async function gotoAiStep(): Promise<void> {
  ankiFake();
  render(<Onboarding />);
  fireEvent.click(footer());                        // welcome → lang
  fireEvent.click(footer());                        // lang → level
  fireEvent.click(document.querySelector('[data-level-option="A2"]')!);
  await waitFor(() => expect(footer().disabled).toBe(false));
  fireEvent.click(footer());                        // level → anki
  await waitFor(() => expect(footer().disabled).toBe(false));
  fireEvent.click(footer());                        // anki → mapping
  await waitFor(() => expect((screen.getByTestId('onboarding-deck-select') as HTMLButtonElement).disabled).toBe(false));
  fireEvent.change(screen.getByTestId('onboarding-model-select'), { target: { value: 'Basic' } });
  fireEvent.change(screen.getByTestId('onboarding-deck-select'), { target: { value: 'Deck' } });
  await waitFor(() => expect(footer().disabled).toBe(false));
  fireEvent.click(footer());                        // mapping → dict
  await waitFor(() => expect(footer().disabled).toBe(false));
  fireEvent.click(footer());                        // dict → ai
  await waitFor(() => expect(document.querySelector('[role="radiogroup"]')).not.toBeNull());
}

describe('1 — the onboarding AI step', () => {
  it('keeps BOTH the provider and the model of a single provider click', async () => {
    resetStore({ ai: { ...DEFAULT_AI, provider: 'disabled', model: '' } });
    await gotoAiStep();

    const tile = screen.getAllByRole('radio').find((b) => b.textContent?.includes('OpenAI'))!;
    fireEvent.click(tile);

    const ai = useKivaraStore.getState().ai;
    // Two writes in one click (provider, then model). With the closure-based
    // setters the second one restored `disabled`.
    expect(ai.provider).toBe('openai');
    expect(ai.model).toBe(DEFAULT_MODEL_BY_PROVIDER.openai);
  });

  it('writes url + model + wire format when a compatible preset is picked', async () => {
    resetStore({
      ai: { ...DEFAULT_AI, provider: 'openai-compatible', model: '', apiFormat: 'anthropic-messages' },
    });
    await gotoAiStep();

    const chip = screen.getByRole('button', { name: 'OpenRouter' });
    fireEvent.click(chip);

    const ai = useKivaraStore.getState().ai;
    expect(ai.baseUrl).toBe('https://openrouter.ai/api/v1');
    expect(ai.model).toBe('openrouter/auto');
    // The wire format is part of the endpoint: without it the row kept
    // 'anthropic-messages' and every call went out in the wrong shape.
    expect(ai.apiFormat).toBe('openai-chat');
  });

  it('returns the wizard body to the top on every step change', async () => {
    ankiFake();
    render(<Onboarding />);
    const main = document.querySelector('main')!;
    expect(main).toBeTruthy();
    main.scrollTop = 480;

    fireEvent.click(footer()); // welcome → lang

    await waitFor(() => expect(main.scrollTop).toBe(0));
  });
});

/* ── 2 · «Manual» survives MappingStep → CardsTab ─────────────────────── */

describe('2 — an explicit «Manual» choice', () => {
  /** The source control of one field row: the row's own Kivara Select. */
  const fieldRowSelect = (field: string): HTMLButtonElement =>
    [...document.querySelectorAll<HTMLElement>('div')]
      .filter((d) => d.className.includes('h-[52px]') && d.textContent?.trim().startsWith(field))
      .map((d) => d.querySelector<HTMLButtonElement>('button[role="combobox"]'))
      .filter((s): s is HTMLButtonElement => !!s)
      .at(-1)!;

  it('is STORED (not deleted) by the mapping step', () => {
    const setMapping = vi.fn();
    const mapping: AnkiMapping = { ...DEFAULT_ANKI_MAPPING, modelName: 'Basic', decks: { en: 'Deck' } };
    render(
      <MappingStep
        lang="en"
        mapping={mapping}
        setMapping={setMapping}
        decks={['Deck']}
        models={['Basic']}
        fields={['word', 'sentence']}
        busy={false}
        deckCreateMode={false}
        setDeckCreateMode={() => {}}
        modelCreateMode={false}
        setModelCreateMode={() => {}}
        onLoadDecks={() => {}}
        onLoadFields={() => {}}
      />,
    );

    const select = fieldRowSelect('word');
    fireEvent.change(select, { target: { value: 'manual' } });

    expect(setMapping).toHaveBeenCalled();
    const next = setMapping.mock.calls.at(-1)![0] as AnkiMapping;
    // The bug: `delete next[field]`, which the Cards tab reads as "not set" and
    // re-detects on its next pass.
    expect(next.fieldSources.word).toBe('manual');
  });

  it('survives the Cards tab connecting, and «Sin asignar» lists only manual fields', async () => {
    // The filter row only exists with >3 fields (CardsTab hides it below that).
    const FIELDS = ['word', 'phonetic', 'sentence', 'translation', 'picture'];
    ankiFake(FIELDS);
    const mapping: AnkiMapping = {
      ...DEFAULT_ANKI_MAPPING,
      modelName: 'Basic',
      deckName: 'Deck',
      decks: { en: 'Deck' },
      fieldSources: { word: 'manual' },
    };

    function Harness() {
      const [m, setM] = useState<AnkiMapping>(mapping);
      return (
        <CardsTab
          mapping={m}
          setMapping={setM}
          mockData={buildPreviewData()}
          episodeLang="en"
        />
      );
    }
    render(<Harness />);

    /** Field rows are the expandable buttons, one per mapped field. */
    const rowTexts = () => [...document.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')]
      .map((b) => b.textContent?.trim() ?? '')
      .filter((txt) => FIELDS.some((f) => txt.startsWith(f)));

    await waitFor(() => expect(rowTexts().length).toBe(FIELDS.length));

    // «word» keeps the manual choice across the connection effect: its own row
    // still says Manual and wears no "auto" badge.
    const wordRow = rowTexts().find((txt) => txt.startsWith('word'))!;
    expect(wordRow).not.toContain('auto');

    // And the filter agrees with the row: only the manual field is left.
    fireEvent.click(screen.getByRole('button', { name: t('cards.onlyUnmapped') }));
    await waitFor(() => {
      const texts = rowTexts();
      expect(texts.length).toBe(1);
      expect(texts[0].startsWith('word')).toBe(true);
      // The row really reads as Manual, and wears no "auto" badge.
      expect(texts[0]).toContain(t('cards.srcLabelManual'));
    });
  });
});

/* ── 3 · The «Words of the episode» wiring ────────────────────────────── */

const RAIL_CUES: SubtitleCue[] = [
  { id: 'c0', text: 'The cat sat on the mat', start: 0, end: 3000, language: 'en' },
  { id: 'c1', text: 'a dog ran away', start: 4000, end: 7000, language: 'en' },
  { id: 'c2', text: 'The cat slept there', start: 8000, end: 11000, language: 'en' },
];

function railStudy(): StudyBinding {
  return {
    statusOf: () => 'new' as WordStatus,
    detailOf: () => ({ status: 'new' }) as never,
    setStatus: vi.fn(),
    inAnki: () => false,
    userStatusOf: () => undefined,
  };
}

function railProps(overrides: Partial<TranscriptRailProps> = {}): TranscriptRailProps {
  return {
    cues: RAIL_CUES,
    activeIndex: 0,
    lang: 'en',
    study: railStudy(),
    newMarks: 'dotted',
    savedWords: new Set<string>(),
    translation: 'visible',
    onTranslationChange: () => {},
    listenFirst: false,
    media: null,
    view: 'words',
    onViewChange: () => {},
    onSeek: vi.fn(),
    onReplay: () => {},
    onReplaySlow: () => {},
    autoPause: false,
    onToggleAutoPause: () => {},
    loop: false,
    onToggleLoop: () => {},
    speed: 1,
    onSpeed: () => {},
    playing: false,
    pauseOnExplain: false,
    onStudyPause: () => {},
    onStudyResume: () => {},
    ai: null,
    uiLang: 'es',
    nativeLang: 'es',
    panelOpen: false,
    onTogglePanel: () => {},
    isDarkMode: false,
    onToggleDarkMode: () => {},
    onClose: () => {},
    ...overrides,
  };
}

describe('3 — «Words of the episode» inside the rail', () => {
  it('saves through the rail\'s capture flow instead of writing a status', async () => {
    const onSaveWord = vi.fn();
    const { container } = render(<TranscriptRail {...railProps({ onSaveWord })} />);

    const save = await waitFor(() => {
      const button = container.querySelector<HTMLButtonElement>('[data-ep-row="cat"] [data-ep-save]');
      expect(button).toBeTruthy();
      return button!;
    });
    fireEvent.click(save);

    expect(onSaveWord).toHaveBeenCalledTimes(1);
    const [word, sentence] = onSaveWord.mock.calls[0] as [string, string];
    expect(word.toLowerCase()).toBe('cat');
    // The sentence comes from the cue the word lives in, not from the overlay.
    expect(sentence).toContain('cat');
  });

  it('cycles the occurrences when the word label is clicked', async () => {
    const onSeek = vi.fn();
    const { container } = render(<TranscriptRail {...railProps({ onSeek })} />);

    const label = await waitFor(() => {
      const button = [...container.querySelectorAll<HTMLButtonElement>('[data-ep-word]')]
        .find((b) => (b.textContent ?? '').trim().startsWith('cat'));
      expect(button).toBeTruthy();
      return button!;
    });

    // «cat» lives in cue 0 and cue 2.
    fireEvent.click(label);
    fireEvent.click(label);
    fireEvent.click(label);
    expect(onSeek.mock.calls.map(([cue]) => cue)).toEqual([0, 2, 0]);
  });
});

/* ── 5 · The slider keeps its native input AND a Chromium fill ────────── */

describe('5 — the range slider', () => {
  it('drives --sl-fill proportionally inside a closed shadow root', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: 'closed' });
    __registerShadowRootForTests(host, root);
    const mount = document.createElement('div');
    root.appendChild(mount);

    const { rerender } = render(<Slider aria-label="opacidad" min={0} max={100} value={25} onChange={() => {}} />, { container: mount });
    const input = root.querySelector<HTMLInputElement>('input[type="range"]')!;
    expect(input).toBeTruthy();
    expect(input.style.getPropertyValue('--sl-fill')).toBe('25%');

    rerender(<Slider aria-label="opacidad" min={20} max={60} value={40} onChange={() => {}} />);
    // Halfway through the window, not across 0..100.
    expect(root.querySelector<HTMLInputElement>('input[type="range"]')!.style.getPropertyValue('--sl-fill')).toBe('50%');

    // The native event contract the closed-root test relies on.
    const onChange = vi.fn();
    rerender(<Slider aria-label="opacidad" min={0} max={100} value={10} onChange={onChange} />);
    fireEvent.change(root.querySelector('input[type="range"]')!, { target: { value: '55' } });
    expect(onChange).toHaveBeenCalledWith({ target: { value: '55' } });
    // A zero-width window must not paint NaN into the gradient.
    rerender(<Slider aria-label="opacidad" min={5} max={5} value={5} onChange={() => {}} />);
    expect(root.querySelector<HTMLInputElement>('input[type="range"]')!.style.getPropertyValue('--sl-fill')).toBe('0%');
  });
});

/* ── 6 · Preferencias: the quick-access guard, cleared keys, loopback AI ── */

function mountSettings(): ReturnType<typeof render> {
  return render(<SettingsTab />);
}

const searchField = () => document.querySelector<HTMLInputElement>('input[type="search"]')!;

describe('6 — Preferencias', () => {
  it('renders the auto-subtitle row when its own copy is searched', async () => {
    mountSettings();
    await waitFor(() => expect(searchField()).not.toBeNull());

    fireEvent.change(searchField(), { target: { value: t('set.autoSubtitle') } });

    // The row lives in Quick access; the guard used to omit `q-autotrack`, so
    // the list stayed empty while the counter said "1 result".
    await waitFor(() => expect(screen.getAllByText(t('set.autoSubtitle')).length).toBeGreaterThan(0));
  });

  it('pulls the shortcut editor in the first time the section opens', async () => {
    mountSettings();
    const keysHeader = await waitFor(() => {
      const button = [...document.querySelectorAll('button')]
        .find((b) => b.textContent?.includes(t('set.keyboardShortcutsTitle')));
      expect(button).toBeTruthy();
      return button!;
    });
    // The section may open from the persisted state; either way, unfolding it
    // must paint the editor — which now arrives as a LAZY chunk (see
    // dist-artifacts for the artifact side of that split).
    fireEvent.click(keysHeader);
    await waitFor(() => expect(document.querySelector('[data-kvl-shortcut-editor]')).not.toBeNull());
    expect(document.querySelectorAll('[data-kvl-shortcut-editor] [role="button"], [data-kvl-shortcut-editor] button').length)
      .toBeGreaterThan(3);
  });

  it('does not resurrect a shortcut the user cleared', async () => {
    resetStore({ shortcuts: { ...DEFAULT_SHORTCUT_MAP, save: '', autoPause: '' } });
    mountSettings();

    const keysHeader = await waitFor(() => {
      const button = [...document.querySelectorAll('button')]
        .find((b) => b.textContent?.includes(t('set.keyboardShortcutsTitle')));
      expect(button).toBeTruthy();
      return button!;
    });
    // The summary is the first three combos; «save» cleared must vanish, not
    // fall back to its default.
    expect(keysHeader.textContent).not.toContain(DEFAULT_SHORTCUT_MAP.save);

    // And the Quick row for auto-pause keeps no combo hint.
    const pauseRow = [...document.querySelectorAll('.kvl-row')]
      .find((row) => row.textContent?.includes(t('rail.autoPause')))!;
    expect(pauseRow.textContent).not.toContain(DEFAULT_SHORTCUT_MAP.autoPause);
  });

  it('reads a keyless loopback as configured', async () => {
    resetStore({
      ai: { ...DEFAULT_AI, provider: 'openai-compatible', apiKey: '', baseUrl: 'http://localhost:11434/v1' },
    });
    mountSettings();

    const aiHeader = await waitFor(() => {
      const button = [...document.querySelectorAll('button')]
        .find((b) => b.textContent?.includes(t('set.sectionAiPremium')));
      expect(button).toBeTruthy();
      return button!;
    });
    // Ollama/LM Studio need no key: «sin clave» was a lie about a usable setup.
    expect(aiHeader.textContent).not.toContain(t('set.summaryNoKey'));
  });
});

/* ── The rail's two views, both mounted ───────────────────────────────── */

describe('the rail keeps BOTH views mounted, like the prototype', () => {
  it('hides the inactive panel instead of unmounting it', () => {
    const { container, rerender } = render(<TranscriptRail {...railProps({ view: 'words' })} />);
    const words = container.querySelector<HTMLElement>('#kivara-rail-body-words')!;
    const lines = container.querySelector<HTMLElement>('#kivara-rail-body-lines')!;
    expect(words, 'the words panel exists').not.toBeNull();
    expect(lines, 'and so does the lines panel').not.toBeNull();
    // Both panels exist at once: a view that unmounts rebuilds its own scroller
    // and the user lands back at the start of the list.
    expect(words.hasAttribute('hidden'), 'the shown one is not hidden').toBe(false);
    expect(lines.hasAttribute('hidden'), 'the other one is').toBe(true);
    expect(words.className, 'the shown view animates in').toContain('kvl-view-enter');
    expect(lines.className, 'the hidden one is display:none').toContain('hidden');
    expect(lines.className, 'and does not animate').not.toContain('kvl-view-enter');
  });

  it('switching views does not rebuild the words list', () => {
    const { container, rerender } = render(<TranscriptRail {...railProps({ view: 'words' })} />);
    const scroller = container.querySelector<HTMLElement>('#kivara-rail-body-words [class*="overflow-y-auto"]');
    expect(scroller, 'the words list has its own scroller').not.toBeNull();
    rerender(<TranscriptRail {...railProps({ view: 'lines' })} />);
    // The very same node: its scroll offset survives the switch.
    expect(container.querySelector('#kivara-rail-body-words [class*="overflow-y-auto"]')).toBe(scroller);
    // …and the vocabulary is still there while the other view shows, so the
    // list is not emptied (an empty list clamps the offset back to the top).
    expect(container.querySelectorAll('#kivara-rail-body-words [data-ep-word]').length).toBeGreaterThan(0);
  });
});
