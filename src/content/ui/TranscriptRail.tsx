/**
 * Transcript rail (F6 · docs/REDESIGN-V2.md §5.1, §7 F6).
 *
 * Two views of the same episode: «Lines» (the synced transcript) and «Words»
 * (the F5 `EpisodeWords` list). The rail lives in a column reserved on the
 * right of the player (D1); clicking a line seeks through the
 * PlaybackController — this component never touches the video.
 *
 * Follow rule, unchanged from the prototype: only a USER gesture turns the
 * follow off (wheel, touch, keys that scroll, dragging the scrollbar). The
 * app's own scrolls — active line changed, an explanation opened — do not.
 * The "follow" button brings it back.
 *
 * Closing the rail unmounts it (the SlideColumn drops its children when the
 * exit transition ends), so a hook-local `follow`/offset would die with it and
 * the list would start at 0 the next time — the owner's «se reinicia el
 * subtítulo y scrollea hasta la línea». The memory lives in `railScrollMemory`
 * below (module scope), so a reopen either restores the offset the user left
 * (follow off) or jumps INSTANTLY to the active line (follow on) — never an
 * animated sweep from 0.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { sendMessage } from 'webext-bridge/content-script';
import {
  AlignLeft,
  BookText,
  Check,
  Clock,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Moon,
  Pause,
  Plus,
  Repeat,
  RotateCcw,
  Search,
  Sparkles,
  Subtitles,
  Sun,
  X,
} from '../../ui/icons';
import { t } from '../../shared/i18n';
import { useKivaraStore } from '../../shared/use-kivara-store';
import { NEXT_TRANSLATION, type TranslationMode } from '../../shared/study/studyModes';
import { comboOf, withCombo } from './combo-hints';
import { tokenizeSentence, type Token } from '../nlp/tokenize';
import { mergeAiMwesIntoTokens } from '../nlp/ai-mwes';
import { findRanges, foldForSearch, splitByRanges, type TextRange } from '../../shared/study/textSearch';
import { contextSentence } from '../../shared/study/sentence';
import { normalizeIdentityKey } from '../../shared/word-identity';
import { makeLexicalTarget, remapTargetToSentence, targetFromToken } from '../nlp/lexical-target';
import type { ContextDecision, LexicalTarget, NativeHintKind } from '../../shared/types';
import { resolveCardTheme } from '../../shared/card-theme';
import { markContainerAttrs, markOf, markAttrs, MARK_INK, StatusGlyph, isLearnableToken } from './wordMarks';
import { oneNewLineIndices } from './line-marks';
import { cardKindOf } from './save-actions';
import { useQueuedWordKeys } from './queued-words';
import {
  Collapse,
  FilterChips,
  SegPill,
  onRadioKeyDown,
  radioTabIndex,
  segItem,
  segTrack,
  FOCUS,
  surface,
} from '../../ui/primitives/settings-primitives';
import { inputCls } from '../../ui/primitives/controls';
import { useLongPress } from '../../ui/hooks/useLongPress';
import { EpisodeWords, buildEpisodeVocabulary, type EpisodeSaveWord, type EpisodeWord } from './EpisodeWords';
import { normalizeStatusKey } from '../../shared/study/wordStatus';
import type { CreateCardKind } from '../../shared/types';
import { WordPopover } from './WordPopover';
import { NoSubtitlesNotice } from './no-cues-notice';
import { BrandGlyph } from '../../ui/BrandGlyph';
import { LanguageMismatchNotice } from './language-mismatch';
import { SentenceExplain } from './SentenceExplain';
import { QUICK_SPEEDS } from '../platform-adapters/playback';
import { usePlaybackTimeMs } from './useStudyPlayback';
import { takeSwitchFocus } from './column-switch-focus';
import { cueTranslationText } from './cue-lines';
import {
  coalesceTranslation,
  readTranslation,
  rememberTranslation,
  subscribeTranslations,
  translationVersion,
} from './translation-cache';
import type { TranslateResponse } from '../../shared/types';
import type { AiPort } from '../../ui/ports/ai';
import type { MediaInfo, SubtitleCue } from '../platform-adapters/types';
import type { StudyBinding } from './study';
import { findSubtitleAiHint, type SubtitleAiBlock, type SubtitleAiMwe } from '../../shared/subtitle-ai';

export type RailView = 'lines' | 'words';
export type LineFilter = 'all' | 'oneNew' | 'saved';

/** The consultable token whose card is open in the rail. */
interface RailWordLookup {
  line: number;
  tokIdx: number;
  key: string;
  text: string;
  kind: Token['kind'];
  mweKind?: Token['mweKind'];
  lemma?: string;
  /** Character offset of the token inside its line: picks the right sentence. */
  offset: number;
  /** R4A: oración original de la línea y target con offsets exactos. */
  cueText: string;
  rawTarget?: LexicalTarget;
}

/**
 * Stable `data-tok-idx` for a rail token. WordPopover locates its anchor by
 * that attribute, so the pair (line, token) has to be unique inside the rail.
 */
const railTokId = (line: number, tokIdx: number): number => line * 10_000 + tokIdx;

/** A line of the platform's own translated track, aligned by time. */
/** Shared skin: one copy for every element that wears it (§8). */
const CLS_TRANSC_1 =
  'text-[12px] leading-4 text-zinc-500 dark:text-zinc-400';
/** Shared skin: one copy for every element that wears it (§8). */
const CLS_TRANSC_2 =
  'px-6 py-10 text-center text-[12px] leading-[18px] text-zinc-500 dark:text-zinc-400';

export interface NativeLineCue {
  start: number;
  end: number;
  text: string;
}

const VIEWS: { id: RailView; label: string; icon: typeof AlignLeft }[] = [
  { id: 'lines', label: 'rail.viewLines', icon: AlignLeft },
  { id: 'words', label: 'rail.viewWords', icon: BookText },
];

/** Keys that scroll the list by hand (they turn follow off). */
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End']);

/**
 * The rail's cross-mount memory: `follow` and the last offset the user left in
 * the «Frases» list. The rail unmounts when its column closes, so this cannot
 * be a hook-local ref; a module singleton outlives the mount exactly as long as
 * the content script does. A reopen reads it back — the prototype's
 * `savedScrollTopRef`/`follow`, one level up.
 */
export const railScrollMemory = { follow: true, savedScroll: 0 };

/**
 * Token cache by episode/track + language (R4B.8). `cues` is the array the
 * episode hook keeps stable, so closing and reopening the rail (or switching
 * to the Words view and back) reuses the tokenization instead of re-running
 * `tokenizeSentence` over ~1 965 lines on every mount.
 *
 * Tokens are cached PER LINE: a large first open tokenizes only the visible
 * window for its first paint and fills the rest in background slices (see the
 * progressive effect in TranscriptRail). Small lists / layout-less tests call
 * `ensureAllLines` synchronously and keep the exact previous behaviour.
 */
interface CueTokenStore {
  cues: readonly SubtitleCue[];
  lang: string;
  tokens: (Token[] | undefined)[];
  starts: (number[] | undefined)[];
  fullTokens: Token[][] | null;
  fullStarts: number[][] | null;
  complete: boolean;
}
const tokenStores = new WeakMap<readonly SubtitleCue[], Map<string, CueTokenStore>>();
function tokenStoreFor(cues: readonly SubtitleCue[], lang: string): CueTokenStore {
  let byLang = tokenStores.get(cues);
  if (!byLang) {
    byLang = new Map();
    tokenStores.set(cues, byLang);
  }
  const hit = byLang.get(lang);
  if (hit) return hit;
  const store: CueTokenStore = {
    cues,
    lang,
    tokens: new Array(cues.length),
    starts: new Array(cues.length),
    fullTokens: null,
    fullStarts: null,
    complete: false,
  };
  byLang.set(lang, store);
  return store;
}
const startsByTokens = new WeakMap<Token[], number[]>();
function startsForTokenLine(tokens: Token[]): number[] {
  const hit = startsByTokens.get(tokens);
  if (hit) return hit;
  const starts = tokens.map((token) => {
    // sequential offsets from the token text lengths (unchanged contract)
    return token.text.length;
  });
  let at = 0;
  for (let i = 0; i < starts.length; i += 1) {
    const len = starts[i]!;
    starts[i] = at;
    at += len;
  }
  startsByTokens.set(tokens, starts);
  return starts;
}
function ensureLineTokens(store: CueTokenStore, index: number): Token[] {
  let line = store.tokens[index];
  if (!line) {
    line = tokenizeSentence(store.cues[index]!.text, new Set(), store.lang);
    store.tokens[index] = line;
    store.starts[index] = startsForTokenLine(line);
  }
  return line;
}
function ensureLineStarts(store: CueTokenStore, index: number): number[] {
  ensureLineTokens(store, index);
  return store.starts[index]!;
}
function ensureAllLines(store: CueTokenStore): void {
  if (store.complete) return;
  for (let index = 0; index < store.cues.length; index += 1) {
    if (!store.tokens[index]) {
      const line = tokenizeSentence(store.cues[index]!.text, new Set(), store.lang);
      store.tokens[index] = line;
      store.starts[index] = startsForTokenLine(line);
    } else if (!store.starts[index]) {
      store.starts[index] = startsForTokenLine(store.tokens[index]!);
    }
  }
  store.fullTokens = store.tokens as Token[][];
  store.fullStarts = store.starts as number[][];
  store.complete = true;
}

/** Lines view virtualizer: small lists (or a zero-height/jsdom container) keep
 * the exact full-list fallback the unit suite depends on. */
const VIRTUAL_MIN_ROWS = 60;
const ROW_GAP_PX = 4; // space-y-1
const LIST_PAD_TOP_PX = 10; // py-2.5
const VIRTUAL_OVERSCAN_PX = 160;
const ROW_ESTIMATE_PX = 62;
const ROW_ESTIMATE_NATIVE_PX = 84;
const EMPTY_POSITIONS: ReadonlyMap<number, number> = new Map();
const EMPTY_INDEX_SET: Set<number> = new Set();

/**
 * Per-episode derived data caches (R4B.8): opening the rail must not re-run
 * thousands of estimator lookups (`statusOf`) or token scans. Every cache is
 * keyed by the identity of its real inputs (token array, resolver function,
 * saved set, queued set) and invalidates automatically when study state
 * changes — `statusOf` gets a new identity from `useWordStudy` on every mark /
 * Anki / estimator change.
 */
type StatusResolver = StudyBinding['statusOf'];

interface CachedMergedCues {
  aiBlocks: ReadonlyMap<number, SubtitleAiBlock>;
  tokens: Token[][];
  starts: number[][];
}
const mergedCuesCache = new WeakMap<readonly Token[][], CachedMergedCues>();
const mergedLineCache = new WeakMap<object, { mwes: readonly SubtitleAiMwe[]; tokens: Token[] }>();

const statusResolvers = new WeakMap<StatusResolver, StatusResolver>();
function cachedStatusResolver(statusOf: StatusResolver | undefined): StatusResolver | undefined {
  if (typeof statusOf !== 'function') return undefined;
  const existing = statusResolvers.get(statusOf);
  if (existing) return existing;
  const memo = new Map<string, ReturnType<StatusResolver>>();
  const wrapped: StatusResolver = (key) => {
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    const value = statusOf(key);
    memo.set(key, value);
    return value;
  };
  statusResolvers.set(statusOf, wrapped);
  return wrapped;
}

interface OneNewEntry {
  lines: Set<number>;
  words: Map<number, string>;
}
const oneNewCache = new WeakMap<readonly Token[][], WeakMap<StatusResolver, OneNewEntry>>();
function cachedOneNew(lineTokens: readonly Token[][], statusOf: StatusResolver | undefined): OneNewEntry {
  const build = (): OneNewEntry => {
    const lines = oneNewLineIndices(lineTokens, statusOf);
    const words = new Map<number, string>();
    lineTokens.forEach((tokens, index) => {
      if (!lines.has(index)) return;
      const token = tokens.find(
        (candidate) => isLearnableToken(candidate)
          && markOf(candidate, statusOf).status === 'new',
      );
      if (token) words.set(index, token.text);
    });
    return { lines, words };
  };
  // Older test stubs (and legacy callers) pass a partial study binding with no
  // resolver: preserve the mark-less behaviour, just without caching.
  if (!statusOf) return build();
  let byResolver = oneNewCache.get(lineTokens);
  if (!byResolver) {
    byResolver = new WeakMap();
    oneNewCache.set(lineTokens, byResolver);
  }
  const hit = byResolver.get(statusOf);
  if (hit) return hit;
  const entry = build();
  byResolver.set(statusOf, entry);
  return entry;
}

interface SavedLinesEntry {
  savedWords: ReadonlySet<string>;
  inAnki: StudyBinding['inAnki'] | undefined;
  result: Set<number>;
}
const savedLinesCache = new WeakMap<readonly Token[][], SavedLinesEntry[]>();
function cachedSavedLines(
  lineTokens: readonly Token[][],
  savedWords: ReadonlySet<string>,
  inAnki: StudyBinding['inAnki'] | undefined,
): Set<number> {
  let entries = savedLinesCache.get(lineTokens);
  if (!entries) {
    entries = [];
    savedLinesCache.set(lineTokens, entries);
  }
  const hit = entries.find((entry) => entry.savedWords === savedWords && entry.inAnki === inAnki);
  if (hit) return hit.result;
  const result = new Set<number>();
  lineTokens.forEach((tokens, index) => {
    if (
      tokens.some(
        (token) =>
          token.kind !== 'punct'
          && (savedWords.has(token.key)
            || savedWords.has(token.lemma ?? token.key)
            || (typeof inAnki === 'function' && inAnki(token.lemma ?? token.key))),
      )
    ) {
      result.add(index);
    }
  });
  entries.push({ savedWords, inAnki, result });
  if (entries.length > 4) entries.shift();
  return result;
}

interface QueuedLinesEntry {
  queuedKeys: ReadonlySet<string>;
  savedLines: Set<number>;
  result: Set<number>;
}
const queuedLinesCache = new WeakMap<readonly Token[][], QueuedLinesEntry[]>();

