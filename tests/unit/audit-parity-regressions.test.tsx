/**
 * Behavioural regressions for the parity audit (blocks 1–8).
 *
 * Every case drives the REAL component: DOM events, ARIA state and the stores.
 * No assertion reads the source text — a class name is checked only where the
 * class IS the contract (`z-[35]` layering, `blur-[3px]`).
 */
import React, { useRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { sendMessage } from 'webext-bridge/content-script';

vi.mock('sonner', () => {
  const t = vi.fn();
  Object.assign(t, { custom: vi.fn(), error: vi.fn(), success: vi.fn(), dismiss: vi.fn(), loading: vi.fn(), message: vi.fn() });
  return { toast: t, Toaster: () => null };
});
vi.mock('webext-bridge/content-script', () => ({ sendMessage: vi.fn(), onMessage: vi.fn() }));

import { PlayerBar } from '../../src/content/ui/PlayerBar';
import { PlayerTopBar } from '../../src/content/ui/PlayerTopBar';
import { Volume1, Volume2, VolumeX } from '../../src/ui/icons';
import { computePopoverPlacement } from '../../src/content/ui/popover-geometry';
import { SubtitleOverlay } from '../../src/content/ui/SubtitleOverlay';
import { TranscriptRail, type TranscriptRailProps } from '../../src/content/ui/TranscriptRail';
import { EpisodeWords, type EpisodeWord } from '../../src/content/ui/EpisodeWords';
import { SessionHarvestCard } from '../../src/content/ui/SessionHarvestCard';
import { useWordStudy, type StudyBinding } from '../../src/content/ui/study';
import { VocabTab } from '../../src/app/components/tabs/VocabTab';
import { CardFace } from '../../src/app/components/tabs/CardPreview';
import { RECENT_CARDS_KEY, type RecentCard } from '../../src/shared/cards';
import { buildPreviewData } from '../../src/shared/preview-data';
import { useQueuedWordKeys } from '../../src/content/ui/queued-words';
import { t } from '../../src/shared/i18n';
import { SHORTCUT_DEFS } from '../../src/shared/shortcuts';
import { HOST_GROUPS } from '../../src/app/components/HostPermissionsRow';
import { RECOMMENDED_PACKS } from '../../src/shared/dict-pack-catalog';
import { AI_PRESETS, getAiPreset } from '../../src/shared/ai-presets';
import { MODELS_BY_PROVIDER } from '../../src/shared/ai-models';
import { CURATED_DICT_PACKS } from '../../src/onboarding/dict-onboarding';
import { ONBOARDING_LANGS } from '../../src/onboarding/steps/LangMeta';
import { defaultDeckName, migrateDecks } from '../../src/shared/study/decks';
import { normalizeStatusKey, resetStudyStores, setWordStatus } from '../../src/shared/study/wordStatus';
import { DEFAULT_ANKI_MAPPING, DEFAULT_SUBTITLE_STYLES } from '../../src/shared/store';
import { useKivaraStore } from '../../src/shared/use-kivara-store';
import type { SubtitleCue } from '../../src/content/platform-adapters/types';
import type { WordStatus } from '../../src/shared/study/wordStatus';

/** The first path of an icon, so glyphs are compared by shape, not by class. */
const iconPath = (el: React.ReactElement): string =>
  /d="([^"]+)"/.exec(renderToStaticMarkup(el))?.[1] ?? '';
const D_MUTE = iconPath(<VolumeX size={19} />);
const D_LOW = iconPath(<Volume1 size={19} />);
const D_HIGH = iconPath(<Volume2 size={19} />);

function chromeStub(local: Record<string, unknown> = {}): void {
  vi.stubGlobal('chrome', {
    runtime: { sendMessage: async () => ({}), onMessage: { addListener() {}, removeListener() {} }, getURL: (p: string) => p, id: 'test', lastError: null },
    storage: {
      sync: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      local: {
        get: (key: string, cb?: (res: Record<string, unknown>) => void) => {
          const res = { [key]: local[key] };
          if (typeof cb === 'function') { cb(res); return undefined; }
          return Promise.resolve(res);
        },
        set: async () => {},
        remove: async () => {},
      },
      session: { get: async () => ({}), remove: async () => {} },
      onChanged: { addListener() {}, removeListener() {} },
    },
    i18n: { getUILanguage: () => 'es' },
    permissions: { contains: async () => true, getAll: async () => ({ origins: [], permissions: [] }) },
    tabs: { query: async () => [], sendMessage: async () => ({}), create: vi.fn(), onRemoved: { addListener() {} } },
    commands: { getAll: async () => [] },
    action: {},
  });
}

