/**
 * Rail word lookup + multi-line A–B loop.
 *
 * Two behaviours of the last rail pass live here, on the same fixture:
 *
 *  1. Clicking a consultable token opens the EXISTING `WordPopover` over that
 *     token, with the sentence that CONTAINS it — the token's character offset
 *     is what picks the sentence, so a line with two sentences proves the
 *     offset travelled. The save button must send that same sentence.
 *  2. Shift+click over two lines sets an A–B range in the rail (and clears it
 *     from the loop chip), while `useStudyPlayback`'s own tick — the existing
 *     fake-controller + fake-timer seam — loops from the range end back to the
 *     range start.
 *
 * The rail never writes `video.currentTime`: the tick goes through the
 * controller, exactly as it does in production.
 */
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { useStudyPlayback } from '../../src/content/ui/useStudyPlayback';
import { useKivaraStore } from '../../src/shared/use-kivara-store';
import {
  TranscriptRail,
  type TranscriptRailProps,
} from '../../src/content/ui/TranscriptRail';
import type { StudyBinding } from '../../src/content/ui/study';
import type {
  PlaybackController,
  SubtitleCue,
} from '../../src/content/platform-adapters/types';
import type { StudySettings } from '../../src/shared/types';

vi.mock('../../src/content/nlp/dictionary', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/content/nlp/dictionary')>();
  return {
    ...actual,
    lookupDictionary: (token: string, lang?: string) => {
      if (token.toLowerCase() === 'crumb') {
        return {
          token: 'crumb', type: 'word', translation: 'migaja',
          vip: {
            sense: {
              lexicalUnit: 'crumb', lemma: 'crumb', surface: 'crumb', pos: 'noun',
              senseId: 'crumb::food', contextualGloss: 'migaja',
              compatibleTranslations: ['migaja'], alternativeTranslations: [],
              confidence: 'high', evidence: [],
            },
          },
        } as never;
      }
      return actual.lookupDictionary(token, lang);
    },
  };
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
  { id: 'c', start: 6000, end: 9000, text: 'Nothing else happens.', language: 'en' },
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
    nativeCues: null,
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
    playing: true,
    pauseOnExplain: true,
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

/** The consultable token span whose surface text is exactly `text`. */
function token(container: HTMLElement, text: string): HTMLElement {
  const found = Array.from(container.querySelectorAll<HTMLElement>('[data-rail-tok]'))
    .find((element) => element.textContent === text);
  expect(found, `token «${text}» is not consultable in the rail`).toBeTruthy();
  return found!;
}

/** The visible line rows, addressed the way the existing rail tests do. */
function lineRows(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[data-kvl-cue] > [role="button"]'));
}

describe('rail word lookup', () => {
  afterEach(() => cleanup());

  it('opens the word card over the clicked token with that token\'s sentence', () => {
    const onSaveWord = vi.fn();
    const { container } = render(<TranscriptRail {...props({ onSaveWord })} />);

    // «gnawed» sits in the SECOND sentence of line b: the offset is what makes
    // the card quote «Every crumb gets gnawed.» and not the whole line.
    fireEvent.click(token(container, 'gnawed'));

    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-label')).toContain('gnawed');
    expect(dialog.textContent).toContain('Every crumb gets gnawed.');
    expect(dialog.textContent).not.toContain('The rat ships frames.');

    // The save path carries the same sentence, so the card's context is the
    // sentence the user is looking at — plus its episode index (bloque 4).
    fireEvent.click(within(dialog).getByRole('button', { name: /guardar|save/i }));
    expect(onSaveWord).toHaveBeenCalledTimes(1);
    expect(onSaveWord).toHaveBeenCalledWith(
      expect.stringMatching(/gnaw/i),
      'Every crumb gets gnawed.',
      1,
      undefined,
      undefined,
      undefined,
      'gnawed',
      expect.objectContaining({
        surface: 'gnawed',
        lookupKey: 'gnawed',
        lemma: 'gnawed',
        startOffset: 17,
        endOffset: 23,
        occurrenceIndex: 1,
        sentence: 'Every crumb gets gnawed.',
      }),
      undefined,
      'machine-translation',
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('R4A.3: Guardar otra acepción forwards forceNewSense, target and decision from the rail popover', async () => {
    const onSaveWord = vi.fn();
    const { container } = render(<TranscriptRail {...props({ onSaveWord, savedWords: new Set(['crumb']) })} />);
    fireEvent.click(token(container, 'crumb'));
    const dialog = screen.getByRole('dialog');
    const other = within(dialog).getByRole('button', { name: /Guardar otra acepción|Save another sense/i });
    fireEvent.click(other);
    expect(onSaveWord).toHaveBeenCalledTimes(1);
    const call = onSaveWord.mock.calls[0]!;
    expect(call[7], 'target').toEqual(expect.objectContaining({
      surface: 'crumb', lookupKey: 'crumb', lemma: 'crumb', sentence: 'Every crumb gets gnawed.',
    }));
    expect(call[8], 'decision').toEqual(expect.objectContaining({
      version: 1, mainGloss: 'migaja',
      target: expect.objectContaining({ surface: 'crumb' }),
    }));
    expect(call[10], 'forceNewSense').toBe(true);
  });

  it('closes on Escape and on an outside click', () => {
    const { container } = render(<TranscriptRail {...props()} />);

    fireEvent.click(token(container, 'rat'));
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(token(container, 'rat'));
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes the word card when the rail is closed', () => {
    const onClose = vi.fn();
    const { container } = render(<TranscriptRail {...props({ onClose })} />);
    fireEvent.click(token(container, 'rat'));
    expect(screen.getByRole('dialog')).toBeTruthy();

    fireEvent.click(screen.getByTitle(/Ocultar transcripción/));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('rail multi-line A–B loop', () => {
  afterEach(() => cleanup());

  function RangeHarness(): ReactElement {
    const [range, setRange] = useState<{ start: number; end: number } | null>(null);
    return (
      <TranscriptRail
        {...props({ loopRange: range, onLoopRangeChange: setRange })}
      />
    );
  }

  it('sets the range with Shift+click and clears it from the loop chip', () => {
    const { container } = render(<RangeHarness />);
    const rows = lineRows(container);
    expect(rows).toHaveLength(3);

    fireEvent.click(rows[2], { shiftKey: true });
    expect(container.querySelectorAll('[data-in-loop]')).toHaveLength(3);
    const clear = screen.getByTitle(/Quitar bucle de líneas/);
    expect(clear.textContent).toContain('Bucle 1–3');
    expect(clear.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(clear);
    expect(container.querySelectorAll('[data-in-loop]')).toHaveLength(0);
    expect(screen.getByRole('button', { name: /^Bucle$/ })).toBeTruthy();
  });

  it('clears the range when a line is clicked without Shift', () => {
    const { container } = render(<RangeHarness />);
    const rows = lineRows(container);

    fireEvent.click(rows[1], { shiftKey: true });
    expect(container.querySelectorAll('[data-in-loop]')).toHaveLength(2);

    fireEvent.click(rows[2]);
    expect(container.querySelectorAll('[data-in-loop]')).toHaveLength(0);
  });
});

/* ── The tick: range end → range start, through the controller ─────────── */

interface FakeController {
  api: PlaybackController;
  setTime(ms: number): void;
}

function fakeController(): FakeController {
  let timeMs = 0;
  let rate = 1;
  const api: PlaybackController = {
    seek: vi.fn(async (ms: number) => {
      timeMs = ms;
    }),
    play: vi.fn(async () => {}),
    pause: vi.fn(),
    getRate: () => rate,
    setRate: (next: number) => {
      rate = next;
    },
    isPaused: () => false,
    currentTimeMs: () => timeMs,
  };
  return { api, setTime: (ms) => (timeMs = ms) };
}

let nowMs = 0;
let studyBefore: StudySettings;

beforeEach(() => {
  vi.useFakeTimers();
  nowMs = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
  const state = useKivaraStore.getState();
  studyBefore = state.study;
  // No auto-pause in the way: the only observable effect must be the loop.
  useKivaraStore.setState({ study: { ...state.study, autoPauseCue: false } });
});

afterEach(() => {
  cleanup();
  useKivaraStore.setState({ study: studyBefore });
  vi.useRealTimers();
});

function tick(controller: FakeController, videoMs: number, wallMs: number): void {
  controller.setTime(videoMs);
  nowMs = wallMs;
  act(() => {
    vi.advanceTimersByTime(100);
  });
}

describe('useStudyPlayback honours the A–B range', () => {
  it('loops from the end of the range back to its start', async () => {
    const controller = fakeController();
    const pausedByKivara = { current: false };
    renderHook(() =>
      useStudyPlayback({
        controller: controller.api,
        cues: CUES,
        pausedByKivara,
        loopRange: { start: 1, end: 2 },
      }),
    );

    // Walk the whole episode at ~1 s per tick (the jump guard's normal pace):
    // crossing the end of cue 1 is NOT the range end and must be ignored.
    for (let second = 1; second <= 8; second += 1) {
      tick(controller, second * 1000, second * 1000);
    }
    expect(controller.api.seek).not.toHaveBeenCalled();

    // Crossing cue 2's end IS the range end: back to cue 1's start (+10 ms).
    tick(controller, 9_000, 9_000);
    await act(async () => {});

    expect(controller.api.seek).toHaveBeenCalledTimes(1);
    expect(controller.api.seek).toHaveBeenCalledWith(3_010);
    expect(controller.api.play).toHaveBeenCalled();
  });
});