const inAnkiResolvers = new WeakMap<NonNullable<StudyBinding['inAnki']>, NonNullable<StudyBinding['inAnki']>>();
function cachedInAnkiResolver(inAnki: StudyBinding['inAnki'] | undefined): StudyBinding['inAnki'] | undefined {
  if (typeof inAnki !== 'function') return undefined;
  const existing = inAnkiResolvers.get(inAnki);
  if (existing) return existing;
  const memo = new Map<string, boolean>();
  const wrapped: NonNullable<StudyBinding['inAnki']> = (key) => {
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    const value = inAnki(key);
    memo.set(key, value);
    return value;
  };
  inAnkiResolvers.set(inAnki, wrapped);
  return wrapped;
}

const unitByCueCache = new WeakMap<readonly SubtitleCue[], string[]>();
function cachedCueUnits(cues: readonly SubtitleCue[]): string[] {
  const hit = unitByCueCache.get(cues);
  if (hit) return hit;
  const units = cues.map((cue) => cueTranslationText(cue.text));
  unitByCueCache.set(cues, units);
  return units;
}

interface AlignEntry {
  nativeKey: readonly NativeLineCue[] | null;
  result: (string | null)[];
}
const alignCache = new WeakMap<readonly SubtitleCue[], AlignEntry[]>();
function cachedAlignNative(
  cues: readonly SubtitleCue[],
  nativeCues: readonly NativeLineCue[] | null | undefined,
): (string | null)[] {
  const nativeKey = nativeCues && nativeCues.length > 0 ? nativeCues : null;
  let entries = alignCache.get(cues);
  if (!entries) {
    entries = [];
    alignCache.set(cues, entries);
  }
  const hit = entries.find((entry) => entry.nativeKey === nativeKey);
  if (hit) return hit.result;
  const result = alignNativeLines(cues, nativeKey ?? []);
  entries.push({ nativeKey, result });
  if (entries.length > 4) entries.shift();
  return result;
}

interface GlossEntry {
  version: number;
  platformNative: (string | null)[];
  unitByCue: string[];
  lang: string;
  nativeLang: string;
  result: (string | null)[];
}
const glossCache = new WeakMap<readonly SubtitleCue[], GlossEntry[]>();
function cachedGlossLines(
  cues: readonly SubtitleCue[],
  platformNative: (string | null)[],
  unitByCue: string[],
  lang: string,
  nativeLang: string,
  version: number,
): (string | null)[] {
  let entries = glossCache.get(cues);
  if (!entries) {
    entries = [];
    glossCache.set(cues, entries);
  }
  const hit = entries.find(
    (entry) => entry.version === version
      && entry.platformNative === platformNative
      && entry.unitByCue === unitByCue
      && entry.lang === lang
      && entry.nativeLang === nativeLang,
  );
  if (hit) return hit.result;
  const source = (lang ?? 'en').slice(0, 2).toLowerCase();
  const target = (nativeLang ?? '').slice(0, 2).toLowerCase();
  const mtPossible = source !== target && target !== '';
  const result = cues.map((_, index) => {
    const platform = platformNative[index];
    if (platform) return platform;
    if (!mtPossible) return null;
    const unit = unitByCue[index];
    if (!unit) return null;
    return readTranslation(unit, lang, nativeLang);
  });
  entries.push({ version, platformNative, unitByCue, lang, nativeLang, result });
  if (entries.length > 4) entries.shift();
  return result;
}
function cachedQueuedLines(
  lineTokens: readonly Token[][],
  queuedKeys: ReadonlySet<string>,
  savedLines: Set<number>,
): Set<number> {
  let entries = queuedLinesCache.get(lineTokens);
  if (!entries) {
    entries = [];
    queuedLinesCache.set(lineTokens, entries);
  }
  const hit = entries.find((entry) => entry.queuedKeys === queuedKeys && entry.savedLines === savedLines);
  if (hit) return hit.result;
  const result = new Set<number>();
  lineTokens.forEach((tokens, index) => {
    if (savedLines.has(index)) return;
    if (
      tokens.some(
        (token) =>
          isLearnableToken(token)
          && (queuedKeys.has(normalizeStatusKey(token.lemma ?? token.key))
            || queuedKeys.has(normalizeStatusKey(token.key))),
      )
    ) {
      result.add(index);
    }
  });
  entries.push({ queuedKeys, savedLines, result });
  if (entries.length > 4) entries.shift();
  return result;
}

const HIT =
  'rounded-[3px] bg-indigo-500/15 dark:bg-indigo-400/25 text-inherit ring-1 ring-inset ring-indigo-500/25 dark:ring-indigo-400/30';

export interface TranscriptRailProps {
  cues: readonly SubtitleCue[];
  /** Point 2: after ~5 s of playback with zero cues, explain the empty state. */
  noCuesNotice?: boolean;
  noticePlatform?: string;
  /** Point 4: the track's language differs from the learned one. */
  languageMismatch?: { track: string; learning: string } | null;
  activeIndex: number;
  lang: string;
  study: StudyBinding;
  newMarks: 'dotted' | 'i1' | 'none';
  /** Status keys that already have a card (the overlay's saved-token set). */
  savedWords: ReadonlySet<string>;
  /**
   * The platform's FULL native track, when it exists. The translated line under
   * each sentence comes from here; with no track nothing is rendered and the
   * search ignores the second line.
   */
  nativeCues?: readonly NativeLineCue[] | null;
  /** The shared study preference (video and transcript use ONE value). */
  translation: TranslationMode;
  onTranslationChange(mode: TranslationMode): void;
  /** Listen-first: blurs the current and upcoming lines while the video plays. */
  listenFirst: boolean;
  /** Hold-to-peek: the active line's translation shows while the key is held,
   *  even when the shared preference is «hidden» (the mock's `peekActive`). */
  peekActive?: boolean;
  /** Save a word through the overlay's capture flow, WITH its episode cue
   * index, the gloss shown, and the visible native line — every surface
   * in the rail has these; dropping them saved cards from the wrong line. */
  onSaveWord?(word: string, sentence: string, cueIndex?: number, contextGloss?: string, sentenceTranslation?: string, glossSource?: 'contextual' | 'local-default', identityKey?: string, target?: LexicalTarget, decision?: ContextDecision, nativeHintKind?: NativeHintKind, forceNewSense?: boolean): void;
  /** Panel is docked: move focus to its first control instead of closing it. */
  media: MediaInfo | null;
  view: RailView;
  onViewChange(view: RailView): void;
  onSeek(cueIndex: number): void;
  onReplay(): void;
  onReplaySlow(): void;
  /** Replay ONE line slowly (the row's own button and the explain card). */
  onReplaySlowLine?(cueIndex: number): void;
  /** The word card's "see in Anki" action, when the host wires it. */
  onSeeInAnki?(token: string): void;
  /** The word card's "add context" action, when the host wires it. */
  onAddContext?(token: string, sentence: string, kind: CreateCardKind): void;
  capturing?: boolean;
  autoPause: boolean;
  onToggleAutoPause(): void;
  loop: boolean;
  onToggleLoop(): void;
  /** Multi-line A–B loop range (cue indices), set with Shift+click over two lines. */
  loopRange?: { start: number; end: number } | null;
  onLoopRangeChange?(range: { start: number; end: number } | null): void;
  speed: number;
  onSpeed(value: number): void;
  playing: boolean;
  pauseOnExplain: boolean;
  onStudyPause(): void;
  onStudyResume(): void;
  ai: AiPort | null;
  /**
   * A monotonically increasing tick: when it changes, open the explanation of
   * the active line (the overlay's ✦ action, docs/REDESIGN-V2.md §7 F7).
   */
  explainRequest?: number;
  uiLang: string;
  nativeLang: string;
  panelOpen: boolean;
  onTogglePanel(): void;
  /** Pointer/focus is on the rail's panel button: warm the panel tab chunk. */
  onPanelHover?: () => void;
  isDarkMode: boolean;
  onToggleDarkMode(): void;
  onClose(): void;
  /**
   * Whether the rail's column is the visible one. The column keeps the rail
   * MOUNTED through its exit animation, so this is the last instant the list
   * still holds the user's offset: the rail reads it here (before the column
   * finishes collapsing) so a reopen can put it back.
   */
  visible?: boolean;
  /** R4B: validated AI lookahead blocks by cue index (translations/mwes/words). */
  aiBlocks?: ReadonlyMap<number, SubtitleAiBlock>;
}

function targetForTextInSentence(sentence: string, text: string): LexicalTarget | undefined {
  const at = sentence.toLowerCase().indexOf(text.toLowerCase());
  if (at < 0) return undefined;
  const surface = sentence.slice(at, at + text.length);
  const key = text.trim().toLowerCase();
  if (!key) return undefined;
  return makeLexicalTarget({
    sentence, surface, lookupKey: key, lemma: key, lexicalUnit: key,
    start: at, end: at + surface.length,
  }) ?? undefined;
}

