/**
 * Interactive subtitle layer (fused from docs/REDESIGN-V2.md §5.1).
 *
 * VIEW follows the prototype: word marks on the text, a sentence toolbar, a
 * free-selection toolbar, the Alt+wheel expression split, the one-tab-stop
 * keyboard walk, Listen-first blur and the three translation modes.
 *
 * LOGIC follows the repo: the tokenizer and its taxonomy (mwe / known /
 * proper-noun-known / unknown / ignored / mastered / punct), the platform's
 * alt cue before automatic MT, the saved-words highlight (only painted after
 * the save promise resolves ok) and the hover signal App uses to pause the
 * video (kivaraPausedRef: only resume what Kivara paused).
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../../shared/i18n';
import { NoSubtitlesNotice } from './no-cues-notice';
import { LanguageMismatchNotice } from './language-mismatch';
import { sendMessage } from 'webext-bridge/content-script';
import {
  coalesceTranslation,
  readTranslation,
  rememberTranslation,
  subscribeTranslations,
  translationVersion,
} from './translation-cache';
import { StudyBadges } from './StudyBadges';
import { ShadowingBar } from './ShadowingBar';
import { getShadowRoot } from '../shadow-host';
import { toast } from 'sonner';
import {
  Volume1, Mic, Copy, Check, Quote, MousePointerClick, Sparkles, ListChecks, Timer, X,
} from '../../ui/icons';
import { SLOW_REPLAY_RATE } from '../platform-adapters/playback';
import type { PlaybackController } from '../platform-adapters/types';
import type {
  SubtitleStyles,
  Mode,
  TranslateResponse,
  CreateCardResponse,
  CreateCardKind,
  CueAlign,
} from '../../shared/types';
import { tokenizeSentence } from '../nlp/tokenize';
import { lookupDictionary } from '../nlp/dictionary';
import { resolveContextGloss } from '../resolve-context-gloss';
import { speechText } from '../../shared/study/subtitleText';
import { useQueuedWordKeys } from './queued-words';
import { isPhraseLevelSave, type PhraseSavePath } from '../../shared/word-identity';
import { resolveCardTheme } from '../../shared/card-theme';
import { normalizeStatusKey } from '../../shared/study/wordStatus';
import { hoverHintSeenStore } from '../../shared/ui-prefs';
import { useChromeLocal } from '../../ui/hooks/useChromeLocal';
import { eventPathIsEditable } from '../utils/keyboard';
import { useKivaraStore } from '../../shared/use-kivara-store';
import { aiConfigured } from '../../shared/ai-configured';
import { WordPopover } from './WordPopover';
import { CARD_SAVED_EVENT, CARD_UNDONE_EVENT, cardKindOf } from './save-actions';
import { cueLineSpans, cueLineSpansExact, lineIndexOfOffset } from './save-request';
import { cueTranslationText, normalizeCaptionText } from './caption-text';
import { markOf, markAttrs, markContainerAttrs } from './wordMarks';
import type { StudyBinding } from './study';
import type { TokenKind } from '../nlp/tokenize';
import { remapTargetToSentence, targetFromToken } from '../nlp/lexical-target';
import type { ContextDecision, LexicalTarget, NativeHintKind } from '../../shared/types';

/**
 * Kinds that never carry vocabulary interaction: punctuation, ignored
 * proper nouns/hesitations, and pure numbers. They still RENDER as text
 * (numbers keep `data-tok-idx` for selection/box-map) but never enter
 * `newKeys` (know-the-rest / line shortcut) nor keyboard stops.
 */
function isNonInteractiveKind(kind: TokenKind): boolean {
  return kind === 'punct' || kind === 'ignored' || kind === 'number';
}
import {
  barRect,
  CAPTION_BOX_ATTR,
  captionRect,
  hostOf,
  notifyCaptionGeometryChange,
  captionLiftPx,
  oppositeSide,
  placeBadgeGroup,
  scopeOf,
  toBox,
} from './overlay-geometry';

/**
 * The sentence toolbar's button skin. Seven actions wear the exact same
 * string; stating it once keeps the seven buttons in lock-step and the bundle
 * free of six copies of it.
 */
const TB45 =
  'w-7 h-7 flex items-center justify-center text-zinc-300 hover:text-white hover:bg-white/[0.08] rounded-full kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45';
const TB50 =
  'w-7 h-7 flex items-center justify-center text-zinc-300 hover:text-white hover:bg-white/[0.08] rounded-full kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50';

/**
 * Growing backoff for a TRANSIENT MT failure (429 / 5xx / timeout / a rejected
 * bridge call). While the schedule runs the dual row stays RESERVED, so a
 * provider hiccup never drops the second caption; only a definitive failure
 * (an empty answer, or a non-transient error) releases it, and a provider
 * slower than the cue's whole life still lets go once the schedule is spent.
 */
const TRANSLATION_RETRY_DELAYS_MS = [300, 900, 2000];
/**
 * A hang guard, NOT the old 4 s release: a request that never settles (a
 * stalled socket) must still not leave an eternal blank row. It is longer than
 * the whole backoff budget (300+900+2000 = 3200 ms), so it can never cut a
 * transient retry short.
 */
const TRANSLATION_HANG_GUARD_MS = 6000;

export interface SubtitleOverlayProps {
  subtitleStyles: SubtitleStyles;
  cue: {
    id?: string;
    text: string;
    start?: number;
    end?: number;
    language?: string;
    align?: CueAlign;
  } | null;
  /**
   * Native-language alt cue running in parallel to the source caption — e.g.
   * the platform's official Spanish subtitle track when the source is
   * English. Preferred as the dual-caption source over MT.
   */
  altCue?: {
    id?: string;
    text: string;
    start?: number;
    end?: number;
    language?: string;
    align?: CueAlign;
  } | null;
  mode: Mode;
  /** Hold-to-peek: reveals a hidden/blurred translation while pressed. */
  peek?: boolean;
  saveRequestKey?: number | null;
  /** Save the given token + sentence as an Anki note. Resolves with the real
   * envelope so the saved highlight only lands on a confirmed note.
   *
   * `lineIndex` names the member line of a combined (overlapping) cue that
   * holds the token; omitted means "save the whole set" — a selection or the
   * full plate. */
  onSaveCard: (
    token: string | undefined,
    sentence: string,
    lineIndex?: number,
    contextGloss?: string,
    sentenceTranslation?: string,
    phraseLevel?: boolean,
    pos?: string,
    contextGlossSource?: 'contextual' | 'local-default',
    target?: LexicalTarget,
    decision?: ContextDecision,
    nativeHint?: string,
    nativeHintKind?: NativeHintKind,
  ) => Promise<CreateCardResponse>;
  /** Replay the current cue at the slow rate (App owns the controller). */
  onReplaySlow?: () => void;
  /** "See in Anki" for a saved token (F4). */
  onSeeInAnki?: (token: string) => void;
  /** "Add this scene" to the note a saved token already has (F4). `kind` is
   * the real card flavour (word / expression), never a default. */
  onAddContext?: (token: string, sentence: string, kind: CreateCardKind, lineIndex?: number) => void;
  /** True while a lookup/card is open; App decides whether to pause. */
  onTokenHoverChange?: (hovered: boolean) => void;
  /** Words already in Anki, pre-fetched at mount. */
  initialSavedWords?: Set<string>;
  /** The video is playing — drives Listen-first blur. */
  playing?: boolean;
  /** Point 2: explain a zero-cue playback after ~5 s. */
  noCuesNotice?: boolean;
  noticePlatform?: string;
  /**
   * Point 4: the selected track is in another language than the one being
   * learned. The overlay says so, and the word card refuses to look up the
   * word in the wrong language.
   */
  languageMismatch?: { track: string; learning: string } | null;
  /** Expressions split by hand (Alt+wheel or the card). Owned by App. */
  expandedMWEs?: Set<string>;
  /**
   * PR #171: with the owned Netflix bar on screen the three study badges live
   * on ITS top tray (same component, one implementation). Rendering them here
   * as well would show them twice.
   */
  hideCornerBadges?: boolean;
  setExpandedMWEs?: React.Dispatch<React.SetStateAction<Set<string>>>;
  /** A capture is running: the overlay takes no clicks. */
  capturing?: boolean;
  /** Explain this line (AI). The button only renders when both exist. */
  onExplain?: () => void;
  /**
   * The save shortcut had nothing unambiguous to save: several new words in
   * the line, or none. App explains what to do instead of guessing a word —
   * the prototype's rule, and the reason a mis-fired shortcut never creates a
   * card for the wrong token.
   */
  onNothingToSave?: (reason: 'several' | 'none') => void;
  /**
   * The visible owned PlayerBar's height, px (0 while it is hidden). The
   * caption lifts clear of it so the bar never covers the translation line
   * or its tokens while the user reads them.
   */
  barHeightPx?: number;
  /**
   * Study profile of the subtitle language (F5): resolves each token's status,
   * feeds the word card's status selector and knows which words already have
   * an Anki card. Absent, the overlay draws only the expression bracket (F3).
   */
  study?: StudyBinding;
  /**
   * The platform playback controller, when the caller owns one. The shadowing
   * bar uses it to listen to the REAL scene between `cue.start` and `cue.end`;
   * absent, the scene falls back to the overlay's speech-synthesis path.
   */
  playback?: PlaybackController | null;
}

const hexToRgb = (hex: string) => {
  const r = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  return r ? `${parseInt(r[1], 16)}, ${parseInt(r[2], 16)}, ${parseInt(r[3], 16)}` : '0,0,0';
};

const kbd =
  'inline-flex items-center h-5 px-1.5 rounded-md font-sans text-[11px] font-medium leading-none text-zinc-300 bg-white/[0.06] ring-1 ring-white/[0.08]';

