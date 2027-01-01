import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { t, currentLocale } from '../../shared/i18n';
import { createPortal } from 'react-dom';
import { Toaster, toast } from 'sonner';
import { sendMessage } from 'webext-bridge/content-script';
import { SidePanel, preparePanelTab } from './SidePanel';
import { SubtitleOverlay } from './SubtitleOverlay';
import { CaptureOverlay, type CaptureAudio, type CaptureView } from './CaptureOverlay';
import { applyCleanupCss, applyOwnedBarCss, wakeNativeRow } from './cleanup-css';
import { usePointerIdleOverPlayer } from './pointer-idle';
import { playSound } from '../../ui/sounds';
import { Eye, Pause, RotateCcw } from '../../ui/icons';
import { useKivaraStore } from '../../shared/use-kivara-store';
import { requestedPanelTab } from './panel-message';
import { captureBestFrame, captureFrame, hasEncryptedMediaKeys } from '../capture/frame';
import { comboFromEvent, normalizeCombo, readManifestCombos } from '../../shared/shortcuts';
import { resolveCardTheme } from '../../shared/card-theme';
import { tokenizeSentence } from '../nlp/tokenize';
import { remapTargetToSentence } from '../nlp/lexical-target';
import { remapDecisionToSentence } from '../../shared/context-decision';
import { isSavedToken, oneNewLineIndices } from './line-marks';
import { isPending, useRecentCards } from '../../app/components/tabs/recent-cards-store';
import { dbgOnce } from '../../shared/logger';
import { focusInsideKivaraZone, getShadowRoot, overKivaraZone } from '../shadow-host';
import { PortalContainerProvider, usePortalContainer } from '../../ui/portal';
import { TooltipHost } from './TooltipHost';
import { eventPathIsEditable } from '../utils/keyboard';
import type {
  AnkiBrowseResponse,
  AudioClipResponse,
  CreateCardKind,
  CreateCardRequest,
  CreateCardResponse,
  CueAlign,
  ContextDecision,
  FieldSource,
  LexicalTarget,
  NativeHintKind,
  TranslateResponse,
} from '../../shared/types';
import type { SubtitleSource } from '../platform-adapters/types';
import { getActiveTrackCues, getTrackByLanguage, onTrack } from '../platform-adapters/intercepted-bus';
import { buildPreviewData } from '../../shared/preview-data';
import { buildCardTags, cardSourceFromMedia, newCardId } from '../../shared/cards';
import { buildIdentityNoteQuery } from '../../shared/anki-search';
import { wordIdentity, isPhraseLevelSave, normalizeContextGloss } from '../../shared/word-identity';
import { createSaveGate } from './save-gate';
import { applySavedScene, captureAnchor, episodeLineScene, sceneIdentity, sceneSurface, shouldEnsureLiveAudioAnchor, type SubtitleAudioAnchor } from './save-scene';
import { normalizeAnkiMapping } from '../../shared/anki-model';
import { resolvePlayerRoot, shouldRenderFloatingStudyBar, shouldUseOwnedPlayerBar, useNativeBarSlot } from './native-bar-slot';
import { bridgeSelector } from './player-controls';
import { PlayerBar } from './PlayerBar';
import { PlayerTopBar } from './PlayerTopBar';
import { PlayerSkipPrompt } from './PlayerSkipPrompt';
import { combineControlsVisibility, OWNED_BAR_NOMINAL_HEIGHT_PX, toBox, type OverlayBox } from './overlay-geometry';
import { SlideColumn } from './SlideColumn';
import { requestSwitchFocus } from './column-switch-focus';
import { lemmaCandidates } from '../nlp/lemma';
import { mweLemmaCandidates } from '../nlp/mwe-lemma';
import { lookupDictionary } from '../nlp/dictionary';
import { resolveContextGloss } from '../resolve-context-gloss';
import { sentencePosHint } from '../../shared/pos-hint';
import { recordCardSaved, useWordStudy, type StudyBinding } from './study';
import {
  addSceneToNote, CARD_SAVED_EVENT, CARD_UNDONE_EVENT, cardKindOf, OPEN_CARDS_EVENT, showCardSaved, showCardSaveError,
  showCardReused, withAudioHint, type SceneMedia,
} from './save-actions';
import { OPEN_CARD_EDITOR_EVENT } from './card-editor-event';
import { useEpisode } from './useEpisode';
import { useNoCueNotice } from './no-cues-notice';
import { detectTrackLanguage, isLanguageMismatch } from './cue-language';
import { cueIndexAt, readPlaybackTimeMs, useStudyPlayback } from './useStudyPlayback';
import { buildCueRequestFields } from './save-request';
import { playWithinDeadline, waitForVideoTime } from './media-wait';
import { SLOW_REPLAY_RATE } from '../platform-adapters/playback';
import { TranscriptRail, type NativeLineCue } from './TranscriptRail';
import { StudyBar } from './StudyBar';
import { SessionHarvestCard } from './SessionHarvestCard';
import { buildEpisodeVocabulary } from './EpisodeWords';
import {
  applyColumnsCss, computeColumnLayout, computeColumnVisibility, RAIL_WIDTH_PX, PANEL_WIDTH_PX,
} from './columns-css';
import { railOpenStore, railViewStore } from './ui-state';
import { useChromeLocal } from '../../ui/hooks/useChromeLocal';
import { aiConfigured } from '../../shared/ai-configured';
import { createAiPort } from './ai-port';
import { coalesceTranslation, readTranslation, rememberTranslation } from './translation-cache';
import { cueTranslationText, prefetchWindowStart, warmCueTranslation } from './cue-lines';
import { resolveAiCueForSentence, useSubtitleAiLookahead } from './ai-lookahead';
import { alignAiBlockForSave } from './ai-view';
import { findSubtitleAiHint } from '../../shared/subtitle-ai';

/** Both names Chromium needs (`webkit` is still required in some builds). */
const FULLSCREEN_EVENTS = ['fullscreenchange', 'webkitfullscreenchange'] as const;
/** Said whenever a capture fails; repeated on every failure path. */
const CAPTURE_FAILED = 'app.frameCaptureFailed';

/**
 * Find the Anki field name (key in fieldSources) currently mapped to the
 * `frame` source. Used by the Alt+V recapture handler to patch the right
 * field on the existing note.
 */
function findFrameFieldName(
  fieldSources: Record<string, FieldSource>,
): string | undefined {
  return Object.entries(fieldSources ?? {}).find(
    ([, source]) => source === 'frame',
  )?.[0];
}

interface ActiveCue {
  id: string;
  text: string;
  start?: number;
  end?: number;
  language?: string;
  align?: CueAlign;
}

interface AppProps {
  adapter: SubtitleSource | null;
  videoElement: HTMLVideoElement | null;
  videoOverlayRoot?: HTMLElement | null;
  /**
   * The portal container of the VIDEO shadow root (shadow-host.ts). The
   * overlay subtree is portaled out of the panel's provider scope, so it
   * re-provides this: a portal opened INSIDE the overlay (InfoHint hint,
   * dialog) must land in the video host's root — which rides with the host
   * when fullscreen-overlay-core re-parents it — not in the panel's
   * container.
   */
  videoPortalContainer?: HTMLElement | null;
}

/**
 * Manifest commands that respect the store's `enabled` toggle.
 *
 * Module-level: the review caught `repeat_phrase` (a legacy alias of
 * `repeat_cue`) left OUT of the gate while its `case` was still in the
 * switch — a `repeat_phrase` message could seek the video with the
 * extension off. To retire the alias means deleting the `case` AND this
 * entry together.
 *
 * `toggle_panel` is intentionally exempt (Alt+K is the same click path a
 * user takes to open preferences), and `show_translation` is gated too
 * even though its case is a no-op today, so a future implementation
 * cannot bypass the toggle.
 */
const RUN_COMMAND_GATE: ReadonlySet<string> = new Set([
  'save_word', 'save_word_alt',
  'toggle_subtitles', 'repeat_cue', 'repeat_phrase',
  'recapture_frame', 'show_translation',
]);

/**
 * One identity computation for every surface in the content script — save,
 * "see in Anki", "add this scene". Reuses the dictionary/lemmatizer/MWE data
 * this side already owns; the result is passed to the background as
 * `identityKey` + `surface`.
 */
function identityFor(token: string, lang: string, kind?: CreateCardKind) {
  const cardKind = kind ?? cardKindOf(token);
  const entry = lookupDictionary(token, lang);
  return wordIdentity({
    token,
    lang,
    kind: cardKind,
    dictionaryLemma: entry?.lemmaOf,
    lemmaCandidates: cardKind === 'expression'
      ? mweLemmaCandidates(token)
      : lemmaCandidates(token),
  });
}

/**
 * Build the initial SET of manifest-command combos that the in-page handler
 * must NOT re-handle (they arrive from the SW as RUN_COMMAND). Called lazily
 * once per App mount. Shares the source of truth with the shortcut editor,
 * which must refuse the same chords — see `readManifestCombos`.
 *
 * Reads BOTH `default` AND `mac` from `suggested_key`: a manifest ships
 * per-platform variants (`{ default: 'Ctrl+Shift+S', mac:
 * 'Command+Shift+S' }`). Only-default left a Mac machine with `Meta+Shift+S`
 * absent from the set during cold-start — a save could double-fire before
 * GET_COMMANDS repopulated it.
 */
function buildManifestCommandSet(): Set<string> {
  return new Set(readManifestCombos());
}

/**
 * Why the video is stopped, on the video itself (prototype parity).
 *
 * Two different pauses, two different shapes: an end-of-cue auto-pause is a
 * BUTTON that continues from the same line (`player.pausedEndHint` names the
 * click AND Alt+R), while a pause Kivara took to let you read a word is a
 * passive pill — it ends by itself when the lookup ends, so it must not look
 * clickable.
 */
export function StudyPausedPill({
  atCueEnd,
  lookupPaused,
  peekActive,
  flash,
  onResume,
}: {
  atCueEnd: boolean;
  lookupPaused: boolean;
  /** Alt+W is down: the translation is showing through. */
  peekActive: boolean;
  /**
   * The prototype's cue-nav HUD: the label of the action just taken (`−10 s`,
   * the previous line, the new speed…), on screen for 900 ms. It outranks the
   * end-of-cue banner exactly as the mock has it (`!cueFlash` gates the
   * banner, `autoPaused || cueFlash` paints the pill).
   */
  flash?: string | null;
  onResume: () => void;
}) {
  // The prototype's own indicator for the hold-to-peek key (`peek.active`): the
  // user must be able to tell «the line is hidden by me» from «by the mode».
  if (peekActive) {
    return (
      <div
        data-chrome=""
        data-kvl-peek-pill=""
        className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 z-30 kvl-control-text kvl-cinema-pill kvl-pop-down-center flex items-center gap-1.5 text-zinc-100 text-[12px] font-semibold px-3.5 h-8 rounded-full"
      >
        <Eye size={13} className="text-indigo-300" aria-hidden="true" />
        {t('peek.active')}
      </div>
    );
  }
  if (flash) {
    return (
      <div
        key={flash}
        data-chrome=""
        data-kvl-cue-nav=""
        className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 z-30 kvl-control-text kvl-cinema-pill kvl-pop-down-center flex items-center gap-1.5 text-zinc-100 text-[12px] font-semibold px-3.5 h-8 rounded-full"
      >
        <RotateCcw size={12} className="text-indigo-300" aria-hidden="true" />
        <span>{flash}</span>
      </div>
    );
  }
  if (atCueEnd) {
    return (
      <button
        type="button"
        data-chrome
        onClick={onResume}
        className="pointer-events-auto absolute top-4 left-1/2 -translate-x-1/2 z-30 kvl-control-text kvl-cinema-pill kvl-pop-down-center flex items-center gap-2 !border-indigo-400/40 text-zinc-100 hover:text-white hover:bg-white/[0.08] text-[12px] font-semibold px-3.5 h-8 rounded-full kvl-press"
      >
        <span className="w-2 h-2 rounded-full bg-indigo-400" aria-hidden="true" />
        {t('player.pausedEndHint')}
      </button>
    );
  }
  if (lookupPaused) {
    return (
      <div className="absolute top-4 left-1/2 -translate-x-1/2 z-30 flex items-center gap-1.5 bg-zinc-900/92 ring-1 ring-white/10 text-white/85 text-[11px] font-medium px-2.5 h-7 rounded-full shadow-lg pointer-events-none">
        <Pause size={11} weight="fill" className="text-indigo-300" aria-hidden="true" />
        {t('ovl.paused')}
      </div>
    );
  }
  return null;
}

/* ── Toasts over the VISIBLE video stage ──────────────────────────────────
 *
 * Sonner pins a top-center toaster to the viewport. Over a player that is not
 * the viewport (a letterboxed frame, a video shrunk by the study column,
 * YouTube theater mode, native fullscreen) that lands on the wrong half of the
 * screen. The anchor is derived from the video element's LIVE box, so every
 * layout the player can be in resolves without a per-platform case.
 *
 * `reservedRight` covers the platforms whose player the column CSS cannot
 * shrink (the columns then float OVER the video): the visible stage ends where
 * the docked column begins, not where the video does. When the platform did
 * accept the shrink the video's right edge already coincides with that line
 * and the min() is a no-op. The floating (popup) panel is not a column — it is
 * draggable and reserves nothing (columns-css.ts contract).
 */
export interface ToastAnchor {
  x: number;
  top: number;
}

/** Sonner's Toaster width (372 px) split in half — the clamp keeps it on screen. */
const TOAST_HALF_WIDTH_PX = 186;
const TOAST_EDGE_PX = 12;
/** Clearance from the player's top edge, below the site's own top chrome. */
const TOAST_STAGE_TOP_PX = 14;
const TOAST_MIN_TOP_PX = 56;
/** Native fullscreen has no page chrome left to clear. */
const TOAST_FULLSCREEN_TOP_PX = 18;
const TOAST_FALLBACK_TOP_PX = 58;

/**
 * Pure: the toaster's viewport anchor from the stage's box.
 *
 * Horizontal: the stage's centre, clamped so the toast never leaves the
 * viewport; a docked column that floats over the stage shortens its right
 * edge first. Vertical: 14 px below the picture's top, with the 56 px floor
 * that clears a site's top chrome — except in native fullscreen, where 18 px
 * is the whole margin available.
 */
function computeToastAnchor(input: {
  viewportWidth: number;
  stage: OverlayBox | null;
  reservedRight?: number;
  fullscreen?: boolean;
}): ToastAnchor {
  const { stage, reservedRight = 0, fullscreen = false } = input;
  const vw = Number.isFinite(input.viewportWidth) && input.viewportWidth > 0 ? input.viewportWidth : 0;
  const fallbackX = vw > 0 ? Math.round(vw / 2) : 640;
  if (!stage || !(stage.width > 0) || !(stage.height > 0)) {
    return { x: fallbackX, top: fullscreen ? TOAST_FULLSCREEN_TOP_PX : TOAST_FALLBACK_TOP_PX };
  }
  const rightEdge = reservedRight > 0 && vw > 0
    ? Math.min(stage.x + stage.width, vw - reservedRight)
    : stage.x + stage.width;
  const rawX = rightEdge > stage.x ? stage.x + (rightEdge - stage.x) / 2 : fallbackX;
  const halfToast = Math.min(TOAST_HALF_WIDTH_PX, Math.floor(Math.max(0, vw - 24) / 2));
  const minX = halfToast + TOAST_EDGE_PX;
  const maxX = vw - halfToast - TOAST_EDGE_PX;
  const x = vw > 0 && minX <= maxX
    ? Math.round(Math.max(minX, Math.min(maxX, rawX)))
    : Math.round(rawX);
  const top = fullscreen
    ? TOAST_FULLSCREEN_TOP_PX
    : Math.max(TOAST_MIN_TOP_PX, Math.round(stage.y + TOAST_STAGE_TOP_PX));
  return { x, top };
}

function nativeFullscreenActive(doc: Document | null): boolean {
  if (!doc) return false;
  return Boolean(doc.fullscreenElement
    ?? (doc as Document & { webkitFullscreenElement?: Element | null }).webkitFullscreenElement
    ?? null);
}

export interface StageToasterProps {
  /** The page's `<video>`; its live box is the visible stage. */
  video: HTMLVideoElement | null;
  theme: 'light' | 'dark';
  /** Width the open docked column (rail or panel) covers on the right, px. */
  reservedRight?: number;
}

/**
 * The one Toaster. Writes the stage anchor into `--kvl-toast-x` /
 * `--kvl-toast-top`; theme.css consumes them in `.kvl-stage-toaster`.
 */
export function StageToaster({ video, theme, reservedRight = 0 }: StageToasterProps) {
  const [anchor, setAnchor] = useState<ToastAnchor>(() => ({
    x: typeof window === 'undefined' ? 640 : Math.round(window.innerWidth / 2),
    top: TOAST_FALLBACK_TOP_PX,
  }));

  useLayoutEffect(() => {
    const doc = video?.ownerDocument ?? (typeof document === 'undefined' ? null : document);
    let frame: number | null = null;
    const compute = () => {
      frame = null;
      const rect = video?.getBoundingClientRect();
      const next = computeToastAnchor({
        viewportWidth: typeof window === 'undefined' ? 0 : window.innerWidth,
        stage: rect && rect.width > 0 && rect.height > 0 ? toBox(rect) : null,
        reservedRight,
        fullscreen: nativeFullscreenActive(doc),
      });
      setAnchor((prev) => (prev.x === next.x && prev.top === next.top ? prev : next));
    };
    // One recompute per frame: resize/scroll can fire in bursts and a setState
    // per event would re-render the whole App tree on every scroll tick.
    const schedule = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(compute);
    };

    // First paint reads the box synchronously; RO/resize/scroll only refine it.
    compute();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    if (observer && video) observer.observe(video);
    window.addEventListener('resize', schedule);
    // Capture: an inner scroller can move the video without a window scroll
    // event reaching the bubble phase.
    window.addEventListener('scroll', schedule, true);
    doc?.addEventListener(FULLSCREEN_EVENTS[0], schedule);
    doc?.addEventListener(FULLSCREEN_EVENTS[1], schedule);
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
      doc?.removeEventListener(FULLSCREEN_EVENTS[0], schedule);
      doc?.removeEventListener(FULLSCREEN_EVENTS[1], schedule);
    };
  }, [video, reservedRight]);

  return (
    <Toaster
      position="top-center"
      theme={theme}
      className={`${theme} kvl-stage-toaster`}
      style={{
        '--width': '372px',
        '--kvl-toast-x': `${anchor.x}px`,
        '--kvl-toast-top': `${anchor.top}px`,
      } as CSSProperties}
    />
  );
}

/** Owned here so a docked ⇄ floating switch never resets the open tab. */
type PanelTab = 'subtitles' | 'vocab' | 'cards' | 'settings';