export function TranscriptRail(props: TranscriptRailProps) {
  const {
    cues, noCuesNotice = false, noticePlatform, languageMismatch = null, activeIndex, lang, study, newMarks, savedWords, media, view, onViewChange,
    onSeek, onReplay, onReplaySlow, onReplaySlowLine, onSeeInAnki, onAddContext,
    capturing = false, autoPause, onToggleAutoPause,
    loop, onToggleLoop, loopRange = null, onLoopRangeChange, speed, onSpeed, playing, pauseOnExplain, onStudyPause,
    onStudyResume, ai, explainRequest = 0, uiLang, nativeLang, panelOpen, onTogglePanel, onPanelHover,
    isDarkMode, onToggleDarkMode, onClose,
    nativeCues = null, translation, onTranslationChange, listenFirst, peekActive = false,
    onSaveWord, visible = true, aiBlocks,
  } = props;
  const shortcuts = useKivaraStore((state) => state.shortcuts);
  const cardThemeChoice = useKivaraStore((state) => state.subtitleStyles.cardTheme);
  const combo = (id: string) => comboOf(shortcuts, id);

  const [explainLine, setExplainLine] = useState<number | null>(null);
  const [explainPaused, setExplainPaused] = useState(false);
  // The token card opened by clicking a consultable word: click-to-open, not
  // hover. Escape / an outside click / closing the rail dismiss it.
  const asideRef = useRef<HTMLElement>(null);
  const [openWord, setOpenWord] = useState<RailWordLookup | null>(null);

  // Reading an explanation or a word card wants the video still: pause on open
  // and resume on close, but ONLY if the pause was ours (the same contract as
  // word lookup on the subtitle). Never while a capture is running: it would
  // cut the line's recording.
  const consulting = explainLine !== null || openWord !== null;
  useEffect(() => {
    if (consulting && playing && pauseOnExplain && !capturing) {
      onStudyPause();
      setExplainPaused(true);
    } else if (!consulting && explainPaused) {
      onStudyResume();
      setExplainPaused(false);
    }
    // Keyed on "is something open" only; `playing` changes below reset it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [consulting]);
  // Resumed from outside (play, shortcut, a line click): the pause is not ours any more.
  useEffect(() => {
    if (playing) setExplainPaused(false);
  }, [playing]);

  // The word card is click-to-open: Escape and a click outside dismiss it. The
  // page-level listener is needed because the rail lives in a closed shadow
  // root — a click on the video retargets to the host before it reaches it.
  useEffect(() => {
    if (!openWord) return;
    const aside = asideRef.current;
    const scope = (aside?.getRootNode() as (ParentNode & EventTarget) | undefined) ?? document;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      setOpenWord(null);
    };
    const onInside = (event: Event) => {
      const target = event.target as Element | null;
      if (target?.closest?.('[role="dialog"]')) return;
      if (target?.closest?.('[data-rail-tok]')) return;
      setOpenWord(null);
    };
    const onPage = (event: Event) => {
      const target = event.target as HTMLElement | null;
      // Retargeted to our host means the click was inside our own chrome: the
      // scope listener above already decided.
      if (target?.id?.startsWith('kivara-lingo')) return;
      setOpenWord(null);
    };
    window.addEventListener('keydown', onKey, true);
    scope.addEventListener('pointerdown', onInside, true);
    window.addEventListener('pointerdown', onPage, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      scope.removeEventListener('pointerdown', onInside, true);
      window.removeEventListener('pointerdown', onPage, true);
    };
  }, [openWord]);
  // The Words tab has no line tokens: the card closes with its line list.
  useEffect(() => {
    if (view !== 'lines') setOpenWord(null);
  }, [view]);

  // The overlay's ✦ asks for the active line's explanation: the same open
  // action as pressing that row's sparkle, so pausing and the toggle match.
  // Keyed on the tick on purpose — every new press must reopen, even if the
  // same line was already open.
  useEffect(() => {
    if (explainRequest <= 0 || ai === null) return;
    if (activeIndex < 0 || activeIndex >= cues.length) return;
    // Whatever could be HIDING that line goes away first (the mock does the
    // same): with a filter that excludes the active cue the card never painted.
    setSearchOpen(false);
    setQuery('');
    setLineFilter('all');
    setExplainLine(activeIndex);
    const frame = requestAnimationFrame(() => scrollToLine(activeIndex));
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [explainRequest]);

  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [hitIdx, setHitIdx] = useState(-1);
  const hitRef = useRef(-1);
  const searchRef = useRef<HTMLInputElement>(null);
  const searchBtnRef = useRef<HTMLButtonElement>(null);
  const toPanelRef = useRef<HTMLButtonElement>(null);
  // Symmetry with SidePanel: the token handed over by the docked panel lands
  // on THIS button (the BrandGlyph), not on the first control in the header.
  useEffect(() => {
    if (!takeSwitchFocus('rail')) return;
    requestAnimationFrame(() => toPanelRef.current?.focus());
  }, []);
  const foldedQuery = foldForSearch(query.trim());
  const searching = searchOpen && foldedQuery.length > 0;

  // Follow: off only on a user gesture. Seeded from the cross-mount memory, so
  // reopening the rail does not silently turn the follow back on (the mock's
  // reopen re-centers because its rail unmounts and forgets; keeping the memory
  // is the mock's own `savedScrollTopRef` contract applied across the unmount).
  const [follow, setFollow] = useState(() => railScrollMemory.follow);
  const stopFollow = () => {
    if (follow) setFollow(false);
  };
  const listRef = useRef<HTMLDivElement>(null);
  // ONE estimate for both the initial scroll window seed and virtualMetrics:
  // a mismatch between them opens mid-episode with a blank window for 1–2
  // frames (R4B.8b). Bilingual rows carry a second line, hence the taller one.
  const estimateRowHeight = nativeCues && nativeCues.length > 0 && translation !== 'hidden'
    ? ROW_ESTIMATE_NATIVE_PX
    : ROW_ESTIMATE_PX;
  // Virtualized lines list (R4B.8): the list height comes from the real
  // container; a zero-height container (happy-dom/jsdom, hidden tab) falls
  // back to rendering every row so layout-less tests and refs stay exact.
  const [viewportHeight, setViewportHeight] = useState(() =>
    typeof window === 'undefined' ? 0 : Math.max(0, window.innerHeight || 0),
  );
  // Seed the scroll window at the follow target (or the remembered offset)
  // so the FIRST commit already renders the active rows instead of mounting
  // the top of the episode and re-rendering before the first paint.
  const [scrollTopState, setScrollTopState] = useState(() => {
    if (!railScrollMemory.follow) return railScrollMemory.savedScroll;
    if (activeIndex <= 0) return 0;
    const vh = typeof window === 'undefined' ? 0 : Math.max(0, window.innerHeight || 0);
    const pitch = estimateRowHeight + ROW_GAP_PX;
    return Math.max(0, LIST_PAD_TOP_PX + activeIndex * pitch - vh / 2 + estimateRowHeight / 2);
  });
  const rowHeightsRef = useRef<Map<number, number>>(new Map());
  const [heightVersion, setHeightVersion] = useState(0);
  // Shared ResizeObserver for every mounted virtual row. A row's height can
  // change asynchronously AFTER the explanation response arrives, with no
  // dependency change in the measurement effect; observing the row elements
  // itself is what keeps the offsets of following rows from overlapping it.
  const rowResizeObserverRef = useRef<ResizeObserver | null>(null);
  const rowResizeRafRef = useRef(0);
  const scheduleRowHeightChange = useCallback((cueIndex: number, height: number) => {
    if (height <= 0) return;
    const prev = rowHeightsRef.current.get(cueIndex);
    if (prev !== undefined && Math.abs(prev - height) < 0.5) return;
    rowHeightsRef.current.set(cueIndex, height);
    if (rowResizeRafRef.current) return; // coalesced into a single version bump
    rowResizeRafRef.current = requestAnimationFrame(() => {
      rowResizeRafRef.current = 0;
      setHeightVersion((v) => v + 1);
    });
  }, []);
  const registerRowHeightNode = useCallback((cueIndex: number, element: HTMLDivElement | null) => {
    const ro = rowResizeObserverRef.current;
    if (!ro) return;
    if (element) {
      ro.observe(element);
      const height = element.offsetHeight;
      if (height > 0) scheduleRowHeightChange(cueIndex, height);
    }
  }, [scheduleRowHeightChange]);
  // Invalidate offscreen height measurements on track/language changes: a new
  // episode (or hiding translations) makes cached row heights obsolete.
  const lastHeightKeyRef = useRef({ cues, translation });
  useEffect(() => {
    const prev = lastHeightKeyRef.current;
    if (prev.cues !== cues || prev.translation !== translation) {
      rowHeightsRef.current.clear();
      lastHeightKeyRef.current = { cues, translation };
      setHeightVersion((v) => v + 1);
    }
  }, [cues, translation]);
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const node = entry.target as HTMLElement;
        const cueRaw = node.getAttribute('data-kvl-cue');
        if (cueRaw === null) continue;
        const height = (entry.borderBoxSize?.[0]?.blockSize ?? node.offsetHeight);
        scheduleRowHeightChange(Number(cueRaw), height);
      }
    });
    rowResizeObserverRef.current = ro;
    return () => {
      ro.disconnect();
      rowResizeObserverRef.current = null;
      if (rowResizeRafRef.current) cancelAnimationFrame(rowResizeRafRef.current);
    };
  }, [scheduleRowHeightChange]);
  const scrollFrameRef = useRef(0);
  const onListScroll = useCallback(() => {
    if (scrollFrameRef.current) return;
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollFrameRef.current = 0;
      const top = listRef.current?.scrollTop ?? 0;
      setScrollTopState((prev) => (Math.abs(prev - top) < 0.5 ? prev : top));
    });
  }, []);
  useEffect(() => () => {
    if (scrollFrameRef.current) cancelAnimationFrame(scrollFrameRef.current);
  }, []);
  /** Where the lines list was left, mirrored into `railScrollMemory` so it also
   *  survives the unmount when the column closes. The tab switch reads it at the
   *  instant of the switch: the other view's scroller is clamped to 0 while
   *  hidden, so a live read there would take the clamp, not the offset. */
  const savedScrollRef = useRef(railScrollMemory.savedScroll);
  /** Where the lines list is, read live: a `scrollTop` property read (a cached
   *  value, not a layout measurement) and written only when it moved. */
  const captureLineScroll = useCallback(() => {
    if (!visible || view !== 'lines') return;
    const top = listRef.current?.scrollTop;
    if (typeof top !== 'number' || Math.abs(top - savedScrollRef.current) < 1) return;
    savedScrollRef.current = top;
    railScrollMemory.savedScroll = top;
  }, [view, visible]);
  // The rail owns its scroll listener, exactly like the prototype's `onScroll`:
  // it listens on the ELEMENT, so the browser's own scroll signal (a user wheel
  // and a programmatic write alike) is what keeps the memory current.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    list.addEventListener('scroll', captureLineScroll, { passive: true });
    return () => list.removeEventListener('scroll', captureLineScroll);
  }, [captureLineScroll]);
  // Measure the list viewport (height + width) so the virtual window follows
  // resizes/fullscreen. The lines panel is display:none on the Words tab; the
  // effect re-measures when it becomes visible again instead of collapsing the
  // window to zero while hidden.
  const lastListWidthRef = useRef(-1);
  useEffect(() => {
    if (view !== 'lines') return;
    const list = listRef.current;
    if (!list) return;
    const read = () => {
      const h = list.clientHeight;
      setViewportHeight((prev) => (prev === h ? prev : h));
      const w = list.clientWidth;
      if (lastListWidthRef.current !== w) {
        const first = lastListWidthRef.current < 0;
        lastListWidthRef.current = w;
        if (!first) setHeightVersion((prev) => prev + 1);
      }
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(read);
    observer.observe(list);
    return () => observer.disconnect();
  }, [view]);
  useEffect(() => { railScrollMemory.follow = follow; }, [follow]);
  // The unmount itself writes the last captured offset once more (the column
  // clamps the scroller as it collapses, so this is a copy, never a fresh read).
  useEffect(() => () => { railScrollMemory.savedScroll = savedScrollRef.current; }, []);
  const wordsScrollRef = useRef(0);
  const selectView = useCallback((next: RailView) => {
    // ONLY the view that is leaving: it is the one still on screen and therefore
    // the only one whose offset is real. Reading the other one here would take
    // the CLAMP it got when it was hidden (measured: the returning switch read
    // `L=0` and overwrote the 260 it had just recorded).
    if (view === 'lines') {
      savedScrollRef.current = listRef.current?.scrollTop ?? savedScrollRef.current;
      railScrollMemory.savedScroll = savedScrollRef.current;
    } else {
      const wordsScroller = asideRef.current?.querySelector<HTMLElement>('[data-kvl-words-scroll]');
      wordsScrollRef.current = wordsScroller?.scrollTop ?? wordsScrollRef.current;
    }
    onViewChange(next);
  }, [onViewChange, view]);
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);
  const tabRefs = useRef<Partial<Record<RailView, HTMLButtonElement | null>>>({});
  const viewIndex = Math.max(0, VIEWS.findIndex((candidate) => candidate.id === view));
  const [lineFilter, setLineFilter] = useState<LineFilter>('all');

  const queuedKeys = useQueuedWordKeys(lang);
  const statusResolver = cachedStatusResolver(study.statusOf);
  const inAnkiResolver = cachedInAnkiResolver(study.inAnki);

  const tokenStore = useMemo(() => tokenStoreFor(cues, lang), [cues, lang]);
  const [tokenEpoch, setTokenEpoch] = useState(0);
  // Large lists tokenize progressively: the first frame only tokenizes the
  // visible window, the rest is cached in slices after the opening motion.
  // Small lists and layout-less tests keep the synchronous full path.
  const lazyTokens = cues.length > VIRTUAL_MIN_ROWS && viewportHeight > 0;
  const merged = useMemo(() => {
    void tokenEpoch;
    if (lazyTokens && !tokenStore.complete) return null;
    ensureAllLines(tokenStore);
    const baseLineTokens = tokenStore.fullTokens!;
    const baseLineStarts = tokenStore.fullStarts!;
    const hasMwes = !!aiBlocks
      && Array.from(aiBlocks.values()).some((block) => (block.mwes?.length ?? 0) > 0);
    if (!hasMwes) return { tokens: baseLineTokens, starts: baseLineStarts };
    const cached = mergedCuesCache.get(baseLineTokens);
    if (cached && cached.aiBlocks === aiBlocks) return cached;
    let changed = false;
    const next = cues.map((cue, index) => {
      const base = baseLineTokens[index]!;
      const mwes = aiBlocks!.get(index)?.mwes;
      if (!mwes?.length) return base;
      const hit = mergedLineCache.get(base);
      if (hit && hit.mwes === mwes) return hit.tokens;
      const tokens = mergeAiMwesIntoTokens(base, cue.text, mwes);
      mergedLineCache.set(base, { mwes, tokens });
      changed = true;
      return tokens;
    });
    if (!changed) return { tokens: baseLineTokens, starts: baseLineStarts };
    const starts = next.map((tokens) => startsForTokenLine(tokens));
    const entry: CachedMergedCues = { aiBlocks: aiBlocks!, tokens: next, starts };
    mergedCuesCache.set(baseLineTokens, entry);
    return entry;
  }, [cues, tokenStore, aiBlocks, lazyTokens, tokenEpoch]);
  const lineTokens = merged?.tokens ?? null;

  const ensureTokensNow = useCallback(() => {
    if (tokenStore.complete) return;
    ensureAllLines(tokenStore);
    setTokenEpoch((value) => value + 1);
  }, [tokenStore]);

  // Fill the cache after the opening motion: 80 lines per slice keeps every
  // task well below one long-task and never runs during the 300 ms slide.
  useEffect(() => {
    if (!lazyTokens || tokenStore.complete) return;
    let cancelled = false;
    let timer = 0;
    const total = tokenStore.cues.length;
    const warm = () => {
      if (cancelled) return;
      let cursor = 0;
      const slice = () => {
        if (cancelled) return;
        const end = Math.min(total, cursor + 80);
        for (; cursor < end; cursor += 1) ensureLineTokens(tokenStore, cursor);
        if (cursor < total) {
          timer = window.setTimeout(slice, 0);
          return;
        }
        ensureAllLines(tokenStore);
        setTokenEpoch((value) => value + 1);
      };
      slice();
    };
    timer = window.setTimeout(warm, 380);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [lazyTokens, tokenStore]);

  /** Lines whose text contains a word that already has a card. */
  const derivedFull = useMemo(() => {
    if (!lineTokens) return null;
    const saved = cachedSavedLines(lineTokens, savedWords, inAnkiResolver);
    const queued = cachedQueuedLines(lineTokens, queuedKeys, saved);
    const oneNew = cachedOneNew(lineTokens, statusResolver);
    return {
      savedLines: saved,
      queuedLines: queued,
      oneNewLines: oneNew.lines,
      oneNewWord: oneNew.words,
    };
  }, [lineTokens, savedWords, inAnkiResolver, queuedKeys, statusResolver]);
  const savedLines = derivedFull?.savedLines ?? EMPTY_INDEX_SET;
  const queuedLines = derivedFull?.queuedLines ?? EMPTY_INDEX_SET;
  const oneNewLines = derivedFull?.oneNewLines ?? EMPTY_INDEX_SET;

  /** Does this line hold a word waiting in the queue? The mock counts those
   *  as SAVED: the card exists, it is only waiting for Anki to answer. */
  const lineHasQueued = useCallback(
    (index: number) =>
      (lineTokens?.[index] ?? []).some(
        (token) =>
          isLearnableToken(token) &&
          (queuedKeys.has(normalizeStatusKey(token.lemma ?? token.key)) ||
            queuedKeys.has(normalizeStatusKey(token.key))),
      ),
    [lineTokens, queuedKeys],
  );

  /**
   * The translated line under each sentence. TWO sources, in the mock's order:
   *
   *  1. the platform's own translated track, aligned by time (`nativeCues`);
   *  2. failing that, the SAME per-member-line MT cache the video plate writes
   *     and reads (`translation-cache` + `cueTranslationLines`) — the cache the
   *     App prefetch and the overlay warm. The rail used to read ONLY (1), so
   *     on a platform with no translated track the gloss never appeared even
   *     with the translation preference on, while the plate showed it.
   *
   * The cache is read DURING RENDER (never in an effect) so a line whose
   * translation is already warm paints in the row's FIRST commit — the mock's
   * `Cue.native` is data of the cue, so both tracks are born together. The
   * subscription to `translation-cache` re-renders the rail when an answer
   * lands, so a line fetched after its first paint fills in on the next frame
   * (an effect-owned copy would leave it blank until an unrelated update).
   */
  const platformNative = useMemo(
    () => cachedAlignNative(cues, nativeCues),
    [cues, nativeCues],
  );
  /**
   * The cache/translation unit of each cue: ONE entry per cue (the prototype's
   * `Cue.native` is a single string), so the row reads — and the warmer below
   * requests — exactly what the video plate does.
   */
  const unitByCue = useMemo(
    () => cachedCueUnits(cues),
    [cues],
  );
  const cacheVersion = useSyncExternalStore(
    subscribeTranslations,
    translationVersion,
    translationVersion,
  );
  const glossLines = useMemo<(string | null)[]>(() => {
    // Only a signal: the cache's version makes this recompute when a
    // translation lands anywhere, then the reads below pick the fresh values.
    return cachedGlossLines(cues, platformNative, unitByCue, lang, nativeLang, cacheVersion);
  }, [cues, platformNative, unitByCue, lang, nativeLang, cacheVersion]);

  /**
   * Warm the cues the learner is reading: the active one and a small window
   * around it, ONE request per cue. Bounded on purpose — the rail renders every
   * cue of the episode, and translating all ~900 in one burst would hammer the
   * provider. Requests share the cache and the in-flight coalescing with the
   * plate and the App prefetch, so a cue either side already asked for costs no
   * second round trip. With the platform's own translated track there is
   * nothing to fetch.
   */
  useEffect(() => {
    if (translation === 'hidden') return;
    if (platformNative.some(Boolean)) return;
    const source = (lang ?? 'en').slice(0, 2).toLowerCase();
    const target = (nativeLang ?? '').slice(0, 2).toLowerCase();
    if (source === target || target === '') return;
    if (activeIndex < 0 || activeIndex >= cues.length) return;
    const from = Math.max(0, activeIndex - 2);
    const to = Math.min(cues.length - 1, activeIndex + 8);
    const seen = new Set<string>();
    const units: string[] = [];
    for (let index = from; index <= to; index += 1) {
      const unit = unitByCue[index];
      if (!unit || seen.has(unit)) continue;
      seen.add(unit);
      if (readTranslation(unit, lang, nativeLang) !== null) continue;
      units.push(unit);
    }
    if (units.length === 0) return;
    let cancelled = false;
    let cursor = 0;
    const PREFETCH_CONCURRENCY = 3;
    const worker = async () => {
      while (!cancelled) {
        const at = cursor;
        cursor += 1;
        if (at >= units.length) return;
        // Best-effort, like the plate's: a rejected call skips this line, but
        // the rejection has to be observed or it lands as an unhandled one.
        try {
          const response = await coalesceTranslation(units[at], lang, nativeLang, () =>
            sendMessage(
              'TRANSLATE',
              { text: units[at], sourceLang: lang, targetLang: nativeLang },
              'background',
            ),
          );
          rememberTranslation(units[at], lang, nativeLang, response as TranslateResponse | null);
        } catch {
          /* best-effort: the plate still requests the cue on screen itself */
        }
      }
    };
    void Promise.all(
      Array.from({ length: Math.min(PREFETCH_CONCURRENCY, units.length) }, worker),
    );
    return () => {
      cancelled = true;
    };
  }, [cues, activeIndex, translation, lang, nativeLang, platformNative, unitByCue]);

  const searchHits = useMemo(
    () =>
      searching && lineTokens
        ? lineTokens.map((tokens) => findRanges(tokens.map((token) => token.text).join(''), foldedQuery))
        : null,
    [searching, foldedQuery, lineTokens],
  );
  // The search covers the translated line too: a word that only appears in
  // the native track still finds its sentence.
  const nativeHits = useMemo(
    () =>
      searching && translation !== 'hidden'
        ? glossLines.map((line) => (line ? findRanges(line, foldedQuery) : []))
        : null,
    [searching, foldedQuery, glossLines, translation],
  );
  const matchLines = useMemo(
    () =>
      searchHits
        ? cues
          .map((_, index) => index)
          .filter(
            (index) =>
              searchHits[index].length > 0 || (nativeHits?.[index]?.length ?? 0) > 0,
          )
        : [],
    [searchHits, nativeHits, cues],
  );
  const shown = useMemo(() => {
    if (searchHits) return matchLines;
    return cues
      .map((_, index) => index)
      .filter((index) =>
        searchOpen || lineFilter === 'all'
          ? true
          : lineFilter === 'oneNew'
            ? oneNewLines.has(index)
            : savedLines.has(index) || lineHasQueued(index),
      );
    // `isSavedLine` derives from savedLines, which is in the deps.
  }, [cues, searchHits, matchLines, searchOpen, lineFilter, oneNewLines, savedLines, lineHasQueued]);

  // ── Virtualized «Frases» list (R4B.8) ──────────────────────────────────
  // A 1 965-line episode mounted every CueRow synchronously on open. The list
  // now mounts only the visible slice + overscan inside a measured-height
  // container (absolute rows, exact offsets). On tiny lists or containers with
  // no layout (happy-dom/clientHeight === 0) it renders the full list exactly
  // as before.
  const virtual = shown.length > VIRTUAL_MIN_ROWS && viewportHeight > 0;
  const shownPosByIdx = useMemo(() => {
    // Stable empty map when not virtualizing: a new identity here would
    // recreate `virtualPositionOf` → `revealExplain` → re-render memoised rows.
    if (!virtual) return EMPTY_POSITIONS;
    const map = new Map<number, number>();
    shown.forEach((cueIndex, pos) => map.set(cueIndex, pos));
    return map;
  }, [virtual, shown]);
  const virtualMetrics = useMemo(() => {
    void heightVersion;
    if (!virtual) return null;
    const offsets = new Array<number>(shown.length);
    const heights = new Array<number>(shown.length);
    let acc = 0;
    const cache = rowHeightsRef.current;
    for (let pos = 0; pos < shown.length; pos += 1) {
      offsets[pos] = acc;
      const height = cache.get(shown[pos]) ?? estimateRowHeight;
      heights[pos] = height;
      acc += height + ROW_GAP_PX;
    }
    const total = shown.length > 0 ? acc - ROW_GAP_PX : 0;
    return { offsets, heights, total };
  }, [virtual, shown, estimateRowHeight, heightVersion]);
  const visibleWindow = useMemo(() => {
    if (!virtualMetrics) return null;
    const { offsets, heights } = virtualMetrics;
    const viewTop = scrollTopState - LIST_PAD_TOP_PX - VIRTUAL_OVERSCAN_PX;
    const viewBottom = scrollTopState + viewportHeight - LIST_PAD_TOP_PX + VIRTUAL_OVERSCAN_PX;
    let lo = 0;
    let hi = offsets.length - 1;
    let start = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (offsets[mid] + heights[mid] < viewTop) lo = mid + 1;
      else { start = mid; hi = mid - 1; }
    }
    lo = start;
    hi = offsets.length - 1;
    let end = start;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (offsets[mid] <= viewBottom) { end = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return { start, end };
  }, [virtualMetrics, scrollTopState, viewportHeight]);
  const virtualPositionOf = useCallback((cueIndex: number): { top: number; height: number } | null => {
    if (!virtualMetrics) return null;
    const pos = shownPosByIdx.get(cueIndex);
    if (pos === undefined) return null;
    return {
      top: LIST_PAD_TOP_PX + virtualMetrics.offsets[pos],
      height: virtualMetrics.heights[pos],
    };
  }, [virtualMetrics, shownPosByIdx]);
  // Observe the currently mounted virtual rows: this keeps the cache fresh for
  // async size changes (e.g. ✦ Explicar resolving from "Cargando…" to the full
  // card) with no dependency list to miss. The shared ResizeObserver coalesces
  // all changes into one rAF-batched heightVersion bump.
  useEffect(() => {
    if (!virtualMetrics || !visibleWindow) return;
    for (let pos = visibleWindow.start; pos <= visibleWindow.end; pos += 1) {
      const cueIndex = shown[pos];
      registerRowHeightNode(cueIndex, itemRefs.current[cueIndex] ?? null);
    }
  }, [virtualMetrics, visibleWindow, shown, registerRowHeightNode]);

  useEffect(() => {
    hitRef.current = -1;
    setHitIdx(-1);
  }, [foldedQuery]);

  const scrollToLine = (index: number) => {
    const list = listRef.current;
    if (!list) return;
    const virtualPos = virtualPositionOf(index);
    if (virtualPos) {
      list.scrollTo({
        top: Math.max(0, virtualPos.top - list.clientHeight / 2 + virtualPos.height / 2),
        behavior: 'smooth',
      });
      return;
    }
    const element = itemRefs.current[index];
    if (!element) return;
    list.scrollTo({
      top: element.offsetTop - list.clientHeight / 2 + element.clientHeight / 2,
      behavior: 'smooth',
    });
  };

  /**
   * ONE position effect, ported from the prototype's `useLayoutEffect`
   * (`savedScrollTopRef` + `justShown`). It replaces the old pair — a smooth
   * `follow` effect plus an `arrivedViewRef` restore — whose blind spot was the
   * FRESH MOUNT: `prevViewRef.current === view` was true on the first commit, so
   * reopening the rail animated a sweep from 0 up to the active line (the
   * owner's «se reinicia el subtítulo y scrollea hasta encontrarlo»). The mock
   * never animates on `justShown`; it writes `scrollTop` and paints once.
   *
   *  · follow off / searching → keep the user's pixel position (restored, not
   *    animated, when the list comes back);
   *  · follow on → centre the active line: INSTANTLY on a (re)show, a filter
   *    change or a far jump; smoothly only when the playhead walks one line.
   */
  const linesVisible = view === 'lines';
  const prevSyncRef = useRef<{
    linesVisible: boolean;
    active: number;
    follow: boolean;
    lineFilter: LineFilter;
    searching: boolean;
  } | null>(null);
  useLayoutEffect(() => {
    const prev = prevSyncRef.current;
    prevSyncRef.current = { linesVisible, active: activeIndex, follow, lineFilter, searching };
    if (!linesVisible) return;
    const list = listRef.current;
    if (!list) return;
    const justShown = !prev || !prev.linesVisible;

    // Keeping the user's place: `0` included on purpose — a user who scrolled
    // back to the top must not be thrown back down to where the list used to be.
    if (!follow || searching) {
      if (justShown && Math.abs(list.scrollTop - savedScrollRef.current) >= 2) {
        list.scrollTop = savedScrollRef.current;
      }
      return;
    }
    if (activeIndex < 0) return;

    const filterChanged = !!prev && prev.lineFilter !== lineFilter;
    const resumedFollow = !!prev && !prev.follow && follow;
    const activeChanged = !prev || prev.active !== activeIndex;
    if (!justShown && !filterChanged && !resumedFollow && !activeChanged) return;

    let target: number;
    const virtualPos = virtualPositionOf(activeIndex);
    if (virtualPos) {
      target = Math.max(0, virtualPos.top - list.clientHeight / 2 + virtualPos.height / 2);
    } else {
      const element = itemRefs.current[activeIndex];
      if (!element) return;
      target = Math.max(0, element.offsetTop - list.clientHeight / 2 + element.clientHeight / 2);
    }
    const delta = target - list.scrollTop;
    const farJump = Math.abs(delta) > Math.max(320, list.clientHeight * 1.25);
    if (justShown || filterChanged || farJump) {
      // No animation where the prototype has none: assign and paint once.
      list.scrollTop = target;
      // On first show the window was seeded at the follow target (or restored
      // offset): normally the scroll event syncs the exact pixel after paint,
      // but if the real geometry drifted far from the estimate (e.g. a cached
      // height from a previous track), sync the window NOW so no blank frame
      // appears mid-episode.
      if (virtualMetrics && (!justShown || Math.abs(scrollTopState - target) > Math.max(80, viewportHeight / 2))) {
        setScrollTopState(target);
      }
      savedScrollRef.current = target;
      railScrollMemory.savedScroll = target;
    } else {
      list.scrollTo({ top: target, behavior: 'smooth' });
    }
  }, [linesVisible, activeIndex, follow, lineFilter, searching, virtualMetrics, virtualPositionOf, scrollTopState, viewportHeight]);

  const goToHit = (direction: 1 | -1) => {
    if (matchLines.length === 0) return;
    const current = hitRef.current;
    const next =
      current < 0
        ? direction > 0
          ? 0
          : matchLines.length - 1
        : (current + direction + matchLines.length) % matchLines.length;
    hitRef.current = next;
    setHitIdx(next);
    onSeek(matchLines[next]);
    scrollToLine(matchLines[next]);
  };

  const openSearch = () => {
    // Searching over the episode needs every token now (progressive cache
    // fills in the background after the opening motion).
    ensureTokensNow();
    setSearchOpen(true);
    requestAnimationFrame(() => searchRef.current?.focus());
  };
  const closeSearch = () => {
    setSearchOpen(false);
    setQuery('');
    setFollow(true);
    requestAnimationFrame(() => searchBtnRef.current?.focus());
  };

  // Stable identities: every one of these is a prop of the memoised cue row,
  // and a fresh closure here would defeat `memo` for all 900 lines at once.
  const registerRow = useCallback((index: number, element: HTMLDivElement | null) => {
    const prev = itemRefs.current[index];
    if (prev === element) return;
    if (prev) rowResizeObserverRef.current?.unobserve(prev);
    itemRefs.current[index] = element;
    registerRowHeightNode(index, element);
  }, [registerRowHeightNode]);
  const selectRow = useCallback(
    (index: number, extendRange: boolean) => {
      setOpenWord(null);
      if (extendRange && onLoopRangeChange) {
        // Shift+click over two lines: A–B. The anchor is the range's own start
        // once it exists, so a third Shift+click re-frames from there; without
        // one it is the line under the playhead (same rule as the prototype).
        const anchor = loopRange ? loopRange.start : activeIndex >= 0 ? activeIndex : index;
        const start = Math.min(anchor, index);
        const end = Math.max(anchor, index);
        if (loopRange && loopRange.start === start && loopRange.end === end) {
          onLoopRangeChange(null);
        } else {
          onLoopRangeChange({ start, end });
          onSeek(start);
        }
        return;
      }
      // A plain click selects one line: the multi-line range is over.
      if (loopRange && onLoopRangeChange) onLoopRangeChange(null);
      onSeek(index);
      setFollow(true);
    },
    [onSeek, onLoopRangeChange, loopRange, activeIndex],
  );
  /**
   * Open (or toggle) the word card of one consultable token. Stored as
   * `{line, token, offset}`: the sentence shown — and the one the save sends —
   * is the sentence that CONTAINS the token, not the whole line.
   */
  const toggleWord = useCallback(
    (index: number, tokenIndex: number, token: Token, offset: number) => {
      const cueText = cues[index]?.text ?? '';
      const rawTarget = targetFromToken(token, cueText) ?? undefined;
      setOpenWord((current) =>
        current && current.line === index && current.tokIdx === tokenIndex
          ? null
          : {
            line: index,
            tokIdx: tokenIndex,
            key: token.lookupKey ?? token.key,
            text: token.text,
            kind: token.kind,
            mweKind: token.mweKind,
            lemma: token.lemma,
            offset,
            cueText,
            rawTarget,
          },
      );
    },
    [cues],
  );
  const contextCues = useMemo(
    () => cues.map((cue) => ({ start: cue.start, end: cue.end, target: cue.text })),
    [cues],
  );
  const sentenceFor = useCallback(
    (req: RailWordLookup): string =>
      contextSentence(contextCues, req.line, req.offset, lang).text || cues[req.line]?.text || '',
    [contextCues, cues, lang],
  );
  const openSentence = openWord ? sentenceFor(openWord) : '';
  const openTarget = useMemo(() => {
    if (!openWord?.rawTarget) return undefined;
    if (openSentence === openWord.cueText) return openWord.rawTarget;
    return remapTargetToSentence(openWord.rawTarget, openWord.cueText, openSentence)
      ?? { ...openWord.rawTarget, sentence: openSentence };
  }, [openWord, openSentence]);
  const isWordSaved = useCallback(
    (key: string) => savedWords.has(key)
      || savedWords.has(key.toLowerCase())
      || (typeof inAnkiResolver === 'function' && inAnkiResolver(key)),
    [savedWords, inAnkiResolver],
  );
  const toggleExplain = useCallback((index: number) => {
    setExplainLine((current) => (current === index ? null : index));
  }, []);

  /**
   * Saving one AI-detected expression: the rail's existing save path is the
   * line's own word handler (App routes any 2+ word token to an expression
   * card). Absent handler, the explanation stays read-only.
   */
  const saveExpression = useCallback(
    (index: number, text: string, gloss?: string) => {
      const cue = cues[index];
      if (cue) {
        const target = targetForTextInSentence(cue.text, text);
        onSaveWord?.(text, cue.text, index, gloss, glossLines[index] ?? undefined, gloss ? 'contextual' : undefined, undefined, target);
      }
    },
    [cues, onSaveWord, glossLines],
  );
  /** Same truth the rows' saved mark uses: the deck set or the F5 cache. */
  /**
   * Words already waiting in the send queue (Anki unreachable). The rail reads
   * the SAME hook the overlay and the word list use, so a card queued from the
   * plate marks its line here too instead of offering a second save.
   */
  const isWordQueued = useCallback(
    (key: string) => queuedKeys.has(normalizeStatusKey(key)),
    [queuedKeys],
  );

  const isExpressionSaved = useCallback(
    (exprText: string) => {
      const key = normalizeIdentityKey(exprText);
      return savedWords.has(key)
        || (typeof inAnkiResolver === 'function' && inAnkiResolver(key))
        || isWordQueued(key);
    },
    [savedWords, inAnkiResolver, isWordQueued],
  );

  /** The explain card pauses the video while it is open; its play buttons drop
   * that pause before seeking (a stable identity: CueRow is memoised). */
  const resumeExplainPause = useCallback(() => setExplainPaused(false), []);

  const closeExplain = useCallback((index: number) => {
    setExplainLine(null);
    requestAnimationFrame(() =>
      itemRefs.current[index]?.querySelector<HTMLButtonElement>('button[aria-expanded]')?.focus(),
    );
  }, []);

  const revealExplain = useCallback((index: number) => {
    const row = itemRefs.current[index];
    const list = listRef.current;
    if (!row || !list) return;
    const virtualPos = virtualPositionOf(index);
    const rowTop = virtualPos ? virtualPos.top : row.offsetTop;
    const rowHeight = virtualPos ? (row.offsetHeight || virtualPos.height) : row.offsetHeight;
    const top = rowTop - 8;
    const bottom = rowTop + rowHeight + 12;
    const visible = list.scrollTop;
    const target =
      bottom > visible + list.clientHeight
        ? Math.min(top, bottom - list.clientHeight)
        : top < visible
          ? top
          : visible;
    if (Math.abs(target - visible) >= 2) list.scrollTo({ top: target, behavior: 'smooth' });
  }, [virtualPositionOf]);

  const lineCounts: Record<LineFilter, number> = {
    all: cues.length,
    oneNew: oneNewLines.size,
    // `queuedLines` already excludes saved lines, so the union is the sum.
    saved: savedLines.size + queuedLines.size,
  };
  /** Closing the rail closes what is open on top of it, card included. */
  const closeRail = useCallback(() => {
    setOpenWord(null);
    setExplainLine(null);
    onClose();
  }, [onClose]);
  // Built on demand — it tokenizes the whole episode — but NOT thrown away while
  // the other view is showing: the words panel stays mounted (see below), and an
  // empty list would clamp its scroll back to the top, which is exactly the
  // «it scrolls from the start again» the owner reported.
  const builtWords = useMemo(
    () => (view === 'words' ? buildEpisodeVocabulary(cues, lang) : null),
    [view, cues, lang],
  );
  const wordsRef = useRef<EpisodeWord[]>([]);
  if (builtWords) wordsRef.current = builtWords;
  const words = builtWords ?? wordsRef.current;
  // `EpisodeWords` is `memo`: an inline arrow here re-rendered the whole list —
  // and its scroller is the one that has to survive a tab switch.
  const seekFromWords = useCallback((index: number) => {
    setFollow(true);
    onSeek(index);
  }, [onSeek]);
  const saveFromWords = useCallback((cueIndex: number, word: EpisodeSaveWord) => {
    if (!onSaveWord) return;
    const sentence = contextSentence(contextCues, cueIndex, word.offset, lang).text
      || cues[cueIndex]?.text
      || '';
    const localToken = tokenizeSentence(sentence, new Set(), lang)
      .find((token) => token.start === word.offset && token.text === word.text)
      ?? tokenizeSentence(sentence, new Set(), lang).find((token) => token.text === word.text);
    const target = (localToken ? targetFromToken(localToken, sentence) : null)
      ?? targetForTextInSentence(sentence, word.text);
    onSaveWord(word.text, sentence, cueIndex, word.note, glossLines[cueIndex] ?? undefined, 'local-default', word.key, target ?? undefined);
  }, [onSaveWord, contextCues, lang, cues, glossLines]);

  const rowTokenData = (index: number): { tokens: Token[]; starts: number[] } => {
    if (merged) return { tokens: merged.tokens[index]!, starts: merged.starts[index]! };
    const base = ensureLineTokens(tokenStore, index);
    const baseStarts = ensureLineStarts(tokenStore, index);
    const mwes = aiBlocks?.get(index)?.mwes;
    if (!mwes?.length) return { tokens: base, starts: baseStarts };
    const hit = mergedLineCache.get(base);
    if (hit && hit.mwes === mwes) return { tokens: hit.tokens, starts: startsForTokenLine(hit.tokens) };
    const tokens = mergeAiMwesIntoTokens(base, cues[index]!.text, mwes);
    mergedLineCache.set(base, { mwes, tokens });
    return { tokens, starts: startsForTokenLine(tokens) };
  };
  /** First-paint flags for rows while the full derived sets fill in the
   *  background (progressive open); once ready, the shared sets win. */
  const rowDerived = (
    index: number,
    tokens: readonly Token[],
  ): { saved: boolean; queued: boolean; saveWord: string | undefined } => {
    if (derivedFull) {
      return {
        saved: derivedFull.savedLines.has(index),
        queued: derivedFull.queuedLines.has(index),
        saveWord: derivedFull.queuedLines.has(index) ? undefined : derivedFull.oneNewWord.get(index),
      };
    }
    let saved = false;
    for (const token of tokens) {
      if (
        token.kind !== 'punct'
        && (savedWords.has(token.key)
          || savedWords.has(token.lemma ?? token.key)
          || (typeof inAnkiResolver === 'function' && inAnkiResolver(token.lemma ?? token.key)))
      ) {
        saved = true;
        break;
      }
    }
    let queued = false;
    if (!saved) {
      for (const token of tokens) {
        if (
          isLearnableToken(token)
          && (queuedKeys.has(normalizeStatusKey(token.lemma ?? token.key))
            || queuedKeys.has(normalizeStatusKey(token.key)))
        ) {
          queued = true;
          break;
        }
      }
    }
    let saveWord: string | undefined;
    if (!queued) {
      const lemmas = new Set<string>();
      let firstNew: Token | undefined;
      for (const token of tokens) {
        if (!isLearnableToken(token)) continue;
        if (markOf(token, statusResolver).status !== 'new') continue;
        const lemma = (token.lemma ?? token.key).toLowerCase();
        if (lemmas.has(lemma)) continue;
        lemmas.add(lemma);
        if (lemmas.size === 1) firstNew = token;
        else break;
      }
      if (lemmas.size === 1 && firstNew) saveWord = firstNew.text;
    }
    return { saved, queued, saveWord };
  };

  const renderCueRow = (index: number, virtualTop?: number) => {
    const { tokens, starts } = rowTokenData(index);
    const flags = rowDerived(index, tokens);
    return (
      <CueRow
        key={cues[index].id}
        cue={cues[index]}
        index={index}
        tokens={tokens}
        starts={starts}
        hits={searchHits?.[index]}
        active={index === activeIndex}
        past={index < activeIndex}
        saved={flags.saved}
        queued={flags.queued}
        inLoop={!!loopRange && index >= loopRange.start && index <= loopRange.end}
        openTokIdx={openWord?.line === index ? openWord.tokIdx : null}
        onOpenWord={toggleWord}
        explaining={explainLine === index && ai !== null}
        capturing={capturing}
        newMarks={newMarks}
        statusOf={statusResolver}
        prevText={cues[index - 1]?.text}
        nextText={cues[index + 1]?.text}
        lang={lang}
        uiLang={uiLang}
        nativeLang={nativeLang}
        ai={ai}
        registerRow={registerRow}
        onSelect={selectRow}
        onToggleExplain={toggleExplain}
        onCloseExplain={closeExplain}
        onRevealExplain={revealExplain}
        onReplay={onReplay}
        onReplaySlow={onReplaySlow}
        onReplaySlowLine={onReplaySlowLine}
        onSeekCue={onSeek}
        onResumeExplainPause={resumeExplainPause}
        nativeText={glossLines[index]}
        nativeHits={nativeHits?.[index]}
        nativeHidden={translation === 'hidden'}
        peekActive={peekActive}
        nativeBlurred={
          (translation === 'blur' && !peekActive && !(nativeHits?.[index]?.length))
          || (listenFirst && playing && index >= activeIndex && !peekActive)
        }
        // A queued line shows the amber clock instead of a second «+».
        saveWord={flags.saveWord}
        onSaveWord={onSaveWord}
        onSaveExpr={onSaveWord ? saveExpression : undefined}
        isExprSaved={isExpressionSaved}
        listenBlurred={listenFirst && playing && index >= activeIndex && !peekActive}
        replayCombo={combo('replay')}
        replaySlowCombo={combo('replaySlow')}
        virtualTop={virtualTop}
        virtualized={virtualTop !== undefined}
      />
    );
  };

  return (
    <aside
      ref={asideRef}
      data-popover-boundary
      aria-label={t('rail.title')}
      className={`relative w-full shrink-0 h-full flex flex-col ${surface.panel} border-l border-black/[0.07] dark:border-white/[0.065] text-zinc-700 dark:text-zinc-200 kvl-ui`}
    >
      {/* Word card of a clicked token. Portaled into the rail itself so its
          placement shares the rail's coordinate space and it paints ABOVE the
          line list (z-40). */}
      {openWord && view === 'lines' && asideRef.current && createPortal(
        <WordPopover
          cardTheme={resolveCardTheme(cardThemeChoice, isDarkMode)}
          visible
          anchorIndex={railTokId(openWord.line, openWord.tokIdx)}
          portalContainer={asideRef.current}
          onMouseEnter={() => {}}
          onMouseLeave={() => {}}
          onClose={() => setOpenWord(null)}
          token={openWord.text}
          lookupToken={openWord.key}
          target={openTarget}
          sentence={openSentence}
          sourceLang={lang}
          nativeHint={glossLines[openWord.line] ?? undefined}
          nativeHintKind={platformNative[openWord.line] ? 'native-track' : 'machine-translation'}
          languageMismatch={languageMismatch ?? undefined}
          includeAi={ai !== null}
          kind={openWord.kind}
          mweKind={openWord.mweKind}
          lemma={openWord.lemma}
          isExpanded={false}
          isSaved={isWordSaved(openWord.lemma ?? openWord.key)}
          // A word already in the deck must not read «En cola» as well: the
          // saved state wins, same precedence the overlay and the word list use.
          isQueued={!isWordSaved(openWord.lemma ?? openWord.key) && isWordQueued(openWord.lemma ?? openWord.key)}
          // The card hands over the CLICK; the rail's own API takes the
          // headword (same identity the saved check uses).
          onSeeInAnki={onSeeInAnki
            ? (event) => {
              event.stopPropagation();
              onSeeInAnki(openWord.lemma ?? openWord.key);
            }
            : undefined}
          onAddContext={onAddContext
            ? (event) => {
              event.stopPropagation();
              // Close FIRST (like `onSave` below): the scene capture runs for a
              // while, and leaving the card up kept `consulting` true — the
              // video stayed parked behind a dialog the user had already used.
              const req = openWord;
              setOpenWord(null);
              onAddContext(req.lemma ?? req.key, sentenceFor(req), cardKindOf(req.text));
            }
            : undefined}
          parentMWE={null}
          onToggleExpand={() => {}}
          onRejoinParent={() => {}}
          onSave={(event, value, gloss, _glossSource, decision, forceNewSense) => {
            event.stopPropagation();
            const req = openWord;
            const sentence = sentenceFor(req);
            const target = openTarget;
            const nativeHintKind: NativeHintKind = platformNative[req.line] ? 'native-track' : 'machine-translation';
            setOpenWord(null);
            if (forceNewSense) {
              onSaveWord?.(value, sentence, req.line, gloss, glossLines[req.line] ?? undefined, gloss ? 'contextual' : undefined, req.lemma ?? req.key, target, decision, nativeHintKind, true);
            } else {
              onSaveWord?.(value, sentence, req.line, gloss, glossLines[req.line] ?? undefined, gloss ? 'contextual' : undefined, req.lemma ?? req.key, target, decision, nativeHintKind);
            }
          }}
          status={study.statusOf(openWord.lemma ?? openWord.key)}
          statusDetail={study.detailOf(openWord.lemma ?? openWord.key)}
          onStatusChange={(status) => study.setStatus(openWord.lemma ?? openWord.key, status)}
          onStatusClear={() => study.setStatus(openWord.lemma ?? openWord.key, null)}
          aiHint={findSubtitleAiHint(aiBlocks?.get(openWord.line) ?? null, openWord.line, {
            token: openWord.text,
            lookupToken: openWord.key,
            lemma: openWord.lemma,
            offset: openWord.rawTarget
              ? { start: openWord.rawTarget.startOffset, end: openWord.rawTarget.endOffset }
              : undefined,
          }) ?? undefined}
        />,
        asideRef.current,
      )}
      <div className="h-[54px] shrink-0 flex items-center gap-2.5 px-4">
        <div className="w-7.5 h-7.5 rounded-full bg-indigo-500/[0.12] dark:bg-indigo-400/[0.16] ring-1 ring-inset ring-indigo-500/[0.20] dark:ring-indigo-400/[0.25] flex items-center justify-center shrink-0 text-indigo-600 dark:text-indigo-300">
          <Subtitles size={14} />
        </div>
        <div className="flex-1 min-w-0">
          <div className="kvl-display text-[14.5px] leading-5 font-semibold text-zinc-900 dark:text-white whitespace-nowrap">
            {t('rail.title')}
          </div>
          <div className="kvl-num text-[11.5px] leading-tight tabular-nums text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
            {view === 'lines'
              ? t('rail.lineOf', { n: Math.max(0, activeIndex + 1), total: cues.length })
              : t('rail.wordsTotal', { n: words.length })}
            {media?.series ? ` · ${media.series}` : ''}
          </div>
        </div>
        <div className="flex items-center gap-0.5 -mr-1 shrink-0">
          {/* The eye belongs to the transcript: the words view has no lines to
              translate, exactly like the prototype's header. */}
          {view === 'lines' && (
            <IconButton
              title={
                translation === 'visible'
                  ? t('rail.blur')
                  : translation === 'blur'
                    ? t('rail.unblur')
                    : t('rail.showNative')
              }
              // Only the self-test (blurred) state lights the button: a hidden
              // translation is the resting state, not an active one.
              active={translation === 'blur'}
              onClick={() => onTranslationChange(NEXT_TRANSLATION[translation])}
            >
              {/* Mismo giro de icono que el tema del panel al ciclar la traducción
                  (prototipo: `kvl-icon-spin` re-clavado por la clave del modo). */}
              <span key={translation} className="kvl-icon-spin inline-flex items-center justify-center">
                {translation === 'hidden' ? <EyeOff size={16} /> : <Eye size={16} />}
              </span>
            </IconButton>
          )}
          <IconButton
            title={
              panelOpen
                ? withCombo(t('panel.closeTitle'), combo('panel'))
                : withCombo(t('rail.toPanel'), combo('panel'))
            }
            active={panelOpen}
            onClick={onTogglePanel}
            onPointerEnter={onPanelHover}
            onFocus={onPanelHover}
            data-kvl-rail-to-panel=""
            btnRef={toPanelRef}
          >
            <BrandGlyph size={16} />
          </IconButton>
          <IconButton
            title={isDarkMode ? t('panel.lightMode') : t('panel.darkMode')}
            onClick={onToggleDarkMode}
          >
            <span key={isDarkMode ? 'sun' : 'moon'} className="kvl-icon-spin inline-flex items-center justify-center">
              {isDarkMode ? <Sun size={16} /> : <Moon size={16} />}
            </span>
          </IconButton>
          <IconButton title={withCombo(t('rail.close'), combo('rail'))} onClick={closeRail}>
            <X size={16} />
          </IconButton>
        </div>
      </div>

      <div
        role="tablist"
        aria-label={t('rail.viewsAria')}
        className="px-4 pb-3 shrink-0 border-b border-black/[0.06] dark:border-white/[0.065]"
      >
        <div className={`relative ${segTrack}`}>
          <SegPill index={viewIndex} count={VIEWS.length} />
          {VIEWS.map((candidate) => {
            const selected = view === candidate.id;
            return (
              <button
                key={candidate.id}
                ref={(element) => {
                  tabRefs.current[candidate.id] = element;
                }}
                role="tab"
                type="button"
                id={`kivara-rail-tab-${candidate.id}`}
                aria-selected={selected}
                aria-controls={selected ? `kivara-rail-body-${candidate.id}` : undefined}
                tabIndex={selected ? 0 : -1}
                onClick={() => selectView(candidate.id)}
                onKeyDown={(event) => {
                  const direction =
                    event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
                  if (direction === 0) return;
                  event.preventDefault();
                  const next = VIEWS[(viewIndex + direction + VIEWS.length) % VIEWS.length].id;
                  selectView(next);
                  requestAnimationFrame(() => tabRefs.current[next]?.focus());
                }}
                className={`kvl-control-text kvl-press relative z-10 flex-1 min-w-0 flex items-center justify-center gap-1.5 px-2 h-7.5 rounded-full text-[11.5px] font-semibold whitespace-nowrap overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45 ${
                  selected ? 'text-zinc-950 dark:text-white' : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                <candidate.icon size={13.5} weight={selected ? 'fill' : 'regular'} aria-hidden="true" className={`shrink-0 transition-colors duration-150 ${selected ? 'text-indigo-600 dark:text-indigo-400' : ''}`} />
                <span className="truncate">{t(candidate.label)}</span>
              </button>
            );
          })}
        </div>
      </div>

      {noCuesNotice && cues.length === 0 && (
        <div className="shrink-0 px-3 pt-3">
          <NoSubtitlesNotice platform={noticePlatform} />
        </div>
      )}

      {languageMismatch && (
        <div className="shrink-0 px-3 pt-3">
          <LanguageMismatchNotice
            track={languageMismatch.track}
            learning={languageMismatch.learning}
            platform={noticePlatform}
          />
        </div>
      )}

      {/* Both views stay MOUNTED and one is hidden, exactly like the prototype:
          a view that unmounts loses its own scroll position (the words list is
          its own scroller), and the cheap state — the query, the page, the fold
          — survives a glance at the other tab. */}
      <div
        id="kivara-rail-body-words"
        role="tabpanel"
        aria-labelledby="kivara-rail-tab-words"
        hidden={view !== 'words'}
        className={`${view === 'words' ? 'flex kvl-view-enter' : 'hidden'} flex-1 min-h-0 flex-col`}
      >
          {/* The words view is the SAME capture flow as the lines view: without
              these three the «+» fell back to a bare status write instead of
              creating the Anki card, and the i+1 pick lost its language. */}
          <EpisodeWords
            words={words}
            study={study}
            onSeek={seekFromWords}
            lang={lang}
            translation={translation}
            capturing={capturing}
            onSaveWord={onSaveWord ? saveFromWords : undefined}
            // The rail keeps both views mounted and hides the other: this panel
            // restores the offset the rail measured when it left the screen.
            active={view === 'words'}
            restoreScroll={wordsScrollRef.current}
          />
        </div>
      <div
        id="kivara-rail-body-lines"
        role="tabpanel"
        aria-labelledby="kivara-rail-tab-lines"
        hidden={view !== 'lines'}
        className={`${MARK_INK} ${view === 'lines' ? 'flex kvl-view-enter' : 'hidden'} flex-1 min-h-0 flex-col`}
      >
          <div className="shrink-0 px-4 py-2.5 border-b border-black/[0.06] dark:border-white/[0.065]">
            {searchOpen ? (
              // `key` re-mounts between the field and the chips: the same <div>
              // would be reused and the mock's `kvl-toolbar-swap` never replays.
              <div key="rail-search" className="kvl-toolbar-swap relative">
                <Search
                  size={14}
                  aria-hidden="true"
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400 dark:text-zinc-500 pointer-events-none"
                />
                <input
                  ref={searchRef}
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.stopPropagation();
                      closeSearch();
                    } else if (event.key === 'Enter') {
                      event.preventDefault();
                      goToHit(event.shiftKey ? -1 : 1);
                    }
                  }}
                  placeholder={t('rail.search')}
                  aria-label={t('rail.search')}
                  spellCheck={false}
                  autoComplete="off"
                  className={`${inputCls} w-full !pl-9 ${searching ? '!pr-[8.5rem]' : '!pr-10'}`}
                />
                <span className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
                  {searching && (
                    <span
                      className="text-[11px] font-medium tabular-nums text-zinc-400 dark:text-zinc-400 mr-1"
                      aria-live="polite"
                    >
                      {hitIdx >= 0
                        ? t('rail.searchCount', { i: hitIdx + 1, n: matchLines.length })
                        : matchLines.length === 1
                          ? t('rail.searchTotalOne')
                          : t('rail.searchTotal', { n: matchLines.length })}
                    </span>
                  )}
                  {searching && matchLines.length > 0 && (
                    <>
                      <MiniButton title={t('rail.searchPrev')} onClick={() => goToHit(-1)}>
                        <ChevronUp size={12} weight="bold" />
                      </MiniButton>
                      <MiniButton title={t('rail.searchNext')} onClick={() => goToHit(1)}>
                        <ChevronDown size={12} weight="bold" />
                      </MiniButton>
                    </>
                  )}
                  <MiniButton title={t('rail.searchClose')} onClick={closeSearch}>
                    <X size={12} weight="bold" />
                  </MiniButton>
                </span>
              </div>
            ) : (
              <div key="rail-filters" className="kvl-toolbar-swap flex items-start gap-2">
                <FilterChips
                  className="flex-1 min-w-0"
                  ariaLabel={t('rail.filterAria')}
                  value={lineFilter}
                  onChange={(next) => {
                    if (next !== 'all') ensureTokensNow();
                    setLineFilter(next);
                  }}
                  options={[
                    { v: 'all', l: t('rail.filterAll'), count: lineCounts.all },
                    {
                      v: 'oneNew',
                      l: t('rail.filterOneNew'),
                      count: lineCounts.oneNew,
                      title: t('rail.oneNewTitle'),
                      icon: <StatusGlyph status="new" />,
                    },
                    {
                      v: 'saved',
                      l: t('rail.filterSaved'),
                      count: lineCounts.saved,
                      icon: <Check size={12} weight="bold" className="text-emerald-600 dark:text-emerald-400" />,
                    },
                  ]}
                />
                <IconButton btnRef={searchBtnRef} title={t('rail.search')} onClick={openSearch}>
                  <Search size={15} />
                </IconButton>
              </div>
            )}
            {/* El pie de «una palabra nueva» se despliega con la misma rejilla
                animada que el prototipo (280ms var(--kvl-ease)): aparece al
                elegir el filtro y se repliega al salir de él. */}
            <Collapse open={!searchOpen && lineFilter === 'oneNew'}>
              <p className={`pt-2 ${CLS_TRANSC_1}`}>
                {t('rail.oneNewCaption')}
              </p>
            </Collapse>
          </div>

          <div
            ref={listRef}
            data-kvl-lines-scroll=""

            onWheel={stopFollow}
            onTouchMove={stopFollow}
            onKeyDown={(event) => {
              if (!event.defaultPrevented && SCROLL_KEYS.has(event.key)) stopFollow();
            }}
            onPointerDown={(event) => {
              if (event.target === event.currentTarget) stopFollow();
            }}
            onScroll={onListScroll}
            className={`relative flex-1 min-h-0 overflow-y-auto kvl-scroll py-2.5 ${virtualMetrics ? '' : 'space-y-1'} [overflow-anchor:none]`}
          >
            {shown.length === 0 && (
              <p
                key={searchHits ? 'empty-search' : `empty-${lineFilter}`}
                className={`kvl-list-fade ${CLS_TRANSC_2}`}
              >
                {searchHits
                  ? t('rail.searchEmpty', { q: query.trim() })
                  : t(lineFilter === 'saved' ? 'rail.emptySaved' : 'rail.emptyOneNew')}
              </p>
            )}
            {virtualMetrics && visibleWindow ? (
              <div
                data-kvl-lines-virtual=""
                style={{ position: 'relative', height: `${virtualMetrics.total}px` }}
              >
                {shown.slice(visibleWindow.start, visibleWindow.end + 1).map((index, offset) =>
                  renderCueRow(index, virtualMetrics.offsets[visibleWindow.start + offset]),
                )}
              </div>
            ) : (
              shown.map((index) => renderCueRow(index))
            )}
            {!follow && !searchHits && (
              <button
                type="button"
                onClick={() => setFollow(true)}
                className="kvl-control-text sticky bottom-2 left-1/2 -translate-x-1/2 mt-2 flex items-center gap-1.5 rounded-full bg-zinc-900 dark:bg-white hover:bg-zinc-800 dark:hover:bg-zinc-100 text-white dark:text-zinc-950 text-[11.5px] font-semibold px-3.5 h-7.5 shadow-[0_10px_24px_-6px_rgba(0,0,0,.45)] kvl-press sl-animate-fade-up outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45"
              >
                <ChevronDown size={12} weight="bold" /> {t('rail.follow')}
              </button>
            )}
          </div>
        </div>

      <div className="shrink-0 h-[52px] border-t border-black/[0.06] dark:border-white/[0.065] px-4 flex items-center justify-between gap-1.5">
        <div className={`${segTrack} min-w-0 gap-0.5`}>
          <button
            type="button"
            aria-pressed={autoPause}
            title={withCombo(t('rail.autoPauseHint'), combo('autoPause'))}
            onClick={onToggleAutoPause}
            className={`${segItem(autoPause)} !flex-none kvl-control-text h-7 !px-2.5 text-[11.5px] !font-semibold whitespace-nowrap ${
              autoPause
                ? '!text-indigo-700 dark:!text-indigo-200 bg-white dark:bg-indigo-500/[0.24] ring-1 ring-inset ring-indigo-500/20 dark:ring-indigo-400/40 shadow-[0_1px_2px_rgba(0,0,0,.06)] dark:shadow-none'
                : ''
            }`}
          >
            <Pause size={11.5} fill="currentColor" /> {t('rail.autoPauseShort')}
          </button>
          <button
            type="button"
            aria-pressed={loop || Boolean(loopRange)}
            title={loopRange
              ? t('rail.loopRangeClear', { a: loopRange.start + 1, b: loopRange.end + 1 })
              : `${withCombo(t('rail.loopHint'), combo('loop'))}\n${t('rail.shiftLoopHint')}`}
            onClick={() => {
              // An A–B range is its own loop: the first click clears it, the
              // second one (if any) toggles the single-cue loop as before.
              if (loopRange && onLoopRangeChange) {
                onLoopRangeChange(null);
                return;
              }
              onToggleLoop();
            }}
            className={`${segItem(loop || Boolean(loopRange))} !flex-none kvl-control-text h-7 !px-2.5 text-[11.5px] !font-semibold whitespace-nowrap ${
              loop || Boolean(loopRange)
                ? '!text-indigo-700 dark:!text-indigo-200 bg-white dark:bg-indigo-500/[0.24] ring-1 ring-inset ring-indigo-500/20 dark:ring-indigo-400/40 shadow-[0_1px_2px_rgba(0,0,0,.06)] dark:shadow-none'
                : ''
            }`}
          >
            <Repeat size={12} weight="bold" />
            {loopRange
              ? <span className="kvl-num">{t('rail.loopRange', { a: loopRange.start + 1, b: loopRange.end + 1 })}</span>
              : t('rail.loop')}
          </button>
        </div>
        <div
          className={`relative shrink-0 ${segTrack}`}
          role="radiogroup"
          aria-label={t('rail.speed')}
          title={withCombo(t('rail.speed'), `${combo('slower') ?? ''} / ${combo('faster') ?? ''}`)}
          onKeyDown={(event) => onRadioKeyDown(event, QUICK_SPEEDS, speed, onSpeed)}
        >
          {/* Phantom pill guard: a speed the presets do not contain (the
              platform's own rate, or one set elsewhere) used to clamp to slot 0
              and paint a pill there, as if 0.75× were selected. No index, no
              pill. */}
          {QUICK_SPEEDS.includes(speed) && (
            <SegPill index={QUICK_SPEEDS.indexOf(speed)} count={QUICK_SPEEDS.length} />
          )}
          {QUICK_SPEEDS.map((value, index) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={speed === value}
              tabIndex={radioTabIndex(speed === value, index, QUICK_SPEEDS.includes(speed))}
              onClick={() => onSpeed(value)}
              className={`${segItem(speed === value)} kvl-num h-7 w-11 !flex-none text-[11.5px] !font-medium !px-0`}
            >
              {value}×
            </button>
          ))}
        </div>
      </div>
    </aside>
  );
}

interface CueRowProps {
  cue: SubtitleCue;
  index: number;
  tokens: readonly Token[];
  starts: readonly number[];
  hits: TextRange[] | undefined;
  active: boolean;
  past: boolean;
  saved: boolean;
  /** This line belongs to the A–B loop range (Shift+click). */
  inLoop: boolean;
  /** Index of the line's token whose card is open, if any. */
  openTokIdx: number | null;
  explaining: boolean;
  /** A card capture is in flight: the explain card's save buttons wait. */
  capturing: boolean;
  newMarks: 'dotted' | 'i1' | 'none';
  statusOf: StudyBinding['statusOf'] | undefined;
  prevText: string | undefined;
  nextText: string | undefined;
  lang: string;
  uiLang: string;
  nativeLang: string;
  ai: AiPort | null;
  registerRow(index: number, element: HTMLDivElement | null): void;
  onSelect(index: number, extendRange: boolean): void;
  onOpenWord(index: number, tokenIndex: number, token: Token, offset: number): void;
  onToggleExplain(index: number): void;
  onCloseExplain(index: number): void;
  onRevealExplain(index: number): void;
  onReplay(): void;
  onReplaySlow(): void;
  /** Replay a cue slowly by index (the explain card's slow button). */
  onReplaySlowLine?(cueIndex: number): void;
  /** Seek a cue by index (the explain card's play button). */
  onSeekCue(cueIndex: number): void;
  /** Drop the explain card's study pause before replaying its line. */
  onResumeExplainPause(): void;
  /** This line has a word waiting in the send queue: amber clock, no «+». */
  queued: boolean;
  /** The aligned native line, when the platform ships one. */
  nativeText: string | null | undefined;
  nativeHits: TextRange[] | undefined;
  nativeHidden: boolean;
  nativeBlurred: boolean;
  /** Hold-to-peek: the active line's translation shows even when hidden. */
  peekActive: boolean;
  /** The only new word of this line, when there is exactly one. */
  saveWord: string | undefined;
  onSaveWord?(word: string, sentence: string, cueIndex?: number, contextGloss?: string, sentenceTranslation?: string, glossSource?: 'contextual' | 'local-default', identityKey?: string, target?: LexicalTarget, decision?: ContextDecision, nativeHintKind?: NativeHintKind, forceNewSense?: boolean): void;
  /** Save one expression the explanation detected, through the rail's save path. */
  onSaveExpr?(index: number, text: string, gloss?: string): void;
  /** Whether an expression already has a card (deck set + F5 cache). */
  isExprSaved?(exprText: string): boolean;
  /** Listen-first: this line's source text is hidden while the video plays. */
  listenBlurred: boolean;
  /** The user's replay combo, resolved once by the parent (rows stay memoised). */
  replayCombo: string | undefined;
  /** Same, for the slow replay the hold triggers. */
  replaySlowCombo: string | undefined;
  /** Virtualized row: absolute top inside the measured-height list container. */
  virtualTop?: number;
  /** Virtualized rows skip content-visibility: only ~20 nodes are mounted. */
  virtualized?: boolean;
}

/**
 * One transcript line.
 *
 * Memoised on purpose: an episode runs to ~900 cues, and the rail re-renders
 * for reasons that do not touch a given row (search open, filter chip, the
 * active line moving). Every prop is primitive or a stable parent identity —
 * callbacks come from `useCallback`, token arrays from `useMemo` — so an
 * unrelated rail update skips all rows instead of reconciling 900 of them.
 *
 * `content-visibility: auto` is the second layer: offscreen rows keep their
 * DOM node (scroll maths, refs and search jumps stay exact) but the browser
 * skips their layout and paint. `contain-intrinsic-size` keeps the scrollbar
 * stable while they are skipped.
 */
const CueRow = memo(function CueRow({
  cue, index, tokens, starts, hits, active, past, saved, queued, inLoop, openTokIdx, explaining, capturing, newMarks,
  statusOf, prevText, nextText, lang, uiLang, nativeLang, ai, registerRow,
  onSelect, onOpenWord, onToggleExplain, onCloseExplain, onRevealExplain, onReplay, onReplaySlow,
  onReplaySlowLine, onSeekCue, onResumeExplainPause,
  nativeText, nativeHits, nativeHidden, nativeBlurred, peekActive, saveWord, onSaveWord,
  onSaveExpr, isExprSaved,
  replayCombo, replaySlowCombo, listenBlurred, virtualTop, virtualized,
}: CueRowProps) {
  const jump = t('rail.jumpTitle', { time: fmtTime(cue.start) });
  // The pill exists while it has something to show: the row's own actions, the
  // saved tick or the queued clock. A saved/queued line keeps its indicator
  // VISIBLE at rest (`markedAtRest`) — with `ai={null}` and no hover the pill
  // collapsed to nothing, so that state was invisible unless the pointer came.
  const markedAtRest = (saved || queued) && !active;
  /**
   * At rest a saved/queued row shows its tick or clock — and the ✦, exactly like
   * the prototype. Only the «+» of another new word steps aside (it is the one
   * that would cover the end of the line); hover, focus and touch bring it back.
   */
  const saveHiddenAtRest = 'hidden group-hover/cue:inline-flex group-focus-within/cue:inline-flex [@media(hover:none)_and_(pointer:coarse)]:inline-flex';
  const hasActions = active || saved || queued || Boolean(ai) || Boolean(saveWord && onSaveWord);
  // Stable per ROW: the explain card replays the line it explains, and these
  // identities must not change on a parent render or `memo` would rebuild all
  // ~900 rows on every rail update.
  const playLine = useCallback(() => {
    onResumeExplainPause();
    onSeekCue(index);
  }, [onResumeExplainPause, onSeekCue, index]);
  const playLineSlow = useCallback(() => {
    onResumeExplainPause();
    if (onReplaySlowLine) onReplaySlowLine(index);
    else onReplaySlow();
  }, [onResumeExplainPause, onReplaySlowLine, onReplaySlow, index]);
  // Stable per row: the explanation's save button must not defeat `memo`.
  const saveExpression = useCallback(
    (text: string, gloss: string) => onSaveExpr?.(index, text, gloss),
    [onSaveExpr, index],
  );
  return (
    <div
      ref={(element) => registerRow(index, element)}
      data-kvl-cue={index}
      // The cue's exact start, in ms. The visible label is only mm:ss, and a
      // seek has to be checked against the real cue boundary, not a rounded
      // label (QA: the ±0.5 s rule was unmeasurable without it).
      data-kvl-start={cue.start}
      data-in-loop={inLoop ? '' : undefined}
      className={`group/cue relative mx-4 ${virtualized ? '' : '[content-visibility:auto] [contain-intrinsic-size:auto_56px]'}`}
      style={virtualTop === undefined ? undefined : { position: 'absolute', top: virtualTop, left: 0, right: 0 }}
    >
      <div
        role="button"
        tabIndex={0}
        aria-current={active ? 'true' : undefined}
        onClick={(event) => onSelect(index, event.shiftKey)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          onSelect(index, event.shiftKey);
        }}
        className={`relative pl-3.5 pr-3 py-2.5 rounded-2xl cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45 transition-[background-color,box-shadow] duration-[180ms] ease-[var(--kvl-ease)] ${
          active
            ? 'bg-white dark:bg-[#161620] ring-1 ring-indigo-500/[0.18] dark:ring-indigo-400/[0.24] shadow-[0_2px_10px_-3px_rgba(79,70,229,.08)] dark:shadow-none'
            : inLoop
              ? 'bg-indigo-500/[0.05] dark:bg-indigo-400/[0.07] ring-1 ring-indigo-500/[0.16] dark:ring-indigo-400/[0.20]'
              : 'hover:bg-black/[0.03] dark:hover:bg-white/[0.035]'
        }`}
      >
        {active && <CueProgress start={cue.start} end={cue.end} />}
        {!active && inLoop && (
          <span
            aria-hidden="true"
            className="absolute left-1.5 top-2.5 bottom-2.5 w-0.5 rounded-full bg-indigo-500/55 dark:bg-indigo-400/60"
          />
        )}
        <div className="flex items-baseline gap-2.5">
          <span
            title={jump}
            className={`kvl-num w-9 text-[11.5px] shrink-0 transition-colors ${
              active
                ? 'text-indigo-600 dark:text-indigo-400 font-semibold'
                : 'text-zinc-500 dark:text-zinc-500 group-hover/cue:text-indigo-600 dark:group-hover/cue:text-indigo-400'
            }`}
          >
            {fmtTime(cue.start)}
            <span className="sr-only">{jump}</span>
          </span>
          {/* Source text and the aligned native line share ONE column, and both
              live INSIDE `[role="button"]`: the translated line used to be a
              sibling of the clickable body, so clicking the translation (the
              line the learner actually reads) selected nothing. */}
          <div className="min-w-0 flex-1">
          <p
            {...markContainerAttrs(newMarks, newMarks === 'i1' && !!saveWord)}
            className={`text-[13px] leading-relaxed whitespace-pre-line transition-[color] duration-200 ${
              listenBlurred ? 'blur-[3px] select-none' : ''
            } ${
              active
                ? 'text-zinc-950 dark:text-white font-medium'
                : past
                  ? 'kvl-past text-zinc-500 dark:text-zinc-500'
                  : 'text-zinc-800 dark:text-zinc-200'
            }`}
          >
            {tokens.map((token, tokenIndex) => {
              const text = hits
                ? highlight(token.text, starts[tokenIndex], hits)
                : token.text;
              // Descriptions, speaker tags and music: dimmed, like on the
              // subtitle plate — they are not vocabulary anywhere.
              if (token.note) return <span key={tokenIndex} data-note className="opacity-60">{text}</span>;
              // Listen-first blurs the line: a blurred word is not consultable
              // (opening its card would reveal what the mode hides).
              if (!isLearnableToken(token) || token.text === '' || listenBlurred) {
                return <span key={tokenIndex}>{text}</span>;
              }
              const mark = markOf(token, statusOf);
              const wordOpen = openTokIdx === tokenIndex;
              return (
                <span
                  key={tokenIndex}
                  data-rail-tok={`${index}-${tokenIndex}`}
                  data-tok-idx={railTokId(index, tokenIndex)}
                  data-active={wordOpen || undefined}
                  // Shift+click is the A–B range gesture: let it reach the row.
                  onClick={(event) => {
                    if (event.shiftKey) return;
                    event.stopPropagation();
                    onOpenWord(index, tokenIndex, token, starts[tokenIndex]);
                  }}
                  // Both axes ride together: an expression with no status still
                  // draws its bracket (`data-expr`), like on the video plate.
                  {...markAttrs(mark)}
                  className={`kvl-tok rounded px-0.5 -mx-0.5 cursor-pointer transition-colors ${
                    wordOpen
                      ? '!text-white bg-indigo-600'
                      : 'hover:bg-indigo-500/[0.12] dark:hover:bg-indigo-400/[0.14]'
                  }`}
                >
                  {text}
                </span>
              );
            })}
          </p>
          {nativeText && (!nativeHidden || (peekActive && active)) && (
            <p
              data-kvl-native={index}
              tabIndex={nativeBlurred ? 0 : undefined}
              className={`mt-1 text-[12px] leading-snug text-zinc-500 dark:text-zinc-400 whitespace-pre-line rounded outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45 ${
                nativeBlurred
                  ? 'blur-[3px] select-none group-hover/cue:blur-none group-focus-within/cue:blur-none'
                  : ''
              }`}
            >
              {nativeHits ? highlight(nativeText, 0, nativeHits) : nativeText}
            </p>
          )}
          </div>
        </div>
      </div>

      {hasActions && (
        <div className={`absolute right-2 top-2 z-10 flex items-center gap-0.5 rounded-full bg-white dark:bg-[#1b1b26] ring-1 ring-black/[0.09] dark:ring-white/[0.11] shadow-[0_4px_12px_-3px_rgba(0,0,0,.18)] dark:shadow-[0_6px_16px_-4px_rgba(0,0,0,.45)] p-0.5 transition-[opacity,transform] duration-150 ${
          markedAtRest
            ? 'opacity-100 scale-100'
            : 'opacity-0 scale-95 pointer-events-none group-hover/cue:opacity-100 group-hover/cue:scale-100 group-hover/cue:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto [@media(hover:none)_and_(pointer:coarse)]:opacity-100 [@media(hover:none)_and_(pointer:coarse)]:scale-100 [@media(hover:none)_and_(pointer:coarse)]:pointer-events-auto'
        }`}>
          {active && <ReplayButton onReplay={onReplay} onReplaySlow={onReplaySlow} combo={replayCombo} comboSlow={replaySlowCombo} />}
          {ai && (
            <MiniButton
              // An OPEN explanation keeps its ✦: it is the button that closes it.
              // On a SAVED line at rest the action stays hidden until hover,
              // exactly as the prototype does (`marked ? 'hidden
              // group-hover/cue:inline-flex' : 'inline-flex'`).
              className={markedAtRest && !explaining ? saveHiddenAtRest : ''}
              title={explaining ? t('explain.close') : t('explain.action')}
              active={explaining}
              expanded={explaining}
              controls={explaining ? `kivara-explain-${index}` : undefined}
              onClick={(event) => {
                event.stopPropagation();
                onToggleExplain(index);
              }}
            >
              <Sparkles size={11} />
            </MiniButton>
          )}
          {saved && (
            <span
              data-rail-saved
              title={t('rail.saved')}
              aria-label={t('rail.saved')}
              className="w-6 h-6 flex items-center justify-center text-emerald-500 dark:text-emerald-400"
            >
              <Check size={11} weight="bold" className="kvl-check-pop" />
            </span>
          )}
          {queued && !saved && (
            <span
              data-rail-queued
              title={t('queue.alreadyQueued')}
              aria-label={t('queue.alreadyQueued')}
              className="w-6 h-6 flex items-center justify-center text-amber-500 dark:text-amber-400"
            >
              <Clock size={11} weight="bold" />
            </span>
          )}
          {saveWord && onSaveWord && (
            <button
              type="button"
              data-save-word={saveWord}
              title={t('rail.saveWordTitle', { word: saveWord })}
              disabled={capturing}
              onClick={(event) => {
                event.stopPropagation();
                const saveTok = tokens.find((token) => token.text === saveWord);
                const target = (saveTok ? targetFromToken(saveTok, cue.text) : null)
                  ?? targetForTextInSentence(cue.text, saveWord);
                onSaveWord(saveWord, cue.text, index, undefined, nativeText ?? undefined, undefined, undefined, target ?? undefined);
              }}
              className={`${markedAtRest ? saveHiddenAtRest : 'inline-flex'} disabled:opacity-50 disabled:pointer-events-none kvl-press h-6 pl-1.5 pr-2.5 rounded-full items-center gap-1 text-[11px] font-medium whitespace-nowrap text-zinc-700 dark:text-zinc-200 hover:text-zinc-950 dark:hover:text-white hover:bg-zinc-950/[0.06] dark:hover:bg-white/10`}
            >
              <Plus size={11} weight="bold" /> <span>{saveWord}</span>
            </button>
          )}
        </div>
      )}

      {explaining && ai && (
        <SentenceExplain
          id={`kivara-explain-${index}`}
          cue={cue}
          prev={prevText}
          next={nextText}
          lang={lang}
          uiLang={uiLang}
          nativeLang={nativeLang}
          ai={ai}
          capturing={capturing}
          onClose={() => onCloseExplain(index)}
          onReady={() => onRevealExplain(index)}
          // The card explains THIS line: its play buttons replay it, not
          // whatever the video happens to be on.
          onPlayCue={playLine}
          onPlayCueSlow={playLineSlow}
          onSaveExpr={onSaveExpr ? saveExpression : undefined}
          isExprSaved={isExprSaved}
        />
      )}
    </div>
  );
});

