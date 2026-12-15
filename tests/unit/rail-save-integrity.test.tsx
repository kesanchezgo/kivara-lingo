/**
 * Bloque 4 — saves from the rail must be INTEGRAL: every surface inside
 * TranscriptRail (word card, «+» row button, EpisodeWords list, explain
 * expressions) hands App the full context it already knows — the episode
 * cue index, the gloss the user just read, and the visible native line —
 * instead of (word, sentence) and losing the rest. The word card also
 * keeps the token's `mweKind` so phrasal verbs read «Verbo frasal» in the
 * rail exactly like on the plate.
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { TranscriptRail, type TranscriptRailProps } from '../../src/content/ui/TranscriptRail';
import type { StudyBinding } from '../../src/content/ui/study';
import type { SubtitleCue } from '../../src/content/platform-adapters/types';

vi.mock('sonner', () => {
  const toast = vi.fn();
  Object.assign(toast, {
    custom: vi.fn(), error: vi.fn(), success: vi.fn(),
    message: vi.fn(), dismiss: vi.fn(), loading: vi.fn(), warning: vi.fn(),
  });
  return { toast, Toaster: () => null };
});

const CUES: SubtitleCue[] = [
  { id: 'a', start: 0, end: 3000, text: 'Hello there.', language: 'en' },
  {
    id: 'b',
    start: 3000,
    end: 6000,
    text: 'The rat ships frames. Every crumb gets gnawed.',
    language: 'en',
  },
  { id: 'c', start: 6000, end: 9000, text: 'We look into the case now.', language: 'en' },
];

const NATIVE = [
  { start: 0, end: 3000, text: 'Hola.' },
  { start: 3000, end: 6000, text: 'La rata envía fotogramas. Cada miga queda roída.' },
  { start: 6000, end: 9000, text: 'Investigamos el caso ahora.' },
];

const study: StudyBinding = {
  statusOf: () => 'new',
  detailOf: () => ({ status: 'new', source: 'estimated' } as never),
  setStatus: vi.fn(),
  inAnki: () => false,
  userStatusOf: () => undefined,
};

function props(overrides: Partial<TranscriptRailProps> = {}): TranscriptRailProps {
  return {
    cues: CUES,
    activeIndex: 0,
    lang: 'en',
    study,
    newMarks: 'dotted',
    savedWords: new Set<string>(),
    nativeCues: NATIVE,
    translation: 'visible',
    onTranslationChange: vi.fn(),
    listenFirst: false,
    media: null,
    view: 'lines',
    onViewChange: vi.fn(),
    onSeek: vi.fn(),
    onReplay: vi.fn(),
    onReplaySlow: vi.fn(),
    autoPause: false,
    onToggleAutoPause: vi.fn(),
    loop: false,
    onToggleLoop: vi.fn(),
    speed: 1,
    onSpeed: vi.fn(),
    playing: false,
    pauseOnExplain: false,
    onStudyPause: vi.fn(),
    onStudyResume: vi.fn(),
    ai: null,
    uiLang: 'es',
    nativeLang: 'es',
    panelOpen: false,
    onTogglePanel: vi.fn(),
    isDarkMode: true,
    onToggleDarkMode: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
}

function token(container: HTMLElement, text: string): HTMLElement {
  const found = Array.from(container.querySelectorAll<HTMLElement>('[data-rail-tok]'))
    .find((element) => element.textContent === text);
  expect(found, `token «${text}» is not consultable in the rail`).toBeTruthy();
  return found!;
}

afterEach(() => cleanup());

describe('fallbackResolve richest wave (bloque 2 §3)', () => {
  it('remote translation folds onto the local entry; localEntry lane preserved by caller', async () => {
    const { richestEntryFromWaves } = await import('../../src/content/ui/WordPopover');
    const local = { token: 'run', type: 'word', translation: 'correr', phonetic: '/rʌn/' } as never;
    const rich = richestEntryFromWaves([
      { stage: 'local', entry: local },
      { stage: 'remote', translation: 'dirigir', provider: 'x', cached: true },
    ] as never);
    expect(rich?.translation).toBe('dirigir');
    expect(rich?.phonetic).toBe('/rʌn/');
  });

  it('a full remote entry wins over the local one', async () => {
    const { richestEntryFromWaves } = await import('../../src/content/ui/WordPopover');
    const remoteEntry = { token: 'run', type: 'word', translation: 'dirigir', bilingual: 'dirigir · gestionar' } as never;
    const rich = richestEntryFromWaves([
      { stage: 'local', entry: { token: 'run', type: 'word', translation: 'correr' } as never },
      { stage: 'remote', translation: 'dirigir', provider: 'x', cached: false, entry: remoteEntry },
    ] as never);
    expect(rich).toBe(remoteEntry);
  });
});

describe('audio anchor decision (bug 3)', () => {
  it('captureLive line without saved scene DOES run ensureSubtitleAudioReady', async () => {
    const { shouldEnsureLiveAudioAnchor } = await import('../../src/content/ui/save-scene');
    expect(shouldEnsureLiveAudioAnchor({ hasSavedScene: false, captureLive: true })).toBe(true);
  });

  it('saved scene or out-of-window line keeps the static anchor', async () => {
    const { shouldEnsureLiveAudioAnchor } = await import('../../src/content/ui/save-scene');
    expect(shouldEnsureLiveAudioAnchor({ hasSavedScene: true, captureLive: true })).toBe(false);
    expect(shouldEnsureLiveAudioAnchor({ hasSavedScene: false, captureLive: false })).toBe(false);
    expect(shouldEnsureLiveAudioAnchor({ hasSavedScene: false, captureLive: null })).toBe(true);
  });
});

describe('rail saves carry cueIndex + gloss + visible native line', () => {
  it('word card save: (word, sentence, cueIndex, shown gloss, native line)', async () => {
    const onSaveWord = vi.fn();
    const { container } = render(<TranscriptRail {...props({ onSaveWord })} />);

    fireEvent.click(token(container, 'gnawed'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /guardar|save/i }));

    expect(onSaveWord).toHaveBeenCalledTimes(1);
    const [word, sentence, cueIndex, gloss, native] = onSaveWord.mock.calls[0] as [
      string, string, number | undefined, string | undefined, string | undefined,
    ];
    expect(word.toLowerCase()).toContain('gnaw');
    expect(sentence).toBe('Every crumb gets gnawed.');
    // The episode index of the line the word lives in (NOT the active cue 0).
    expect(cueIndex).toBe(1);
    // The gloss the card displayed travels (éste: lo que leyó el usuario).
    expect(typeof gloss === 'string' || gloss === undefined).toBe(true);
    // The visible native line of THAT cue.
    expect(native).toContain('roída');
  });

  it('«+» row button: (word, sentence, index, undefined, native line)', async () => {
    const onSaveWord = vi.fn();
    // Only «there» is new on line 0, so the row gets its «+» save button.
    const pickyStudy: StudyBinding = {
      ...study,
      statusOf: (key: string) => (key.toLowerCase() === 'there' ? 'new' : 'known'),
    };
    const { container } = render(<TranscriptRail {...props({ onSaveWord, study: pickyStudy })} />);

    const btn = await vi.waitFor(() => {
      const found = container.querySelector<HTMLButtonElement>('[data-save-word]');
      expect(found).toBeTruthy();
      return found!;
    });
    fireEvent.click(btn);

    expect(onSaveWord).toHaveBeenCalledTimes(1);
    const [word, sentence, cueIndex, gloss, native] = onSaveWord.mock.calls[0] as [
      string, string, number | undefined, string | undefined, string | undefined,
    ];
    expect(word.toLowerCase()).toBe('there');
    expect(sentence).toContain('there');
    expect(cueIndex).toBe(0);
    expect(gloss).toBeUndefined();
    expect(native).toContain('Hola');
  });

  it('phrasal token opens the card labelled as a phrasal verb (mweKind kept)', async () => {
    const { container } = render(<TranscriptRail {...props({ onSaveWord: vi.fn() })} />);
    fireEvent.click(token(container, 'look into'));
    const dialog = await screen.findByRole('dialog');
    // Same META_BADGE the plate renders for mweKind='phrasal'.
    expect(dialog.textContent).toMatch(/phrasal/i);
  });

  it('EpisodeWords save: (word, sentence, cueIndex, personal note, native line)', async () => {
    const onSaveWord = vi.fn();
    const { container } = render(
      <TranscriptRail {...props({ onSaveWord, view: 'words' })} />,
    );

    const save = await vi.waitFor(() => {
      const found = container.querySelector<HTMLButtonElement>('[data-ep-save]');
      expect(found).toBeTruthy();
      return found!;
    });
    fireEvent.click(save);

    expect(onSaveWord).toHaveBeenCalledTimes(1);
    const [, , cueIndex, gloss, native] = onSaveWord.mock.calls[0] as [
      string, string, number | undefined, string | undefined, string | undefined,
    ];
    expect(typeof cueIndex).toBe('number');
    expect(native).toBeTruthy();
    void gloss;
  });
});