export function App({ adapter, videoElement, videoOverlayRoot, videoPortalContainer }: AppProps) {
  const storeAnkiMapping = useKivaraStore((s) => s.ankiMapping);
  const ankiMapping = normalizeAnkiMapping(storeAnkiMapping);
  const {
    enabled,
    subtitlesVisible,
    panelOpen,
    isPopupMode,
    isDarkMode,
    mode,
    subtitleStyles,
    cleanup,
    study,
    ai,
    setPanelOpen,
    setIsPopupMode,
    setIsDarkMode,
    setSubtitleStyles,
    setAnkiMapping,
    setSubtitlesVisible,
    setStudy,
  } = useKivaraStore();

  // `auto` is resolved here, once, for the surfaces App owns. The overlays
  // receive a concrete dark/light class and never have to guess.
  const resolvedCardTheme = resolveCardTheme(subtitleStyles.cardTheme, isDarkMode);
  // ── Tooltips: one host, both shadow roots (TooltipHost.tsx) ──────────────
  // The panel tree lives in this host's closed root; the overlay subtrees are
  // portalled into the video host's root. A document-level listener cannot
  // see inside a closed root (the event target retargets to the host), so the
  // host needs both roots: an element entry is resolved to the ShadowRoot
  // that owns it, and the tooltip renders into that root's portal container so
  // the shadow stylesheet applies and the tip rides with its host into
  // fullscreen. Passing `document.body` (the no-provider fallback) is ignored
  // by the host — the page itself is never observed.
  const mainPortalContainer = usePortalContainer();
  const tooltipRoots = useMemo(
    () => [mainPortalContainer, videoPortalContainer].filter((root): root is HTMLElement => !!root),
    [mainPortalContainer, videoPortalContainer],
  );
  const [activeCue, setActiveCue] = useState<ActiveCue | null>(null);
  const [panelTab, setPanelTab] = useState<PanelTab>('cards');
  // "Adjust" on a saved-card toast opens the panel on the Cards tab; the tab
  // content (RecentCards) unfolds that row's editor and scrolls it into view.
  useEffect(() => {
    const onOpenEditor = () => {
      setPanelTab('cards');
      setPanelOpen(true);
    };
    window.addEventListener(OPEN_CARD_EDITOR_EVENT, onOpenEditor);
    return () => window.removeEventListener(OPEN_CARD_EDITOR_EVENT, onOpenEditor);
  }, [setPanelOpen]);
  // Expressions split by hand (Alt+wheel or the card) — the overlay renders
  // them, App owns the state so it survives a card unmount.
  const [expandedMWEs, setExpandedMWEs] = useState<Set<string>>(new Set());
  // Real playback state, for Listen-first (blur while the line sounds).
  const [playing, setPlaying] = useState(false);
  // Hold-to-peek (Alt+W): transient, in-memory, never persisted.
  const [peekActive, setPeekActive] = useState(false);
  const peekKeyRef = useRef<string | null>(null);
  // The capture layer's view, driven by the real save path below.
  const [captureView, setCaptureView] = useState<CaptureView | null>(null);
  const captureBusyRef = useRef(false);
  const captureClearTimer = useRef<number | null>(null);
  // Words already saved to the user's Anki deck — pre-fetched once per
  // video mount via the ANKI_SAVED_WORDS handler so subtitles show the
  // green "saved" highlight from the first frame (previously the prop
  // was never passed and every word started unsaved). Waits for the
  // persisted store to rehydrate first: reading deckName from a fresh
  // default would query the wrong (empty) deck. Results are cached per
  // deck so remounts on SPA navigation don't refetch 5000 notes.
  const [initialSavedWords, setInitialSavedWords] = useState<Set<string>>(new Set());
  const savedWordsCacheRef = useRef<Map<string, Set<string>>>(new Map());
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        // Wait for zustand-persist rehydration: before it completes the
        // store holds defaults (empty deckName) even when the user has
        // a deck configured.
        try {
          await (useKivaraStore.persist as unknown as { rehydrate?: () => Promise<void> }).rehydrate?.();
        } catch {
          // ignore — fall through with whatever state we have
        }
        const { ankiMapping, translate } = useKivaraStore.getState();
        const activeDeck = ankiMapping.decks?.[translate.sourceLang] ?? ankiMapping.deckName;
        if (!activeDeck) return;
        const cached = savedWordsCacheRef.current.get(activeDeck);
        if (cached) {
          if (!cancelled) setInitialSavedWords(cached);
          return;
        }
        const fieldName = Object.entries(ankiMapping.fieldSources ?? {}).find(
          ([, s]) => s === 'selection',
        )?.[0] ?? 'Front';
        const response = (await sendMessage(
          'ANKI_SAVED_WORDS',
          { deckName: activeDeck, fieldName },
          'background',
        )) as { words?: string[] } | undefined;
        if (!cancelled && Array.isArray(response?.words)) {
          const next = new Set(response.words.map((w) => String(w).toLowerCase()));
          savedWordsCacheRef.current.set(activeDeck, next);
          setInitialSavedWords(next);
        }
      } catch {
        // Anki unreachable — overlay simply starts with no highlights.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [videoElement]);
  // An undo took the word out of the deck: the per-deck cache must NOT serve
  // the stale Set on a remount, or the overlay would repaint the word as
  // saved. The overlay drops its own mark via the same event; this only
  // invalidates the fetch cache.
  useEffect(() => {
    const onCardUndone = (event: Event) => {
      const detail = (event as CustomEvent<{ token?: string; identityKey?: string }>).detail;
      // The deck no longer holds this word: drop it from the live set AND
      // the per-deck cache, so the rail and the overlay agree with Anki.
      const keys = [detail?.identityKey?.toLowerCase(), detail?.token?.toLowerCase()]
        .filter((k): k is string => !!k);
      if (keys.length) {
        setInitialSavedWords((prev) => {
          const next = new Set(prev);
          let changed = false;
          for (const k of keys) {
            if (next.delete(k)) changed = true;
          }
          return changed ? next : prev;
        });
      }
      savedWordsCacheRef.current.clear();
      // A `recapture_frame` hotkey must never patch a note we just undid.
      lastSavedNoteRef.current = null;
    };
    window.addEventListener(CARD_UNDONE_EVENT, onCardUndone);
    return () => window.removeEventListener(CARD_UNDONE_EVENT, onCardUndone);
  }, []);
  // Mirror image for retries: a retry that created the note announces it
  // (CARD_SAVED_EVENT), so the live set and the per-deck cache gain the word
  // at once — otherwise the next mount re-fetches and the rail/overlay
  // disagree with Anki until then. The overlay paints via the same event.
  useEffect(() => {
    const onCardSaved = (event: Event) => {
      const detail = (event as CustomEvent<{ token?: string; identityKey?: string; noteId?: number }>).detail;
      const keys = [detail?.identityKey?.toLowerCase(), detail?.token?.toLowerCase()]
        .filter((k): k is string => !!k);
      if (!keys.length) return;
      // Alt+V after a retry: the note this retry created becomes the
      // recapture target, exactly like a fresh save's (lastSavedNoteRef).
      if (detail?.noteId != null) {
        lastSavedNoteRef.current = {
          noteId: detail.noteId,
          fieldName: findFrameFieldName(useKivaraStore.getState().ankiMapping.fieldSources) ?? null,
        };
      }
      setInitialSavedWords((prev) => {
        if (keys.every((k) => prev.has(k))) return prev;
        const next = new Set(prev);
        for (const k of keys) next.add(k);
        return next;
      });
      // F5 sync: a retry-created note flips the study state to learning /
      // in-Anki right now (VocabTab, EpisodeWords, status marks) — keyed by
      // the CUE language, the language the card was saved for.
      recordCardSaved(cueLanguageRef.current, detail.identityKey ?? detail.token ?? '');
      const deck = (useKivaraStore.getState().ankiMapping.decks?.[
        cueLanguageRef.current
      ] ?? useKivaraStore.getState().ankiMapping.deckName) || '';
      const cached = savedWordsCacheRef.current.get(deck);
      if (cached) {
        for (const k of keys) cached.add(k);
      }
    };
    window.addEventListener(CARD_SAVED_EVENT, onCardSaved);
    return () => window.removeEventListener(CARD_SAVED_EVENT, onCardSaved);
  }, []);
  // Tier 1.2: tracks the most recently saved Anki note so the
  // `recapture_frame` hotkey can patch its frame field in-place.
  const lastSavedNoteRef = useRef<{
    noteId: number;
    fieldName: string | null;
  } | null>(null);
  // The reused-note toast's "Add this scene" calls the existing add-context
  // handler. It is declared later in this component, so reach it via a ref to
  // avoid a useCallback dependency cycle (and the render-time TDZ).
  const addContextRef = useRef<((token: string, sentence: string, kind: CreateCardKind, cueLine?: number, pre?: { noteId?: number; sentence?: string; frame?: string; cueStart?: number; cueEnd?: number; videoTimeAtSave?: number; videoPausedAtSave?: boolean; savedAtWallClock?: number; identityKey?: string; surface?: string }) => Promise<void>) | null>(null);
  // "Create a card for THIS meaning" re-enters the save handler with
  // forceNewSense (a user click, so the new note's Undo is legitimate).
  // A click landing while another save runs is QUEUED, never lost.
  const senseGateRef = useRef(createSaveGate());
  const createSenseRef = useRef<((token: string, sentence: string, cueLine: number | undefined, gloss: string | undefined, pre?: {
    frame?: string; cueStart?: number; cueEnd?: number; sentence?: string; sentenceTranslation?: string;
    contextLines?: { prev?: string; next?: string }; videoTimeAtSave?: number; videoPausedAtSave?: boolean;
    savedAtWallClock?: number; identityKey?: string; surface?: string; pos?: string;
    contextGlossSource?: 'contextual' | 'local-default'; target?: LexicalTarget;
    decision?: ContextDecision; nativeHint?: string; nativeHintKind?: NativeHintKind;
  }) => Promise<CreateCardResponse>) | null>(null);
  // Native-language alt cue (e.g. native Spanish track running parallel to
  // the active English captions). Preferred as the dual-caption source over
  // a remote MT translation — see SubtitleOverlay for the priority chain.
  const [altCue, setAltCue] = useState<ActiveCue | null>(null);
  const [saveTick, setSaveTick] = useState<number | null>(null);
  const cueLanguageRef = useRef('en');
  // The playback position a `seeked` event landed on, in ms — a SEEK ANCHOR for
  // the translation prefetch. A seek does not wait for the adapter to publish
  // the destination cue, so resolving the prefetch window from the previous
  // active cue's start warmed the wrong six cues. Set on `seeked` and cleared
  // the next time the adapter announces a real cue change (playback).
  const seekAnchorRef = useRef<number | null>(null);
  // Same value as a state: the study profile follows the subtitle language, so
  // it must re-render when the track changes (the ref does not).
  const [cueLanguage, setCueLanguage] = useState('en');
  // Tracks whether we (not the user, not the platform) requested the current
  // pause. We only resume if we ourselves paused — otherwise we'd fight with
  // the platform's own buffer / focus-loss / ad-break pauses.
  const kivaraPausedRef = useRef(false);
  // Explicit pause ownership: only a pause Kivara requested for 'lookup' may
  // be undone by the hover-leave handler/watchdog. AutoPause, explain and
  // manual pauses have their own reasons and are never resumed by hover-out.
  const pauseOwnerRef = useRef<'none' | 'lookup' | 'auto-cue' | 'explain' | 'manual' | 'capture'>('none');
  // Most-recent hover-change request. Used by the resume watchdog so we don't
  // resume mid-flight if a new hover starts within a couple of ms.
  const hoverRevRef = useRef(0);
  // True while the cursor is over ANY part of the Kivara overlay (subtitle
  // box, popover, hover bridge). Driven by a global capture-phase
  // `mousemove` listener so we don't depend on React's onMouseLeave chain,
  // which on platforms like HBO Max can lose track when the popover paints
  // outside the parent's bounding box.
  const cursorOverKivaraRef = useRef(false);


  // Word status + level of the profile of the SUBTITLE language (F5): watching
// English captions uses the English profile even while another language is
// configured in Settings. `profileLangOf` folds `en-US` into `en`.
  const wordStudy = useWordStudy(cueLanguage);
  // One stable binding for SubtitleOverlay: the individual resolvers are
  // already memoised, so the overlay's memo does not recompute on every render.
  const studyBinding = useMemo<StudyBinding>(() => ({
    statusOf: wordStudy.statusOf,
    detailOf: wordStudy.detailOf,
    setStatus: wordStudy.setStatus,
    inAnki: wordStudy.inAnki,
    userStatusOf: wordStudy.userStatusOf,
  }), [wordStudy.statusOf, wordStudy.detailOf, wordStudy.setStatus, wordStudy.inAnki, wordStudy.userStatusOf]);

  // ── F6: the episode boundary, the study playback and the rail ────────────
  // The full track comes from the adapter v2 (already seeked to the current
  // platform's semantics); every jump below goes through `episode.controller`.
  const episode = useEpisode(adapter);
  // Point 2: with playback running and zero cues for ~5 s, say why it is blank.
  // The episode key is what makes a NEW empty episode re-arm the notice: same
  // element, new source = new episode on most platforms.
  const noCueNoticeRaw = useNoCueNotice(playing, episode.cues.length, 5_000, videoElement?.currentSrc ?? '');

  // ── Point 4: the track's language is not necessarily the learned one ────
  // The adapter's declaration (TTML xml:lang / VTT header / bus track) wins;
  // a detector over a long sample is the fallback; the learned language is
  // never used as a guess. A mismatch explains itself and stops the lookups.
  const learningLang = useKivaraStore((s) => s.translate.sourceLang || 'en');
  const trackLanguage = useMemo(
    () => detectTrackLanguage(episode.cues),
    [episode.cues],
  );
  const languageMismatch = useMemo(
    () => (isLanguageMismatch(trackLanguage, learningLang)
      ? { track: trackLanguage, learning: learningLang }
      : null),
    [trackLanguage, learningLang],
  );
  // With a track in another language there ARE cues: telling the user "no
  // subtitles are active" would be false, and the mismatch notice answers.
  const noCuesNotice = enabled && noCueNoticeRaw && !languageMismatch;
  // Multi-line A–B loop (cue indices), set from the rail with Shift+click on
  // two lines. Owned here because both the tick and the owned player bar read
  // it: the hook loops end → start, the bar paints the band.
  const [studyLoopRange, setStudyLoopRange] = useState<{ start: number; end: number } | null>(null);
  /**
   * The cue-nav HUD of the prototype: an action that changes what you hear
   * flashes its label over the video for 900 ms (mock `flashCue`).
   */
  const [cueFlash, setCueFlash] = useState<string | null>(null);
  const cueFlashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashCue = useCallback((label: string) => {
    if (cueFlashTimer.current) clearTimeout(cueFlashTimer.current);
    setCueFlash(label);
    cueFlashTimer.current = setTimeout(() => setCueFlash(null), 900);
  }, []);
  useEffect(() => () => {
    if (cueFlashTimer.current) clearTimeout(cueFlashTimer.current);
  }, []);

  const studyPlayback = useStudyPlayback({
    controller: episode.controller,
    cues: episode.cues,
    video: videoElement,
    pausedByKivara: kivaraPausedRef,
    pauseOwner: pauseOwnerRef,
    // PR #170: OFF is the strongest suspension — no loop, no auto-pause, no
    // rate — so switching the extension off leaves the video exactly as the
    // platform had it. A temporary capture only freezes playback; it keeps
    // the AutoPause held cue visible while the card saves.
    disabled: !enabled,
    capturing: captureView !== null,
    loopRange: studyLoopRange,
  });
  // Visible scene: while AutoPause/replaySlow holds the line, the exact held
  // cue wins over whatever the adapter race emits (null/gap/cue B).
  const displayCue: ActiveCue | null = studyPlayback.heldCue ?? activeCue;
  const railOpen = useChromeLocal(railOpenStore);
  const railView = useChromeLocal(railViewStore);
  // Latest study playback for the long-lived watchdog and key listeners.
  const studyPlaybackRef = useRef(studyPlayback);
  studyPlaybackRef.current = studyPlayback;
  useEffect(() => {
    if (studyPlayback.autoPaused) kivaraPausedRef.current = true;
  }, [studyPlayback.autoPaused]);

  // ── Session harvest: the end of the last cue ─────────────────────────────
  // The card is offered once the playhead crosses the last cue's end and stays
  // dismissed for that media identity. The clock is the one `useStudyPlayback`
  // already publishes — no second time source, no per-frame reads.
  const [harvestOpen, setHarvestOpen] = useState(false);
  const [harvestCreating, setHarvestCreating] = useState(false);
  const [harvestDismissedFor, setHarvestDismissedFor] = useState<string | null>(null);
  const episodeIdentity = useMemo(() => {
    const media = episode.media;
    if (media) {
      return [
        media.platform,
        media.series ?? media.title,
        media.season ?? '',
        media.episode ?? '',
        media.url,
      ].join('|');
    }
    return videoElement?.currentSrc ?? '';
  }, [episode.media, videoElement]);
  // A different episode is a different set of cue indices: the A–B range of
  // the previous one means nothing here.
  useEffect(() => {
    setStudyLoopRange(null);
  }, [episodeIdentity]);
  // The band the owned player bar paints: cue indices → video milliseconds.
  const loopRangeMs = useMemo(() => {
    if (!studyLoopRange) return null;
    const startCue = episode.cues[studyLoopRange.start];
    const endCue = episode.cues[studyLoopRange.end];
    return startCue && endCue ? { start: startCue.start, end: endCue.end } : null;
  }, [studyLoopRange, episode.cues]);
  const lastCue = episode.cues.length > 0 ? episode.cues[episode.cues.length - 1] : null;
  // Timeline markers: saved lines (emerald) and i+1 lines — exactly one
  // distinct new word (indigo). The rail computes its marks from the lemma
  // resolver; this pass uses the surface form so the BAR can show the same
  // story without importing the tokenizer into App.
  // Timeline i+1 and saved marks share the rail's exact rule: per-LEMMA new
  // status, minus words already queued for retry. The timeline never derives
  // them from a bare surface form, so a conjugated line marks the same in both
  // places.
  const recentCards = useRecentCards();
  const timelineTokens = useMemo(
    () => episode.cues.map((cue) => tokenizeSentence(cue.text, new Set(), cueLanguage)),
    [episode.cues, cueLanguage],
  );
  const timelineCues = useMemo(
    () => episode.cues.map((cue) => ({ start: cue.start, end: cue.end, text: cue.text })),
    [episode.cues],
  );
  const pendingLemmas = useMemo(() => new Set(
    recentCards
      .filter((card) => isPending(card) && (card.kind === 'word' || card.kind === 'expression'))
      .map((card) => (card.identityKey ?? card.word).toLowerCase()),
  ), [recentCards]);
  const iPlusOneCueIndices = useMemo(
    () => [...oneNewLineIndices(timelineTokens, studyBinding.statusOf, pendingLemmas)],
    [timelineTokens, studyBinding, pendingLemmas],
  );
  const savedCueIndices = useMemo(() => {
    const out: number[] = [];
    timelineTokens.forEach((tokens, index) => {
      if (tokens.some((token) => isSavedToken(token, initialSavedWords, studyBinding.inAnki))) {
        out.push(index);
      }
    });
    return out;
  }, [timelineTokens, initialSavedWords, studyBinding]);
  useEffect(() => {
    // A different episode gets its own harvest, even when the previous one was
    // dismissed at the end.
    setHarvestOpen(false);
  }, [episodeIdentity]);
  useEffect(() => {
    if (!enabled || !lastCue || !episodeIdentity) return;
    if (harvestDismissedFor === episodeIdentity) return;
    // Keep the harvest sheet closed while AutoPause still holds the last line;
    // it opens once the user resumes or leaves that pause.
    if (studyPlayback.autoPaused) return;
    const endMs = lastCue.end;
    const reached = () => readPlaybackTimeMs() >= endMs;
    if (reached()) {
      setHarvestOpen(true);
      return;
    }
    const handle = window.setInterval(() => {
      if (!reached()) return;
      window.clearInterval(handle);
      setHarvestOpen(true);
    }, 400);
    return () => window.clearInterval(handle);
  }, [enabled, lastCue, episodeIdentity, harvestDismissedFor, studyPlayback.autoPaused]);
  const closeHarvest = useCallback(() => {
    setHarvestCreating(false);
    setHarvestOpen(false);
    if (episodeIdentity) setHarvestDismissedFor(episodeIdentity);
  }, [episodeIdentity]);
  const replayHarvestEpisode = useCallback(() => {
    setHarvestOpen(false);
    studyPlaybackRef.current.seekCue(0);
  }, []);
  const harvestVocabulary = useMemo(
    () => (harvestOpen ? buildEpisodeVocabulary(episode.cues, cueLanguage) : []),
    [harvestOpen, episode.cues, cueLanguage],
  );
  // AI is wired to the F7 port: the explain action only appears when the user
  // configured a provider + key.
  const aiOn = aiConfigured(ai);
  const aiPort = useMemo(() => createAiPort(), []);
  // The overlay's ✦ opens the same explanation the rail renders. A tick (not
  // an index) lets the rail keep owning the open/close state, exactly as a
  // click on its own row does.
  const [explainTick, setExplainTick] = useState(0);
  const requestExplain = useCallback(() => {
    railViewStore.set('lines');
    railOpenStore.set(true);
    // The docked panel and the rail share the one column: yield the slot.
    const state = useKivaraStore.getState();
    if (state.panelOpen && !state.isPopupMode) setPanelOpen(false);
    setExplainTick((tick) => tick + 1);
  }, [setPanelOpen]);
  // Cue under the playhead, for the rail. App re-renders when the adapter
  // publishes a new cue, so this is a cheap read, not a poll.
  const liveActiveCueIndex = cueIndexAt(
    episode.cues,
    adapter?.getCurrentTime?.() ?? (videoElement ? videoElement.currentTime * 1000 : 0),
  );
  const activeCueIndex = studyPlayback.heldCueIndex ?? liveActiveCueIndex;
  // R4B: subtitle AI lookahead (current window first, then up to 3 blocks ahead;
  // concurrency 1; cached in SW IndexedDB for 30 days).
  const aiLookaheadTargetLang = useKivaraStore((s) => s.translate.targetLanguage || 'es');
  const aiLookahead = useSubtitleAiLookahead({
    cues: episode.cues,
    currentIndex: Math.max(0, activeCueIndex),
    episodeKey: episodeIdentity,
    sourceLang: (cueLanguage || 'en').slice(0, 2),
    targetLang: aiLookaheadTargetLang.slice(0, 2),
  });
  const aiLookaheadRef = useRef(aiLookahead);
  aiLookaheadRef.current = aiLookahead;
  const activeCueIndexRef = useRef(activeCueIndex);
  activeCueIndexRef.current = activeCueIndex;

  // ── The coupled study column (H11/D1, #38) ─────────────────────────────
  // The rail and the docked panel share ONE slot: `computeColumnVisibility`
  // keeps only one of them visible, and both SlideColumns stay mounted while
  // the extension is enabled so width can actually animate in and out.
  const columnVisibility = useMemo(
    () => computeColumnVisibility({ enabled, railOpen, panelOpen, isPopupMode }),
    [enabled, railOpen, panelOpen, isPopupMode],
  );
  const railVisible = columnVisibility.rail;
  const panelDocked = columnVisibility.panel;
  // The cap is a fraction of the viewport, so the layout has to follow its
  // width — including into and out of fullscreen (innerWidth changes there).
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window === 'undefined' ? 0 : window.innerWidth,
  );
  useEffect(() => {
    const readViewport = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', readViewport);
    document.addEventListener(FULLSCREEN_EVENTS[0], readViewport);
    document.addEventListener(FULLSCREEN_EVENTS[1], readViewport);
    // PR #177: entering/leaving fullscreen settles innerWidth a beat AFTER the
    // event — re-read it here (and once deferred), but NEVER dispatch a
    // synthetic `Event('resize')` at the page: on a DRM player that re-layout
    // is swapchain churn on a protected surface. applyColumnsCss reacts to the
    // viewportWidth state change on its own.
    let deferredRead: number | null = null;
    const syncAfterFullscreen = () => {
      readViewport();
      if (deferredRead !== null) window.clearTimeout(deferredRead);
      deferredRead = window.setTimeout(readViewport, 50);
    };
    document.addEventListener(FULLSCREEN_EVENTS[0], syncAfterFullscreen);
    document.addEventListener(FULLSCREEN_EVENTS[1], syncAfterFullscreen);
    return () => {
      window.removeEventListener('resize', readViewport);
      document.removeEventListener(FULLSCREEN_EVENTS[0], readViewport);
      document.removeEventListener(FULLSCREEN_EVENTS[1], readViewport);
      document.removeEventListener(FULLSCREEN_EVENTS[0], syncAfterFullscreen);
      document.removeEventListener(FULLSCREEN_EVENTS[1], syncAfterFullscreen);
      if (deferredRead !== null) window.clearTimeout(deferredRead);
    };
  }, []);
  // R4B.8: ONE study column (mock parity). The rail and the docked panel are
  // two panes of the SAME SlideColumn: switching them toggles `hidden`, it does
  // not close/reopen the width or mount two competing columns. `visitedPanes`
  // keeps a pane mounted (hidden) once visited during this open cycle; on close
  // only the last active pane stays rendered for the exit transition.
  const activePane: 'rail' | 'panel' | null = railVisible ? 'rail' : panelDocked ? 'panel' : null;
  const wasColumnOpenRef = useRef(false);
  const visitedPanesRef = useRef<{ rail: boolean; panel: boolean }>({ rail: false, panel: false });
  const lastPaneRef = useRef<'rail' | 'panel' | null>(null);
  if (activePane) {
    if (!wasColumnOpenRef.current) visitedPanesRef.current = { rail: false, panel: false };
    wasColumnOpenRef.current = true;
    visitedPanesRef.current[activePane] = true;
    lastPaneRef.current = activePane;
  } else {
    wasColumnOpenRef.current = false;
  }
  const renderedPane = activePane ?? lastPaneRef.current;
  const railPaneMounted = renderedPane === 'rail' || (activePane !== null && visitedPanesRef.current.rail);
  const panelPaneMounted = renderedPane === 'panel' || (activePane !== null && visitedPanesRef.current.panel);
  const railPaneShown = railVisible || (activePane === null && renderedPane === 'rail');
  const panelPaneShown = panelDocked || (activePane === null && renderedPane === 'panel');
  const columnLayout = useMemo(
    () => computeColumnLayout(columnVisibility, viewportWidth),
    [columnVisibility, viewportWidth],
  );
  // Toast anchor: subtract the open docked column from the stage only when it
  // floats OVER the video (overlay mode). When the platform's player accepted
  // the shrink, the video's right edge already stops where the column begins
  // and the subtraction is a no-op. The floating popup panel is not a column.
  const toastReservedRight = railVisible
    ? columnLayout.railWidth || RAIL_WIDTH_PX
    : panelDocked
      ? columnLayout.panelWidth || PANEL_WIDTH_PX
      : 0;
  // The two panes are separate subtrees: a button in one hands the keyboard
  // to the other instead of leaving focus on the player.
  const railHostRef = useRef<HTMLDivElement | null>(null);
  const panelHostRef = useRef<HTMLDivElement | null>(null);
  // Warm the active panel tab's chunk on hover/idle: by the time the user
  // clicks the Panel button the module is already in memory, so the first
  // paint is not a Suspense blank frame.
  const warmPanelTab = useCallback(() => {
    void preparePanelTab(panelTab);
  }, [panelTab]);
  useEffect(() => {
    if (!enabled) return;
    const warm = () => warmPanelTab();
    const idle = (globalThis as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    });
    if (typeof idle.requestIdleCallback === 'function') {
      const id = idle.requestIdleCallback(warm, { timeout: 2000 });
      return () => idle.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(warm, 1200);
    return () => window.clearTimeout(timer);
  }, [enabled, warmPanelTab]);
  const toggleRail = useCallback(() => {
    // Fresh state: the native bar, the floating bar and the Alt+T shortcut
    // can all fire in the same tick after a panel switch.
    const state = useKivaraStore.getState();
    if (state.panelOpen && !state.isPopupMode) {
      setPanelOpen(false);
      railOpenStore.set(true);
      return;
    }
    railOpenStore.set(!railOpenStore.get());
  }, [setPanelOpen]);
  const panelToTranscript = useCallback(() => {
    requestSwitchFocus('rail');
    setPanelOpen(false);
    railOpenStore.set(true);
  }, [setPanelOpen]);
  const railTogglePanel = useCallback(() => {
    if (!useKivaraStore.getState().panelOpen) {
      requestSwitchFocus('panel');
      setIsPopupMode(false);
      setPanelOpen(true);
      return;
    }
    setPanelOpen(false);
  }, [setPanelOpen, setIsPopupMode]);
  /**
   * Jump and play through the adapter's controller. A platform that refuses
   * the seek (Netflix without its player API yet) leaves playback running
   * instead of breaking the stream — nothing is written to the element.
   */
  /**
   * Seek owned by the study clock: clears AutoPause / heldCue / slowOnce and
   * restores the user's speed, matching the mock's `seekTime`. Generation
   * tokens inside `useStudyPlayback` keep a user pause from being undone.
   */
  const seekOwned = useCallback((timeMs: number) => {
    const controller = episode.controller;
    if (!controller) return;
    const target = Math.max(0, Math.round(timeMs));
    const study = studyPlaybackRef.current;
    study.cancelInFlightSeek();
    study.clearIntendedCue();
    study.releaseSlowOnce();
    study.clearHeld();
    study.markAutoPaused(false);
    kivaraPausedRef.current = false;
    pauseOwnerRef.current = 'none';
    const speed = study.speed;
    if (Math.abs(controller.getRate() - speed) > 0.01) controller.setRate(speed);
    void controller.seek(target).catch(() => {});
  }, [episode.controller]);
  // PR #177: NO cleanup on dependency changes. The old per-change cleanup
  // (applyColumnsCss with everything closed) ran on EVERY viewportWidth tick:
  // remove sheet → 100% + resize → re-create sheet → calc(100% - 420px) +
  // resize — two re-styles per tick over a DRM swapchain, in the same tick the
  // new CSS lands anyway. The idempotent apply updates the sheet in place;
  // only the REAL unmount removes it (and on YouTube dispatches the re-measure
  // the player needs to reclaim its width).
  const platformRef = useRef(adapter?.platform);
  platformRef.current = adapter?.platform;
  useEffect(() => {
    applyColumnsCss({
      platform: adapter?.platform,
      enabled,
      state: columnVisibility,
      viewportWidth,
    });
  }, [columnVisibility, adapter?.platform, enabled, viewportWidth]);
  useEffect(() => {
    return () => {
      applyColumnsCss({
        platform: platformRef.current,
        enabled: false,
        state: { rail: false, panel: false },
      });
    };
  }, []);

  // Netflix gets the Kivara-owned bar from the prototype; the inline slot and
  // the small floating capsule stay for the other platforms.
  const ownedBar = shouldUseOwnedPlayerBar(adapter?.platform ?? undefined);
  const nativeBar = useNativeBarSlot(enabled, adapter?.platform, videoElement);
  const showFloatingBar = !ownedBar && shouldRenderFloatingStudyBar(enabled, videoOverlayRoot, nativeBar);

  useEffect(() => {
    applyOwnedBarCss(enabled && ownedBar, adapter?.platform ?? undefined);
    return () => applyOwnedBarCss(false, adapter?.platform ?? undefined);
  }, [enabled, ownedBar, adapter?.platform]);

  // The owned bar reports its auto-hide state + measured height. The caption
  // lifts clear of it so the translation line is never covered. A future
  // adapter `onControlsVisibility` combines here (visible wins, tallest
  // height) without touching the overlay.
  const [ownedBarVisibility, setOwnedBarVisibility] = useState<{ visible: boolean; height: number }>({
    visible: false,
    height: 0,
  });
  // While a native popup (CC list, episodes drawer) is open the tray yields the
  // pointer, and the rest of our chrome stands down with it: the top bar must
  // not cover the menu and the skip pill has no business over a native list.
  const [nativePopupOpen, setNativePopupOpen] = useState(false);
  const handleBarPopup = useCallback((open: boolean) => setNativePopupOpen(open), []);
  // A choice made by hand in OUR menu must survive the automatic language
  // switch: the adapter's watcher marks the episode as decided.
  const markManualSubtitleChoice = useCallback(() => {
    adapter?.markManualSubtitleChoice?.();
  }, [adapter]);
  const handleBarVisibility = useCallback((visible: boolean, heightPx: number) => {
    setOwnedBarVisibility((prev) => (
      prev.visible === visible && prev.height === heightPx ? prev : { visible, height: heightPx }
    ));
  }, []);
  const controlsVisibility = combineControlsVisibility(ownedBarVisibility, null);
  // The chrome the caption has to clear is the bar's own border box plus the
  // gap under it, which is 0 since the band went flush with the frame's bottom
  // edge (the prototype has no floating tray). The bar reports its own border
  // box (its contract, pinned by pr167); the offset belongs to whoever knows
  // whether the owned bar is the chrome on screen at all.
  // `T2 E5 · Chapter Five` when the site says so; empty when it does not, and
  // the top bar hides the separator rather than printing a stray dot.
  const mediaSubtitle = episode.media
    ? [
        // Localised on purpose: the Spanish build reads "T1 E8", the English one
        // "S1 E8" — a hard-coded T in an English UI is the kind of thing the
        // i18n gate exists to catch.
        episode.media.season && episode.media.episode
          ? t('player.seasonEpisode', { s: episode.media.season, e: episode.media.episode })
          : '',
        episode.media.series && episode.media.title !== episode.media.series ? episode.media.title : '',
      ].filter(Boolean).join(' · ') || null
    : null;

  // Stable reserved height for the owned bar: measured even while the bar's
  // opacity is auto-hidden, nominal until measured. The caption must never
  // jump 0↔N when controlsVisibility.visible toggles.
  const reservedBarHeightPx = ownedBar
    ? Math.max(ownedBarVisibility.height || 0, OWNED_BAR_NOMINAL_HEIGHT_PX)
    : 0;

  // Volume/mute go through the controller: on Netflix the Cadmium session
  // player keeps the level across episodes and audio tracks.
  const setVolumeOwned = useCallback((volume: number) => {
    const controller = episode.controller;
    if (controller?.setVolume) controller.setVolume(volume);
    else if (videoElement) videoElement.volume = volume;
  }, [episode.controller, videoElement]);
  const setMutedOwned = useCallback((muted: boolean) => {
    const controller = episode.controller;
    if (controller?.setMuted) controller.setMuted(muted);
    else if (videoElement) videoElement.muted = muted;
  }, [episode.controller, videoElement]);

  // Netflix detaches its native controls after ~3s. Wake the real row before
  // forwarding CC/next/fullscreen so the native menu actually opens.
  //
  // The stylesheet is NEVER removed here. The old code dropped
  // `#kivara-owned-bar-*` for 400 ms so the native node could be clicked, and
  // that painted BOTH bars on top of each other. Our row is
  // `visibility: hidden`, which leaves the native node clickable anyway.
  const wakeNativeControls = useCallback(() => {
    const platform = adapter?.platform ?? undefined;
    wakeNativeRow(resolvePlayerRoot(platform ?? 'generic', videoElement), videoElement);
  }, [adapter?.platform, videoElement]);

  /**
   * Next episode is the platform's own affordance: wake its row and click the
   * native control. The harvest card only shows the action when this callback
   * exists, so a platform without the control gets no dead button. El nombre
   * del control lo dice la tabla (`player-controls`), no un literal aquí.
   */
  const goNextEpisode = useCallback(() => {
    wakeNativeControls();
    document
      .querySelector<HTMLElement>(bridgeSelector(adapter?.platform, 'nextEpisode') ?? '')
      ?.click();
  }, [adapter?.platform, wakeNativeControls]);

  // Apply the "Limpieza visual" CSS whenever the toggles change. The CSS is
  // platform-aware (the matching selectors live in cleanup-css.ts) so the
  // same setting can hide YouTube's bottom controls *and* HBO Max's hover
  // gradients without leaking onto pages we don't recognise.
  // Point 4: «Limpieza visual» follows pointer activity over the video — the
  // chrome hides while the pointer is IDLE and shows again the moment it
  // moves. hideShadows keeps its previous always-on behavior; the CAPTURE
  // (drawImage on the <video>) never depended on this CSS.
  const controlsIdle = usePointerIdleOverPlayer(videoElement, enabled && cleanup.hideUI);
  useEffect(() => {
    if (!enabled) {
      applyCleanupCss({ hideUI: false, hideShadows: false, platform: adapter?.platform });
      return;
    }
    applyCleanupCss({
      hideUI: cleanup.hideUI,
      hideShadows: cleanup.hideShadows,
      controlsIdle,
      platform: adapter?.platform,
    });
    return () => {
      applyCleanupCss({ hideUI: false, hideShadows: false, platform: adapter?.platform });
    };
  }, [cleanup.hideUI, cleanup.hideShadows, controlsIdle, adapter?.platform, enabled]);

  // Show/hide native subtitles based on extension state. When the user
  // disables the extension or hides subtitles, restore the platform's own
  // captions so they're not left invisible.
  useEffect(() => {
    if (!adapter) return;
    if (enabled && (subtitlesVisible || adapter.platform === 'netflix')) {
      adapter.hideNativeSubtitles();
    } else {
      adapter.showNativeSubtitles();
    }
    return () => {
      adapter.showNativeSubtitles();
    };
  }, [adapter, enabled, subtitlesVisible]);

  // E2E-ONLY: publish the clickable centers of both closed roots (video
  // overlay and panel) so the Playwright suite can click real controls with
  // the mouse. Compiled out of a production bundle with the constant branch.
  useEffect(() => {
    if (!__E2E__) return;
    let cleanup: (() => void) | undefined;
    void import('./e2e-hitmap').then(({ publishAllRoots }) => {
      cleanup = publishAllRoots();
    });
    return () => cleanup?.();
  }, []);

  // Sync dark mode on hosts + overlay root so theme.css `.dark` selector works.
  useEffect(() => {
    const mainHost = document.getElementById('kivara-lingo-host');
    // `getShadowRoot`, not `mainHost?.shadowRoot`: the root is CLOSED (so the
    // page cannot read it), so the reference is the one our mount keeps.
    const mainRoot = getShadowRoot(mainHost)?.getElementById('kivara-lingo-react-root');
    const videoHost = document.getElementById('kivara-lingo-video-host');
    const videoRoot = getShadowRoot(videoHost)?.getElementById('kivara-lingo-video-react-root');

    const elementsToUpdate = [mainHost, mainRoot, videoHost, videoRoot, videoOverlayRoot].filter(
      Boolean,
    ) as HTMLElement[];

    elementsToUpdate.forEach((el) => {
      if (isDarkMode) {
        el.classList.add('dark');
        el.classList.remove('light');
        if (el.style) el.style.colorScheme = 'dark';
      } else {
        el.classList.remove('dark');
        el.classList.add('light');
        if (el.style) el.style.colorScheme = 'light';
      }
    });
  }, [isDarkMode, videoOverlayRoot]);

  /** True when a platform native track (bus or adapter) already serves the
   *  second line: skip redundant MT prefetch, keeping the mock's instant pair. */
  const hasNativeTrackFor = useCallback((lang: string): boolean =>
    (adapter?.getNativeTrack?.()?.cues.length ?? 0) > 0 || !!getTrackByLanguage(lang), [adapter]);

  // Listen to adapter cue changes.
  useEffect(() => {
    if (!adapter) return;
    adapter.onCueChange((cues) => {
      if (cues.length === 0) {
        activeCueRef.current = null;
        setActiveCue(null);
        setAltCue(null);
        return;
      }
      const first = cues[0];
      // The adapter announced a REAL cue: the playback position is now the
      // cue's, so a stale seek anchor must stop overriding the window.
      seekAnchorRef.current = null;
      // The TRACK's language, not the learned one: a Spanish track labelled
      // `en` sends every card to an English dictionary. When the adapter
      // declares nothing, the detector answers (it samples the first cues);
      // an unknown track keeps the previous value instead of inventing one.
      const declared = first.language || (cues.length > 0 ? detectTrackLanguage(cues) : '');
      cueLanguageRef.current = declared || cueLanguageRef.current || '';
      setCueLanguage(cueLanguageRef.current);
      activeCueRef.current = {
        id: first.id,
        text: first.text,
        start: first.start,
        end: first.end,
        language: first.language,
        align: first.align,
      };
      setActiveCue(activeCueRef.current);
      // Resolve the matching native-language cue synchronously, in the
      // same React batch as the source cue, so both lines paint in the
      // same frame. The adapter's range-aware lookup picks the alt cue
      // with the MAXIMUM temporal overlap with the source range — this
      // is deterministic regardless of how the source / target tracks'
      // timestamps drift relative to each other (a common problem on
      // platforms where each language track is authored independently
      // and can lead or lag by hundreds of milliseconds).
      if (adapter.getAltCueAt) {
        const targetLang =
          useKivaraStore.getState().translate.targetLanguage || 'es';
        const lookupTime = Math.round((first.start + first.end) / 2);
        const alt = adapter.getAltCueAt(lookupTime, targetLang, {
          start: first.start,
          end: first.end,
        });
        setAltCue(
          alt
            ? {
                id: alt.id,
                text: alt.text,
                start: alt.start,
                end: alt.end,
                language: alt.language,
                align: alt.align,
              }
            : null,
        );
      }
      // Start the incoming cue's translation THE MOMENT the adapter announces
      // it — a commit before the plate's own post-commit effect would. The
      // plate's request for the same member line joins this one through
      // `coalesceTranslation` (one provider round trip, never two), and the
      // primary line never waits: this is fire-and-forget.
      const warmTarget = (useKivaraStore.getState().translate.targetLanguage || 'es').slice(0, 2);
      const warmSource = (cueLanguageRef.current || 'en').slice(0, 2);
      if (
        useKivaraStore.getState().study.translation !== 'hidden'
        && warmSource !== warmTarget
        && !hasNativeTrackFor(warmTarget)
      ) {
        warmCueTranslation(first.text ?? '', warmSource, warmTarget, (line) =>
          sendMessage(
            'TRANSLATE',
            { text: line, sourceLang: warmSource, targetLang: warmTarget },
            'background',
          ),
        );
      }
    });
    const initialCue = adapter.getActiveCue?.();
    if (initialCue) {
      cueLanguageRef.current = initialCue.language || 'en';
      setCueLanguage(cueLanguageRef.current);
      setActiveCue({
        id: initialCue.id,
        text: initialCue.text,
        start: initialCue.start,
        end: initialCue.end,
        language: initialCue.language,
        align: initialCue.align,
      });
      if (adapter.getAltCueAt) {
        const targetLang =
          useKivaraStore.getState().translate.targetLanguage || 'es';
        const lookupTime = Math.round((initialCue.start + initialCue.end) / 2);
        const alt = adapter.getAltCueAt(lookupTime, targetLang, {
          start: initialCue.start,
          end: initialCue.end,
        });
        if (alt) {
          setAltCue({
            id: alt.id,
            text: alt.text,
            start: alt.start,
            end: alt.end,
            language: alt.language,
            align: alt.align,
          });
        }
      }
    }
  }, [adapter, hasNativeTrackFor]);

  // Prefetch translation for upcoming cues — fallback only.
  //
  // When YouTube has the user's target language available as a translated
  // track, the intercepted-bus auto-fetches the entire VTT and the
  // bilingual line resolves instantly via `getAltCueAt`. This effect is
  // a safety net for cases where YouTube does NOT support translation to
  // the user's target language (rare): it pre-translates the next ~6 cues
  // — PER MEMBER LINE — via the MT chain, so the bilingual line is already
  // in the cache when the cue rolls over and lands in the SAME commit as its
  // source line. The window is several cues deep and runs with a small
  // concurrency cap (see the effect), because a long cue split by `<br/>` is
  // TWO keys and a provider can take over a second on each.
  // The cue currently on screen is requested by SubtitleOverlay itself, the
  // moment it mounts (no cue list needed for that).
  //
  // The prefetch is gated on `!getTrackByLanguage(targetLang)` so it
  // doesn't fire when we already have the translated track in memory.
  const showDualSubtitlePref = useKivaraStore((s) => s.study.translation !== 'hidden');
  const prefetchTargetLang = useKivaraStore((s) => s.translate.targetLanguage);
  // Primitive cues fields, not the whole object: the effect re-fires per cue
  // exactly as before (start is the cue discriminator) without depending on
  // the object identity, which churns every frame on some adapters.
  const activeCueStart = activeCue?.start;
  const activeCueLanguage = activeCue?.language;
  // A seek can land inside the same cue; the cue start alone misses it. Re-run
  // the prioritised window from the destination instead of draining an old batch.
  const [prefetchTick, setPrefetchTick] = useState(0);
  useEffect(() => {
    if (!videoElement) return;
    const onSeeked = () => {
      // Resolve the window from the NEW time, not the cue we are leaving.
      seekAnchorRef.current = videoElement.currentTime * 1000;
      setPrefetchTick((tick) => tick + 1);
    };
    videoElement.addEventListener('seeked', onSeeked);
    return () => videoElement.removeEventListener('seeked', onSeeked);
  }, [videoElement]);
  useEffect(() => {
    if (!showDualSubtitlePref) return;
    // A `seeked` set the anchor to the destination time; otherwise the window
    // is anchored on the cue the adapter says is on screen.
    const activeStart = seekAnchorRef.current ?? activeCueStart;
    if (activeStart == null) return;
    const allCues = getActiveTrackCues();
    if (!allCues || allCues.length === 0) return;
    const nativeLang = (useKivaraStore.getState().translate.targetLanguage || 'es').slice(0, 2);
    const sourceLang = (cueLanguageRef.current || activeCueLanguage || 'en').slice(0, 2);
    if (sourceLang === nativeLang) return;
    // Skip MT prefetch when YouTube's translated track is already loaded —
    // the bilingual line will use it directly via `getAltCueAt`.
    if (hasNativeTrackFor(nativeLang)) return;
    let cancelled = false;
    const activeIdx = prefetchWindowStart(allCues, activeStart);
    if (activeIdx < 0) return;
    // The window MUST include the cue ON SCREEN (`activeIdx`), not start at the
    // next one: the plate's own request only fires in a post-commit effect, so
    // with the active cue left out of every warmer its second line fell a whole
    // provider round trip behind — and never painted when the provider was
    // slower than the cue's life. The slice from `activeIdx` warms the visible
    // cue TOGETHER WITH the several that follow. Keys are the same cue-text keys
    // the overlay reads during render (see cueTranslationText), so a prefetched
    // cue has both lines in the same commit.
    const upcoming = allCues.slice(activeIdx, activeIdx + 7);
    if (upcoming.length === 0) return;
    // One request per MISSING cue text, deduped across cues, capped a few at a
    // time so a burst of long cues cannot fire a dozen simultaneous calls.
    // ONE unit per cue, never one per caption line: the prototype's secondary
    // line is one string per cue, and warming per line used to double the round
    // trips and freeze the platform's wrap into the translation.
    const seen = new Set<string>();
    const units: string[] = [];
    for (const cue of upcoming) {
      const unit = cueTranslationText(cue.text ?? '');
      if (!unit || seen.has(unit)) continue;
      seen.add(unit);
      if (readTranslation(unit, sourceLang, nativeLang)) continue;
      units.push(unit);
    }
    if (units.length === 0) return;
    const PREFETCH_CONCURRENCY = 3;
    let cursor = 0;
    const worker = async () => {
      while (!cancelled) {
        const at = cursor;
        cursor += 1;
        if (at >= units.length) return;
        const text = units[at];
        // Translation is best-effort: a rejected call just skips this line,
        // but the rejection must be observed or it lands as an unhandled one.
        try {
          const response = await coalesceTranslation(text, sourceLang, nativeLang, () =>
            sendMessage(
              'TRANSLATE',
              { text, sourceLang, targetLang: nativeLang },
              'background',
            ),
          );
          // Store the answer the overlay asks for when THIS line becomes
          // active, instead of throwing it away and starting another round.
          rememberTranslation(text, sourceLang, nativeLang, response as TranslateResponse | null);
        } catch {
          /* best-effort: the overlay still requests the on-screen cue itself */
        }
      }
    };
    void Promise.all(
      Array.from({ length: Math.min(PREFETCH_CONCURRENCY, units.length) }, worker),
    );
    return () => {
      cancelled = true;
    };
  }, [activeCueStart, activeCueLanguage, showDualSubtitlePref, prefetchTick, prefetchTargetLang, hasNativeTrackFor]);

  // Native-language alt cue poll. Runs at 20 Hz — fast enough that the
  // dual caption snaps in within the same frame as the source for most
  // users, cheap enough that even with 8 hour binges it's < 0.01% CPU.
  // The polling tick is a safety net for the synchronous resolution
  // performed in onCueChange above; it catches:
  //   - the brief window between manifest parse and track download
  //     completing (when the alt track arrives mid-cue)
  //   - users seeking to a position where the source cue boundary was
  //     missed (the polling rebuilds the alt cue from current time)
  const targetLang = useKivaraStore((s) => s.translate.targetLanguage);
  // Native second line for the held cue: resolve it against the EXACT held
  // range, never the live adapter cue B / null that races during AutoPause.
  const heldForAlt = studyPlayback.heldCue;
  const displayAltCue: ActiveCue | null = useMemo(() => {
    if (!heldForAlt) return altCue;
    const start = heldForAlt.start;
    const end = heldForAlt.end;
    if (adapter?.getAltCueAt) {
      const lookupTime = Math.round((start + end) / 2);
      const alt = adapter.getAltCueAt(lookupTime, targetLang || 'es', { start, end });
      return alt
        ? {
            id: alt.id,
            text: alt.text,
            start: alt.start,
            end: alt.end,
            language: alt.language,
            align: alt.align,
          }
        : null;
    }
    if (altCue && altCue.start != null && altCue.end != null) {
      const overlap = Math.min(end, altCue.end) - Math.max(start, altCue.start);
      return overlap > 0 ? altCue : null;
    }
    return null;
  }, [heldForAlt, altCue, adapter, targetLang]);
  useEffect(() => {
    if (!adapter?.getAltCueAt) {
      setAltCue(null);
      return;
    }
    const lookup = adapter.getAltCueAt.bind(adapter);
    let lastId: string | null = null;
    const tick = () => {
      const time = adapter.getCurrentTime?.() ?? 0;
      // Pass the current source cue's range when available so the
      // adapter can use overlap-based lookup (deterministic across
      // timestamp drift). Falls back to point lookup when no source
      // cue is active (e.g. between cues, after a seek).
      const srcCue = activeCueRef.current;
      const range =
        srcCue?.start != null && srcCue?.end != null
          ? { start: srcCue.start, end: srcCue.end }
          : undefined;
      const next = lookup(time, targetLang, range);
      if ((next?.id ?? null) !== lastId) {
        lastId = next?.id ?? null;
        setAltCue(
          next
            ? {
                id: next.id,
                text: next.text,
                start: next.start,
                end: next.end,
                language: next.language,
                align: next.align,
              }
            : null,
        );
      }
    };
    tick();
    const handle = window.setInterval(tick, 50);
    // Also re-tick the moment a new translated track arrives in the bus —
    // otherwise the bilingual line waits up to 50 ms for the next poll
    // when the auto-translate / DASH fetch finishes mid-cue.
    const off = onTrack(() => tick());
    return () => {
      window.clearInterval(handle);
      off();
    };
    // Only the adapter and the target language. `activeCue` is read
    // through `activeCueRef` so the 20 Hz interval is CREATED ONCE per
    // mount, not recreated on every cue boundary (the old deps carried
    // `activeCue`, so Netflix/YouTube — one cue per second for the whole
    // movie — tore down and set up the interval a thousand times an
    // episode).
  }, [adapter, targetLang]);

  // The FULL native track, for the translated line under each transcript
  // sentence (F6). The bus already holds it — the same `getTrackByLanguage`
  // lookup the audio-quality fallback uses — so the rail shows every line's
  // translation, not just the active cue's. No track (or a track in the same
  // language as the subtitles) means no second line at all.
  const [nativeLines, setNativeLines] = useState<NativeLineCue[] | null>(null);
  useEffect(() => {
    const read = () => {
      const lang = (targetLang || 'es').slice(0, 2).toLowerCase();
      const source = (cueLanguageRef.current || 'en').slice(0, 2).toLowerCase();
      /**
       * UNA sola fuente para la segunda línea.
       *
       * La placa la sirve `getAltCueAt` y el rail lee `nativeLines`: si el rail
       * no ve la misma pista, cae a la traducción automática y las dos superficies
       * enseñan textos distintos (lo que el dueño reportó en mapple). La pista
       * puede venir del BUS (la plataforma la intercepta: Netflix, YouTube,
       * DASH) o del PROPIO ADAPTADOR (mapple.fun: un addon libre), y este lee la
       * primera que exista.
       */
      const external = lang === source ? null : adapter?.getNativeTrack?.() ?? null;
      const track = external
        ?? (lang === source ? null : getTrackByLanguage(lang));
      setNativeLines(
        track && track.cues.length > 0
          ? track.cues.map((cue) => ({ start: cue.start, end: cue.end, text: cue.text }))
          : null,
      );
      // The native track's publish (the manifest flow) arrives AFTER the cue
      // settled — re-resolve the alt cue for the current cue, or the dual
      // caption would stay on machine translation until the next boundary.
      const current = activeCueRef.current;
      if (adapter?.getAltCueAt && current?.end != null) {
        const lookupTime = Math.round(((current.start ?? 0) + (current.end ?? 0)) / 2);
        const alt = adapter.getAltCueAt(lookupTime, targetLang || 'es', {
          start: current.start ?? 0,
          end: current.end ?? 0,
        });
        setAltCue(
          alt
            ? {
                id: alt.id,
                text: alt.text,
                start: alt.start,
                end: alt.end,
                language: alt.language,
                align: alt.align,
              }
            : null,
        );
      }
    };
    read();
    const offBus = onTrack(read);
    // Y al ADAPTADOR: en mapple la pista nativa la descarga el service worker y
    // llega después del montaje; sin esto el rail (y la placa) se quedarían con
    // la traducción automática mientras la otra superficie enseña la del addon.
    const offAdapter = adapter?.onNativeTrack?.(read);
    return () => {
      offBus();
      offAdapter?.();
    };
    // The subscriptions re-fire read() on every publish; the adapter and the
    // cues it serves are deliberately read live.
  }, [targetLang, cueLanguage, adapter]);

  // Pause video while the user is reading a popover; resume on leave.
  //
  // The earlier version relied on `wasPlayingRef` + a single synchronous
  // play()/pause() call, which left the video stuck paused on platforms
  // (HBO Max specifically) where the play() promise occasionally rejects
  // because the platform mutates the video element between our pause and
  // our resume. Two improvements here:
  //
  // 1) We listen to the native `play`/`pause` events on the <video>; if the
  //    user (or platform) hits play themselves we drop ownership so we
  //    never try to override their action later.
  // 2) The resume is retried (up to 3 attempts, 120 ms apart) and logs any
  //    final rejection so the bug is visible in DevTools instead of being
  //    swallowed.
  // Paused because the user is looking a word up. Mirrors what
  // `kivaraPausedRef` knows (a ref cannot drive a render) so the overlay can
  // say why the video stopped instead of reading as a dead player.
  const [lookupPaused, setLookupPaused] = useState(false);
  const handleTokenHoverChange = useCallback(
    (hovered: boolean) => {
      if (!videoElement) return;
      hoverRevRef.current += 1;
      const rev = hoverRevRef.current;
      if (hovered) {
        // "Pause while looking up" is a study preference and has no meaning in
        // Reading mode (there is no card). Any other reason the video was
        // paused stays the platform's / the user's.
        const state = useKivaraStore.getState();
        if (!state.study.pauseOnLookup || state.mode === 'reading') return;
        if (!videoElement.paused) {
          kivaraPausedRef.current = true;
          pauseOwnerRef.current = 'lookup';
          studyPlaybackRef.current.markPauseOwner('lookup');
          try {
            if (episode.controller) episode.controller.pause();
            else videoElement.pause();
            setLookupPaused(true);
          } catch (err) {
            console.warn('[Kivara Lingo] pause() failed', err);
            kivaraPausedRef.current = false;
            pauseOwnerRef.current = 'none';
            studyPlaybackRef.current.markPauseOwner('none');
            setLookupPaused(false);
          }
        }
        return;
      }
      // hovered === false → resume ONLY a lookup-owned pause. AutoPause,
      // explain or manual pauses are never undone by moving the pointer out.
      if (!kivaraPausedRef.current) return;
      if (studyPlaybackRef.current.autoPausedRef.current) return;
      if (pauseOwnerRef.current !== 'lookup') return;
      let attempts = 0;
      const tryPlay = () => {
        // Bail if a new hover happened in the meantime — the user is hovering
        // a different token and we'd just yank playback out from under them.
        if (hoverRevRef.current !== rev) return;
        if (!videoElement || videoElement.paused === false) {
          kivaraPausedRef.current = false;
          pauseOwnerRef.current = 'none';
          setLookupPaused(false);
          return;
        }
        attempts += 1;
        const p = episode.controller ? episode.controller.play() : videoElement.play();
        // Same shape note as the pause watchdog below: `p &&` puts a promise
        // in a boolean-conditional position; `typeof p?.then` does not.
        if (typeof p?.then === 'function') {
          p.then(() => {
            kivaraPausedRef.current = false;
            pauseOwnerRef.current = 'none';
            setLookupPaused(false);
          }).catch((err) => {
            if (attempts < 3 && hoverRevRef.current === rev) {
              setTimeout(tryPlay, 120);
            } else {
              console.warn(
                '[Kivara Lingo] could not resume video after hover',
                err,
              );
              kivaraPausedRef.current = false;
              pauseOwnerRef.current = 'none';
              setLookupPaused(false);
            }
          });
        } else {
          kivaraPausedRef.current = false;
          pauseOwnerRef.current = 'none';
          setLookupPaused(false);
        }
      };
      tryPlay();
    },
    [videoElement, episode.controller],
  );

  // The platform resumed on its own (or the user pressed play): the "paused
  // while you look up" pill has to go with it.
  useEffect(() => {
    if (playing) setLookupPaused(false);
  }, [playing]);

  // If the user (or the platform) starts playing the video themselves while
  // we still consider ourselves the pauser, drop ownership so a later hover
  // doesn't pause-resume on top of their action.
  useEffect(() => {
    if (!videoElement) return;
    const onUserPlay = () => {
      kivaraPausedRef.current = false;
      pauseOwnerRef.current = 'none';
    };
    videoElement.addEventListener('play', onUserPlay);
    return () => {
      videoElement.removeEventListener('play', onUserPlay);
    };
  }, [videoElement]);

  // Real playback state for Listen-first: the subtitle blurs while the line
  // sounds and reveals on pause or hover.
  useEffect(() => {
    if (!videoElement) return;
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    setPlaying(!videoElement.paused);
    videoElement.addEventListener('play', onPlay);
    videoElement.addEventListener('pause', onPause);
    return () => {
      videoElement.removeEventListener('play', onPlay);
      videoElement.removeEventListener('pause', onPause);
    };
  }, [videoElement]);

  // Global mousemove watchdog. The React onMouseLeave chain works in 99% of
  // cases but on HBO Max (and any platform where the popover paints above a
  // controls layer that intercepts events) it can drop the leave event
  // entirely — leaving the video stuck paused. This watchdog is a defensive
  // net: it tracks whether the cursor is over any element marked with
  // `data-kivara-hover-zone="true"` (set on the subtitle and on each popover)
  // and, every ~350 ms, resumes the video if we ourselves paused it and the
  // cursor is no longer over any of our zones.
  // controllerRef keeps the watchdog's 350 ms effect from re-subscribing on
  // every controller identity change while still calling the live controller.
  const controllerRef = useRef(episode.controller);
  controllerRef.current = episode.controller;
  useEffect(() => {
    if (!videoElement) return;

    // One call, one body: `overKivaraZone` is what production calls with a
    // page-side `document` mousemove. A CLOSED root's raw path stops at the
    // host in Chrome — measured — so the event would report "not over Kivara"
    // while the cursor is on the subtitle and the video would resume under it.
    // The resolver resolves the ONE element under the pointer coordinates
    // instead of asking whether the root contains A zone — a presence check
    // would keep the video parked on a mousemove over the (much larger)
    // overlay area outside any zone.
    const isOverKivara = overKivaraZone;

    const onMove = (e: MouseEvent) => {
      cursorOverKivaraRef.current = isOverKivara(e);
    };
    const onLeaveWindow = () => {
      cursorOverKivaraRef.current = false;
    };
    // Capture-phase mousemove so we see the event even if some descendant
    // calls stopPropagation (HBO's player wrapper sometimes does).
    document.addEventListener('mousemove', onMove, { capture: true });
    document.addEventListener('mouseleave', onLeaveWindow);
    window.addEventListener('blur', onLeaveWindow);

    const tickResume = () => {
      if (!kivaraPausedRef.current) return;
      // An auto-pause at the end of the cue is a study decision, not a stuck
      // hover: the watchdog must not undo it (F6).
      if (studyPlaybackRef.current.autoPausedRef.current) return;
      // Only the hover-lookup pause belongs to this watchdog.
      if (pauseOwnerRef.current !== 'lookup') return;
      // A live lookup owns the pause: the pointer resting on ANY Kivara
      // surface (the word, its bridges, the card — all hover zones) or the
      // FOCUS sitting in one of them is not "a stuck pause". The 350 ms tick
      // used to fire mid-lookup because the card is portaled outside the
      // token wrapper and was not a hover zone.
      //
      // Deliberately NOT gated on a remembered "a session is open" flag: if a
      // `mouseleave` is ever lost, that flag would keep the watchdog dead and
      // a real orphan pause would never be rescued. The DOM is the truth.
      if (cursorOverKivaraRef.current || focusInsideKivaraZone()) return;
      if (!videoElement) return;
      if (!videoElement.paused) {
        kivaraPausedRef.current = false;
        pauseOwnerRef.current = 'none';
        setLookupPaused(false);
        return;
      }
      // Stuck paused with no hover — resume.
      hoverRevRef.current += 1;
      const rev = hoverRevRef.current;
      let attempts = 0;
      const tryPlay = () => {
        if (hoverRevRef.current !== rev) return;
        if (!videoElement || !videoElement.paused) {
          kivaraPausedRef.current = false;
          pauseOwnerRef.current = 'none';
          setLookupPaused(false);
          return;
        }
        attempts += 1;
        const p = controllerRef.current ? controllerRef.current.play() : videoElement.play();
        // `typeof p?.then === 'function'` instead of `p && typeof p.then…`:
        // play() is Promise-valued, and a promise in a boolean-conditional
        // position is exactly the accidental-await shape the lint rule bans.
        if (typeof p?.then === 'function') {
          p.then(() => {
            kivaraPausedRef.current = false;
            pauseOwnerRef.current = 'none';
            setLookupPaused(false);
          }).catch((err) => {
            if (attempts < 3 && hoverRevRef.current === rev) {
              setTimeout(tryPlay, 120);
            } else {
              console.warn(
                '[Kivara Lingo] watchdog could not resume video',
                err,
              );
              kivaraPausedRef.current = false;
              pauseOwnerRef.current = 'none';
              setLookupPaused(false);
            }
          });
        } else {
          kivaraPausedRef.current = false;
          pauseOwnerRef.current = 'none';
          setLookupPaused(false);
        }
      };
      tryPlay();
    };
    const interval = window.setInterval(tickResume, 350);

    return () => {
      document.removeEventListener('mousemove', onMove, { capture: true });
      document.removeEventListener('mouseleave', onLeaveWindow);
      window.removeEventListener('blur', onLeaveWindow);
      window.clearInterval(interval);
    };
  }, [videoElement]);

  // User-customisable in-page hotkeys. The chrome.commands API can't be
  // re-bound programmatically, so the combos the user edits in SettingsTab
  // live in `store.shortcuts` and are honoured HERE via a capture-phase
  // keydown listener. Manifest commands (Ctrl+Shift+S / Alt+C / Alt+R / Alt+K)
  // still arrive as RUN_COMMAND messages below.
  //
  // Double-fire guard: we compare against the LIVE bindings from
  // `chrome.runtime.getManifest().commands` (cached into
  // `manifestCombosRef` on mount, then refreshed from
  // chrome.commands.getAll() via the SW's GET_COMMANDS). A hardcoded
  // default drift decays: the manifest says `Ctrl+Shift+S`, not `Ctrl+S`,
  // `Command+S` is not a canonical token (the right one is `Meta+S`).
  // Missing `Ctrl+Shift+S` in the initial Set let a save fire twice per
  // press — once from this handler and once via SW `RUN_COMMAND`.
  const activeCueRef = useRef(activeCue);
  activeCueRef.current = activeCue;
  const videoElementRef = useRef(videoElement);
  videoElementRef.current = videoElement;
  // Initialized from the REAL manifest commands rather than a finger-typed
  // list: the text was wrong (`Command+S` is not a canonical form; the real
  // name is `Meta+S`), AND it was missing `Ctrl+Shift+S` (which IS what the
  // manifest actually ships for `save_word`). Until `GET_COMMANDS` fills
  // this — the launch of a cold SW — a stub Set used to allow Ctrl+Shift+S
  // through to the in-page handler, where the SW was ALSO receiving it via
  // `chrome.commands` → `RUN_COMMAND`. Two cards created per save.
  //
  // Read BOTH `default` and `mac`: a manifest ships per-platform variants
  // (`suggested_key: { default: 'Ctrl+Shift+S', mac: 'Command+Shift+S' }`).
  // Only-default left a Mac machine with `Meta+Shift+S` missing from the
  // Set until GET_COMMANDS filled it — a save could double-fire in the
  // cold-start window.
  //
  // Lazy init: the ref is null on first render, so the set is built once
  // and again only if a later refresh arrives empty.
  const manifestCombosRef = useRef<Set<string> | null>(null);
  if (manifestCombosRef.current === null) {
    manifestCombosRef.current = buildManifestCommandSet();
  }
  useEffect(() => {
    let cancelled = false;
    let lastFetch = 0;
    const refresh = () => {
      // focus + visibilitychange fire together — coalesce.
      const now = Date.now();
      if (now - lastFetch < 1000) return;
      lastFetch = now;
      try {
        // `chrome.commands` does NOT exist in a content-script context —
        // proxy through the SW (GET_COMMANDS) or the guard silently reverts
        // to hardcoded defaults and double-fires remapped combos.
        chrome.runtime.sendMessage({ type: 'GET_COMMANDS' }, (res) => {
          void chrome.runtime.lastError;
          if (cancelled) return;
          const cmds = (res as { ok?: boolean; commands?: Array<{ shortcut?: string }> } | undefined)?.commands;
          if (!res?.ok || !Array.isArray(cmds)) return;
          const next = new Set<string>();
          for (const c of cmds) {
            if (c.shortcut) next.add(normalizeCombo(c.shortcut));
          }
          if (next.size) manifestCombosRef.current = next;
        else if (manifestCombosRef.current !== null) manifestCombosRef.current = next;
        });
      } catch {
        // ignore — fall back to the static defaults above
      }
    };
    refresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Gated on the master `enabled` toggle from the very first line:
      // the review (#6-2) caught that the previous handler had no such
      // check, so with the extension disabled the user could still
      // trigger `repeat_cue` (seek), save-word (Ctrl+Shift+S), toggle
      // subtitles — EVERYTHING — via a keypress aimed at the page. The
      // chrome.commands path goes through RUN_COMMAND (toggle_subtitles
      // etc), but the in-page handler ALSO handled them and had no gate.
      if (!useKivaraStore.getState().enabled) return;
      // Auto-repeat and IME composition, both of which used to sneak a
      // handler through. `e.repeat` is true for every keydown after the
      // first while the user HOLDS the combo — Chrome fires them every
      // ~33 ms — so a held Ctrl+Shift+S created one card per repeat and
      // Alt+R re-seeked on each one. The manifest path does not have this
      // problem (chrome.commands fires once per press), so this was purely
      // the in-page handler's bug. `isComposing` covers the middle of a
      // dead-key or IME sequence.
      if (e.repeat || e.isComposing) return;
      // composedPath, not `e.target`: inside the panel's shadow root the
      // reported target is the host element, so a tagName check would miss
      // the input the user is typing in and fire shortcuts mid-sentence.
      if (eventPathIsEditable(e)) return;
      const combo = comboFromEvent(e);
      if (!combo) return;
      // A combo currently owned by a manifest command fires via
      // chrome.commands → RUN_COMMAND; handling it here too would double-fire.
      if (manifestCombosRef.current?.has(normalizeCombo(combo))) return;
      const map = useKivaraStore.getState().shortcuts;
      // The map is USER-CUSTOMIZED: a raw 'Ctrl+Shift+S' typed string compares
      // fine, but a user-rebound 'command+s' (mac default) or 'ctrl+ shift+k'
      // stored in the persisted state does NOT match the canonical 'Meta+S'
      // that comboFromEvent produces. Normalize BOTH sides of the check —
      // chrome.commands.getAll() is normalized already below, and the map
      // was previously compared verbatim.
      const normRecap = map.recap ? normalizeCombo(map.recap) : null;
      const normPanel = map.panel ? normalizeCombo(map.panel) : null;
      const normSave = map.save ? normalizeCombo(map.save) : null;
      const normToggle = map.toggle ? normalizeCombo(map.toggle) : null;
      const normReplay = map.replay ? normalizeCombo(map.replay) : null;
      // F6 page shortcuts. Everything below talks to the PlaybackController
      // through `studyPlayback`; no direct `currentTime` write is left in App.
      const normPrev = map.prev ? normalizeCombo(map.prev) : null;
      const normNext = map.next ? normalizeCombo(map.next) : null;
      const normReplaySlow = map.replaySlow ? normalizeCombo(map.replaySlow) : null;
      const normAutoPause = map.autoPause ? normalizeCombo(map.autoPause) : null;
      const normLoop = map.loop ? normalizeCombo(map.loop) : null;
      const normSlower = map.slower ? normalizeCombo(map.slower) : null;
      const normFaster = map.faster ? normalizeCombo(map.faster) : null;
      const normListenFirst = map.listenFirst ? normalizeCombo(map.listenFirst) : null;
      const normTranslation = map.translation ? normalizeCombo(map.translation) : null;
      const normPeek = map.peek ? normalizeCombo(map.peek) : null;
      const normCondense = map.condense ? normalizeCombo(map.condense) : null;
      const normRail = map.rail ? normalizeCombo(map.rail) : null;
      const studyControl = studyPlaybackRef.current;
      if (normRecap && combo === normRecap) {
        e.preventDefault();
        e.stopPropagation();
        window.dispatchEvent(new CustomEvent('kivara-recapture-frame'));
      } else if (normPanel && combo === normPanel) {
        e.preventDefault();
        e.stopPropagation();
        setPanelOpen(!useKivaraStore.getState().panelOpen);
      } else if (normSave && combo === normSave) {
        e.preventDefault();
        e.stopPropagation();
        setSaveTick(Date.now());
      } else if (normToggle && combo === normToggle) {
        e.preventDefault();
        e.stopPropagation();
        const next = !useKivaraStore.getState().subtitlesVisible;
        setSubtitlesVisible(next);
      } else if (normReplay && combo === normReplay) {
        e.preventDefault();
        e.stopPropagation();
        studyControl.replay();
      } else if (normPrev && combo === normPrev) {
        e.preventDefault();
        e.stopPropagation();
        studyControl.prev();
      } else if (normNext && combo === normNext) {
        e.preventDefault();
        e.stopPropagation();
        studyControl.next();
      } else if (normReplaySlow && combo === normReplaySlow) {
        e.preventDefault();
        e.stopPropagation();
        studyControl.replaySlow();
        // The slow pass is invisible for a beat: say which rate is playing.
        toast(t('player.slowReplay', { speed: `${SLOW_REPLAY_RATE}×` }), { duration: 1100 });
      } else if (normAutoPause && combo === normAutoPause) {
        e.preventDefault();
        e.stopPropagation();
        const state = useKivaraStore.getState();
        const next = !state.study.autoPauseCue;
        state.setStudy((prev) => ({ ...prev, autoPauseCue: next }));
        toast.message(next ? t('rail.autoPause') : t('rail.autoPauseOff'), { duration: 1100 });
      } else if (normLoop && combo === normLoop) {
        e.preventDefault();
        e.stopPropagation();
        if (studyLoopRange) {
          setStudyLoopRange(null);
          toast.message(t('player.loopOff'), { duration: 1100 });
        } else {
          const next = !studyControl.loop;
          studyControl.setLoop(next);
          toast.message(next ? t('player.loopOn') : t('player.loopOff'), { duration: 1100 });
        }
      } else if (normSlower && combo === normSlower) {
        e.preventDefault();
        e.stopPropagation();
        toast(t('player.speedNow', { speed: `${studyControl.stepSpeed(-1)}×` }), { duration: 1100 });
      } else if (normFaster && combo === normFaster) {
        e.preventDefault();
        e.stopPropagation();
        toast(t('player.speedNow', { speed: `${studyControl.stepSpeed(1)}×` }), { duration: 1100 });
      } else if (normListenFirst && combo === normListenFirst) {
        e.preventDefault();
        e.stopPropagation();
        const state = useKivaraStore.getState();
        state.setStudy((prev) => ({ ...prev, listenFirst: !prev.listenFirst }));
      } else if (normTranslation && combo === normTranslation) {
        e.preventDefault();
        e.stopPropagation();
        const state = useKivaraStore.getState();
        const order = ['visible', 'blur', 'hidden'] as const;
        const next = order[(order.indexOf(state.study.translation) + 1) % order.length];
        state.setStudy((prev) => ({ ...prev, translation: next }));
        toast(t(`tr.${next}`), { duration: 1100 });
      } else if (normPeek && combo === normPeek) {
        e.preventDefault();
        e.stopPropagation();
        peekKeyRef.current = e.key.toLowerCase();
        setPeekActive(true);
      } else if (normCondense && combo === normCondense) {
        e.preventDefault();
        e.stopPropagation();
        const state = useKivaraStore.getState();
        const next = !state.study.condenseSilences;
        state.setStudy((prev) => ({ ...prev, condenseSilences: next }));
        toast.message(next ? t('condense.title') : t('condense.short'), { duration: 1100 });
      } else if (normRail && combo === normRail) {
        e.preventDefault();
        e.stopPropagation();
        toggleRail();
      } else {
        // This branch is only reached when nothing matched, so it cannot
        // double-report. One ping per genuinely-unmapped keypress — the same
        // guard the service worker uses: still loud in dev, silent in a
        // production build.
        dbgOnce('[Kivara Lingo] unmapped custom combo:', combo);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    const onKeyUp = (e: KeyboardEvent) => {
      if (peekKeyRef.current && e.key.toLowerCase() === peekKeyRef.current) {
        peekKeyRef.current = null;
        setPeekActive(false);
      }
    };
    const clearPeek = () => {
      peekKeyRef.current = null;
      setPeekActive(false);
    };
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', clearPeek);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', clearPeek);
    };
  }, [setPanelOpen, setSubtitlesVisible, toggleRail, studyLoopRange]);

  // Bridge runtime messages (from background) → local actions.
  // Also listens for the in-page `kivara-recapture-frame` event fired by
  // the user-shortcut listener above when the user rebound recapture to
  // a non-manifest combo (manifest Alt+V arrives as RUN_COMMAND instead).
  useEffect(() => {
    const doRecaptureFrame = () => {
      // Tier 1.2: re-capture the current video frame and patch the
      // most recently saved Anki note. Useful when the auto-captured
      // frame caught a transition / fade / loading spinner.
      const ref = lastSavedNoteRef.current;
      if (!videoElement || !ref) {
        toast.message(
          t('app.noRecentCard'),
          { duration: 1800 },
        );
        return;
      }
      // PR #174: DRM pixels are protected — no canvas is ever built, and the
      // toast explains instead of shipping a black rectangle.
      if (hasEncryptedMediaKeys(videoElement)) {
        toast.error(t(CAPTURE_FAILED));
        return;
      }
      void captureFrame(videoElement).then(async (frameDataUrl) => {
        if (!frameDataUrl) {
          toast.error(t(CAPTURE_FAILED));
          return;
        }
        try {
          const response = (await sendMessage(
            'UPDATE_NOTE_FRAME',
            {
              noteId: ref.noteId,
              fieldName: ref.fieldName,
              frame: frameDataUrl,
            },
            'background',
          )) as { ok: boolean; error?: string };
          if (response?.ok) {
            toast.success(t('app.frameUpdated'), { duration: 1600 });
          } else {
            toast.error(response?.error ?? t('app.frameUpdateError'));
          }
        } catch (err) {
          const reason = err instanceof Error ? err.message : t('app.unknownReason');
          toast.error(`${t('app.frameUpdateError')}: ${reason}`);
        }
      });
    };
    const handler = (msg: { type?: string; command?: string }, _sender: unknown, sendResponse: (response: { ok: boolean }) => void) => {
      // Same gate as the in-page handler (#6-2 from the review): a
      // chrome.commands message from the service worker fires VERBATIM
      // even when the user disabled the extension from Settings, so
      // Alt+R used to seek the video and Ctrl+Shift+S saved a word with the
      // whole extension off. `toggle_panel` is intentionally exempt (it is
      // the same `chrome.action` click path a user takes when opening the
      // preferences) but every other manifest command is gated — see
      // RUN_COMMAND_GATE.
      if (msg?.type === 'RUN_COMMAND' && RUN_COMMAND_GATE.has(msg.command ?? '')) {
        if (!useKivaraStore.getState().enabled) return;
      }
      if (msg?.type === 'CARD_SAVED') {
        // The worker's alarm drain created a note: re-dispatch as the same
        // in-page event the panel retry uses, so overlay + cache paint it.
        const detail = (msg as { token?: string; identityKey?: string; noteId?: number });
        if (detail.token || detail.identityKey) {
          window.dispatchEvent(new CustomEvent(CARD_SAVED_EVENT, {
            detail: { token: detail.token, identityKey: detail.identityKey, noteId: detail.noteId },
          }));
        }
      } else if (msg?.type === 'TOGGLE_PANEL') {
        setPanelOpen(!useKivaraStore.getState().panelOpen);
      } else if (msg?.type === 'OPEN_PANEL') {
        // Only the mounted App can answer the popup's gear. An explicit ack
        // lets `openSettingsOnPanel` fall back to the options page on routes
        // where content scripts are loaded but App never mounts (e.g.
        // netflix.com/browse): there `sendMessage` resolves to undefined.
        if (!useKivaraStore.getState().enabled) return;
        // The popup's gear names the tab it wants (the mock's gear opens the
        // panel's Preferences); the toolbar button sends nothing and the panel
        // keeps whatever tab it was on.
        const requested = requestedPanelTab(msg);
        if (requested) {
          setPanelTab(requested);
          void preparePanelTab(requested);
        }
        setPanelOpen(true);
        sendResponse?.({ ok: true });
      } else if (msg?.type === 'CLOSE_PANEL') {
        setPanelOpen(false);
      } else if (msg?.type === 'RUN_COMMAND') {
        switch (msg.command) {
          case 'save_word':
          case 'save_word_alt':
            // Tier 1.5: keep two commands wired to the same handler so the
            // user can bind whichever combo (Ctrl+Shift+S or Ctrl+S, etc.)
            // doesn't collide with the host page / browser on their setup.
            setSaveTick(Date.now());
            break;
          case 'toggle_subtitles': {
            // Tier 1.2: actually toggle the subtitle overlay visibility.
            // Distinct from the master `enabled` toggle so the user can
            // briefly peek at unsubtitled content without disabling
            // everything else (audio capture, panel, AnkiConnect retries).
            const next = !useKivaraStore.getState().subtitlesVisible;
            setSubtitlesVisible(next);
            toast.message(
              next ? t('app.subtitlesVisible') : t('app.subtitlesHidden'),
              { duration: 1400 },
            );
            break;
          }
          // Tier 1.2: rename to match manifest.json `repeat_cue` so Alt+R
          // actually rewinds the cue. The legacy `repeat_phrase` is kept as
          // an alias for any external script that may still send it.
          case 'repeat_cue':
          case 'repeat_phrase':
            studyPlaybackRef.current.replay();
            flashCue(t('shortcut.replay'));
            break;
          case 'recapture_frame':
            doRecaptureFrame();
            break;
          case 'toggle_panel':
            // Tier 1.2: Alt+K arrives as a manifest command through the
            // service worker. Without the case the handler fell into the
            // default branch, which logged "unknown command" and dropped
            // it — the shortcut did nothing on any platform, on Mac
            // (where Option is the Alt carrier) it never even reached
            // the listener. The store toggle IS the product behavior.
            setPanelOpen(!useKivaraStore.getState().panelOpen);
            break;
          case 'show_translation':
            // Translation is already shown automatically on hover. Kept here
            // so unknown commands don't fall through to the default warning,
            // but no UI action is needed.
            break;
          default:
            console.warn('[Kivara Lingo] unknown command:', msg.command);
            break;
        }
      }
    };
    const onRecaptureEvent = () => doRecaptureFrame();
    chrome.runtime.onMessage.addListener(handler);
    window.addEventListener('kivara-recapture-frame', onRecaptureEvent);
    // Same bridge for the in-page "Reproducir frase" button on the subtitle
    // overlay: it dispatches this event, which performs the seek the
    // hotkey (Alt+R) also performs, so the button and the hotkey are the
    // SAME action rather than a button that silently swallowed clicks.
    const onRepeatCueEvent = () => {
      // Same gate: with the extension off, the SubtitleOverlay button
      // should not seek the video either. See the review's #6-2 note on
      // the in-page and switch cases.
      if (!useKivaraStore.getState().enabled) return;
      studyPlaybackRef.current.replay();
      flashCue(t('shortcut.replay'));
    };
    window.addEventListener('kivara-repeat-cue', onRepeatCueEvent);
    return () => {
      chrome.runtime.onMessage.removeListener(handler);
      window.removeEventListener('kivara-recapture-frame', onRecaptureEvent);
      window.removeEventListener('kivara-repeat-cue', onRepeatCueEvent);
    };
  }, [setPanelOpen, setSubtitlesVisible, videoElement, flashCue]);

  // Per-CARD recapture: the Recent cards editor dispatches this in-page event
  // (panel and overlay share this context). The frame comes from the live
  // video; the worker resolves the note through the card id, never through
  // `lastSavedNote`, and rewrites a queued card's retry payload when needed.
  useEffect(() => {
    const onRecaptureCard = (event: Event) => {
      const cardId = (event as CustomEvent<{ cardId?: string }>).detail?.cardId;
      if (!cardId) return;
      if (!videoElement) {
        toast.error(t('recent.recaptureNoVideo'));
        return;
      }
      if (hasEncryptedMediaKeys(videoElement)) {
        toast.error(t(CAPTURE_FAILED));
        return;
      }
      void captureFrame(videoElement).then(async (frameDataUrl) => {
        if (!frameDataUrl) {
          toast.error(t(CAPTURE_FAILED));
          return;
        }
        try {
          const response = (await sendMessage(
            'CARD_RECAPTURE_FRAME',
            { cardId, frame: frameDataUrl },
            'background',
          )) as { ok: boolean; queued?: boolean; error?: string };
          if (!response.ok) {
            toast.error(response.error ?? t(CAPTURE_FAILED));
            return;
          }
          toast.success(response.queued ? t('recent.recapturedQueued') : t('recent.recaptured'));
        } catch {
          toast.error(t(CAPTURE_FAILED));
        }
      });
    };
    window.addEventListener('kivara-recapture-card', onRecaptureCard);
    return () => window.removeEventListener('kivara-recapture-card', onRecaptureCard);
  }, [videoElement]);

  const ensureSubtitleAudioReady = useCallback(async (): Promise<SubtitleAudioAnchor> => {
    if (!videoElement || !displayCue?.end) {
      return captureAnchor(
        videoElement ? videoElement.currentTime * 1000 : adapter?.getCurrentTime?.(),
        videoElement?.paused,
        Date.now(),
      );
    }

    const currentMs = videoElement.currentTime * 1000;
    const remainingMs = displayCue.end - currentMs;
    if (!videoElement.paused || remainingMs <= 120) {
      return captureAnchor(currentMs, videoElement.paused, Date.now());
    }

    const originalMs = videoElement.currentTime * 1000;
    const originalKivaraPaused = kivaraPausedRef.current;
    const originalPauseOwner = pauseOwnerRef.current;
    // The rewind after the audio pass goes through the PlaybackController:
    // on Netflix a `currentTime` write interrupts playback (M7375).
    const restore = async () => {
      const controller = episode.controller;
      if (!controller) return;
      try {
        await controller.seek(originalMs);
      } catch (err) {
        console.warn('[Kivara Lingo] could not restore video time after audio capture', err);
      }
    };
    const targetSeconds = displayCue.end / 1000 + 0.25;
    const timeoutMs = Math.min(Math.max(remainingMs + 750, 1_000), 10_000);

    try {
      hoverRevRef.current += 1;
      // El arranque va ACOTADO: `play()` no resuelve hasta que el vídeo
      // reproduce de verdad, así que sobre un stream atascado se queda
      // pendiente para siempre. Es un tope, no un parche: si no arranca dentro
      // del presupuesto, el `catch` de abajo usa el respaldo que el guardado ya
      // preveía (ancla en la posición original + TTS) y la nota se crea igual.
      await playWithinDeadline(videoElement, timeoutMs, 'la reproducción no arrancó');
      await waitForVideoTime(videoElement, targetSeconds, timeoutMs);
      const audioAnchor = videoElement.currentTime * 1000;
      const wallClockAtSave = Date.now();
      if (episode.controller) episode.controller.pause();
      else videoElement.pause();
      await restore();
      kivaraPausedRef.current = originalKivaraPaused;
      pauseOwnerRef.current = originalPauseOwner;
      return captureAnchor(audioAnchor, false, wallClockAtSave);
    } catch (err) {
      try {
        if (!videoElement.paused) {
          if (episode.controller) episode.controller.pause();
          else videoElement.pause();
        }
      } catch {
        // ignore pause failures
      }
      await restore();
      kivaraPausedRef.current = originalKivaraPaused;
      pauseOwnerRef.current = originalPauseOwner;
      const reason = err instanceof Error ? err.message : 'no se pudo reproducir temporalmente';
      console.warn('[Kivara Lingo] subtitle audio completion failed; using TTS fallback', reason);
      return captureAnchor(originalMs, true, Date.now());
    }
  }, [displayCue?.end, adapter, videoElement, episode.controller]);

  /**
   * Scene media for "Add this scene": the same frame sampler and the same
   * audio-completion rule the save path uses, but nothing here blocks the
   * note update. A failed frame or an inactive tab-capture session simply
   * leaves that half missing and `addSceneToNote` reports it as a soft note.
   */
  const captureSceneMedia = useCallback(async (pre?: {
    frame?: string;
    cueStart?: number;
    cueEnd?: number;
    videoTimeAtSave?: number;
    savedAtWallClock?: number;
  }): Promise<SceneMedia> => {
    const scene: SceneMedia = {};
    if (pre?.frame) {
      // The frame was already captured at save time — reuse it verbatim.
      scene.frame = pre.frame;
    } else if (videoElement && !hasEncryptedMediaKeys(videoElement)) {
      // PR #174: a DRM element captures nothing — the orchestrator's
      // web-image fallback takes over, and no GPU readback is attempted.
      try {
        const frame = await captureBestFrame(
          videoElement,
          { start: displayCue?.start, end: displayCue?.end },
          {
            // Netflix never gets a seek (M7375): sample the current frame.
            seek:
              adapter?.platform === 'netflix' || !episode.controller
                ? undefined
                : (timeMs) => episode.controller!.seek(timeMs),
          },
        );
        if (frame) scene.frame = frame;
      } catch {
        // Best-effort: the note is updated without a frame.
      }
    }
    try {
      if (pre?.cueStart != null && pre.cueEnd != null && pre.videoTimeAtSave != null) {
        // SAVED scene: the wall-clock window is computed from the saved
        // anchor by the background (EXTRACT_CUE_CLIP), not from "now".
        const clip = (await sendMessage(
          'EXTRACT_CUE_CLIP',
          {
            cueStartMs: pre.cueStart,
            cueEndMs: pre.cueEnd,
            videoTimeAtSave: pre.videoTimeAtSave,
            requestedAt: pre.savedAtWallClock,
          },
          'background',
        )) as AudioClipResponse;
        if (clip?.ok && clip.dataUrl) scene.audio = clip.dataUrl;
      } else {
        // Live scene: play the line to its end (or record it live) exactly as
        // a save does, then slice the clip the tab-capture buffer now holds.
        const anchor = await ensureSubtitleAudioReady();
        const startMs = displayCue?.start;
        const endMs = anchor.videoTimeAtSave;
        if (startMs != null && endMs != null && endMs > startMs) {
          const clip = (await sendMessage(
            'EXTRACT_AUDIO_CLIP',
            { startMs, endMs },
            'background',
          )) as AudioClipResponse;
          if (clip?.ok && clip.dataUrl) scene.audio = clip.dataUrl;
        }
      }
    } catch {
      // Best-effort: the sentence and tags still go through.
    }
    return scene;
  }, [videoElement, displayCue?.start, displayCue?.end, adapter, episode.controller, ensureSubtitleAudioReady]);

  /**
   * The save shortcut found nothing unambiguous. The prototype's rule: explain
   * instead of guessing — hidden subtitles and Reading mode each have their own
   * instruction, and the combo is named only when the user has one bound.
   */
  const handleNothingToSave = useCallback((reason: 'several' | 'none') => {
    const state = useKivaraStore.getState();
    const combo = state.shortcuts.toggle;
    const message = !state.subtitlesVisible
      ? t('app.saveHintHidden', { combo: combo ? ` (${combo})` : '' })
      : state.mode === 'reading'
        ? t('app.saveHintReading')
        : reason === 'none'
          ? t('app.saveHintNone')
          : t('app.saveHint');
    toast.message(message, { duration: 3000 });
  }, []);

  /**
   * "View queue" on a save that failed: open the panel and land on Cards, the
   * tab that owns the retry queue. The tab is local state in SidePanel, so the
   * event is the seam.
   */
  const handleViewQueue = useCallback(() => {
    setPanelOpen(true);
    window.dispatchEvent(new Event(OPEN_CARDS_EVENT));
  }, [setPanelOpen]);

  const handleSaveCard = useCallback(
    async (
      token: string | undefined,
      sentence: string,
      cueLine?: number,
      contextGloss?: string,
      sentenceTranslation?: string,
      forceNewSense?: boolean,
      phraseLevel?: boolean,
        /** The scene captured by the save that produced the reused notice. */
        pre?: {
          frame?: string;
          cueStart?: number;
          cueEnd?: number;
          sentence?: string;
          sentenceTranslation?: string;
          sentenceTranslationSource?: 'ai' | 'native-track' | 'machine-translation';
          aiGloss?: string;
          aiSenseNote?: string;
          aiCategory?: string;
          contextLines?: { prev?: string; next?: string };
          videoTimeAtSave?: number;
          videoPausedAtSave?: boolean;
          savedAtWallClock?: number;
          identityKey?: string;
          surface?: string;
          pos?: string;
          contextGlossSource?: 'contextual' | 'local-default';
          target?: LexicalTarget;
          decision?: ContextDecision;
          nativeHint?: string;
          nativeHintKind?: NativeHintKind;
        },
        /**
         * Explicit EPISODE index from the transcript rail: the word lives in
         * `episode.cues[episodeIndex]`, which may not be the active cue.
         * The scene (sentence/window/context) comes from THAT line, and
         * live capture only happens while the playhead is inside it.
         */
        episodeIndex?: number,
        /** Part of speech from sentence shape (kivara::pos::*), when known. */
        pos?: string,
        /** Provenance of contextGloss (see CreateCardRequest). */
        contextGlossSource?: 'contextual' | 'local-default',
        /** Canonical lemma key from the rail surfaces (EpisodeWords/popover). */
        explicitIdentityKey?: string,
        /** R4A: identidad de la ocurrencia seleccionada (offsets sobre `sentence`). */
        target?: LexicalTarget,
        /** R4A Bloque 5: decisión contextual compartida del hover. */
        decision?: ContextDecision,
        /** R4A Bloque 5: pista nativa humana y su procedencia explícita. */
        nativeHint?: string,
        nativeHintKind?: NativeHintKind,
      ): Promise<CreateCardResponse> => {
      if (!enabled) return { ok: false, error: 'disabled' };
      const tokenValue = token?.trim() || sentence.trim();
      if (!tokenValue) return { ok: false, error: 'no token' };
      // One card at a time: the capture overlay and the audio completion must
      // not run twice for a double-pressed shortcut.
      if (captureBusyRef.current) return { ok: false, error: 'busy' };
      captureBusyRef.current = true;

      const studyNow = useKivaraStore.getState().study;
      const endDetect = useKivaraStore.getState().capture.endDetect;
      if (captureClearTimer.current) {
        window.clearTimeout(captureClearTimer.current);
        captureClearTimer.current = null;
      }
      setCaptureView({ flash: false, audio: null, frame: 'pending', mode: endDetect });

      const saveToastId = toast.loading(t('app.savingCard'), {
        description: t('app.preparingSave'),
      });

      try {
        // Rail save on an explicit episode line: THAT line's scene wins over
        // the live cue (sentence/window/context), and live capture only runs
        // while the playhead is inside it — capturing another scene's frame
        // or audio for this card would be a silent lie.
        const playheadMs = videoElement ? videoElement.currentTime * 1000 : null;
        const lineScene = episodeIndex != null
          ? episodeLineScene(episode.cues, episodeIndex, playheadMs)
          : undefined;
        const effectivePre = pre ?? (lineScene
          ? {
              sentence: lineScene.sentence,
              cueStart: lineScene.cueStart,
              cueEnd: lineScene.cueEnd,
              contextLines: lineScene.contextLines,
              // No saved frame: capture stays governed by `captureLive` below.
              videoTimeAtSave: playheadMs ?? undefined,
              videoPausedAtSave: videoElement?.paused ?? true,
            }
          : undefined);
        // P2/P6: ONE decision for the saved scene — its frame wins (no
        // shutter at all), its sentence and cue window win over the live cue.
        const liveCueFields = buildCueRequestFields(displayCue, episode.cues, { lineIndex: cueLine });
        const scene = applySavedScene(effectivePre, {
          sentence: liveCueFields.sentence ?? sentence,
          cueStart: liveCueFields.cueStart,
          cueEnd: liveCueFields.cueEnd,
        });
        let frameDataUrl: string | null = scene.frame ?? null;
        const willCaptureLiveFrame = scene.captureFrame
          && Boolean(videoElement)
          && (!lineScene || lineScene.captureLive);
        if (willCaptureLiveFrame) {
          // Best-frame capture: samples the cue window on a paused video to
          // dodge fades / transitions / spinners. Null when every candidate
          // is a dud, letting the orchestrator fall back to a web image.
          frameDataUrl = await captureBestFrame(
            videoElement!,
            { start: displayCue?.start, end: displayCue?.end },
            {
              // Netflix never gets a seek (M7375): sample the current frame.
              seek:
                adapter?.platform === 'netflix' || !episode.controller
                  ? undefined
                  : (timeMs) => episode.controller!.seek(timeMs),
            },
          );
        }
        if (willCaptureLiveFrame) {
          setCaptureView((v) => (v ? { ...v, flash: true, frame: frameDataUrl ? 'ok' : 'failed' } : v));
          if (studyNow.sounds) playSound('shutter');
          await new Promise<void>((resolve) => { window.setTimeout(resolve, 260); });
          setCaptureView((v) => (v ? { ...v, flash: false } : v));
        }

        // Which audio the save will use, computed from the same condition
        // `ensureSubtitleAudioReady` uses: a paused video short of the cue end
        // replays the line; a playing one records it live.
        const remainingMs = videoElement && displayCue?.end != null
          ? displayCue.end - videoElement.currentTime * 1000
          : 0;
        // A saved scene rides along on the explicit-create re-entry: the
        // frame is the SAVED one and the cue window is the SAVED one — the
        // background slices the ring buffer at the saved anchor.
        // A saved scene owns its audio window — never offer a replay of
        // whatever happens to play at click time.
        const audio: CaptureAudio = pre || (lineScene && !lineScene.captureLive)
          ? 'off'
          : !videoElement
            ? 'off'
            : videoElement.paused
              ? (remainingMs > 120 ? 'replay' : 'off')
              : 'live';
        setCaptureView((v) => (v ? { ...v, audio } : v));

        // A rail line INSIDE its window (captureLive, no saved scene) takes
        // the live path exactly like an overlay save; only a saved scene or
        // an out-of-window line keeps the static anchor.
        const audioAnchor = shouldEnsureLiveAudioAnchor({
          hasSavedScene: pre != null,
          captureLive: lineScene ? lineScene.captureLive : null,
        })
          ? await ensureSubtitleAudioReady()
          : { videoTimeAtSave: effectivePre?.videoTimeAtSave ?? 0, videoPausedAtSave: effectivePre?.videoPausedAtSave ?? true };

        const lang = cueLanguageRef.current;
        const activeDeck = ankiMapping.decks?.[lang] ?? ankiMapping.deckName;
        const media = adapter?.getMediaInfo?.();
        const kind = cardKindOf(tokenValue);
        // Neighbouring cues for the `context` field source. Overlapping lines make
        // the active cue id COMPOSITE (`netflix-2000-4000|3300-6000`), so the
        // helper resolves the member lines by their spans (or by time) and, when
        // the overlay knows where the word sits, returns THAT line as the
        // phrase with its own bounds. A selection or the whole plate saves the
        // set. Pure helper so the mapping is unit-tested without React.
        const cueFields = buildCueRequestFields(displayCue, episode.cues, { lineIndex: cueLine });
        // Identity is computed HERE, in the content script: it owns the
        // dictionary, lemmatizer and MWE data. The background only consumes
        // identityKey/surface — one key per lemma across every layer.
        const identitySentence = scene.sentence ?? cueFields.sentence ?? sentence;
        // R4A: si la oración guardada cambia (p. ej. se elige una línea de un
        // plate combinado), los offsets del target se remapean explícitamente.
        // Si no hay correspondencia, se conserva el target con la oración
        // original para que el resolver se abstenga y no use la 1ª aparición.
        let requestTarget = target ?? pre?.target;
        if (requestTarget && sentence && identitySentence && sentence !== identitySentence) {
          requestTarget = remapTargetToSentence(requestTarget, sentence, identitySentence)
            ?? { ...requestTarget, sentence };
        }
        let requestDecision = decision ?? pre?.decision;
        if (requestDecision && sentence && identitySentence && sentence !== identitySentence) {
          const remappedDecision = remapDecisionToSentence(requestDecision, sentence, identitySentence);
          if (remappedDecision) requestDecision = remappedDecision;
        }
        const effectivePos = pos ?? pre?.pos;
        const effectiveGlossSource = contextGlossSource ?? pre?.contextGlossSource;
        const effectiveNativeHint = nativeHint ?? pre?.nativeHint;
        const effectiveNativeHintKind = nativeHintKind ?? pre?.nativeHintKind;
        const identity = identityFor(tokenValue, lang, kind);
        // R4B: look up the validated AI block for the saved sentence/token so
        // its scene translation + gloss + sense note travel to the card. The
        // cue must match the saved sentence exactly (nearest matching cue);
        // a mismatch returns NO block instead of inheriting another cue's AI.
        const aiLook = aiLookaheadRef.current;
        const preferredAiCue = episodeIndex ?? activeCueIndexRef.current;
        const aiMatch = resolveAiCueForSentence(
          episode.cues,
          aiLook.blocks,
          preferredAiCue,
          identitySentence,
        );
        const aiCueIndex = aiMatch.cueIndex;
        const aiAligned = alignAiBlockForSave(
          aiMatch.block,
          aiCueIndex >= 0 ? episode.cues[aiCueIndex]?.text : undefined,
          identitySentence,
          requestTarget,
        );
        const aiBlock = aiAligned.block;
        const aiHint = aiBlock && !phraseLevel
          ? findSubtitleAiHint(aiBlock, Math.max(0, aiCueIndex), {
              token: tokenValue,
              lookupToken: tokenValue,
              lemma: explicitIdentityKey ?? pre?.identityKey ?? identity.key,
              offset: aiAligned.offset,
            })
          : null;
        const aiSentenceTranslation = aiCueIndex >= 0 ? (aiBlock?.translations[aiCueIndex] ?? '').trim() : '';
        const effectiveAiGloss = phraseLevel ? undefined : (aiHint?.gloss ?? pre?.aiGloss);
        const effectiveAiSenseNote = phraseLevel ? undefined : (aiHint?.senseNote ?? pre?.aiSenseNote);
        const effectiveAiCategory = phraseLevel ? undefined : (aiHint?.category ?? pre?.aiCategory);
        const finalSentenceTranslation = (aiSentenceTranslation || pre?.sentenceTranslation || sentenceTranslation)?.trim() || undefined;
        const finalSentenceTranslationSource = aiSentenceTranslation
          ? ('ai' as const)
          : (pre?.sentenceTranslationSource ?? undefined);
        const request: CreateCardRequest = {
          token: tokenValue,
          sentence: identitySentence,
          cardId: newCardId(),
          kind,
          lang,
          // PHRASE-LEVEL saves own their note: no word identity travels.
          // An explicit rail identity (canonical lemma from EpisodeWords /
          // the popover token) wins over the locally derived one — same
          // lemma, same dedupe; the surface travels for the OR query.
          identityKey: phraseLevel ? undefined : (explicitIdentityKey ?? pre?.identityKey ?? identity.key),
          surface: phraseLevel ? undefined : (pre?.surface ?? identity.surface),
          target: requestTarget,
          contextGloss: normalizeContextGloss(effectiveAiGloss ?? contextGloss),
          contextGlossSource: effectiveAiGloss ? 'contextual' : effectiveGlossSource,
          ...(requestDecision ? { decision: requestDecision } : {}),
          ...(effectiveNativeHint?.trim()
            ? { nativeHint: effectiveNativeHint.trim(), nativeHintKind: effectiveNativeHintKind ?? 'unknown' }
            : {}),
          pos: phraseLevel ? undefined : effectivePos,
          sentenceTranslation: finalSentenceTranslation,
          ...(finalSentenceTranslationSource
            ? { sentenceTranslationSource: finalSentenceTranslationSource }
            : {}),
          ...(effectiveAiGloss ? { aiGloss: effectiveAiGloss } : {}),
          ...(effectiveAiSenseNote ? { aiSenseNote: effectiveAiSenseNote } : {}),
          ...(effectiveAiCategory ? { aiCategory: effectiveAiCategory } : {}),
          forceNewSense: forceNewSense || undefined,
          phraseLevel: phraseLevel || undefined,
          deck: activeDeck,
          media,
          contextLines: effectivePre?.contextLines ?? cueFields.contextLines,
          frame: frameDataUrl ?? undefined,
          // The SAVED scene's cue window rides the explicit create.
          cueStart: scene.cueStart,
          cueEnd: scene.cueEnd,
          videoTimeAtSave: pre?.videoTimeAtSave ?? audioAnchor.videoTimeAtSave,
          // The anchor path slices the PAST — the video must not be treated
          // as paused-with-missing-tail (that would fall back to TTS).
          videoPausedAtSave: pre != null ? false : audioAnchor.videoPausedAtSave,
          anchorWallClock: pre?.savedAtWallClock ?? audioAnchor.wallClockAtSave,
          language: lang,
          platform: adapter?.platform,
        };

        try {
          const response = (await sendMessage('CREATE_CARD', request, 'background')) as CreateCardResponse;
          if (response?.ok) {
            // A REUSED note was not created by this save. Never attach Undo,
            // never recapture its media; the word still paints as saved.
            if (response.reused) {
              toast.dismiss(saveToastId);
              // The scene the SAVE captured travels to the notice's actions
              // verbatim: same cue fields, same frame, same note.
              const savedScene = {
                noteId: response.noteId,
                sentence: cueFields.sentence ?? sentence,
                sentenceTranslation: request.sentenceTranslation,
                sentenceTranslationSource: request.sentenceTranslationSource,
                aiGloss: request.aiGloss,
                aiSenseNote: request.aiSenseNote,
                aiCategory: request.aiCategory,
                frame: frameDataUrl ?? undefined,
                cueStart: cueFields.cueStart,
                cueEnd: cueFields.cueEnd,
                contextLines: cueFields.contextLines,
                videoTimeAtSave: audioAnchor.videoTimeAtSave,
                videoPausedAtSave: audioAnchor.videoPausedAtSave,
                savedAtWallClock: audioAnchor.wallClockAtSave,
                identityKey: request.identityKey,
                surface: request.surface,
                pos: request.pos,
                contextGlossSource: request.contextGlossSource,
                target: request.target,
                decision: request.decision,
                nativeHint: request.nativeHint,
                nativeHintKind: request.nativeHintKind,
              };
              // The create action is one-shot: a rapid double click must not
              // send two CREATE_CARD requests for the same meaning.
              let createFired = false;
              showCardReused(
                response.reused,
                tokenValue,
                response.canAddScene === false
                  ? undefined
                  : () => {
                      void addContextRef.current?.(tokenValue, sentence, kind, cueLine, savedScene);
                    },
                response.sense,
                response.storedGloss,
                response.contextGloss,
                // A forced response NEVER re-offers "Create": the user just
                // clicked it, and the meaning already exists on the note.
                response.reused === 'other-context' && !response.forcedMatch
                  ? () => {
                      if (createFired) return;
                      createFired = true;
                      const runCreate = () =>
                        createSenseRef.current?.(tokenValue, sentence, cueLine, contextGloss, savedScene)
                        ?? Promise.resolve({ ok: false } as CreateCardResponse);
                      if (captureBusyRef.current) {
                        // Never lose the click: queue it behind the running
                        // save and say so.
                        senseGateRef.current.push(runCreate);
                        toast.message(t('app.createQueued'), {
                          description: tokenValue,
                          duration: 3000,
                        });
                        return;
                      }
                      void runCreate();
                    }
                  : undefined,
                response.canAddScene,
                `kivara-reused-${request.cardId ?? ''}`,
                response.forcedMatch,
              );
              if (!phraseLevel) {
                // A phrase-level save is a SCENE, not vocabulary: it must not
                // mark the lemma's study state nor paint the word saved.
                recordCardSaved(lang, request.identityKey ?? identity.key);
                // The rail's saved filter and the overlay's pre-painted marks
                // read this set: keep it live with the save. The surface key
                // travels too: a base word misread by the -er rule ("paper"
                // -> "pap") still has to light up under its visible lemma.
                const savedKeys = [request.identityKey ?? identity.key, tokenValue];
                setInitialSavedWords((prev) => {
                  const next = new Set(prev);
                  for (const key of savedKeys) {
                    const normalized = key.trim().toLowerCase();
                    if (normalized) next.add(normalized);
                  }
                  savedWordsCacheRef.current.set(activeDeck ?? '', next);
                  return next;
                });
              }
              if (studyNow.sounds) playSound('saved');
              return {
                ok: true, noteId: response.noteId, warnings: response.warnings,
                reused: response.reused, sense: response.sense,
                storedGloss: response.storedGloss, contextGloss: response.contextGloss,
                canAddScene: response.canAddScene, forcedMatch: response.forcedMatch,
              };
            }
            // Remember the noteId + frame field so `recapture_frame` (Alt+V)
            // can update this specific note.
            if (response.noteId != null) {
              lastSavedNoteRef.current = {
                noteId: response.noteId,
                fieldName: findFrameFieldName(ankiMapping.fieldSources) ?? null,
              };
            }
            // The saved notice carries the Undo action (delete the note just
            // created) and the save's warnings as amber notes — the card is
            // saved either way, so the toast explains instead of blocking.
            toast.dismiss(saveToastId);
            showCardSaved(
              {
                noteId: response.noteId,
                text: tokenValue,
                deck: activeDeck ?? '',
                cardId: request.cardId,
                identityKey: request.identityKey,
              },
              withAudioHint(response.warnings ?? [], {
                audioCaptureActive: useKivaraStore.getState().audioCaptureActive,
                combo: useKivaraStore.getState().shortcuts.save || undefined,
              }),
            );
            if (studyNow.sounds) playSound('saved');
            // F5: the word now has a card. A «known» hand mark gives way to
            // it (the word becomes learning), the interval is cached at 0 and
            // a background refresh reads the real one from Anki.
            if (!phraseLevel) {
              // A phrase-level save is a SCENE, not vocabulary: it must not
              // mark the lemma's study state nor paint the word saved.
              recordCardSaved(lang, request.identityKey ?? identity.key);
              // The rail's saved filter and the overlay's pre-painted marks
              // read this set: keep it live with the save. The surface key
              // travels too: a base word misread by the -er rule ("paper"
              // -> "pap") still has to light up under its visible lemma.
              const savedKeys = [request.identityKey ?? identity.key, tokenValue];
              setInitialSavedWords((prev) => {
                const next = new Set(prev);
                for (const key of savedKeys) {
                  const normalized = key.trim().toLowerCase();
                  if (normalized) next.add(normalized);
                }
                savedWordsCacheRef.current.set(activeDeck ?? '', next);
                return next;
              });
            }
            // The success path must RETURN its own envelope: falling through
            // used to report every created card as a failure, so the green
            // "saved" highlight never painted.
            return { ok: true, noteId: response.noteId, warnings: response.warnings };
          }
          showCardSaveError(
            response?.error,
            response?.queued === true,
            saveToastId,
            handleViewQueue,
            response?.errorCode,
          );
          if (studyNow.sounds) playSound('error');
          return response ?? { ok: false, error: 'unknown' };
        } catch (err) {
          const reason = err instanceof Error ? err.message : t('app.unknownReason');
          showCardSaveError(reason, false, saveToastId, handleViewQueue);
          if (studyNow.sounds) playSound('error');
          return { ok: false, error: reason };
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : t('app.unknownReason');
        showCardSaveError(reason, false, saveToastId, handleViewQueue);
        if (studyNow.sounds) playSound('error');
        return { ok: false, error: reason };
      } finally {
        captureBusyRef.current = false;
        // A "create this meaning" click queued behind this save runs now.
        senseGateRef.current.open();
        captureClearTimer.current = window.setTimeout(() => {
          setCaptureView(null);
          captureClearTimer.current = null;
        }, 700);
      }
    },
    // deps: everything handleSaveCard touches at closure time.
    // SubtitleOverlay's useMemo also lists handleSaveCard — its identity
    // must change when ankiMapping or cue change, which keeps the overlay
    // consistent when deck/adapter/config change.
    [enabled, displayCue, videoElement, adapter, ensureSubtitleAudioReady, ankiMapping, episode.controller, episode.cues, handleViewQueue],
  );

  /**
   * "See in Anki" from the word card: open the user's browser on the note
   * that holds this headword. Built with the same exact-query helper the
   * save path uses, so quotes/asterisks in a token cannot widen the search.
   */
  const handleSeeInAnki = useCallback(async (token: string) => {
    const lang = cueLanguageRef.current;
    const deck = ankiMapping.decks?.[lang] ?? ankiMapping.deckName;
    const fieldName = Object.entries(ankiMapping.fieldSources ?? {}).find(
      ([, source]) => source === 'selection',
    )?.[0] ?? 'Front';
    const identity = identityFor(token, lang);
    const query = buildIdentityNoteQuery({
      deckName: deck,
      modelName: ankiMapping.modelName,
      fieldName,
      identityKey: identity.key,
      surface: identity.surface,
    });
    if (!query) {
      toast.error(t('wp.openInAnkiFailed'));
      return;
    }
    const res = (await sendMessage('ANKI_BROWSE', { query }, 'background')) as AnkiBrowseResponse;
    if (res?.ok) toast(t('wp.openedInAnki'), { description: token, duration: 2200 });
    else toast.error(t('wp.openInAnkiFailed'), { description: res?.error });
  }, [ankiMapping]);

  /**
   * "Add this scene": attach the current line, its frame and its audio to the
   * note the word already has, instead of creating a duplicate card. `kind`
   * and `token` are the real card flavour and headword, so the tags and the
   * note lookup match the card the user is looking at.
   */
  const handleAddContext = useCallback(async (
    token: string,
    sentence: string,
    kind: CreateCardKind,
    cueLine?: number,
    pre?: {
      noteId?: number;
      sentence?: string;
      frame?: string;
      cueStart?: number;
      cueEnd?: number;
      videoTimeAtSave?: number;
      videoPausedAtSave?: boolean;
      savedAtWallClock?: number;
      identityKey?: string;
      surface?: string;
    },
  ) => {
    if (!enabled) return;
    // One capture at a time, same lock the save path holds.
    if (captureBusyRef.current) return;
    captureBusyRef.current = true;
    try {
      const lang = cueLanguageRef.current;
      const deck = ankiMapping.decks?.[lang] ?? ankiMapping.deckName;
      const media = adapter?.getMediaInfo?.();
      const fieldName = Object.entries(ankiMapping.fieldSources ?? {}).find(
        ([, source]) => source === 'selection',
      )?.[0] ?? 'Front';
      const identity = identityFor(token, lang, kind);
      await addSceneToNote(
        {
          token,
          // The identity the SAVE sent travels verbatim — a phrase-level save
          // sent none, so the scene lookup falls to the exact selection field.
          identityKey: sceneIdentity(pre, identity),
          surface: sceneSurface(pre, identity),
          // The save already captured THIS scene: its cue fields travel
          // verbatim, so the notice's action never re-derives the line.
          sentence: pre?.sentence
            ?? buildCueRequestFields(displayCue, episode.cues, { lineIndex: cueLine }).sentence
            ?? sentence,
          kind,
          deck,
          fieldName,
          tags: buildCardTags(kind, media, lang),
          origin: cardSourceFromMedia(media),
          ...(pre?.noteId != null ? { noteId: pre.noteId } : {}),
        },
        () => captureSceneMedia({
          frame: pre?.frame,
          cueStart: pre?.cueStart,
          cueEnd: pre?.cueEnd,
          videoTimeAtSave: pre?.videoTimeAtSave,
          savedAtWallClock: pre?.savedAtWallClock,
        }),
      );
    } finally {
      captureBusyRef.current = false;
      // A queued "create this meaning" click runs when the scene update ends.
      senseGateRef.current.open();
    }
  }, [enabled, adapter, ankiMapping, captureSceneMedia, displayCue, episode.cues]);
  // Expose the add-context flow to the earlier save handler without a dep cycle.
  addContextRef.current = handleAddContext;
  // Re-enter the save handler with forceNewSense on an explicit user click.
  createSenseRef.current = (token, sentence, cueLine, gloss, pre) =>
    handleSaveCard(
      token, sentence, cueLine, gloss, pre?.sentenceTranslation, true, undefined, pre, undefined,
      pre?.pos, pre?.contextGlossSource, pre?.identityKey, pre?.target, pre?.decision,
      pre?.nativeHint, pre?.nativeHintKind,
    );

  const overlayPortal = useMemo(() => {
    if (!videoOverlayRoot || !enabled || !subtitlesVisible) return null;
    return createPortal(
      // Re-provide the VIDEO host's portal container for this subtree: it
      // lives in a different shadow root than the panel tree, and a portal
      // opened inside it (InfoHint hint, dialog) must follow the video host —
      // which fullscreen-overlay-core keeps inside the player, and the player
      // is what the site fullscreenes.
      <PortalContainerProvider container={videoPortalContainer ?? null}>
        <div
          data-popover-boundary
          className={`absolute inset-0 pointer-events-none ${isDarkMode ? 'dark' : 'light'}`}
          style={{ colorScheme: isDarkMode ? 'dark' : 'light' }}
        >
          <SubtitleOverlay
            noCuesNotice={noCuesNotice}
            noticePlatform={adapter?.platform}
            platform={adapter?.platform ?? undefined}
            playback={adapter?.playback ?? null}
            languageMismatch={languageMismatch}
            subtitleStyles={subtitleStyles}
            cue={displayCue}
            altCue={displayAltCue}
            mode={mode}
            peek={peekActive}
            saveRequestKey={saveTick}
            onSaveCard={(token, sentence, lineIndex, gloss, native, phrase, pos, glossSource, target, decision, nativeHint, nativeHintKind, forceNewSense) =>
              handleSaveCard(token, sentence, lineIndex, gloss, native, forceNewSense, phrase, undefined, undefined, pos, glossSource, undefined, target, decision, nativeHint, nativeHintKind)}
            onReplaySlow={studyPlayback.replaySlow}
            onSeeInAnki={handleSeeInAnki}
            hideCornerBadges={ownedBar}
            onAddContext={handleAddContext}
            onTokenHoverChange={handleTokenHoverChange}
            onNothingToSave={handleNothingToSave}
            initialSavedWords={initialSavedWords}
            playing={playing}
            expandedMWEs={expandedMWEs}
            setExpandedMWEs={setExpandedMWEs}
            // The owned bar hosts the badges on its top tray instead.
            capturing={captureView !== null}
            barHeightPx={ownedBar ? ownedBarVisibility.height : 0}
            study={studyBinding}
            // The rail is the only place an explanation renders, and it now
            // lives beside the panel instead of being replaced by it (#38) —
            // `requestExplain` opens the rail, so the action needs no panel
            // gate.
            onExplain={aiOn ? requestExplain : undefined}
            aiAnalysis={activeCueIndex >= 0 ? aiLookahead.getBlock(activeCueIndex) : null}
            aiCueIndex={Math.max(0, activeCueIndex)}
            aiCueText={activeCueIndex >= 0 ? episode.cues[activeCueIndex]?.text ?? null : null}
          />
          <CaptureOverlay view={captureView} cardTheme={resolvedCardTheme} />
          {/* A capture is its own state: no pause pill over the shutter. */}
          {captureView === null && (
            <StudyPausedPill
              atCueEnd={studyPlayback.autoPaused}
              lookupPaused={lookupPaused}
              peekActive={peekActive}
              flash={cueFlash}
              onResume={studyPlayback.resume}
            />
          )}
        </div>
      </PortalContainerProvider>,
      videoOverlayRoot,
    );
  }, [
    ownedBar,
    displayCue,
    displayAltCue,
    // deps kept EXPLICIT and CONTIGUOUS — a fix for the audit's #10:
    // `initialSavedWords`, `ankiMapping`, `handleSaveCard`,
    // `videoElement`, `adapter` and `ensureSubtitleAudioReady` were
    // missing before, which meant: a new fetch resolved but the memo did
    // NOT recompute, so the overlay kept showing the empty green-token
    // state; `handleSaveCard` held on to the PREVIOUS ankiMapping
    // closure and appended to the wrong deck until an unrelated event
    // forced a refresh. handleSaveCard is `useCallback`-wrapped with
    // exactly this deps list AND the functions it closes over, so
    // including it here is a no-op when nothing changes and a refresh
    // when deck or adapter change.
    //
    // ankiMapping / videoElement / ensureSubtitleAudioReady are listed ONCE
    // through their consumers, all present below: ankiMapping flows through
    // handleSaveCard, handleAddContext and handleSeeInAnki; videoElement and
    // ensureSubtitleAudioReady flow through handleSaveCard and
    // handleAddContext (via captureSceneMedia). A change in any of the three
    // still recomputes the portal — the redundant copies the linter flagged
    // are gone without weakening the refresh guarantee.
    initialSavedWords,
    handleSaveCard,
    handleSeeInAnki,
    handleAddContext,
    adapter,
    videoPortalContainer,
    enabled,
    subtitlesVisible,
    // QA finding (real Netflix): a memoized portal freezes its subtree — a
    // prop missing from these deps never updates. `noCuesNotice` was absent,
    // so the overlay kept an empty caption forever while the rail (rendered
    // outside the memo) showed the notice correctly.
    noCuesNotice,
    languageMismatch,
    isDarkMode,
    mode,
    saveTick,
    subtitleStyles,
    videoOverlayRoot,
    handleTokenHoverChange,
    playing,
    expandedMWEs,
    captureView,
    ownedBarVisibility.height,
    studyBinding,
    aiOn,
    requestExplain,
    handleNothingToSave,
    lookupPaused,
    studyPlayback.autoPaused,
    studyPlayback.resume,
    studyPlayback.replaySlow,
    peekActive,
    resolvedCardTheme,
    // The cue-nav HUD label: a prop of the memoized subtree (the QA rule this
    // whole list exists for — a prop missing here never updates).
    cueFlash,
    // R4B: AI lookahead blocks / current cue drive aiAnalysis + aiCueIndex.
    aiLookahead,
    activeCueIndex,
    episode.cues,
  ]);

  // One props object for both panel surfaces. `panelTab` lives in App, so the
  // docked → floating hand-off cannot reset the tab the user was reading.
  const commonPanelProps = {
    isDarkMode,
    toggleDarkMode: () => setIsDarkMode(!isDarkMode),
    styles: subtitleStyles,
    setStyles: setSubtitleStyles,
    mapping: ankiMapping,
    setMapping: setAnkiMapping,
    episode: { cues: episode.cues, lang: cueLanguage },
    onOpenEpisodeWords: () => {
      railViewStore.set('words');
      if (!useKivaraStore.getState().isPopupMode) setPanelOpen(false);
      railOpenStore.set(true);
    },
    mockData: buildPreviewData(displayCue?.text),
    episodeLang: cueLanguage,
    controlledTab: panelTab,
    onTabChange: setPanelTab,
  };

  return (
    <div
      className={`font-sans text-zinc-900 dark:text-zinc-100 pointer-events-none ${isDarkMode ? 'dark' : 'light'}`}
      // The panel host is `height: 0` on purpose (it must not swallow page
      // clicks) and `contain: layout` makes it the containing block for this
      // fixed layer — so `inset: 0` resolved to a 0 px-tall box and the rail's
      // `overflow-y-auto` line list clipped every row. Size the layer against
      // the VIEWPORT explicitly; it stays pointer-events-none, so only the
      // rail/panel wrappers that opt in receive clicks.
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        width: '100%',
        height: '100vh',
        zIndex: 2147483646,
        colorScheme: isDarkMode ? 'dark' : 'light',
      }}
    >
      <div className="pointer-events-auto">
        <StageToaster
          video={videoElement}
          theme={isDarkMode ? 'dark' : 'light'}
          reservedRight={toastReservedRight}
        />
      </div>

      {/* Every `title` inside either closed root becomes the Kivara tooltip
          (see TooltipHost.tsx). Renders nothing until a tip is active. */}
      <TooltipHost roots={tooltipRoots} />

      {overlayPortal}

      {/* End of the dialogue: the harvest card rides the video host so it
          stays inside the player in fullscreen. Its own wrapper opts back
          into pointer events (the overlay portal is pointer-events-none). */}
      {enabled && harvestOpen && (captureView === null || harvestCreating) && videoOverlayRoot &&
        createPortal(
          <PortalContainerProvider container={videoPortalContainer ?? null}>
            <div
              className={`absolute inset-0 pointer-events-none ${isDarkMode ? 'dark' : 'light'}`}
              style={{ colorScheme: isDarkMode ? 'dark' : 'light' }}
            >
              <SessionHarvestCard
                open
                words={harvestVocabulary}
                lang={cueLanguage}
                study={studyBinding}
                cardTheme={subtitleStyles.cardTheme}
                isDarkMode={isDarkMode}
                onClose={closeHarvest}
                onReplayEpisode={replayHarvestEpisode}
                onNextEpisode={ownedBar ? goNextEpisode : undefined}
                onCreateCards={(items) => {
                  void (async () => {
                    setHarvestCreating(true);
                    try {
                      for (const item of items) {
                        const word = harvestVocabulary.find((candidate) => candidate.key === item.key);
                        const sentence = word?.cueTexts?.[0]
                          ?? (word ? episode.cues[word.firstCue]?.text : '')
                          ?? item.word;
                        await handleSaveCard(
                          item.word,
                          sentence,
                          undefined,
                          item.gloss,
                          undefined,
                          false,
                          false,
                          undefined,
                          word?.firstCue,
                          undefined,
                          item.gloss ? 'local-default' : undefined,
                          item.key,
                        );
                      }
                    } finally {
                      setHarvestCreating(false);
                      closeHarvest();
                    }
                  })();
                }}
              />
            </div>
          </PortalContainerProvider>,
          videoOverlayRoot!,
        )}

      {/* Netflix: own the whole bottom bar so it follows the mock design.
          Playback still delegates to the adapter/controller; the host's real
          next / CC / fullscreen buttons are forwarded to, not imitated. */}
      {enabled && ownedBar &&
        createPortal(
          <PortalContainerProvider container={videoPortalContainer ?? null}>
            <PlayerBar
              playing={playing}
              duration={videoElement?.duration && Number.isFinite(videoElement.duration) ? videoElement.duration * 1000 : 0}
              video={videoElement}
              onSeek={seekOwned}
              onWakeNative={wakeNativeControls}
              isSeries={Boolean(episode.media?.season || episode.media?.series)}
              seriesTitle={episode.media?.series ?? episode.media?.title ?? null}
              platform={adapter?.platform}
              autoPauseCue={study.autoPauseCue}
              loopCue={studyPlayback.loop}
              loopRangeCueIndices={studyLoopRange}
              loopRangeMs={loopRangeMs}
              onClearLoopRange={() => setStudyLoopRange(null)}
              timelineCues={timelineCues}
              iPlusOneCueIndices={iPlusOneCueIndices}
              savedCueIndices={savedCueIndices}
              speed={studyPlayback.speed}
              railOpen={railVisible}
              panelOpen={panelOpen}
              onTogglePlay={studyPlayback.togglePlay}
              onPrev={studyPlayback.prev}
              onCueNav={flashCue}
              onReplay={studyPlayback.replay}
              onReplaySlow={studyPlayback.replaySlow}
              onNext={studyPlayback.next}
              onToggleAutoPause={() => {
                const next = !useKivaraStore.getState().study.autoPauseCue;
                setStudy((prev) => ({ ...prev, autoPauseCue: next }));
              }}
              onToggleLoop={() => studyPlayback.setLoop(!studyPlayback.loop)}
              onSpeed={studyPlayback.setSpeed}
              onToggleRail={toggleRail}
              onTogglePanel={() => setPanelOpen(!panelOpen)}
              onPanelHover={warmPanelTab}
              capturing={captureView !== null}
              onSetVolume={setVolumeOwned}
              onSetMuted={setMutedOwned}
              onVisibilityChange={handleBarVisibility}
              onPopupChange={handleBarPopup}
              onManualSubtitleChoice={markManualSubtitleChoice}
              subtitlesVisible={subtitlesVisible}
            />
          </PortalContainerProvider>,
          videoOverlayRoot!,
        )}

      {/* The other half of the replacement chrome: the way back, what is
          playing and the three study badges up top, plus Kivara's own pill
          for the contextual buttons Netflix would have shown there. Both
          follow the tray's visibility, so the chrome moves as one. */}
      {enabled && ownedBar && createPortal(
        <PortalContainerProvider container={videoPortalContainer ?? null}>
          <>
            <PlayerTopBar
              visible={controlsVisibility.visible}
              capturing={captureView !== null}
              title={episode.media?.series || episode.media?.title || null}
              subtitle={mediaSubtitle}
              platform={adapter?.platform}
              expandedMWEs={expandedMWEs}
              onRejoinAll={() => setExpandedMWEs(new Set())}
              popupOpen={nativePopupOpen}
            />
            <PlayerSkipPrompt
              visible={controlsVisibility.visible}
              capturing={captureView !== null}
              popupOpen={nativePopupOpen}
              barHeightPx={reservedBarHeightPx}
            />
          </>
        </PortalContainerProvider>,
        videoOverlayRoot!,
      )}

      {/* F6: the study bar lives in the player's overlay root, above the
          platform's own controls (D2). Its visibility follows pointer activity
          over the player, like the site's bar. */}
      {showFloatingBar &&
        createPortal(
          // Same re-provision as the overlay portal above: portals opened from
          // the StudyBar must land in the VIDEO host's root, which stays inside
          // the fullscreened player.
          <PortalContainerProvider container={videoPortalContainer ?? null}>
            <div className={`absolute inset-0 pointer-events-none ${isDarkMode ? 'dark' : 'light'}`}>
              <StudyBar
                variant="floating"
                platform={adapter?.platform}
                enabled={enabled}
                playing={playing}
                onTogglePlay={studyPlayback.togglePlay}
                onPrev={studyPlayback.prev}
                onReplay={studyPlayback.replay}
                onReplaySlow={studyPlayback.replaySlow}
                onNext={studyPlayback.next}
                autoPause={study.autoPauseCue}
                onToggleAutoPause={() => {
                  const next = !useKivaraStore.getState().study.autoPauseCue;
                  setStudy((prev) => ({ ...prev, autoPauseCue: next }));
                }}
                loop={studyPlayback.loop}
                onToggleLoop={() => studyPlayback.setLoop(!studyPlayback.loop)}
                speed={studyPlayback.speed}
                onSpeed={studyPlayback.setSpeed}
                railOpen={railVisible}
                onToggleRail={toggleRail}
                panelOpen={panelOpen}
                onTogglePanel={() => setPanelOpen(!panelOpen)}
                onPanelHover={warmPanelTab}
              />
            </div>
          </PortalContainerProvider>,
          videoOverlayRoot!,
        )}

      {enabled && nativeBar.reactRoot &&
        createPortal(
          <StudyBar
            variant="native"
            platform={adapter?.platform}
            enabled={enabled}
            playing={playing}
            onTogglePlay={studyPlayback.togglePlay}
            onPrev={studyPlayback.prev}
            onReplay={studyPlayback.replay}
            onReplaySlow={studyPlayback.replaySlow}
            onNext={studyPlayback.next}
            autoPause={study.autoPauseCue}
            onToggleAutoPause={() => {
                const next = !useKivaraStore.getState().study.autoPauseCue;
                setStudy((prev) => ({ ...prev, autoPauseCue: next }));
              }}
            loop={studyPlayback.loop}
            onToggleLoop={() => studyPlayback.setLoop(!studyPlayback.loop)}
            speed={studyPlayback.speed}
            onSpeed={studyPlayback.setSpeed}
            railOpen={railVisible}
            onToggleRail={toggleRail}
            panelOpen={panelOpen}
            onTogglePanel={() => setPanelOpen(!panelOpen)}
            onPanelHover={warmPanelTab}
          />,
          nativeBar.reactRoot,
        )}

      {/* F6 / R4B.8: ONE right-edge slide column for both panes (mock parity).
          The width animates only when the column opens from closed or closes;
          alternating rail ⇄ docked panel just toggles the pane's `hidden`. */}
      {enabled && (
        <div
          className="pointer-events-none"
          style={{
            position: 'absolute',
            top: 0,
            right: 0,
            bottom: 0,
            // The panel host is 0px tall: without an explicit width this flex
            // container shrink-wraps to 0 and clips the column.
            left: 0,
            width: '100%',
            display: 'flex',
            justifyContent: 'flex-end',
          }}
        >
          <SlideColumn
            open={railVisible || panelDocked}
            widthPx={columnLayout.railWidth || columnLayout.panelWidth || RAIL_WIDTH_PX}
            className={activePane ? 'pointer-events-auto' : 'pointer-events-none'}
          >
            {railPaneMounted && (
              <div
                ref={railHostRef}
                hidden={!railPaneShown}
                data-kvl-closing={!railVisible ? '' : undefined}
                className={`${railPaneShown ? 'block kvl-view-enter' : 'hidden'} w-full shrink-0 h-full overflow-hidden [&>*]:!w-full`}
              >
                <TranscriptRail
                  noCuesNotice={noCuesNotice}
                  noticePlatform={adapter?.platform}
                  languageMismatch={languageMismatch}
                  visible={railVisible}
                  cues={episode.cues}
                  activeIndex={activeCueIndex}
                  lang={cueLanguage}
                  study={studyBinding}
                  newMarks={study.newMarks}
                  savedWords={initialSavedWords}
                  aiBlocks={aiLookahead.blocks}
                  media={episode.media}
                  view={railView}
                  onViewChange={(view) => railViewStore.set(view)}
                  onSeek={(index) => studyPlayback.seekCue(index)}
                  onReplay={studyPlayback.replay}
                  // Explicit wrappers: the raw callback would receive the click
                  // event as its cue index.
                  onReplaySlow={() => studyPlayback.replaySlow()}
                  onReplaySlowLine={(index) => studyPlayback.replaySlow(index)}
                  capturing={captureView !== null}
                  autoPause={study.autoPauseCue}
                  onToggleAutoPause={() => {
                    const next = !useKivaraStore.getState().study.autoPauseCue;
                    setStudy((prev) => ({ ...prev, autoPauseCue: next }));
                  }}
                  loop={studyPlayback.loop}
                  onToggleLoop={() => studyPlayback.setLoop(!studyPlayback.loop)}
                  loopRange={studyLoopRange}
                  onLoopRangeChange={(range) => {
                    if (range) studyPlayback.setLoop(false);
                    setStudyLoopRange(range);
                  }}
                  speed={studyPlayback.speed}
                  onSpeed={studyPlayback.setSpeed}
                  playing={playing}
                  pauseOnExplain={study.pauseOnLookup}
                  onStudyPause={() => {
                    studyPlayback.pauseForStudy();
                    studyPlayback.markPauseOwner('explain');
                    kivaraPausedRef.current = true;
                  }}
                  onStudyResume={() => studyPlayback.resumeIfKivaraPaused('explain')}
                  ai={aiOn ? aiPort : null}
                  explainRequest={explainTick}
                  nativeCues={nativeLines}
                  translation={study.translation}
                  onTranslationChange={(next) => setStudy((prev) => ({ ...prev, translation: next }))}
                  listenFirst={study.listenFirst}
                  peekActive={peekActive}
                  onSaveWord={(word, sentence, cueIndex, shownGloss, nativeLine, glossSource, railIdentityKey, target, decision, railNativeHintKind, forceNewSense) => {
                    // Word path: phrase-level only above four words. Phrase-level
                    // saves carry no gloss — no sense identity. The rail passes
                    // the gloss its card showed, the episode index of the word's
                    // line, the visible native line and forceNewSense — all travel.
                    const phrase = isPhraseLevelSave(word, sentence, 'word');
                    const gloss = phrase
                      ? undefined
                      : shownGloss
                        ?? resolveContextGloss(word, sentence, cueLanguageRef.current)
                          .then(({ gloss: g }) => g);
                    void Promise.resolve(gloss).then((g) =>
                      handleSaveCard(word, sentence, undefined, g, nativeLine, forceNewSense, phrase, undefined, cueIndex, phrase ? undefined : sentencePosHint(word, sentence), glossSource ?? (shownGloss ? 'contextual' : 'local-default'), railIdentityKey, target, decision, nativeLine, railNativeHintKind));
                  }}
                  onSeeInAnki={handleSeeInAnki}
                  onAddContext={handleAddContext}
                  uiLang={currentLocale()}
                  nativeLang={useKivaraStore.getState().translate.targetLanguage}
                  panelOpen={panelOpen}
                  onTogglePanel={railTogglePanel}
                  onPanelHover={warmPanelTab}
                  isDarkMode={isDarkMode}
                  onToggleDarkMode={() => setIsDarkMode(!isDarkMode)}
                  onClose={() => railOpenStore.set(false)}
                />
              </div>
            )}
            {panelPaneMounted && (
              <div
                ref={panelHostRef}
                hidden={!panelPaneShown}
                data-kvl-closing={!panelDocked ? '' : undefined}
                className={`${panelPaneShown ? 'block kvl-view-enter' : 'hidden'} w-full shrink-0 h-full overflow-hidden [&>*]:!w-full`}
              >
                <SidePanel
                  {...commonPanelProps}
                  isPopupMode={false}
                  onClose={() => setPanelOpen(false)}
                  togglePopupMode={() => setIsPopupMode(true)}
                  onShowTranscript={panelToTranscript}
                />
              </div>
            )}
          </SlideColumn>
        </div>
      )}

      {enabled && panelOpen && isPopupMode && (
        <div className="fixed inset-0 z-50 pointer-events-none">
          <div className="pointer-events-auto">
            <SidePanel
              {...commonPanelProps}
              isPopupMode
              onClose={() => setPanelOpen(false)}
              togglePopupMode={() => setIsPopupMode(false)}
              reserveRight={() => (railVisible ? columnLayout.railWidth || RAIL_WIDTH_PX : 0)}
            />
          </div>
        </div>
      )}
    </div>
  );
}