/** Progress inside the active cue: the only piece of the rail that follows the clock. */
function CueProgress({ start, end }: { start: number; end: number }) {
  const time = usePlaybackTimeMs();
  const progress = Math.round(
    Math.min(1, Math.max(0, (time - start) / Math.max(1, end - start))) * 100,
  );
  return (
    <span className="absolute left-1.5 top-3 bottom-3 w-0.5 rounded-full bg-indigo-500/20 dark:bg-indigo-400/20 overflow-hidden">
      <span
        className="absolute inset-x-0 top-0 bg-indigo-600 dark:bg-indigo-400 transition-[height] duration-100 ease-linear"
        style={{ height: `${progress}%` }}
      />
    </span>
  );
}

function highlight(text: string, start: number, ranges: TextRange[]) {
  if (ranges.length === 0) return text;
  return splitByRanges(text, start, ranges).map((part, index) =>
    part.hit ? (
      <mark key={index} className={HIT}>
        {part.text}
      </mark>
    ) : (
      <span key={index}>{part.text}</span>
    ),
  );
}

/**
 * Align the platform's native track to the source cues by maximum temporal
 * overlap. Both lists are sorted the same way, so one cursor walks the native
 * track for the whole episode instead of a scan per line. A source line with
 * no overlap gets `null`: nothing is rendered for it.
 *
 * Medido en Netflix (2026-12-14): la pista nativa puede agrupar varias frases
 * en UNA cue de dos líneas mientras la fuente trae un cue por frase. Repetir
 * esa nativa en cada fila que solapa (lo que hacía el solapamiento máximo a
 * secas) pinta «- ¿Qué pasa? / - Que quiero hablar contigo.» debajo de las dos
 * filas. Regla:
 *   1. si la nativa cubre varias filas y trae TANTAS líneas como filas, se
 *      reparten (una por fila, en orden);
 *   2. si no coinciden, se muestra SÓLO en la fila de mayor solapamiento —
 *      nunca repetida;
 *   3. si una fila tiene su propia nativa 1:1, se queda entera.
 */