export function SubtitleOverlay({
  subtitleStyles,
  cue,
  altCue,
  mode,
  peek = false,
  saveRequestKey,
  onSaveCard,
  onReplaySlow,
  onSeeInAnki,
  onAddContext,
  onTokenHoverChange,
  initialSavedWords,
  playing = false,
  noCuesNotice = false,
  noticePlatform,
  languageMismatch = null,
  expandedMWEs: controlledExpanded,
  hideCornerBadges = false,
  setExpandedMWEs: controlledSetExpanded,
  capturing = false,
  onExplain,
  onNothingToSave,
  study,
  barHeightPx = 0,
  playback = null,
}: SubtitleOverlayProps) {
  const [isHovered, setIsHovered] = useState(false);
  const [copied, setCopied] = useState(false);
  // Shadowing practice replaces the sentence toolbar while it is open.
  const [shadowingOpen, setShadowingOpen] = useState(false);
  // Word hover: a repeated word in the line opens ONE card, keyed by index.
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  // The line is ONE Tab stop (roving tabindex); this is the word that holds it.
  const [rovingIdx, setRovingIdx] = useState(-1);
  // The word whose card the FOCUS opened (not the pointer): only that one
  // closes on blur.
  const focusOpenRef = useRef<number | null>(null);
  const [altExpandedKey, setAltExpandedKey] = useState<string | null>(null);
  const [selection, setSelection] = useState<{ a: number; b: number } | null>(null);
  const [savedTokens, setSavedTokens] = useState<Set<string>>(
    () => initialSavedWords ?? new Set(),
  );

  const [localExpanded, setLocalExpanded] = useState<Set<string>>(new Set());
  const expandedMWEs = controlledExpanded ?? localExpanded;
  const setExpandedMWEs = controlledSetExpanded ?? setLocalExpanded;

  // Live handle on the study binding for callbacks that outlive their render
  // (the Undo inside a toast lives for 5 s). Refreshed on every render so a
  // long-lived callback reads CURRENT marks instead of the ones it was built
  // with.
  const studyRef = useRef(study);
  studyRef.current = study;

  const hoverTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wordHoverTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Mirrors for listeners that must not re-register per render.
  const hoveredKeyRef = useRef<string | null>(null);
  const hoveredIdxRef = useRef<number | null>(null);
  const selectionRef = useRef(selection);
  useLayoutEffect(() => {
    hoveredKeyRef.current = hoveredKey;
    hoveredIdxRef.current = hoveredIdx;
    selectionRef.current = selection;
  });

  // Study preferences (store v3). F2 already migrated `showDualSubtitle`.
  const translation = useKivaraStore((s) => s.study.translation);
  const listenFirst = useKivaraStore((s) => s.study.listenFirst);
  const newMarks = useKivaraStore((s) => s.study.newMarks);
  const setStudy = useKivaraStore((s) => s.setStudy);
  const setMode = useKivaraStore((s) => s.setMode);
  // Same predicate the Explain action uses: a keyless curated loopback
  // (Ollama, LM Studio) IS configured, and hover enrichment must work there.
  const includeAi = useKivaraStore((s) => aiConfigured(s.ai) && s.ai.enrichOnHover);
  // Explain is a separate capability from hover enrichment: it is available
  // whenever the AI is configured (F7), even with enrichOnHover off.
  const explainReady = useKivaraStore((s) => aiConfigured(s.ai));
  const nativeLanguage = useKivaraStore((s) => s.translate.targetLanguage || 'es');
  const isDarkMode = useKivaraStore((s) => s.isDarkMode);

  const targetSentence = cue?.text ?? '';
  // PR #176: `||`, not `??` — the intercepted adapter emits '' when the
  // TTML declared no xml:lang, and '' must read as the default 'en'.
  const cueLanguage = cue?.language || 'en';
  // Words already waiting in the send queue (Anki down): they must not be
  // enqueued twice by "save the line" nor offered a second save.
  const queuedKeys = useQueuedWordKeys(cueLanguage);
  const reading = mode === 'reading';
  const cardTheme = resolveCardTheme(subtitleStyles.cardTheme, isDarkMode);

  // First-run hint: once per browser, never a permanent banner. The flag is
  // per-DEVICE extension state (chrome.storage.local): this component runs in
  // the content script, where `localStorage` belongs to the streaming site.
  const hintSeen = useChromeLocal(hoverHintSeenStore);
  const markHintSeen = () => hoverHintSeenStore.set(true);
  useEffect(() => {
    if (hintSeen) return;
    const id = setTimeout(markHintSeen, 7000);
    return () => clearTimeout(id);
  }, [hintSeen]);

  const clearLookup = () => {
    if (wordHoverTimeout.current) clearTimeout(wordHoverTimeout.current);
    setHoveredKey(null);
    setHoveredIdx(null);
    setSelection(null);
  };

  // A new cue unmounts the hovered token without a mouseleave — drop the card.
  // The shadowing take belongs to the line it was recorded against, so a cue
  // change closes the bar (its own cleanup stops mic, timers and audio).
  useEffect(() => {
    clearLookup();
    setShadowingOpen(false);
    setAltExpandedKey(null);
    setRovingIdx(-1);
    focusOpenRef.current = null;
  }, [cue?.id, cue?.text]);

  // Reading mode has no cards or selection: nothing invisible stays open.
  useEffect(() => {
    if (reading) {
      clearLookup();
      setShadowingOpen(false);
    }
  }, [reading]);

  // Escape closes the card and the free selection (hover never focuses it).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || (!hoveredKeyRef.current && !selectionRef.current)) return;
      const idx = hoveredIdxRef.current;
      // Return focus to the word the card was opened from, then close.
      if (idx !== null) {
        subsRef.current?.querySelector<HTMLElement>(`[data-tok-idx="${idx}"]`)?.focus();
      }
      clearLookup();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Alt held over an expression splits it temporarily. Only Alt is claimed,
  // and only when a phrase is under the pointer: everywhere else Alt stays
  // the browser's / the page's.
  useEffect(() => {
    let owned = false;
    const down = (e: KeyboardEvent) => {
      if (eventPathIsEditable(e)) return;
      if (e.key !== 'Alt') return;
      const key = hoveredKeyRef.current;
      if (!key) return;
      const isPhrase = lookupDictionary(key, cueLanguage)?.type === 'phrase';
      const isPartOfExpanded = !isPhrase && Array.from(expandedMWEs).some(
        (phrase) => phrase.split(' ').includes(key.toLowerCase()),
      );
      if (!isPhrase && !isPartOfExpanded) return;
      owned = true;
      e.preventDefault();
      if (isPhrase) setAltExpandedKey(key);
    };
    const up = (e: KeyboardEvent) => {
      if (e.key !== 'Alt' && e.altKey) return;
      if (e.key === 'Alt' && owned) e.preventDefault();
      owned = false;
      setAltExpandedKey(null);
    };
    const blur = () => setAltExpandedKey(null);
    const visibility = () => {
      if (document.hidden) setAltExpandedKey(null);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [expandedMWEs, cueLanguage]);

  // Alt+wheel must stop the page scroll (YouTube's layout). React's onWheel is
  // passive, so the cancel is done by a native listener; the actual split/join
  // is the React handler below.
  const subsRef = useRef<HTMLDivElement>(null);
  // The word card renders through a PORTAL into the popover boundary: the
  // plate re-wraps while the card is open (dual caption, badges, marks) and a
  // card anchored to its token would drift with it — the card's position must
  // be decided once and never follow the plate.
  const portalBoundary = subsRef.current?.closest('[data-popover-boundary]') as HTMLElement | null;
  useEffect(() => {
    const el = subsRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.altKey && (e.target as HTMLElement | null)?.closest('[data-wheelable]')) e.preventDefault();
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // ── Corner icons (Listen-first, mode). Their position comes from measured
  // rectangles, never from a CSS corner: at 640×360 a two-line caption reaches
  // the right edge and the old `top-4 right-4` sat on top of it.
  const layerRef = useRef<HTMLDivElement>(null);
  const badgesRef = useRef<HTMLDivElement>(null);
  const [badgePlacement, setBadgePlacement] = useState<{ left: number; top: number } | null>(null);

  /**
   * Re-seat the icon group outside the caption plate.
   *
   * Same measurements StudyBar takes (`[data-kivara-caption-box]` + host rect +
   * `oppositeSide`), plus the bar's own rect so a candidate can never land on
   * it. Positions are relative to the band because that is the containing
   * block of the icon group (and it moves as one piece with the plate).
   */
  const placeBadges = useCallback(() => {
    const layer = layerRef.current;
    const group = badgesRef.current;
    if (!layer || !group) return;
    const groupRect = group.getBoundingClientRect();
    if (groupRect.width === 0 || groupRect.height === 0) return;
    const scope = scopeOf(layer);
    const layerRect = layer.getBoundingClientRect();
    const hostRect = hostOf(layer)?.getBoundingClientRect() ?? layerRect;
    if (hostRect.width === 0 || hostRect.height === 0) return;
    const plate = captionRect(scope);
    const bar = barRect(scope);
    const placement = placeBadgeGroup(
      toBox(hostRect),
      plate ? toBox(plate) : null,
      { width: groupRect.width, height: groupRect.height },
      plate ? oppositeSide(plate, hostRect) : 'bottom',
      bar ? toBox(bar) : null,
    );
    const next = {
      left: Math.round(placement.x - layerRect.x),
      top: Math.round(placement.y - layerRect.y),
    };
    setBadgePlacement((prev) => (
      prev && prev.left === next.left && prev.top === next.top ? prev : next
    ));
  }, []);

  // The plate can move WITHOUT resizing (a new cue, another vertical offset),
  // which no observer can see. This component owns the cue, so it announces the
  // change for StudyBar and the E2E map, then re-seats its own icons.
  useLayoutEffect(() => {
    notifyCaptionGeometryChange();
    placeBadges();
  });

  // A resize does not re-render this component — the plate re-wraps in place —
  // so the player and the plate are observed directly.
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const layer = layerRef.current;
    if (!layer) return;
    const observer = new ResizeObserver(placeBadges);
    observer.observe(layer);
    const plate = scopeOf(layer).querySelector<HTMLElement>(`[${CAPTION_BOX_ATTR}]`);
    if (plate) observer.observe(plate);
    return () => observer.disconnect();
  }, [placeBadges]);

  /**
   * LIFT ABOVE THE OWNED PLAYER BAR. The bar is bottom chrome the pointer
   * summons; a caption parked at 85 % would end up under it, hiding the
   * translation line exactly while the user is reading. The plate is measured
   * (its bottom edge, from the host's top) and the layer is translated up by
   * whatever keeps it 12 px clear. A capture is a clean frame: no bar, no
   * lift, no transform.
   */
  // Where the layer parks, as a percentage of the player's height. Declared
  // here because the lift below needs it before the render-time block.
  const verticalPercent =
    subtitleStyles.verticalOffset ??
    (subtitleStyles.position === 'top' ? 15 : subtitleStyles.position === 'middle' ? 50 : 85);

  const [liftPx, setLiftPx] = useState(0);
  // Is there a caption to lift at all? With `cue === null` (or an empty line)
  // the component returns null further down, so the layer does not exist yet —
  // and the lift has to run AGAIN the moment it does.
  const hasLayer = Boolean(cue && cue.text.trim());
  const measureLift = useCallback(() => {
    if (capturing || !(barHeightPx > 0)) {
      setLiftPx((prev) => (prev === 0 ? prev : 0));
      return;
    }
    // Resolve the layer and the plate from the LIVE tree. The overlay is
    // memoized through a portal, so a callback captured before the first cue
    // can hold `layerRef.current === null`. The VIDEO host is the one anchor
    // that always exists: its closed root holds the portal boundary, and the
    // plate is looked up inside it.
    const root: ParentNode = hostOf(layerRef.current)
      ? scopeOf(layerRef.current!)
      // `?.shadowRoot` is ALWAYS null here: both hosts attach `mode: 'closed'`,
      // so the page-side property reads null even for us. The registry the mount
      // path writes is the only handle — and without it the host height came
      // back 0, so every caption box was measured against nothing and the card
      // never published a usable box.
      : getShadowRoot(document.getElementById('kivara-lingo-video-host'))
        ?? document;
    const layer = layerRef.current
      ?? root.querySelector<HTMLElement>('[data-kvl-caption-layer]');
    const plateEl = root.querySelector<HTMLElement>(`[${CAPTION_BOX_ATTR}]`);
    // `offsetHeight` is layout px and survives the layer's transform (the
    // scaled plate reports a rect, not a usable size, during hover). A cue
    // that grows (a second line, the translation) must be measured at its
    // CURRENT size or the lift is computed against the previous cue and the
    // plate ends up under the bar for a frame.
    const plateHeight = plateEl?.offsetHeight ?? 0;
    // The frame is whatever box the layer is positioned inside: its parent,
    // else the shadow host, else the popover boundary, else the layer itself
    // (its `inset-x-0` box spans the same width, and the height comes from
    // the nearest ancestor that has one).
    const frameEl = layer
      ? layer.parentElement
        ?? hostOf(layer)
        ?? layer.closest<HTMLElement>('[data-popover-boundary]')
        ?? layer
      : null;
    const host = frameEl?.getBoundingClientRect() ?? null;
    if (host && host.height <= 0) {
      // A zero-height containing block (the panel host pattern): fall back to
      // the viewport height the overlay actually spans.
      host.height = window.innerHeight;
    }
    if (!plateHeight || !host) {
      setLiftPx((prev) => (prev === 0 ? prev : 0));
      return;
    }
    // The plate's NATURAL bottom is derived from the layer's own geometry
    // (`top: pct%` + `translateY(-50%)`), never from its measured rect: the
    // rect already carries whatever lift is applied, so measuring it would
    // make the next pass cancel the lift back to zero (the live oscillation
    // this fixes). The translate does not change the plate's SIZE, so its
    // height is a safe input.
    const naturalBottom = (verticalPercent / 100) * host.height + plateHeight / 2;
    const next = captionLiftPx({
      plateBottomPx: naturalBottom,
      hostHeight: host.height,
      barHeightPx,
      capturing,
      // The prototype lifts a FIXED 60 px at the lower parking spot; the
      // measured clearance is only the floor for short viewports.
      verticalPercent,
    });
    setLiftPx((prev) => (prev === next ? prev : next));
  }, [barHeightPx, capturing, verticalPercent]);

  // Runs after every commit (the plate moves with the cue) AND on resize, so
  // the clearance survives a cue swap, a bar resize and a caption re-wrap.
  // The measurement is deferred one frame: the FIRST commit that brings a cue
  // renders the layer in that same pass, and reading layout synchronously
  // inside the effect sees the pre-layout box (offsetHeight 0 on a fresh
  // node). A rAF reads the box the browser actually laid out.
  useLayoutEffect(() => {
    measureLift();
    const raf = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(measureLift)
      : null;
    return () => { if (raf !== null) cancelAnimationFrame(raf); };
    // `hasLayer`, the cue identity and the style inputs are dependencies on
    // purpose: the FIRST cue (and any cue after a silence) MOUNTS the layer
    // while `barHeightPx` has not changed, so without them the effect never
    // re-ran and the plate stayed at lift 0 — buried under the tray — until
    // something else happened to re-render it.
  }, [measureLift, hasLayer, cue?.id, cue?.text, altCue?.text, subtitleStyles.fontSize]);
  useEffect(() => {
    // The observers connect whenever the layer goes from absent to mounted,
    // which is exactly the `hasLayer` transition.
    if (!hasLayer) {
      setLiftPx((prev) => (prev === 0 ? prev : 0));
      return;
    }
    if (typeof ResizeObserver === 'undefined') return;
    const layer = layerRef.current;
    if (!layer) return;
    const root = scopeOf(layer);
    const observer = new ResizeObserver(measureLift);
    observer.observe(layer);
    const plate = root.querySelector<HTMLElement>(`[${CAPTION_BOX_ATTR}]`);
    if (plate) observer.observe(plate);
    // The plate re-wraps when the cue text changes WITHOUT a resize event the
    // layer can see (the layer spans the full width either way). Watching the
    // caption text keeps the lift in step with the line it is lifting.
    // PR #177: watch ONLY the plate. The whole-root observer with
    // characterData fired on every SeekBar/TimeReadout text tick and forced
    // synchronous offsetHeight + getBoundingClientRect ten times a second —
    // layout reads on a DRM surface at playback rate.
    const text = new MutationObserver(measureLift);
    if (plate) text.observe(plate, { subtree: true, childList: true, characterData: true });
    return () => {
      observer.disconnect();
      text.disconnect();
    };
  }, [measureLift, hasLayer]);

  useEffect(() => () => {
    if (hoverTimeout.current) clearTimeout(hoverTimeout.current);
    if (wordHoverTimeout.current) clearTimeout(wordHoverTimeout.current);
    if (copyTimer.current) clearTimeout(copyTimer.current);
  }, []);

  // Sub-10ms after mount, `initialSavedWords` arrives from the SW; merge it
  // (the useState initializer ran before the fetch resolved).
  useEffect(() => {
    if (!initialSavedWords || initialSavedWords.size === 0) return;
    setSavedTokens((prev) => {
      const next = new Set(prev);
      for (const w of initialSavedWords) next.add(w);
      return next;
    });
  }, [initialSavedWords]);

  // The saved toast's Undo deletes the note through the service worker, which
  // already drops the registry row and the F5 interval cache. The green mark
  // painted here is view state, so it has to follow: without this, a card the
  // user just undid keeps reading as saved until the next mount.
  useEffect(() => {
    const onCardUndone = (event: Event) => {
      const detail = (event as CustomEvent<{ token?: string; identityKey?: string }>).detail;
      if (!detail?.token && !detail?.identityKey) return;
      // The saved set is LEMMA-keyed (a save of "running" stores "run"), so
      // the event's identityKey is the precise key — but older senders and
      // single-form words only carry the surface: drop both, normalized.
      const keys = [detail.identityKey?.toLowerCase(), detail.token?.toLowerCase()]
        .filter((k): k is string => !!k);
      setSavedTokens((prev) => {
        if (!keys.some((k) => prev.has(k))) return prev;
        const next = new Set(prev);
        for (const k of keys) next.delete(k);
        return next;
      });
    };
    window.addEventListener(CARD_UNDONE_EVENT, onCardUndone);
    return () => window.removeEventListener(CARD_UNDONE_EVENT, onCardUndone);
  }, []);

  // Mirror image: a retry that CREATED the note (panel Retry / alarm drain)
  // announces itself — this page never saw the save result, so without the
  // event the word stays unpainted on the subtitle it was saved from.
  useEffect(() => {
    const onCardSaved = (event: Event) => {
      const detail = (event as CustomEvent<{ token?: string; identityKey?: string }>).detail;
      const keys = [detail?.identityKey?.toLowerCase(), detail?.token?.toLowerCase()]
        .filter((k): k is string => !!k);
      if (!keys.length) return;
      setSavedTokens((prev) => {
        if (keys.every((k) => prev.has(k))) return prev;
        const next = new Set(prev);
        for (const k of keys) next.add(k);
        return next;
      });
    };
    window.addEventListener(CARD_SAVED_EVENT, onCardSaved);
    return () => window.removeEventListener(CARD_SAVED_EVENT, onCardSaved);
  }, []);

  const effectiveExpanded = useMemo(() => {
    if (!altExpandedKey) return expandedMWEs;
    const next = new Set(expandedMWEs);
    next.add(altExpandedKey);
    return next;
  }, [expandedMWEs, altExpandedKey]);

  const sourceText = useMemo(
    () => normalizeCaptionText(targetSentence, subtitleStyles.keepNativeLineBreaks),
    [targetSentence, subtitleStyles.keepNativeLineBreaks],
  );

  const tokens = useMemo(
    () => tokenizeSentence(sourceText, effectiveExpanded, cueLanguage),
    [sourceText, effectiveExpanded, cueLanguage],
  );
  // R4A: identidad de ocurrencia por token, con offsets sobre la oración que
  // recibe el resolver. Si la oración de guardado es targetSentence y hubo
  // normalización (sourceText → targetSentence), se remapea explícitamente;
  // si no se puede remapear se conserva el target con su oración original
  // para que el resolver se abstenga (nunca cae a la primera aparición).
  const tokenTargets = useMemo(() => tokens.map((tok) => {
    const t = targetFromToken(tok, sourceText);
    if (!t) return undefined;
    if (sourceText === targetSentence) return t;
    return remapTargetToSentence(t, sourceText, targetSentence) ?? t;
  }), [tokens, sourceText, targetSentence]);

  // i+1 focus marks the line at full strength only when it carries EXACTLY one
  // distinct new word; dense lines dim their new marks (theme.css).
  const oneNewOnPlate = newMarks === 'i1' && !!study && (() => {
    const keys = new Set<string>();
    for (const tok of tokens) {
      if (markOf(tok, study.statusOf).status === 'new') keys.add(tok.lemma ?? tok.key);
    }
    return keys.size === 1;
  })();

  // Which member line of an overlapping plate a token belongs to.
  //
  // The spans come from the CUE'S OWN lines, and their offsets are valid
  // indexes into what the plate renders: normalizeCaptionText replaces each
  // break with exactly one character (a space, or the `\n` a speaker turn
  // keeps) and trims/collapses each line exactly the way cueLineSpans does —
  // so a span measured over the raw cue slices the RENDERED string and the
  // second speaker's word still saves ITS line. Measuring over sourceText
  // instead throws away the boundaries it just collapsed: one span, and every
  // click saved the first line (pinned by overlap-save.spec.ts).
  const lineSpans = useMemo(
    () => subtitleStyles.keepNativeLineBreaks
      ? cueLineSpansExact(sourceText)
      : cueLineSpans(targetSentence),
    [sourceText, targetSentence, subtitleStyles.keepNativeLineBreaks],
  );
  const tokenOffsets = useMemo(() => {
    let at = 0;
    return tokens.map((tok) => {
      const offset = at;
      at += tok.text.length;
      return offset;
    });
  }, [tokens]);
  const lineForToken = (index: number): number =>
    lineIndexOfOffset(lineSpans, tokenOffsets[index] ?? 0);

  // The new words of this line, deduped by lemma: the toolbar's "know the
  // rest" button marks them in one click. Only vocabulary carries a status —
  // punctuation, proper nouns and speaker notes never do.
  const newKeys = useMemo(() => {
    if (!study) return [] as string[];
    const seen = new Set<string>();
    for (const tok of tokens) {
      if (isNonInteractiveKind(tok.kind)) continue;
      const key = tok.lemma ?? tok.key;
      if (study.detailOf(key).status !== 'new') continue;
      // Already saved or already waiting in the queue: "know the rest" and the
      // line shortcut must not enqueue a duplicate while Anki is unreachable.
      if (
        savedTokens.has(key.toLowerCase())
        || study.inAnki(key)
        || queuedKeys.has(normalizeStatusKey(key))
        || queuedKeys.has(normalizeStatusKey(tok.key))
      ) continue;
      seen.add(key);
    }
    return [...seen];
  }, [tokens, study, savedTokens, queuedKeys]);

  const selectionText = useMemo(() => {
    if (!selection) return '';
    const lo = Math.min(selection.a, selection.b);
    const hi = Math.max(selection.a, selection.b);
    return tokens
      .slice(lo, hi + 1)
      // A note is shown but never quoted: the range can span one when the two
      // words around it are selected.
      .filter((tk) => !tk.note)
      .map((tk) => tk.text)
      .join('')
      .replace(/[ \t]+/g, ' ')
      .trim();
  }, [selection, tokens]);

  // A split/join invalidates index-based ranges.
  useEffect(() => {
    setSelection(null);
  }, [tokens]);

  // ── Keyboard: ←/→ and Home/End walk the words, the focused word opens its
  // card, Tab enters it, Escape returns, Shift+←/→ extends the selection.
  // Proper nouns (`ignored`) are text, never stops.
  const wordIdxs = useMemo(
    () => tokens.flatMap((tk, i) => (isNonInteractiveKind(tk.kind) ? [] : [i])),
    [tokens],
  );
  const tabStop = wordIdxs.includes(rovingIdx) ? rovingIdx : (wordIdxs[0] ?? -1);
  const focusWord = (i: number) => {
    subsRef.current?.querySelector<HTMLElement>(`[data-tok-idx="${i}"]`)?.focus();
  };
  const handleTokenKey = (e: React.KeyboardEvent, i: number, key: string) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return; // extension / browser shortcuts
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation(); // Space would pause the video on YouTube/Netflix
      handleTokenEnter(key, i);
      return;
    }
    const pos = wordIdxs.indexOf(i);
    const target = e.key === 'ArrowRight' ? wordIdxs[pos + 1]
      : e.key === 'ArrowLeft' ? wordIdxs[pos - 1]
      : e.key === 'Home' ? wordIdxs[0]
      : e.key === 'End' ? wordIdxs[wordIdxs.length - 1]
      : null;
    if (target === null) return;
    e.preventDefault();
    e.stopPropagation();
    if (target === undefined) return; // already at the edge
    if (e.shiftKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      setSelection((prev) => (prev ? { a: prev.a, b: target } : { a: i, b: target }));
    }
    focusWord(target);
  };

  // ── Dual caption: platform alt cue first, then automatic MT (repo order).
  const nativeAltText = altCue
    ? normalizeCaptionText(altCue.text.trim(), subtitleStyles.keepNativeLineBreaks)
    : null;
  /**
   * The translation UNIT: the WHOLE cue as ONE text.
   *
   * The prototype's secondary caption is `Cue.native` — a single string per cue,
   * so it wraps by WIDTH and its breaks are the subtitle file's (kept only with
   * `keepNativeLineBreaks`). Asking the provider for one unit per caption line
   * froze the platform's own wrap into the translation: measured on the owner's
   * Netflix, a cue the platform split in two came out as a one-row primary with
   * a two-row translation under it, and each row cost its own round trip (1.2 s
   * each in the QA provider's log), so the second row landed a full latency
   * late. One cue, one text, one request, one row.
   */
  const dualUnit = useMemo(() => cueTranslationText(targetSentence), [targetSentence]);
  // A per-CUE-INSTANCE identity: two consecutive cues that repeat the SAME text
  // share the unit text, and keying the expiry/retry on it alone made the second
  // cue inherit the first one's "already released" reservation (its row then
  // never even reserved a blank line). The cue id makes each cue its own
  // instance.
  const cueToken = `${cue?.id ?? ''}\u0000${dualUnit}`;
  const translationVisible = translation !== 'hidden' || peek;
  const sourceLang = cueLanguage || 'en';
  const keepBreaks = subtitleStyles.keepNativeLineBreaks;
  // Same language on both ends: there is no second line to fetch.
  const sameLanguage = sourceLang.slice(0, 2) === nativeLanguage.slice(0, 2);
  // Does this cue OWE a second line? The platform alt cue wins; the automatic
  // MT is the fallback, and only then is a request worth making (and, while it
  // is in flight, a row worth reserving).
  const dualWanted = translationVisible && !sameLanguage && !nativeAltText && !!targetSentence.trim();

  // The shared cache is module-level and bumps a version whenever a NEW
  // translation lands — from the App prefetch, the transcript rail, or this
  // plate. The plate must listen: the on-screen line can be answered by the
  // RAIL (which the plate never awaited) while the plate still holds an empty
  // answer, and without this subscription nothing re-rendered to pick it up —
  // the row stayed blank and switching the Visible/Blurred/Hidden preference
  // did not repair it. `cacheVersion` also feeds the render-time read below, so
  // a late answer repaints in the same commit the version moves.
  const cacheVersion = useSyncExternalStore(
    subscribeTranslations,
    translationVersion,
    translationVersion,
  );
  // The per-cue CACHE read runs DURING RENDER, not inside an effect. In the
  // prototype the translation is data of the cue (`Cue.native`), so both lines
  // are born in the same commit and there is never a frame with only one. In
  // the app the fallback line is fetched, so a cue App already prefetched (or
  // one seen before) must paint BOTH lines in the same commit as the primary.
  // Reading it post-paint made even a WARM cache flash a plate with no second
  // row for a frame — the "delay" the owner reported on a cached cue.
  const cachedTranslation = useMemo(() => {
    if (!dualWanted || !dualUnit) return null;
    const value = readTranslation(dualUnit, sourceLang, nativeLanguage);
    return value ? normalizeCaptionText(value, keepBreaks) : null;
    // `cacheVersion` is a legitimate dependency: it is the signal that a
    // translation landed somewhere else and this read must be redone. The
    // other entries are the cache KEY.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dualWanted, dualUnit, sourceLang, nativeLanguage, keepBreaks, cacheVersion]);

  // The MT answer, tagged with the text it belongs to: a slow response can never
  // land under a LATER cue's primary line, so the pair stays coherent (the old
  // untagged state painted the previous cue's translation under the new primary
  // for a frame, then dropped it — the "sometimes missing" flash).
  const [mtLine, setMtLine] = useState<{ key: string; text: string } | null>(null);
  // Once a request is treated as failed (a spent backoff, an empty answer, or
  // a non-transient error, or the hang guard) the row is released, so a dead
  // provider never leaves a permanent blank line. Keyed by the cue INSTANCE,
  // not the text.
  const [expiredKey, setExpiredKey] = useState<string | null>(null);
  // A re-run trigger for a SCHEDULED retry. A transient failure waits out its
  // backoff (see TRANSLATION_RETRY_DELAYS_MS) before re-running the effect.
  const [retryTick, setRetryTick] = useState(0);
  // Retries already spent for this cue INSTANCE, split by failure kind: a
  // transient failure walks the backoff schedule, a definitive one gets a
  // single immediate retry before the row is released.
  const attemptsRef = useRef<{ token: string; transient: number; definitive: number } | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!dualWanted) return;
    const token = cueToken;
    const id = setTimeout(() => setExpiredKey(token), TRANSLATION_HANG_GUARD_MS);
    return () => clearTimeout(id);
  }, [dualWanted, cueToken]);
  // A pending retry timer must not outlive the plate.
  useEffect(
    () => () => {
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    if (!dualWanted || !dualUnit) return;
    const cached = readTranslation(dualUnit, sourceLang, nativeLanguage);
    // The render-time read already painted the line: no TRANSLATE to make.
    // EXCEPT when the answer landed between render and this effect (a
    // prefetch resolving in the same tick): then the render saw null and the
    // row is still the reserved blank one, and doing nothing would leave it
    // blank until the hang guard forces a re-render. Commit the cache value now
    // so the reserved row fills in the next paint instead.
    if (cached) {
      if (!cachedTranslation) {
        const filled = normalizeCaptionText(cached, keepBreaks);
        if (filled.trim()) setMtLine({ key: dualUnit, text: filled });
      }
      return;
    }
    const key = dualUnit;
    const token = cueToken;
    let cancelled = false;
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (attemptsRef.current?.token !== token) {
      attemptsRef.current = { token, transient: 0, definitive: 0 };
    }
    // A rejected bridge call (a network/timeout failure) is TRANSIENT too, so
    // flag it — a `null` alone would be indistinguishable from an empty answer.
    let rejected = false;
    // Coalesced with the rail's, the App prefetch's and the cue-arrival
    // warmer's request for the SAME cue text: one provider round trip, not one
    // per caller.
    coalesceTranslation(dualUnit, sourceLang, nativeLanguage, () =>
      sendMessage(
        'TRANSLATE',
        { text: dualUnit, sourceLang, targetLang: nativeLanguage },
        'background',
      ),
    )
      .catch(() => {
        rejected = true;
        return null;
      })
      .then((response) => {
        if (cancelled) return;
        const r = response as TranslateResponse | null;
        const value = r?.ok ? (r.translatedText ?? '') : '';
        const normalized = normalizeCaptionText(value, keepBreaks);
        const useful = normalized.trim() ? normalized : '';
        // The answer belongs to THIS cue for the session — a re-render (or the
        // same cue again next episode) reads the cache instead of paying
        // another TRANSLATE round trip. An EMPTY answer is never remembered: it
        // must not mark the key resolved, nor overwrite a good translation
        // another caller already stored. An ECHO is refused by the cache itself
        // (see `translation-cache`), so a provider that hands back the source
        // can never become the second line.
        rememberTranslation(dualUnit, sourceLang, nativeLanguage, useful ? r : null);
        // The cache is the source of truth: a value the rail ALREADY stored (or
        // that this very answer just stored) wins over a fumbled response.
        const settled = readTranslation(dualUnit, sourceLang, nativeLanguage);
        setMtLine({ key, text: settled ?? useful });
        // No translation in hand is NOT settled. A TRANSIENT failure
        // (429/5xx/timeout/reject) walks the growing backoff while the row stays
        // RESERVED; a definitive one (an empty answer, an echo, or a
        // non-transient error) gets a single immediate retry before releasing —
        // a dead provider must not leave a phantom blank row forever.
        if (settled) return;
        const attempts = attemptsRef.current ?? { token, transient: 0, definitive: 0 };
        attemptsRef.current = attempts;
        const transient = rejected || r?.transient === true;
        if (transient) {
          if (attempts.transient < TRANSLATION_RETRY_DELAYS_MS.length) {
            const delay = TRANSLATION_RETRY_DELAYS_MS[attempts.transient];
            attempts.transient += 1;
            retryTimerRef.current = setTimeout(() => setRetryTick((tick) => tick + 1), delay);
            return;
          }
          setExpiredKey(token);
          return;
        }
        if (attempts.definitive < 1) {
          attempts.definitive += 1;
          setRetryTick((tick) => tick + 1);
          return;
        }
        setExpiredKey(token);
      })
      .catch(() => {
        /* network errors are non-fatal — the second line just stays empty */
      });
    return () => {
      cancelled = true;
    };
    // The dependency is the cue's TEXT, not an array identity: a re-render with
    // the same text used to cancel the in-flight TRANSLATE (the second line then
    // never painted). `retryTick` re-runs after a blank answer (immediately for
    // a definitive one, after the backoff for a transient one).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dualWanted, dualUnit, sourceLang, nativeLanguage, cue?.id, keepBreaks, retryTick]);

  /**
   * The native-language line the plate OWES: the platform's own alt cue when
   * there is one, else the MT answer for the whole cue, else nothing.
   *
   * It is ONE string, exactly like the prototype's `Cue.native`: it wraps by
   * width inside the plate, so the primary and the translation are laid out the
   * same way and a two-line translation is the text being long, never the
   * platform's caption wrap frozen into it.
   *
   * A tagged answer wins while it belongs to THIS cue's text; otherwise the
   * cache answers, so a fumbled/empty MT answer never SHADOWS a translation the
   * rail (or a prefetch) already stored, and the render-time cache read paints
   * a warm line in the cue's first commit.
   */
  const nativeLine = useMemo<string>(() => {
    if (nativeAltText) return nativeAltText;
    if (!dualWanted) return '';
    const tagged = mtLine && mtLine.key === dualUnit ? mtLine.text : '';
    if (tagged.trim()) return tagged;
    return cachedTranslation ?? '';
  }, [nativeAltText, dualWanted, mtLine, dualUnit, cachedTranslation]);
  /**
   * The line is still owed but not here yet: HOLD its place (blank) so the
   * answer cannot re-layout the intrinsically-sized, vertically-centred plate.
   *
   * This ONLY happens in the machine-translation FALLBACK: when the platform
   * hands us its own subtitles (Netflix hydration, YouTube `tlang`, DASH/MPD,
   * or any alt track), the second line is DATA of the same cue — `getAltCueAt`
   * answers synchronously, so both lines are born in the same commit, exactly
   * like the prototype's `Cue.native`, and this row is never reserved. The
   * reservation exists for the case where there is no native track and a
   * provider has to answer over the network.
   */
  const dualPending = dualWanted && expiredKey !== cueToken && !nativeLine.trim();
  // The row is drawn while it is owed (blank) or as soon as it has text: a
  // released reservation with nothing to show is a line the provider
  // definitively failed on, and a phantom blank row would only look like a bug.
  const dualVisible = !!nativeAltText || (dualWanted && (dualPending || !!nativeLine.trim()));

  // ── Hover / selection plumbing.
  const handleTokenEnter = (key: string, idx: number) => {
    if (wordHoverTimeout.current) clearTimeout(wordHoverTimeout.current);
    wordHoverTimeout.current = null;
    setHoveredKey(key);
    setHoveredIdx(idx);
  };
  // The close trigger, exactly the prototype's: leaving the word (or its card)
  // arms a plain 80 ms timer, and the only thing that cancels it is re-entering
  // the word or the card (`handleTokenEnter`, incl. the card's own mouseenter
  // through the invisible bridge). It is deliberately NOT gated on the
  // pointer's position: a veto the pointer could hold open had no second
  // chance — a hand that left the word and stopped 8 px away never produced
  // another mouseleave, so the card stayed open forever, and the same veto on
  // the blur path left it open after the focus left (the owner's bug).
  // The mock's focus guard stays: a card opened by KEYBOARD focus is not
  // dropped while the focus is still inside the line (tabbing into the card).
  const handleTokenLeave = () => {
    // Focus inside the plate OR inside the portaled card keeps a
    // focus-opened card (the mock's `subsRef.contains(activeElement)` widened
    // for the portal: the card is not a DOM child of the plate here).
    const rootNode = subsRef.current?.getRootNode() as ParentNode | undefined;
    const active = (rootNode as Document | ShadowRoot | undefined)?.activeElement
      ?? document.activeElement ?? null;
    const dialog = rootNode?.querySelector?.('[role="dialog"]') ?? null;
    const focusInside = !!active
      && (!!subsRef.current?.contains(active) || !!dialog?.contains(active));
    if (focusOpenRef.current !== null && focusInside) return;
    if (wordHoverTimeout.current) clearTimeout(wordHoverTimeout.current);
    wordHoverTimeout.current = setTimeout(() => {
      wordHoverTimeout.current = null;
      setHoveredKey(null);
    }, 80);
  };

  useEffect(() => {
    onTokenHoverChange?.(hoveredKey !== null || shadowingOpen);
  }, [hoveredKey, shadowingOpen, onTokenHoverChange]);

  const toggleExpandMWE = (key: string) => {
    setExpandedMWEs((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    setHoveredKey(null);
  };

  const findParentMWE = (wordKey: string): string | null => {
    for (const phrase of effectiveExpanded) {
      if (phrase.split(' ').includes(wordKey.toLowerCase())) return phrase;
    }
    return null;
  };

  const handleSaveToken = async (
    token: string,
    lineIndex?: number,
    contextGloss?: string,
    savePath: PhraseSavePath = 'word',
    glossSource?: 'contextual' | 'local-default',
    target?: LexicalTarget,
    decision?: ContextDecision,
  ) => {
    if (capturing) return; // one card at a time
    // The frame must contain the video + its subtitle only: close the card
    // and the selection before the shutter fires.
    clearLookup();
    setIsHovered(false);
    // Every path (shortcut, selection, panel, popover) carries the SAME
    // contextual gloss: the popover passes the one it already resolved, all
    // other paths resolve from the cue sentence here. Whether THIS save is
    // phrase-level is decided by the PATH — the whole-line shortcut save
    // always is; a selection of 2+ words covering the line (or >4 words) is;
    // a word path only above four words ("Running" on its own line is
    // vocabulary).
    const phrase = isPhraseLevelSave(token, targetSentence, savePath);
    const resolved = contextGloss || phrase
      ? null
      : await resolveContextGloss(token, targetSentence, cueLanguage);
    const gloss = contextGloss ?? resolved?.gloss;
    const pos = phrase ? undefined : resolved?.pos;
    // A gloss resolved HERE (shortcut/selection) is local-default; only the
    // popover's own save (glossSource passed in) can claim 'contextual'.
    const contextGlossSource = glossSource ?? (resolved ? 'local-default' : undefined);
    const visibleSentenceTranslation = nativeLine.trim() && nativeLine.trim() !== targetSentence.trim()
      ? nativeLine.trim()
      : undefined;
    // R4A Bloque 5: la pista nativa humana viaja al guardado con su procedencia
    // explícita; una traducción automática nunca se presenta como humana.
    const saveNativeHint = visibleSentenceTranslation;
    const saveNativeHintKind: NativeHintKind | undefined = saveNativeHint
      ? (nativeAltText ? 'native-track' : 'machine-translation')
      : undefined;
    void onSaveCard(token, targetSentence, lineIndex, gloss, visibleSentenceTranslation, phrase, pos, contextGlossSource, target, decision, saveNativeHint, saveNativeHintKind).then((result) => {
      // A phrase-level save is a SCENE: it owns no vocabulary, so no token
      // gets the green saved mark from it.
      if (result?.ok && !phrase) {
        // The saved-word cache is lemma-keyed — an inflected surface must
        // paint as saved under its dictionary form ("running" -> "run").
        const lemma = lookupDictionary(token, cueLanguage)?.lemmaOf
          ?? token.trim().toLowerCase();
        setSavedTokens((prev) => new Set(prev).add(lemma.toLowerCase()));
      }
    });
  };

  /**
   * "Know the rest": mark every new word of this line as known. The toast
   * carries Undo with the prototype's rule — only what nobody has touched
   * after the click is reverted, so a later hand mark survives.
   */
  const markRestKnown = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!study || newKeys.length === 0) return;
    const previous = new Map(newKeys.map((key) => [key, study.userStatusOf(key) ?? null]));
    for (const key of newKeys) study.setStatus(key, 'known');
    const n = newKeys.length;
    toast(n === 1 ? t('ovl.knewRestDoneOne') : t('ovl.knewRestDone', { n }), {
      duration: 5000,
      action: {
        label: t('recent.undo'),
        onClick: () => {
          // The binding in THIS closure is the one from the render that
          // painted the button: its `userStatusOf` reads the marks map as it
          // was BEFORE the click, so every word it just marked still looks
          // "not known" and the guard below skips them all — Undo reeled
          // nothing back. Read the LIVE binding instead (the ref below is
          // refreshed on every render).
          const live = studyRef.current;
          if (!live) return;
          for (const [key, status] of previous) {
            if (live.userStatusOf(key) === 'known') live.setStatus(key, status);
          }
        },
      },
    });
  };

  // Ctrl+Shift+S / the page shortcut: save what is pointed at (selection,
  // then the open card, then the line), never guess.
  const lastSaveKeyRef = useRef<number | null>(null);
  useEffect(() => {
    if (saveRequestKey == null) return;
    if (saveRequestKey === lastSaveKeyRef.current) return;
    lastSaveKeyRef.current = saveRequestKey;
    if (capturing) return;
    if (selection && selectionText) {
      void handleSaveToken(selectionText, undefined, undefined, 'selection');
      return;
    }
    const key = hoveredKeyRef.current;
    if (key) {
      const dictionary = lookupDictionary(key, cueLanguage);
      const idx = hoveredIdxRef.current;
      void handleSaveToken(dictionary?.token ?? key, idx == null ? undefined : lineForToken(idx), undefined, 'word');
      return;
    }
    // With a profile there IS something to judge: save the line only when it
    // holds exactly ONE new word (an i+1 line, like the transcript's button).
    // Several or none means the shortcut cannot know what the user meant, so
    // App explains instead of guessing.
    if (study) {
      if (newKeys.length === 1) {
        const index = tokens.findIndex((tk) => (tk.lemma ?? tk.key) === newKeys[0]);
        const tok = index >= 0 ? tokens[index] : undefined;
        const dictionary = tok ? lookupDictionary(tok.key, cueLanguage) : undefined;
        void handleSaveToken(dictionary?.token ?? (tok ? tok.key : newKeys[0]), index >= 0 ? lineForToken(index) : undefined, undefined, 'word');
        return;
      }
      onNothingToSave?.(newKeys.length > 1 ? 'several' : 'none');
      return;
    }
    // No profile to judge from: the whole plate (the set of member lines).
    if (targetSentence.trim()) void handleSaveToken(targetSentence, undefined, undefined, 'line');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saveRequestKey]);

  const handleMouseEnter = () => {
    if (!hintSeen) markHintSeen();
    if (hoverTimeout.current) clearTimeout(hoverTimeout.current);
    setIsHovered(true);
  };
  const handleMouseLeave = () => {
    hoverTimeout.current = setTimeout(() => setIsHovered(false), 200);
  };

  // ── Sentence actions.
  // Both speak what a PERSON would say: `speechText` drops the descriptions
  // ([door slams]), the speaker names and the dialogue dashes, and puts the
  // line on one line. Reading the plate aloud used to include the brackets.
  const handleSpeak = (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      if (!('speechSynthesis' in window)) return;
      const utter = new SpeechSynthesisUtterance(speechText(sourceText));
      utter.lang = cueLanguage || 'en-US';
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utter);
    } catch {
      /* no speech synthesis: nothing to do */
    }
  };

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    void copyText(speechText(sourceText)).then((ok) => {
      if (!ok) {
        // Copy failure is non-fatal, but a silent failure reads as a dead
        // button — the prototype says so out loud.
        setCopied(false);
        toast.error(t('overlay.copyFailed'), { duration: 2400 });
        return;
      }
      setCopied(true);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 2000);
    });
  };

  // ── The two notices belong to the FRAME, not to the caption layer ───────
  // The layer is parked at `verticalPercent` and its box is only as tall as
  // the plate, so a percentage inside it resolved against the PLATE: measured
  // on Netflix, `top-[12%]` put "your track is in French" ON the caption it
  // was apologising about. This band is anchored to the overlay's own box —
  // the full player frame — starting below PlayerTopBar (16px + its ~48px row)
  // and a quarter of the frame above the plate, whatever position the user
  // picked. In the `position: 'top'` case the band sits just under the bar,
  // which is the only place left once the caption is up there.
  const notice = languageMismatch ? (
    <LanguageMismatchNotice
      track={languageMismatch.track}
      learning={languageMismatch.learning}
      platform={noticePlatform}
    />
  ) : noCuesNotice ? (
    <NoSubtitlesNotice platform={noticePlatform} />
  ) : null;
  const noticeBand = notice && (
    <div
      data-kvl-notice-band=""
      className="absolute inset-x-0 z-20 flex justify-center px-6 pointer-events-none"
      style={{ top: `max(84px, ${verticalPercent - 26}%)` }}
    >
      {notice}
    </div>
  );

  if (!cue || !targetSentence.trim()) {
    // Point 2: with zero cues the caption area is BLANK — exactly the moment
    // the notice must speak. The hooks above have all run, so this early
    // return stays rules-of-hooks-clean.
    // A language mismatch is also an answer to a blank caption, and it is the
    // one that applies when a track exists but is in the wrong language (the
    // no-cues notice would be false there).
    return noticeBand || null;
  }

  const rgb = hexToRgb(subtitleStyles.backgroundColor);
  const bgOpacity = (subtitleStyles.backgroundOpacity ?? 60) / 100;
  // Hover can only make the plate MORE legible, never less.
  const hoverBgOpacity = Math.max(bgOpacity, (subtitleStyles.hoverOpacity ?? 80) / 100);
  const textShadow = (() => {
    const s = subtitleStyles.textShadow ?? 0;
    if (s <= 0) return 'none';
    const a = (s / 100).toFixed(2);
    const blur = Math.max(2, Math.round(s / 18));
    return `2px 2px ${blur}px rgba(0,0,0,${a}), -1px -1px 0 rgba(0,0,0,${a}), 1px -1px 0 rgba(0,0,0,${a}), -1px 1px 0 rgba(0,0,0,${a}), 1px 1px 0 rgba(0,0,0,${a})`;
  })();
  const alignFor = (align?: CueAlign): 'left' | 'center' | 'right' => {
    if (!subtitleStyles.keepNativeAlignment) return 'center';
    if (align === 'start' || align === 'left') return 'left';
    if (align === 'end' || align === 'right') return 'right';
    return 'center';
  };
  /**
   * ONE alignment for the whole plate, primary and translation together.
   *
   * The prototype states this expression twice — once on the plate and once on
   * the translation row — and never reads a per-cue alignment: with «Mantener
   * alineación» on, BOTH lines are left. Reading the alt track's own alignment
   * for the second line (an invention of ours, `dualAlign`) put the translation
   * on a different axis from the line above it whenever the two tracks declared
   * different alignment — the owner's «no respeta la alineación configurada».
   *
   * The one place the FUNCTIONAL reading wins over the mock's literal `left`:
   * the setting itself promises «Mantiene … la alineación del archivo de
   * subtítulos», and the file's real alignment is data the prototype does not
   * have (its cues carry no alignment). So the cue's own `align` is read, and
   * BOTH lines take it — the mock's rule is the shared axis, not the literal
   * value. (Owner's call, 2026-12-12: «esto es funcional, se mantiene la
   * alineación del archivo».)
   */
  const plateAlign = alignFor(cue?.align);

  const learning = !reading && isHovered;
  // Listen-first: while the line plays the text blurs; pausing or hovering reveals it.
  const listenHide = listenFirst && playing && !isHovered && !capturing && !peek;
  // Animate into blur; reveal instantly (a half-applied filter would trap the
  // word card in its stacking context while it opens).
  // PR #177: STATIC filter. The `filter 200ms` transition ran 12 D3D11 shader
  // passes per frame over the protected plane while the blur settled; the
  // reveal is instant instead (`e2e-hitmap` still reads the computed filter).
  const blurText = (on: boolean): React.CSSProperties =>
    on ? { filter: 'blur(0.3em)', userSelect: 'none' } : {};
  const showHint = !hintSeen && !reading && !capturing && !isHovered;
  // The sentence toolbar is only usable while the plate is hovered with no
  // card open; when it is faded out its buttons must leave the tab order.
  const toolbarOpen = isHovered && hoveredKey === null && !reading && !selectionText && !shadowingOpen;
  const fontSize = subtitleStyles.fontSize ?? 24;
  /** The cue plate's own entrance, worn by the reading and the learning pass. */
  const CUE_FADE = 'kvl-cue-fade block w-full';

  return (
    <>
      {noticeBand}
      <div
        ref={layerRef}
        data-kvl-caption-layer=""
      data-kvl-lift={liftPx}
      // With a card open the layer rises above the player controls (z-20/30).
      // An all-properties transition would animate the lift's transform too, and a lift
      // recomputed while the bar is on screen never settles: the plate kept
      // its old position because the transition restarted every commit. The
      // lift is smooth on its own (the bar fades), so the transition stays
      // scoped to colour/opacity.
      // `shadowingOpen` keeps the raised layer too: the bar must not slide
      // under PlayerBar (z-20) / StudyBar (z-30) while the pointer leaves the
      // word to reach its controls.
      className={`absolute inset-x-0 ${hoveredKey || shadowingOpen ? 'z-[35]' : 'z-10'} flex flex-col items-center px-8 transition-[opacity,color] duration-300`}
      // The lift is a second translate: the base centring stays, the extra
      // -Npx clears the owned bar. The transition makes it smooth as the bar
      // fades in/out, and it is 0 during a capture.
      style={{
        top: `${verticalPercent}%`,
        transform: liftPx > 0 ? `translateY(calc(-50% - ${liftPx}px))` : 'translateY(-50%)',
      }}
    >
      {/* Extension badge + study toggles. Placed OUTSIDE the caption plate:
          the sentence toolbar opens above it and, with a caption that reaches
          the right edge, the top-right corner is inside the text. */}
      <div
        ref={badgesRef}
        data-chrome=""
        className={`absolute z-30 flex items-center gap-1.5 pointer-events-auto ${badgePlacement ? '' : 'top-4 right-4'}`}
        style={badgePlacement ?? undefined}
      >
        {/* PR #171: one badge implementation, shared with the owned bar's top
            tray — on Netflix the top bar hosts them and this group stays out. */}
        {!hideCornerBadges && (
          <StudyBadges
            expandedMWEs={expandedMWEs}
            onRejoinAll={rejoinAllMWEs}
            listenFirst={listenFirst}
            onToggleListenFirst={() => setStudy((s) => ({ ...s, listenFirst: !s.listenFirst }))}
            reading={reading}
            onToggleMode={() => setMode(reading ? 'learning' : 'reading')}
          />
        )}
      </div>

      <div
        ref={subsRef}
        className={`relative flex flex-col items-center ${capturing ? 'pointer-events-none' : 'pointer-events-auto'}`}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        data-kivara-hover-zone="true"
      >
        {showHint && (
          <div data-chrome="" className="kvl-cinema-pill absolute -top-14 z-20 flex items-center gap-2.5 rounded-full pl-1.5 pr-4 h-9.5 pointer-events-none whitespace-nowrap opacity-0 animate-[kvl-rise_400ms_ease-out_900ms_forwards]">
            <span className="w-7 h-7 rounded-full bg-indigo-500/[0.18] ring-1 ring-inset ring-indigo-400/30 text-indigo-300 flex items-center justify-center">
              <MousePointerClick size={14} />
            </span>
            <span className="text-[13px] font-medium text-white">{t('ovl.hintTitle')}</span>
            <span className="text-[12px] text-zinc-400">{t('ovl.hintBody')}</span>
          </div>
        )}

        {/* Invisible bridge: crossing the gap never fires mouseleave */}
        <div className="absolute -top-14 w-full h-14 bg-transparent z-0" />

        {/* Shadowing practice — replaces the phrase toolbar while it is open. */}
        {!reading && shadowingOpen && !selectionText && (
          <ShadowingBar
            sentence={targetSentence}
            startMs={cue?.start}
            endMs={cue?.end}
            playback={playback}
            onClose={() => setShadowingOpen(false)}
          />
        )}

        {/* Free-selection toolbar — replaces the sentence toolbar while a
            Shift+click range is active. */}
        {!reading && selectionText && !shadowingOpen && (
          <div data-chrome="" className="kvl-cinema-pill kvl-pop-up-center absolute -top-12 z-20 flex items-center gap-1 !border-indigo-400/45 px-1.5 py-1 rounded-full transition-[transform,opacity] duration-150">
            <span className="kvl-control-text text-[11.5px] font-semibold text-zinc-400 px-2.5">{t('ovl.selectionLabel')}</span>
            <div className="w-px h-3.5 bg-indigo-400/40" />
            <span className="text-[12px] text-zinc-200 px-2 max-w-[280px] truncate" title={selectionText}>"{selectionText}"</span>
            <div className="w-px h-3.5 bg-indigo-400/40" />
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void handleSaveToken(selectionText, undefined, undefined, 'selection');
              }}
              className="kvl-control-text flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 text-white text-[12px] font-semibold px-3 h-7 rounded-full ring-1 ring-inset ring-indigo-400/25 shadow-[0_1px_2px_rgba(0,0,0,0.38)] kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/70"
              title={t('overlay.saveSelection')}
            >
              <Quote size={11} /> {t('ovl.saveSelection')}
            </button>
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); setSelection(null); }}
              className="w-7 h-7 flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.08] rounded-full kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50"
              title={t('overlay.clearSelection')}
              aria-label={t('overlay.clearSelection')}
            >
              <X size={12} weight="bold" />
            </button>
          </div>
        )}

        {/* Sentence toolbar — utilities only (saving a word lives in its card) */}
        <div
          data-chrome=""
          className={`kvl-cinema-pill absolute -top-12 z-10 flex items-center gap-0.5 px-1.5 py-1 rounded-full transition-[transform,opacity] duration-150 whitespace-nowrap ${
            toolbarOpen ? 'translate-y-0 opacity-100' : 'translate-y-2 opacity-0 pointer-events-none'
          }`}
        >
          <span className="text-[12px] font-medium text-zinc-400 px-2">{t('ovl.phrase')}</span>
          <div className="w-px h-3.5 bg-zinc-700/80" />
          <button
            type="button"
            tabIndex={toolbarOpen ? 0 : -1}
            onClick={handleSpeak}
            className={TB45}
            title={t('overlay.playSentenceTitle')}
            aria-label={t('overlay.playSentenceTitle')}
          >
            <Volume1 size={14} />
          </button>
          {onReplaySlow && cue?.start != null && (
            <button
              type="button"
              tabIndex={toolbarOpen ? 0 : -1}
              onClick={(e) => { e.stopPropagation(); onReplaySlow(); }}
              className={TB50}
              title={t('player.slowBtnTitle', { speed: `${SLOW_REPLAY_RATE}×` })}
              aria-label={t('player.slowBtnTitle', { speed: `${SLOW_REPLAY_RATE}×` })}
            >
              <Timer size={14} />
            </button>
          )}
          {/* The prototype's order: listen, slow, shadow, save-line, copy,
              explain, know-the-rest. Mic sits before the Quote it used to
              follow — shadowing is speaking the line, saving it is the other
              direction. */}
          <button
            type="button"
            tabIndex={toolbarOpen ? 0 : -1}
            onClick={(e) => { e.stopPropagation(); setShadowingOpen(true); }}
            className={TB45}
            title={t('shadow.btnTitle')}
            aria-label={t('shadow.btnTitle')}
          >
            <Mic size={14} />
          </button>
          {!reading && targetSentence.trim() && (
            <button
              type="button"
              tabIndex={toolbarOpen ? 0 : -1}
              onClick={(e) => {
                e.stopPropagation();
                // Same guard as `handleSaveToken`: a second click while the
                // capture is in flight would queue a duplicate card, and the
                // hover state must be cleared so the captured frame is clean.
                if (capturing) return;
                clearLookup();
                setIsHovered(false);
                /**
                 * La tarjeta de FRASE también lleva su significado: la segunda
                 * línea que ya está en pantalla (la nativa de la plataforma, o
                 * la traducción) es su `gloss`. Sin esto la nota se guardaba con
                 * el campo del significado VACÍO aunque la traducción estuviera
                 * delante — medido en vivo: `Front/Sentence` con la frase y
                 * `Back` en blanco.
                 */
                const sentenceGloss = nativeLine.trim() && nativeLine.trim() !== targetSentence.trim()
                  ? nativeLine.trim()
                  : undefined;
                void onSaveCard(undefined, targetSentence, undefined, sentenceGloss, sentenceGloss, true);
              }}
              className={TB50}
              title={t('player.saveLineTitle')}
              aria-label={t('player.saveLine')}
            >
              <Quote size={14} />
            </button>
          )}
          <button
            type="button"
            tabIndex={toolbarOpen ? 0 : -1}
            onClick={handleCopy}
            className={TB45}
            title={t('overlay.copySentenceTitle')}
            aria-label={t('overlay.copySentenceTitle')}
          >
            {copied ? <Check size={14} className="text-emerald-400 kvl-check-pop" /> : <Copy size={14} />}
          </button>
          {explainReady && onExplain && (
            <button
              type="button"
              tabIndex={toolbarOpen ? 0 : -1}
              onClick={(e) => { e.stopPropagation(); onExplain(); }}
              className="w-7 h-7 flex items-center justify-center text-indigo-300 hover:text-white hover:bg-white/[0.08] rounded-full kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45"
              title={t('explain.action')}
              aria-label={t('explain.action')}
            >
              {/* Same ✦ the transcript rail's action wears. */}
              <Sparkles size={14} />
            </button>
          )}
          {newKeys.length > 0 && (
            <button
              type="button"
              tabIndex={toolbarOpen ? 0 : -1}
              onClick={markRestKnown}
              className="h-7 px-2 flex items-center gap-1 text-zinc-300 hover:text-white hover:bg-white/[0.08] rounded-full text-[12px] font-medium tabular-nums kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45"
              title={newKeys.length === 1 ? t('ovl.knowRestOne') : t('ovl.knowRest', { n: newKeys.length })}
              aria-label={newKeys.length === 1 ? t('ovl.knowRestOne') : t('ovl.knowRest', { n: newKeys.length })}
            >
              <ListChecks size={14} /> {newKeys.length}
            </button>
          )}
          <div className="w-px h-3.5 bg-zinc-700/80" />
          <span className="text-[11px] text-zinc-500 px-2 hidden sm:flex items-center gap-1">
            <kbd className={kbd}>{t('ovl.kbdAltScroll')}</kbd>
            <span>{t('ovl.splitExpr')}</span>
            <span className="text-zinc-600">·</span>
            <kbd className={kbd}>{t('ovl.kbdShiftClick')}</kbd>
            <span>{t('ovl.freeSelect')}</span>
          </span>
        </div>

        {/* Subtitle text. MOCK FIDELITY: the plate is INTRINSIC
            (`w-fit max-w-full`) — its width is the longer of the primary and
            the translation line, never the player's width. A `w-full` plate
            paints a black band across the video for a one-word cue, fires
            hover on empty video and pins `align: left` text to the screen
            edge. The children take 100% of THAT intrinsic width so
            `text-align` aligns the shorter line against the longer one. */}
        <div
          className={`w-fit max-w-full rounded-2xl px-5 py-2.5 transition-[transform,background-color,box-shadow] duration-200 cursor-pointer ${
            learning ? 'ring-1 ring-white/[0.14]' : ''
          }`}
          // Stable hook for the shared overlay geometry (`overlay-geometry.ts`):
          // StudyBar, these corner icons and the E2E map all measure THIS box
          // (the text plate). The hover zone above also wraps the toolbars, so
          // measuring it would push the bar far too high.
          data-kivara-caption-box="true"
          {...markContainerAttrs(newMarks, oneNewOnPlate)}
          style={{
            // Scales with the player like the native captions do (the
            // prototype clamps against a 960 px reference width): on a big
            // player the configured size stands, on a small one the plate
            // shrinks so a long cue still fits. `cqw` resolves against the
            // video host, which is exactly the player's box
            // (`container-type: inline-size`, ShadowHost.mount).
            fontSize: `min(${fontSize}px, ${(fontSize / 9.6).toFixed(2)}cqw)`,
            color: subtitleStyles.color,
            backgroundColor: `rgba(${rgb}, ${learning ? hoverBgOpacity : bgOpacity})`,
            fontWeight: subtitleStyles.fontWeight,
            textAlign: plateAlign,
            // `pre-line` whenever the normalized text still carries a break —
            // with `keepNativeLineBreaks` on, and also when one survived
            // because it starts a second speaker (see normalizeCaptionText):
            // without it the browser collapses that break and the two turns
            // read as one sentence again.
            whiteSpace: sourceText.includes('\n') ? 'pre-line' : undefined,
            fontFamily: 'var(--kvl-font-sans)',
            textShadow,
            transform: learning ? 'scale(1.025)' : 'scale(1)',
            // The prototype's own hover shadow, verbatim: the plate lifts with
            // one soft, low shadow (`0 16px 36px -8px rgba(0,0,0,0.72)`); ours
            // had invented a two-layer one.
            boxShadow: learning ? '0 16px 36px -8px rgba(0, 0, 0, 0.72)' : 'none',
            // PR #173: cero backdrop-filter sobre el <video> DRM — la
            // legibilidad la dan hoverBgOpacity + boxShadow.
          }}
        >
          {reading ? (
            <span key={sourceText} className={CUE_FADE} style={blurText(listenHide)}>{sourceText}</span>
          ) : (
            <span key={sourceText} className={CUE_FADE} style={blurText(listenHide)}>
              {tokens.map((tok, i) => {
                // Non-speech: a description ([door slams]), a speaker tag
                // (JOHN:) or music (♪ … ♪). It is SEEN — dimmed, exactly like
                // the prototype — but it is not vocabulary: no status mark, no
                // card, no hover, no keyboard stop, never saved.
                if (tok.note) return <span key={`${tok.key}${i}`} data-note className="opacity-60">{tok.text}</span>;
                // Pure punctuation: plain text, no mark, no card.
                if (tok.kind === 'punct') return <React.Fragment key={`${tok.key}${i}`}>{tok.text}</React.Fragment>;
                const inSelection = !!selection
                  && i >= Math.min(selection.a, selection.b)
                  && i <= Math.max(selection.a, selection.b);
                // Pure numbers stay part of the line's text (selection, box
                // map, phrase saves) with their token index, but they are
                // never vocabulary: no card, no mark, no keyboard stop.
                if (tok.kind === 'number') {
                  return (
                    <span
                      key={`${tok.key}${i}`}
                      data-tok-idx={i}
                      className={`rounded px-0.5 ${inSelection ? 'bg-indigo-500/35' : ''}`}
                    >
                      {tok.text}
                    </span>
                  );
                }
                // Proper nouns the dictionary does not know are text, not
                // vocabulary: no card, no keyboard stop, never saved as a word.
                if (tok.kind === 'ignored') {
                  return (
                    <span
                      key={`${tok.key}${i}`}
                      data-proper
                      className={`rounded px-0.5 ${inSelection ? 'bg-indigo-500/35' : ''}`}
                    >
                      {tok.text}
                    </span>
                  );
                }
                const isTokHovered = hoveredKey === tok.key && hoveredIdx === i;
                // The Anki cache of the profile (F5) adds to the pre-fetched
                // saved words: either way, an Anki word is not saved twice.
                const studyKey = tok.lemma ?? tok.key;
                // Both caches are lemma-keyed now (ANKI_SAVED_WORDS reads the
                // kivara::lemma tag; recordCardSaved stores the identity key),
                // so an inflected form inherits the lemma's saved state.
                const isSaved = savedTokens.has(studyKey.toLowerCase()) || !!study?.inAnki(studyKey);
                const isQueued = !isSaved && (
                  queuedKeys.has(normalizeStatusKey(studyKey))
                  || queuedKeys.has(normalizeStatusKey(tok.key))
                );
                const mark = markOf(tok, study?.statusOf);
                // The status mark draws the underline; here only hover,
                // selection and the saved/learned accents.
                const stateCls = inSelection
                  ? 'bg-indigo-500/35 ring-1 ring-indigo-300/60'
                  : isTokHovered
                  ? '!text-white bg-indigo-600 shadow-[0_2px_8px_rgba(99,102,241,0.45)]'
                  : 'hover:bg-white/10';
                // MOCK FIDELITY: the prototype's token carries ONLY the
                // status mark (CSS .kvl-tok[data-ws]) plus the hover/selection
                // accent. A green "saved" border, a check glyph and a violet
                // proper-noun underline were invented here and made the marks
                // look different from the transcript's — removed.
                const parentForSplit = tok.kind !== 'mwe' ? findParentMWE(tok.key) : null;
                const wheelable = tok.kind === 'mwe' || !!parentForSplit;
                const handleWheel = (e: React.WheelEvent) => {
                  if (!wheelable || !e.altKey) return;
                  e.stopPropagation(); // the page scroll is cancelled natively (subsRef)
                  if (e.deltaY > 0 && (tok.kind === 'mwe' || parentForSplit === altExpandedKey)) {
                    const key = tok.kind === 'mwe' ? tok.key : parentForSplit!;
                    setExpandedMWEs((prev) => {
                      const next = new Set(prev);
                      next.add(key);
                      return next;
                    });
                  } else if (e.deltaY < 0 && parentForSplit) {
                    setExpandedMWEs((prev) => {
                      const next = new Set(prev);
                      next.delete(parentForSplit);
                      return next;
                    });
                    setAltExpandedKey(null);
                    setHoveredKey(null);
                  }
                };
                return (
                  <span
                    key={`${tok.key}${i}`}
                    className="relative inline-block"
                    // Escape inside the card: focus goes back to the word.
                    onKeyDownCapture={(e) => {
                      if (e.key === 'Escape' && !(e.target as HTMLElement).hasAttribute('data-tok-idx')) focusWord(i);
                    }}
                    onBlur={(e) => {
                      const root = e.currentTarget.getRootNode() as ParentNode;
                      // Who holds the focus now, as the prototype reads it:
                      // `relatedTarget` only. The old `?? activeElement` fallback
                      // was the second half of the owner's bug — a blur that
                      // carries no relatedTarget (a programmatic blur, or the
                      // focus landing on <body>) found `activeElement` still
                      // pointing at the WORD, `contains(word)` answered "inside"
                      // and the card stayed on screen. `contains(null) === false`
                      // in the mock, so the safe reading is to close.
                      const related = (e.relatedTarget as Node | null) ?? null;
                      if (related && e.currentTarget.contains(related)) return;
                      // The card is portaled into the boundary, OUTSIDE this
                      // wrapper's DOM subtree, so `contains` cannot see it:
                      // focus on "Guardar" looked like "the user left" and the
                      // card closed (and the video resumed) under their hands.
                      const dialog = root.querySelector?.('[role="dialog"]') ?? null;
                      if (related && dialog && dialog.contains(related)) return;
                      if (focusOpenRef.current !== i) return;
                      focusOpenRef.current = null;
                      if (hoveredIdx === i) handleTokenLeave();
                    }}
                  >
                    <span
                      onMouseEnter={() => handleTokenEnter(tok.key, i)}
                      onMouseLeave={handleTokenLeave}
                      onFocus={() => {
                        setRovingIdx(i);
                        focusOpenRef.current = i;
                        handleTokenEnter(tok.key, i);
                      }}
                      onKeyDown={(e) => handleTokenKey(e, i, tok.key)}
                      data-tok-idx={i}
                      tabIndex={!capturing && i === tabStop ? 0 : -1}
                      role="button"
                      aria-haspopup="dialog"
                      aria-expanded={isTokHovered && !selection}
                      onWheel={handleWheel}
                      data-wheelable={wheelable || undefined}
                      data-active={isTokHovered || inSelection || undefined}
                      {...markAttrs(mark)}
                      onMouseDown={(e) => {
                        if (e.shiftKey) e.preventDefault(); // no native text highlight
                      }}
                      onClick={(e) => {
                        if (e.shiftKey) {
                          e.preventDefault();
                          setSelection((prev) => (prev ? { a: prev.a, b: i } : { a: i, b: i }));
                          setHoveredKey(null);
                        } else {
                          setSelection(null);
                        }
                      }}
                      className={`kvl-tok rounded px-0.5 transition-colors duration-150 cursor-help outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45 ${stateCls}`}
                    >
                      {tok.text}
                    </span>
                    {isTokHovered && !selection && portalBoundary && createPortal(
                      <WordPopover
                        cardTheme={cardTheme}
                        visible
                        anchorIndex={i}
                        portalContainer={portalBoundary}
                        onMouseEnter={() => handleTokenEnter(tok.key, i)}
                        onMouseLeave={handleTokenLeave}
                        token={tok.text}
                        lookupToken={tok.lookupKey ?? tok.key}
                        target={tokenTargets[i]}
                        sentence={targetSentence}
                        sourceLang={cueLanguage}
                        nativeHint={nativeLine.trim() && nativeLine.trim() !== targetSentence.trim() ? nativeLine.trim() : undefined}
                        nativeHintKind={nativeAltText ? 'native-track' : 'machine-translation'}
                        languageMismatch={languageMismatch ?? undefined}
                        includeAi={includeAi}
                        kind={tok.kind}
                        mweKind={tok.mweKind}
                        lemma={tok.lemma}
                        isExpanded={expandedMWEs.has(tok.key)}
                        isSaved={isSaved}
                        isQueued={isQueued}
                        parentMWE={parentMWEForToken(tok.kind, tok.key)}
                        onClose={() => {
                          focusWord(i);
                          clearLookup();
                        }}
                        onToggleExpand={() => toggleExpandMWE(tok.key)}
                        onRejoinParent={(parent) => {
                          setExpandedMWEs((prev) => {
                            const next = new Set(prev);
                            next.delete(parent);
                            return next;
                          });
                          setHoveredKey(null);
                        }}
                        onSave={(e, value, gloss, glossSource, decision) => {
                          e.stopPropagation();
                          void handleSaveToken(value, lineForToken(i), gloss, 'word', glossSource, tokenTargets[i], decision);
                        }}
                        onSeeInAnki={onSeeInAnki
                          ? (e) => { e.stopPropagation(); onSeeInAnki(tok.key); }
                          : undefined}
                        onAddContext={onAddContext
                          ? (e) => {
                            e.stopPropagation();
                            onAddContext(tok.key, targetSentence, cardKindOf(tok.text), lineForToken(i));
                          }
                          : undefined}
                        status={study && tok.kind !== 'proper-noun-known' ? (mark.status ?? 'new') : undefined}
                        statusDetail={study && tok.kind !== 'proper-noun-known' ? study.detailOf(studyKey) : undefined}
                        onStatusChange={study && tok.kind !== 'proper-noun-known'
                          ? (status) => study.setStatus(studyKey, status)
                          : undefined}
                        onStatusClear={study && tok.kind !== 'proper-noun-known'
                          ? () => study.setStatus(studyKey, null)
                          : undefined}
                      />,
                      portalBoundary,
                    )}
                  </span>
                );
              })}
            </span>
          )}

          {/* Translation: visible, blurred until hover, or hidden — the same
              study setting as the transcript. Listen-first also waits for the pause.
              ONE paragraph, exactly like the prototype's `{native}`: the same
              `kvl-cue-fade` on the cue, the file's breaks only with
              `keepNativeLineBreaks`, and the SAME alignment expression the plate
              uses above — the mock gives both lines one setting, so the
              translation can never sit off-centre under a left-aligned primary.
              `data-kivara-dual` lets the e2e suite read this line through the
              host's published box map (the root is closed); inert in production.
              While the line is still in flight the row is held (a blank glyph),
              so the answer changes text, never the layout. */}
          {dualVisible && translationVisible && (
            <div
              /**
               * ONE deliberate exception to the prototype, and it is FORCED by
               * our own accessibility gate (measured twice in CI, run
               * 48938466893 and 48939382560):
               *
               *   color-contrast (serious) — `.text-zinc-200/85` insufficient
               *   contrast 2.82 (foreground #555558) for 18.6px/400.
               *   Expected 4.5:1.  → a11y.spec.ts:135 and
               *   netflix-popovers.spec.ts:160 both went red.
               *
               * The prototype replays `kvl-cue-fade` here, and that animation
               * OPENS AT `opacity: 0.42`: mid-flight this dimmed second line is
               * 2.82:1, below AA. The line still arrives with its own
               * `transition-opacity`, and the plate above it carries the cue
               * fade; everything else (classes, ink, alignment, blur, one
               * paragraph per cue) is the prototype's.
               */
              data-kivara-dual=""
              data-kivara-dual-pending={dualPending ? '' : undefined}
              className="mt-1 w-full text-[0.62em] font-normal tracking-[-0.005em] leading-snug transition-opacity duration-300 overflow-hidden max-h-20 opacity-100"
              style={{
                // The prototype's rule, literally: the file's own breaks survive
                // only with `keepNativeLineBreaks`. A turn break can survive even
                // with it off (see normalizeCaptionText) — without `pre-line` the
                // browser collapses it and two speakers read as one.
                whiteSpace: keepBreaks || nativeLine.includes('\n') ? 'pre-line' : undefined,
                textAlign: plateAlign,
                ...blurText(listenHide || (translation === 'blur' && !isHovered && !peek)),
              }}
            >
              {/* `text-zinc-200/85`, the prototype's own ink for this line. */}
              <span
                aria-hidden={nativeLine.trim() ? undefined : true}
                className="text-zinc-200/85"
              >
                {nativeLine.trim() ? nativeLine : '\u00a0'}
              </span>
            </div>
          )}
        </div>
      </div>
      </div>
    </>
  );

  function parentMWEForToken(kind: string, key: string): string | null {
    return kind !== 'mwe' ? findParentMWE(key) : null;
  }

  function rejoinAllMWEs() {
    setExpandedMWEs(new Set());
    setHoveredKey(null);
  }
}

/** Clipboard with a legacy fallback; false when nothing could copy. */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* permission denied or no focus: try the fallback */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}