/** A queued card row, the shape the SW publishes. */
function queuedCard(word: string, lang = 'en'): RecentCard {
  return {
    id: `q-${word}`,
    word,
    sentence: '',
    status: 'queued',
    kind: 'word',
    deck: 'Default',
    lang,
    createdAt: 1,
    attempts: 0,
    tags: [],
  } as RecentCard;
}

function binding(markFn: (key: string) => WordStatus = () => 'new'): StudyBinding {
  return {
    statusOf: markFn,
    detailOf: (key: string) => ({ status: markFn(key), source: 'estimated' }) as never,
    setStatus: vi.fn(),
    inAnki: () => false,
    userStatusOf: () => undefined,
  };
}

beforeEach(() => {
  cleanup();
  vi.mocked(sendMessage).mockReset();
  vi.mocked(sendMessage).mockResolvedValue({} as never);
  chromeStub();
  useKivaraStore.setState({
    ...useKivaraStore.getState(),
    study: { ...useKivaraStore.getState().study, translation: 'visible', listenFirst: false },
  }, true);
});

afterEach(() => {
  cleanup();
  resetStudyStores();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/* ── 1 · the volume glyph has three states ─────────────────────────────── */

describe('1 — the player volume glyph', () => {
  type BarProps = Parameters<typeof PlayerBar>[0];
  const barProps = (over: Record<string, unknown> = {}): BarProps => ({
    playing: true,
    duration: 1000,
    video: {
      volume: 1, muted: false, currentTime: 0,
      addEventListener: () => {}, removeEventListener: () => {},
    } as unknown as HTMLVideoElement,
    autoPauseCue: false,
    loopCue: false,
    speed: 1,
    railOpen: false,
    panelOpen: false,
    onTogglePlay: vi.fn(), onPrev: vi.fn(), onReplay: vi.fn(), onReplaySlow: vi.fn(), onNext: vi.fn(),
    onToggleAutoPause: vi.fn(), onToggleLoop: vi.fn(), onSpeed: vi.fn(), onToggleRail: vi.fn(),
    onTogglePanel: vi.fn(), onSeek: vi.fn(), onWakeNative: vi.fn(),
    ...over,
  }) as BarProps;

  const fakeVideo = (volume: number, muted = false) => ({
    volume, muted, currentTime: 0,
    addEventListener: () => {}, removeEventListener: () => {},
  } as unknown as HTMLVideoElement);

  const glyph = (container: HTMLElement): string | null => {
    const button = container.querySelector<HTMLButtonElement>('[class*="group/vol"] > button')!;
    return button.querySelector('svg path')?.getAttribute('d') ?? null;
  };

  it('shows the muted speaker at 0 and when muted, low below half, high above', () => {
    const { container, rerender } = render(<PlayerBar {...barProps({ video: fakeVideo(0.8) })} />);
    expect(glyph(container)).toBe(D_HIGH);

    rerender(<PlayerBar {...barProps({ video: fakeVideo(0.3) })} />);
    expect(glyph(container), 'below half is the low-wave speaker').toBe(D_LOW);

    rerender(<PlayerBar {...barProps({ video: fakeVideo(0) })} />);
    expect(glyph(container), 'zero is the crossed-out speaker').toBe(D_MUTE);

    rerender(<PlayerBar {...barProps({ video: fakeVideo(0.8, true) })} />);
    expect(glyph(container), 'muted wins over the level').toBe(D_MUTE);
  });

  it('follows the slider', () => {
    const { container } = render(<PlayerBar {...barProps({ video: fakeVideo(1) })} />);
    const input = container.querySelector<HTMLInputElement>('input[type="range"]')!;
    fireEvent.change(input, { target: { value: '0.25' } });
    expect(glyph(container)).toBe(D_LOW);
    // The range counts in percent now (the prototype's own input).
    fireEvent.change(input, { target: { value: '90' } });
    expect(glyph(container)).toBe(D_HIGH);
  });
});

/* ── 2 · the top bar stops swallowing clicks while hidden ──────────────── */

describe('2 — PlayerTopBar pointer ownership', () => {
  type TopProps = Parameters<typeof PlayerTopBar>[0];
  const topProps = (over: Record<string, unknown> = {}): TopProps => ({
    visible: true,
    capturing: false,
    popupOpen: false,
    title: 'Chapter',
    subtitle: 'S1 E1',
    expandedMWEs: new Set<string>(),
    onRejoinAll: vi.fn(),
    panelOnly: false,
    ...over,
  }) as TopProps;

  beforeEach(() => {
    useKivaraStore.setState({
      ...useKivaraStore.getState(),
      mode: 'reading',
      study: { ...useKivaraStore.getState().study, condenseSilences: true, listenFirst: false },
    }, true);
  });

  it('renders no pointer-events-auto row when the bar is hidden or a popup owns it', () => {
    const { container, rerender } = render(<PlayerTopBar {...topProps()} />);
    expect(container.querySelectorAll('.pointer-events-auto').length).toBeGreaterThan(0);

    rerender(<PlayerTopBar {...topProps({ visible: false })} />);
    expect(container.querySelectorAll('.pointer-events-auto'), 'faded out must not claim the pointer').toHaveLength(0);

    rerender(<PlayerTopBar {...topProps({ popupOpen: true })} />);
    expect(container.querySelectorAll('.pointer-events-auto')).toHaveLength(0);

    rerender(<PlayerTopBar {...topProps({ capturing: true })} />);
    expect(container.querySelectorAll('.pointer-events-auto')).toHaveLength(0);
  });

  it('turns the reading mode off in one click when it IS visible', () => {
    render(<PlayerTopBar {...topProps()} />);
    const chip = screen.getByRole('button', { name: t('set.readingMode') });
    fireEvent.click(chip);
    expect(useKivaraStore.getState().mode).toBe('learning');
  });
});

/* ── 3 · the card's arrow follows the word, not the card ───────────────── */

describe('3 — the word card arrow', () => {
  const frame = (tokenLeft: number, cardWidth = 352) => ({
    parent: { top: 100, bottom: 120, left: tokenLeft, width: 40, height: 20, offsetHeight: 20 },
    boundary: { top: 0, bottom: 800, left: 0, right: 1200 },
    cardWidth,
    chrome: 100,
    scale: 1,
    pad: 8,
    gap: 7,
    cardCap: 380,
  });

  it('clamps inside the rounded corner at the left edge', () => {
    const placement = computePopoverPlacement(frame(0));
    expect(placement.leftEdge).toBe(8);
    expect(placement.arrowLeft, 'never rides the corner').toBe(18);
  });

  it('sits at the word centre when the card is not clamped', () => {
    // Token centre (500) is 176 px into the 352 px card → dead centre, and the
    // card's left edge is the clamp-free 324.
    const placement = computePopoverPlacement(frame(480));
    expect(placement.leftEdge).toBe(324);
    expect(placement.arrowLeft).toBe(176);
  });
});

/* ── 4 · the overlay: queued words, the (P) hint and the layer order ───── */

const CUE: SubtitleCue = { id: 'c0', text: 'The rat ships frames', start: 0, end: 3000, language: 'en' };

type OverlayProps = Parameters<typeof SubtitleOverlay>[0];
const overlayProps = (over: Record<string, unknown> = {}): OverlayProps => ({
  subtitleStyles: {
    keepNativeLineBreaks: false, keepNativeAlignment: true, fontSize: 20, color: '#fff',
    backgroundColor: '#000000', backgroundOpacity: 60, position: 'bottom' as const, fontWeight: 500,
  } as never,
  cue: CUE,
  altCue: null,
  mode: 'learning' as const,
  saveRequestKey: 0,
  onSaveCard: vi.fn(async () => ({ ok: true, noteId: 1 })),
  onTokenHoverChange: () => {},
  initialSavedWords: new Set<string>(),
  study: binding(() => 'new') as never,
  ...over,
}) as OverlayProps;

const renderOverlay = (over: Record<string, unknown> = {}) =>
  render(
    <div data-popover-boundary>
      <SubtitleOverlay {...overlayProps(over)} />
    </div>,
  );

describe('4 — the subtitle overlay', () => {
  it('marks a queued word in the card and hints (P) on the speaker', async () => {
    chromeStub({ [RECENT_CARDS_KEY]: [queuedCard('rat')] });
    renderOverlay();

    const token = await waitFor(() => {
      const el = [...document.querySelectorAll<HTMLElement>('[data-tok-idx]')]
        .find((span) => span.textContent?.trim().toLowerCase() === 'rat');
      expect(el, 'the queued word is on the plate').toBeTruthy();
      return el!;
    });
    fireEvent.mouseEnter(token);

    await waitFor(() => expect(document.querySelector('[data-kvl-card-body]')).not.toBeNull());
    expect(document.body.textContent).toContain(t('queue.inQueue'));
    expect(document.querySelector(`[title="${t('popover.pronounceKeyHint')}"]`), 'the speaker advertises (P)').not.toBeNull();
  });

  it('keeps the raised layer while the shadowing bar is open', async () => {
    renderOverlay({ attacking: false });
    const plate = document.querySelector<HTMLElement>('[data-kivara-caption-box]')!;
    fireEvent.mouseEnter(plate);
    const shadow = await waitFor(() => {
      const button = document.querySelector<HTMLButtonElement>(`[title="${t('shadow.btnTitle')}"]`);
      expect(button).toBeTruthy();
      return button!;
    });
    fireEvent.click(shadow);
    const layer = () => document.querySelector<HTMLElement>('[data-kvl-caption-layer]')!.className;
    await waitFor(() => expect(layer()).toContain('z-[35]'));
  });

  it('does not enqueue a duplicate when the line shortcut fires on a queued word', async () => {
    // «rat» is the ONLY new word of the line AND it is already waiting in the
    // send queue: the shortcut must find nothing to save. The pair with the
    // control below is the differential — same line, same study, only the queue
    // differs — and removing the `queuedKeys` exclusion flips THIS case into a
    // save.
    chromeStub({ [RECENT_CARDS_KEY]: [queuedCard('rat')] });
    const study = binding((key) => (key.toLowerCase() === 'rat' ? 'new' : 'known'));
    const onSaveCard = vi.fn(async () => ({ ok: true, noteId: 1 }));
    const onNothingToSave = vi.fn();

    // An observable of the SAME hook the overlay reads: the shortcut may only
    // fire once the queue has hydrated, and this is a deterministic gate for it
    // (hovering the word is not: leaving the card is a timer).
    function QueueProbe() {
      return <span data-queue-probe={[...useQueuedWordKeys('en')].join(',')} />;
    }
    const tree = (key: number | null) => (
      <div data-popover-boundary>
        <SubtitleOverlay {...overlayProps({ onSaveCard, onNothingToSave, saveRequestKey: key, study })} />
        <QueueProbe />
      </div>
    );

    // `null`, not 0: the shortcut fires on every NEW key, so a 0 here would save
    // before the queue arrives.
    const { rerender } = render(tree(null));
    await waitFor(() =>
      expect(document.querySelector('[data-queue-probe]')?.getAttribute('data-queue-probe')).toContain('rat'));

    rerender(tree(1));
    await waitFor(() => expect(onNothingToSave).toHaveBeenCalledWith('none'));
    expect(onSaveCard).not.toHaveBeenCalled();
  });

  it('saves normally when the same line has a new word that is NOT queued (control)', async () => {
    const study = binding((key) => (key.toLowerCase() === 'rat' ? 'new' : 'known'));
    const onSaveCard = vi.fn(async () => ({ ok: true, noteId: 1 }));
    const onNothingToSave = vi.fn();

    renderOverlay({ onSaveCard, onNothingToSave, saveRequestKey: 1, study });
    await waitFor(() => expect(onSaveCard).toHaveBeenCalled());
    expect(onNothingToSave).not.toHaveBeenCalled();
  });
});

/* ── 5 · live marks and the guarded Undo ───────────────────────────────── */

describe('5 — live status reads', () => {
  it('userStatusOf reads the store even from a closure captured earlier', async () => {
    let captured: ((key: string) => WordStatus | undefined) | null = null;
    function Probe() {
      const study = useWordStudy();
      const once = useRef(false);
      if (!once.current) { once.current = true; captured = study.userStatusOf; }
      return null;
    }
    render(<Probe />);
    await waitFor(() => expect(captured).not.toBeNull());

    act(() => { setWordStatus('en', 'rat', 'learning'); });

    // The closure was captured BEFORE the write: with the old snapshot read it
    // still answered `undefined` here.
    expect(captured!('rat')).toBe('learning');
  });

  it('the harvest Undo leaves a later manual edit alone', async () => {
    const marks: Record<string, WordStatus | undefined> = {};
    const setStatus = vi.fn((key: string, status: WordStatus | null) => { marks[key] = status ?? undefined; });
    const study: StudyBinding = {
      ...binding(() => 'new'),
      setStatus,
      userStatusOf: (key) => marks[key],
    };
    const words = [
      { key: 'rat', label: 'rat', gloss: 'rata', count: 2, firstCue: 0, cues: [0], cueStarts: [0], cueTexts: [''], start: 0, expr: false, forms: [] },
      { key: 'crumb', label: 'crumb', gloss: 'migaja', count: 1, firstCue: 1, cues: [1], cueStarts: [0], cueTexts: [''], start: 0, expr: false, forms: [] },
    ] as EpisodeWord[];

    render(<SessionHarvestCard open words={words} study={study} onClose={vi.fn()} onReplayEpisode={vi.fn()} />);
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-harvest-confirm]')!);

    const toastMock = vi.mocked(toast);
    const action = (toastMock.mock.calls.at(-1)?.[1] as { action?: { onClick?: () => void } } | undefined)?.action;
    expect(action?.onClick, 'the harvest toast offers Undo').toBeTruthy();
    expect(marks).toMatchObject({ rat: 'known', crumb: 'known' });

    // The user edits «rat» by hand after the harvest…
    marks.rat = 'learning';
    setStatus.mockClear();
    act(() => { action!.onClick!(); });

    // …and Undo reverts only the word it still owns.
    expect(setStatus).toHaveBeenCalledWith('crumb', null);
    expect(setStatus).not.toHaveBeenCalledWith('rat', expect.anything());
  });
});

/* ── 6 · the transcript rail ───────────────────────────────────────────── */

const railCues: SubtitleCue[] = [
  { id: 'a', start: 0, end: 3000, text: 'Hello there.', language: 'en' },
  { id: 'b', start: 3000, end: 6000, text: 'The rat ships frames.', language: 'en' },
  { id: 'c', start: 6000, end: 9000, text: 'Every crumb gets gnawed.', language: 'en' },
];

function railProps(over: Partial<TranscriptRailProps> = {}): TranscriptRailProps {
  return {
    cues: railCues,
    activeIndex: 0,
    lang: 'en',
    study: binding((key) => (key.toLowerCase() === 'rat' ? 'new' : 'known')),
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
    ...over,
  };
}

describe('6 — the transcript rail', () => {
  it('shows the saved tick at rest with no AI, and no tooltip on the tokens', () => {
    const study: StudyBinding = { ...binding(() => 'known'), inAnki: (key) => key.toLowerCase() === 'hello' };
    const { container } = render(<TranscriptRail {...railProps({ study })} />);

    const tick = container.querySelector<HTMLElement>('[data-rail-saved]');
    expect(tick, 'a saved line keeps its tick visible').toBeTruthy();
    expect(tick!.parentElement!.className, 'visible at rest, not only on hover').toContain('opacity-100');
    // The invasive native tooltip is gone.
    expect(container.querySelector('[data-rail-tok][title]')).toBeNull();
  });

  it('keeps only the tick at rest on a saved, non-active line, even with AI on', () => {
    // Line 1 is the saved one (index 0 stays the active line, which keeps its
    // replay controls on purpose).
    const study: StudyBinding = { ...binding(() => 'known'), inAnki: (key) => key.toLowerCase() === 'rat' };
    const { container } = render(
      <TranscriptRail
        {...railProps({
          study,
          ai: { explainSentence: vi.fn().mockResolvedValue({ meaning: '', grammar: '', expressions: [], sound: [] }) } as never,
        })}
      />,
    );

    const row = container.querySelector<HTMLElement>('[data-kvl-cue="1"]')!;
    const tick = row.querySelector<HTMLElement>('[data-rail-saved]')!;
    expect(tick, 'the tick is there').toBeTruthy();
    expect(tick.className, 'and visible with no hover').not.toContain('hidden');

    // The row's ACTIONS wait for hover/focus/touch: drawn at rest they covered
    // the end of the line on every saved row.
    const action = row.querySelector<HTMLElement>(`[title="${t('explain.action')}"]`)!;
    expect(action, 'the action exists for hover').toBeTruthy();
    expect(action.className).toContain('hidden');
    // `inline-flex`, not `flex`: the prototype's own class for a MARKED line
    // (`marked ? 'hidden group-hover/cue:inline-flex …' : 'inline-flex'`).
    expect(action.className).toContain('group-hover/cue:inline-flex');
    expect(action.className).toContain('group-focus-within/cue:inline-flex');

    // An OPEN explanation keeps its ✦ (it is the button that closes the card).
    fireEvent.click(action);
    const openAction = container.querySelector<HTMLElement>(`[data-kvl-cue="1"] [title="${t('explain.close')}"]`)!;
    expect(openAction).toBeTruthy();
    expect(openAction.className).not.toContain('hidden');
  });

  it('marks a queued line with the amber clock and hides its + button', async () => {
    chromeStub({ [RECENT_CARDS_KEY]: [queuedCard('rat')] });
    const { container } = render(<TranscriptRail {...railProps({ onSaveWord: vi.fn() })} />);

    const clock = await waitFor(() => {
      const el = container.querySelector<HTMLElement>('[data-rail-queued]');
      expect(el).toBeTruthy();
      return el!;
    });
    expect(clock.getAttribute('title')).toBe(t('queue.alreadyQueued'));
    expect(
      container.querySelector(`[title="${t('rail.saveWordTitle', { word: 'rat' })}"]`),
      'a queued word is not offered a second save',
    ).toBeNull();
  });

  it('shows saved OR queued, never both, and closes the card on «add scene»', async () => {
    chromeStub({ [RECENT_CARDS_KEY]: [queuedCard('rat')] });
    const onAddContext = vi.fn();
    // «rat» is in the deck AND in the queue: the saved state wins.
    const study: StudyBinding = { ...binding(() => 'known'), inAnki: (key) => key.toLowerCase() === 'rat' };
    const { container } = render(<TranscriptRail {...railProps({ study, onAddContext })} />);

    const token = await waitFor(() => {
      const el = [...container.querySelectorAll<HTMLElement>('[data-rail-tok]')]
        .find((span) => span.textContent?.trim().toLowerCase() === 'rat');
      expect(el).toBeTruthy();
      return el!;
    });
    fireEvent.click(token);

    const card = await waitFor(() => {
      const el = container.querySelector<HTMLElement>('[data-kvl-card-body]');
      expect(el).toBeTruthy();
      return el!;
    });
    void card;
    expect(container.textContent, 'no «En cola» next to «in your deck»').not.toContain(t('queue.inQueue'));

    const addScene = await waitFor(() => {
      const button = container.querySelector<HTMLButtonElement>(`[title="${t('popover.addSceneTitle')}"]`);
      expect(button, 'the saved card offers «add scene»').toBeTruthy();
      return button!;
    });
    fireEvent.click(addScene);

    expect(onAddContext).toHaveBeenCalledTimes(1);
    expect(onAddContext.mock.calls[0][0]).toBe('rat');
    // The capture runs for a while: the card must not stay up (and keep the
    // video parked) while it does.
    await waitFor(() => expect(container.querySelector('[data-kvl-card-body]')).toBeNull());
  });

  it('keeps the native line inside the clickable row', () => {
    const nativeCues = [{ start: 0, end: 3000, text: 'Hola.' }, { start: 3000, end: 6000, text: 'La rata.' }, { start: 6000, end: 9000, text: 'Cada migaja.' }];
    const { container } = render(<TranscriptRail {...railProps({ nativeCues })} />);
    const native = container.querySelector<HTMLElement>('[data-kvl-native]')!;
    expect(native, 'the translation renders').toBeTruthy();
    expect(native.closest('[role="button"]'), 'clicking the translation selects the line').not.toBeNull();
  });

  it('paints no phantom speed pill for a speed outside the presets', () => {
    const speedGroup = (container: HTMLElement) =>
      container.querySelector<HTMLElement>(`[role="radiogroup"][aria-label="${t('rail.speed')}"]`)!;

    const { container, rerender } = render(<TranscriptRail {...railProps({ speed: 1.25 })} />);
    expect(speedGroup(container).querySelectorAll('.kvl-seg-pill')).toHaveLength(1);

    rerender(<TranscriptRail {...railProps({ speed: 1.5 })} />);
    expect(
      speedGroup(container).querySelectorAll('.kvl-seg-pill'),
      'a speed outside the presets has no slot to paint',
    ).toHaveLength(0);
  });

  it('the explain card replays the line it explains', async () => {
    const onSeek = vi.fn();
    const onReplaySlowLine = vi.fn();
    const study: StudyBinding = { ...binding((key) => (key.toLowerCase() === 'rat' ? 'new' : 'known')) };
    const { container } = render(
      <TranscriptRail
        {...railProps({
          study,
          ai: {
            explainSentence: vi.fn().mockResolvedValue({
              meaning: 'What keeps her stable.', grammar: 'keep + object + adjective',
              expressions: [],
              // The play/slow pair lives in the sound section: with no entry
              // the card renders without them.
              sound: [{ phrase: 'ships frames', sounds: 'ships-freyms', note: '' }],
            }),
          } as never,
          onSeek,
          onReplaySlowLine,
          activeIndex: 0,
        })}
      />,
    );
    // The i+1 line is index 1 while the ACTIVE one is 0: that difference is
    // exactly what the card's own play buttons must honour.
    const sparkle = await waitFor(() => {
      const button = container
        .querySelector<HTMLElement>('[data-kvl-cue="1"]')
        ?.querySelector<HTMLButtonElement>(`[title="${t('explain.action')}"]`);
      expect(button).toBeTruthy();
      return button!;
    });
    fireEvent.click(sparkle);

    // The card's controls appear once the explanation resolves: waiting for
    // the play button IS waiting for `ready`.
    const play = await waitFor(() => {
      const button = container.querySelector<HTMLButtonElement>(
        `#kivara-explain-1 [title="${t('explain.listenNormalTitle')}"]`,
      );
      expect(button).toBeTruthy();
      return button!;
    });
    const slow = container.querySelector<HTMLButtonElement>(
      `#kivara-explain-1 [title^="${t('explain.listenSlowTitle').split('{')[0]}"]`,
    );
    expect(slow, 'the slow button names the rate').toBeTruthy();

    onSeek.mockClear();
    fireEvent.click(play);
    expect(onSeek, 'plays the EXPLAINED line (index 1), not the active one').toHaveBeenCalledWith(1);
    fireEvent.click(slow!);
    expect(onReplaySlowLine).toHaveBeenCalledWith(1);
  });
});

/* ── 7 · the episode word list ─────────────────────────────────────────── */

describe('7 — the episode word list', () => {
  const words = [
    { key: 'rat', label: 'rat', gloss: 'rata', count: 2, firstCue: 0, cues: [0], cueStarts: [0], cueTexts: [''], start: 0, expr: false, forms: [] },
  ] as EpisodeWord[];

  it('shows, blurs or hides the gloss with the translation preference', () => {
    const study = binding(() => 'new');
    const { container, rerender } = render(<EpisodeWords words={words} study={study} translation="visible" />);
    const gloss = () => container.querySelector<HTMLElement>('[data-ep-gloss]');
    expect(gloss()?.textContent).toBe('rata');
    expect(gloss()!.className).not.toContain('blur-[3px]');

    rerender(<EpisodeWords words={words} study={study} translation="blur" />);
    const blurred = gloss()!.className;
    expect(blurred).toContain('blur-[3px]');
    // …and legible again on hover/focus of the row (`group/w`), like the plate.
    expect(blurred).toContain('group-hover/w:blur-none');
    expect(blurred).toContain('group-focus-within/w:blur-none');

    rerender(<EpisodeWords words={words} study={study} translation="hidden" />);
    expect(gloss()).toBeNull();
  });

  it('hides the + on a queued word and shows the amber clock instead', async () => {
    chromeStub({ [RECENT_CARDS_KEY]: [queuedCard('rat')] });
    const { container } = render(<EpisodeWords words={words} study={binding(() => 'new')} onSaveWord={vi.fn()} />);
    await waitFor(() => expect(container.querySelector('[data-in-queue]')).not.toBeNull());
    expect(container.querySelector('[data-ep-save]'), 'no duplicate save on offer').toBeNull();
  });

  it('keeps the + (and its status-write fallback) for a fresh word', () => {
    const setStatus = vi.fn();
    const study: StudyBinding = { ...binding(() => 'new'), setStatus };
    const { container } = render(<EpisodeWords words={words} study={study} />);
    fireEvent.click(container.querySelector('[data-ep-save]')!);
    expect(setStatus).toHaveBeenCalledWith('rat', 'known');
  });
});

/* ── 8 · the panel: focus, the per-language queue and the card preview ──── */

describe('8 — the panel surfaces', () => {
  it('moves the keyboard to the tab it jumps to', async () => {
    const { SidePanel } = await import('../../src/content/ui/SidePanel');
    const { container } = render(
      <SidePanel
        {...({
          isPopupMode: false,
          onClose: vi.fn(),
          isDarkMode: true,
          toggleDarkMode: vi.fn(),
          styles: { ...DEFAULT_SUBTITLE_STYLES },
          setStyles: vi.fn(),
          mapping: { ...DEFAULT_ANKI_MAPPING, fieldSources: {} },
          setMapping: vi.fn(),
          mockData: buildPreviewData(),
          episodeLang: 'en',
          onOpenEpisodeWords: vi.fn(),
          onShowTranscript: vi.fn(),
        } as Parameters<typeof SidePanel>[0])}
      />,
    );
    const jump = await waitFor(() => {
      const el = container.querySelector<HTMLButtonElement>('[data-open-vocab]');
      expect(el).toBeTruthy();
      return el!;
    });
    fireEvent.click(jump);
    await waitFor(() => {
      const tab = document.getElementById('kivara-panel-tab-vocab');
      expect(tab).toBeTruthy();
      expect(document.activeElement === tab || (tab as HTMLElement).matches(':focus'), 'the tab takes the focus').toBe(true);
    });
  });

  it('counts only the ACTIVE language’s queued cards', async () => {
    chromeStub({ [RECENT_CARDS_KEY]: [queuedCard('rat', 'en'), queuedCard('chat', 'fr')] });
    render(<VocabTab />);
    // The tab renders the queue line only when there is one: with es-activo the
    // French card must not count.
    await waitFor(() => expect(document.body.textContent).not.toContain('chat'));
    const queuedLabel = t('recent.queuedCount', { n: 1 });
    await waitFor(() => expect(document.body.textContent).toContain(queuedLabel));
  });

  it('hides the word-audio badge when the collection has none, and keeps the IPA monospaced', () => {
    const fields = ['word', 'phonetic', 'word audio'];
    const mapping = {
      ...DEFAULT_ANKI_MAPPING,
      modelName: 'KivaraLingo',
      fieldSources: { word: 'selection', phonetic: 'phonetic', 'word audio': 'word-audio' },
    };
    const card = { word: 'rat', phonetic: '/ræt/', targetSentence: 'The rat runs.' } as never;

    const { container, rerender } = render(
      <CardFace side="front" mapping={mapping as never} fields={fields} card={card} wordAudio />,
    );
    expect(container.querySelector('[title]'), 'the audio marker renders').toBeTruthy();
    expect(container.querySelector('.font-mono'), 'the IPA is monospaced').toBeTruthy();

    rerender(<CardFace side="front" mapping={mapping as never} fields={fields} card={card} wordAudio={false} />);
    expect(container.querySelector('[title]'), 'no clip, no badge').toBeNull();
  });
});

/* ── 9 · the locale is read live ───────────────────────────────────────── */

describe('9 — i18n resolves at read time', () => {
  const withLocale = (lang: 'es' | 'en', fn: () => void) => {
    vi.stubGlobal('chrome', {
      ...(globalThis as { chrome: Record<string, unknown> }).chrome,
      i18n: { getUILanguage: () => lang },
    });
    fn();
  };

  /** Every value the module getters produce, read in the CURRENT locale. */
  const snapshot = () => ({
    shortcut: SHORTCUT_DEFS[0].label,
    hostLabel: HOST_GROUPS[0].label,
    hostHint: HOST_GROUPS[0].hint,
    pack: RECOMMENDED_PACKS[0].description,
    preset: AI_PRESETS[0].tagline,
    presetLabel: getAiPreset('openai-compatible')!.label,
    model: MODELS_BY_PROVIDER.openai[0].tag,
    curated: CURATED_DICT_PACKS[0].benefit,
    curatedReason: CURATED_DICT_PACKS[2].disabledReason,
    lang: ONBOARDING_LANGS[0].name,
    deck: defaultDeckName('en'),
    lookups: t('dict.lookups', { count: 4 }),
  });

  it('re-resolves the module-level catalogues after the language changes', () => {
    let es!: ReturnType<typeof snapshot>;
    withLocale('es', () => { es = snapshot(); });
    let en!: ReturnType<typeof snapshot>;
    withLocale('en', () => { en = snapshot(); });

    const KEYS = Object.keys(es) as Array<keyof typeof es>;
    for (const key of KEYS) {
      // A real string in a real language — never the raw key, never empty.
      expect(en[key], `${key} resolved`).toBeTruthy();
      expect(en[key], `${key} is not a raw i18n key`).not.toMatch(/^[a-z][a-zA-Z0-9]*\.[a-zA-Z]/);
      // Read live, not frozen at import: the same object answers differently.
      expect(en[key], `${key} follows the locale`).not.toBe(es[key]);
    }

    // A snapshot holding the English factory deck still migrates as "unchosen".
    withLocale('en', () => {
      expect(migrateDecks({ ...DEFAULT_ANKI_MAPPING, deckName: defaultDeckName('en') }, 'en').decks).toEqual({});
    });

    // And switching back returns exactly the Spanish answers.
    withLocale('es', () => { expect(snapshot()).toEqual(es); });
  });

  it('normalizes status keys the same way everywhere', () => {
    expect(normalizeStatusKey('  Rat’s ')).toBe("rat's");
  });
});