export function alignNativeLines(
  cues: readonly SubtitleCue[],
  native: readonly NativeLineCue[],
): (string | null)[] {
  let cursor = 0;
  /** Filas que quedan cubiertas por cada cue nativa, con su solapamiento. */
  const rowsByNative = new Map<number, Array<{ row: number; overlap: number }>>();
  cues.forEach((cue, row) => {
    while (cursor < native.length && native[cursor].end <= cue.start) cursor += 1;
    for (let i = cursor; i < native.length && native[i].start < cue.end; i += 1) {
      const overlap = Math.min(cue.end, native[i].end) - Math.max(cue.start, native[i].start);
      if (overlap <= 0) continue;
      const list = rowsByNative.get(i);
      if (list) list.push({ row, overlap });
      else rowsByNative.set(i, [{ row, overlap }]);
    }
  });
  const lines: (string | null)[] = cues.map(() => null);
  /** Solapamiento con el que se escribió cada fila: una nativa no pisa a otra
   *  de mayor solapamiento (dos nativas pueden cubrir la misma fila cuando la
   *  fuente agrupa dos frases en una). */
  const assigned = cues.map(() => 0);
  const assign = (row: number, text: string, overlap: number): void => {
    if (overlap < assigned[row]) return;
    assigned[row] = overlap;
    lines[row] = text;
  };
  for (const [nativeIndex, covered] of rowsByNative) {
    const text = native[nativeIndex].text;
    const rowCount = covered.length;
    if (rowCount === 1) {
      assign(covered[0].row, text, covered[0].overlap);
      continue;
    }
    const parts = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
    if (parts.length === rowCount) {
      // Una línea por fila, en el orden en que aparecen.
      covered.forEach(({ row, overlap }, position) => {
        assign(row, parts[position], overlap);
      });
      continue;
    }
    if (parts.length > 1 && parts.length < rowCount) {
      // Menos líneas que filas (la nativa agrupa varias frases en una cue, p.
      // ej. 2 líneas para 3 filas): primero se intenta trocear cada línea en
      // FRASES; si el total de frases coincide con las filas, queda 1:1. En la
      // captura medida: «- del asilo del que escapó.» es una frase (fila 1) y
      // «- Es mi primer día. ¿Me desea suerte?» son dos (filas 2 y 3).
      const sentenceParts = parts.flatMap(splitSentences);
      if (sentenceParts.length === rowCount) {
        covered.forEach(({ row, overlap }, position) => {
          assign(row, sentenceParts[position], overlap);
        });
        continue;
      }
      if (sentenceParts.length > 1 && sentenceParts.length < rowCount) {
        // Sigue habiendo menos frases que filas: bloques contiguos por largo.
        const weights = sentenceParts.map((part) => part.trim().length);
        const total = weights.reduce((sum, weight) => sum + weight, 0) || 1;
        let rowCursor = 0;
        sentenceParts.forEach((part, position) => {
          const remainingLines = sentenceParts.length - position - 1;
          const remainingRows = rowCount - rowCursor;
          const ideal = remainingLines === 0
            ? remainingRows
            : Math.round((weights[position] / total) * rowCount);
          const take = Math.max(1, Math.min(remainingRows - remainingLines, ideal));
          for (let k = 0; k < take && rowCursor < rowCount; k += 1, rowCursor += 1) {
            assign(covered[rowCursor].row, part, covered[rowCursor].overlap);
          }
        });
        while (rowCursor < rowCount) {
          assign(covered[rowCursor].row, sentenceParts[sentenceParts.length - 1], covered[rowCursor].overlap);
          rowCursor += 1;
        }
        continue;
      }
      // Demasiadas frases: sólo la fila de mayor solapamiento, nunca repetida.
    }
    if (parts.length === 1) {
      // Una sola línea para varias filas: se trocea por frases si coinciden.
      const sentences = splitSentences(parts[0]);
      if (sentences.length === rowCount) {
        covered.forEach(({ row, overlap }, position) => {
          assign(row, sentences[position], overlap);
        });
        continue;
      }
    }
    // No hay correspondencia (p. ej. más líneas que filas): sólo la fila que
    // más solapa la muestra entera, nunca repetida.
    let winner = covered[0];
    for (const candidate of covered) {
      if (candidate.overlap > winner.overlap) winner = candidate;
    }
    assign(winner.row, text, winner.overlap);
  }
  return lines;
}

/**
 * Trocea una línea en frases (sin perder el separador ni el texto: se corta
 * DESPUÉS de `.`, `!`, `?` o `…`, y se recorta). Una sola frase se devuelve
 * tal cual.
 */
function splitSentences(line: string): string[] {
  const trimmed = line.trim();
  if (!trimmed) return [];
  const pieces = trimmed.match(/[^.!?…]+[.!?…]+|[^.!?…]+$/g);
  if (!pieces) return [trimmed];
  const out = pieces.map((piece) => piece.trim()).filter((piece) => piece.length > 0);
  return out.length > 0 ? out : [trimmed];
}

function fmtTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, '0');
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}`
    : `${minutes}:${seconds}`;
}

function IconButton({
  children, title, onClick, active, btnRef, onPointerEnter, onFocus, ...dataAttrs
}: {
  children: React.ReactNode;
  title: string;
  onClick: () => void;
  active?: boolean;
  btnRef?: React.Ref<HTMLButtonElement>;
  onPointerEnter?: () => void;
  onFocus?: () => void;
} & { 'data-kvl-rail-to-panel'?: string }) {
  return (
    <button
      {...dataAttrs}
      ref={btnRef}
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      onPointerEnter={onPointerEnter}
      onFocus={onFocus}
      className={`w-7.5 h-7.5 rounded-full flex items-center justify-center kvl-press ${FOCUS} ${
        active
          ? 'text-indigo-600 dark:text-indigo-300 bg-indigo-500/[0.12] dark:bg-indigo-400/[0.16]'
          : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white hover:bg-black/[0.06] dark:hover:bg-white/[0.08]'
      }`}
    >
      {children}
    </button>
  );
}

function MiniButton({
  children, title, onClick, active, expanded, controls, className = '',
}: {
  children: React.ReactNode;
  title: string;
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  active?: boolean;
  expanded?: boolean;
  controls?: string;
  /** Extra utilities, e.g. the `hidden … group-hover/cue:flex` set that keeps
   *  an action out of the way while the row is only showing its state. */
  className?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title.split('\n')[0]}
      onClick={onClick}
      aria-expanded={expanded}
      aria-controls={controls}
      className={`${className} w-6 h-6 rounded-full flex items-center justify-center kvl-press ${FOCUS} ${
        active || expanded
          ? 'text-indigo-600 dark:text-indigo-300 bg-indigo-500/10'
          : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-900/[0.06] dark:hover:bg-white/10'
      }`}
    >
      {children}
    </button>
  );
}

/** ⟲ of the active line: tap repeats the line; hold repeats it slower. */
function ReplayButton({ onReplay, onReplaySlow, combo, comboSlow }: { onReplay: () => void; onReplaySlow: () => void; combo?: string; comboSlow?: string }) {
  const press = useLongPress(
    (event) => {
      event.stopPropagation();
      onReplay();
    },
    onReplaySlow,
  );
  return (
    <button
      type="button"
      title={`${withCombo(t('shortcut.replay'), combo)}\n${withCombo(t('player.holdSlower'), comboSlow)}`}
      aria-label={withCombo(t('shortcut.replay'), combo)}
      {...press}
      className="w-6 h-6 rounded-full flex items-center justify-center kvl-press text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-900/[0.06] dark:hover:bg-white/10 outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45"
    >
      <RotateCcw size={11} />
    </button>
  );
}
