/**
 * Word card (fused from docs/REDESIGN-V2.md §5.1).
 *
 * The VIEW is the prototype's: header with pronunciation + badges + IPA, a
 * 340px card that flips above/below the token inside the forced boundary, the
 * same chips for synonyms / antonyms / collocations, the VIP block, the AI
 * block and the action row.
 *
 * The LOGIC is the repo's: the card mounts over the real `useResolveWord`,
 * which streams local -> translation -> enrichment -> ai phases over the
 * resolved-word port. The skeleton and the "looking up more..." dot row are
 * driven by those phases, not by timers, and the permission strip keeps the
 * webext-bridge `OPEN_SETTINGS` call and the shadow-root-safe guards.
 *
 * The word-status selector is F5. `statusSlot` is the hook point: F5 passes
 * the selector there and nothing in this file changes.
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../../shared/i18n';
import { sendMessage } from 'webext-bridge/content-script';
import {
  Volume2, Plus, Check, Search, BookOpen, ChevronsLeftRight, Eye, Link2, Sparkles, KeyRound, Clock,
} from '../../ui/icons';
import type {
  AiEnrichment,
  DictionaryEntry,
  ResolveWordResponse,
  ResolveWordStreamRequest,
  ContextDecision,
  LexicalTarget,
  NativeHintKind,
} from '../../shared/types';
import type { StatusDetail, WordStatus } from '../../shared/study/wordStatus';
import { WordStatusSelector } from './WordStatusSelector';
import { pickFrequencyWinner } from '../../shared/frequency';
import { computePopoverPlacement } from './popover-geometry';
import { lookupDictionary } from '../nlp/dictionary';
import type { TokenKind } from '../nlp/tokenize';
import { openResolveWordStream } from '../resolve-word-stream';
import { buildContextDecision } from '../../shared/context-decision';
import { FrequencyBadge, useWordRank } from './FrequencyBadge';
import { LanguageMismatchNotice } from './language-mismatch';
import { eventPathIsEditable } from '../utils/keyboard';
import { eventClosedRoot } from '../shadow-host';

/** The muted label skin shared by every AI detail row. */
const MUTED = 'font-medium text-zinc-500 dark:text-zinc-400';
type CompactStatus = 'new' | 'learning' | 'known';

/** Shared skin: one copy for every element that wears it (§8). */
const CLS_WORDPO_1 =
  'text-[11.5px] leading-[17px] text-zinc-600 dark:text-zinc-300 normal-case';
/** Shared skin: one copy for every element that wears it (§8). */
const CLS_WORDPO_2 =
  'text-indigo-600 dark:text-indigo-400 shrink-0';

export interface WordPopoverProps {
  cardTheme?: 'dark' | 'light' | 'auto';
  visible: boolean;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  /** Surface form the user hovered (header + sentence highlight). */
  token: string;
  /** Canonical dictionary/provider key (`looking up` -> `look up`). */
  lookupToken?: string;
  sentence?: string;
  sourceLang?: string;
  /**
   * Point 4: the selected track is in another language than the one being
   * learned. The card shows the mismatch instead of definitions, and the
   * lookup stream is never opened — a Spanish word has no business in an
   * English dictionary.
   */
  languageMismatch?: { track: string; learning: string; platform?: string };
  includeAi?: boolean;
  kind: TokenKind;
  mweKind?: 'idiom' | 'phrasal';
  lemma?: string;
  isExpanded: boolean;
  isSaved: boolean;
  /** Saved but not yet in Anki (queue arrives in F4). */
  isQueued?: boolean;
  parentMWE: string | null;
  /** Escape, from the card itself. */
  onClose?: () => void;
  onToggleExpand: () => void;
  onRejoinParent: (parent: string) => void;
  onSave: (e: React.MouseEvent, token: string, contextGloss?: string, glossSource?: 'contextual' | 'local-default', decision?: ContextDecision, forceNewSense?: boolean) => void;
  /** R4A.1: publish the current hover decision so keyboard shortcut saves keep it. */
  onDecisionChange?: (decision: ContextDecision | undefined) => void;
  /** Saved token: open the Anki browser on its note (F4). */
  onSeeInAnki?: (e: React.MouseEvent) => void;
  /** Saved token: attach this scene to the existing note (F4). */
  onAddContext?: (e: React.MouseEvent) => void;
  /** F5 hook point: the status selector mounts here (full detail block). */
  statusSlot?: React.ReactNode;
  /** Prototype status block lives in the pinned footer, above the actions. */
  status?: WordStatus;
  statusDetail?: StatusDetail;
  onStatusChange?: (status: WordStatus) => void;
  onStatusClear?: () => void;
  /** Compact status state + setter kept for legacy callers. */
  wordStatus?: CompactStatus;
  onWordStatus?: (status: CompactStatus) => void;
  /**
   * Render the card through a portal into this element (the popover
   * boundary): the plate re-wraps while the card is open and an anchored
   * card would drift with it. Absent, the card renders in place.
   */
  portalContainer?: HTMLElement | null;
  /** Index of the anchor token inside the same shadow root. */
  anchorIndex?: number;
  /** Native-language subtitle running in parallel (altCue): the human
   *  translation of this scene, fed to the merge layer's sense ranking. */
  nativeHint?: string;
  /** Where nativeHint came from: only a human platform track is evidence. */
  nativeHintKind?: NativeHintKind;
  /** R4A: identidad exacta de la ocurrencia seleccionada (offsets sobre `sentence`). */
  target?: LexicalTarget;
}

/* ── Resolve state (repo engine, unchanged) ─────────────────────────────── */

interface ResolveState {
  /** The LOCAL entry (packs + bundle) — the save's gloss source. */
  localEntry?: DictionaryEntry | null;
  entry: DictionaryEntry | null;
  resolving: boolean;
  enriching: boolean;
  remoteLoading: boolean;
  remoteError: string | null;
  source: string | null;
  ai: AiEnrichment | null;
  aiLoading: boolean;
  aiError: string | null;
  needsAccess: Array<{ source: string; group: string }>;
  /**
   * True once a CONTEXT-RANKED entry arrived (enrichment phase, or a
   * remote wave with entry in fallback). Until then only the local
   * sense-default gloss is loaded — saves in that window are
   * 'local-default' so the worker's enrichment winner can outrank them.
   */
  hasContextualEntry: boolean;
}

const INITIAL_STATE: ResolveState = {
  entry: null,
  localEntry: null,
  resolving: false,
  enriching: false,
  remoteLoading: false,
  remoteError: null,
  source: null,
  ai: null,
  aiLoading: false,
  aiError: null,
  needsAccess: [],
  hasContextualEntry: false,
};

/**
 * Pointer-over-card signal for the Escape ownership test. A ref, not state:
 * the card never owns focus by default (the token does), so the pointer is
 * the reliable "is this Escape mine" signal.
 */
const usePointerOverCard = () => useRef(false);

function useResolveWord(
  token: string,
  sentence: string,
  sourceLang: string,
  includeAi: boolean,
  /** Point 4: never resolve when the track's language is not the learned one. */
  disabled = false,
  nativeHint = '',
  nativeHintKind: NativeHintKind = 'unknown',
  target?: LexicalTarget,
): ResolveState {
  const [state, setState] = useState<ResolveState>(INITIAL_STATE);

  useEffect(() => {
    if (disabled) {
      setState(INITIAL_STATE);
      return;
    }
    const local = lookupDictionary(token, sourceLang) ?? null;
    const localTr = (local?.translation ?? '').trim();
    const localHasRealTranslation = !!local && localTr !== '' && localTr !== '—';
    setState({
      ...INITIAL_STATE,
      entry: local,
      localEntry: local,
      resolving: !!token.trim() && !localHasRealTranslation,
      enriching: !!token.trim(),
      remoteLoading: !localHasRealTranslation,
      source: localHasRealTranslation ? 'dictionary' : null,
      aiLoading: includeAi,
    });
    if (!token.trim()) return;

    let closed = false;
    let fellBack = false;

    const adoptEntry = (incoming: DictionaryEntry | null, patch: Partial<ResolveState> = {}) => {
      setState((prev) => {
        if (!incoming) return { ...prev, ...patch };
        return { ...prev, entry: incoming, ...patch };
      });
    };
    // E2E-ONLY: a synthetic enrichment that lands in BATCHES on fixed timers,
    // so the stability spec can sample a card that fills while it is open
    // (the fixture marks the page). The card starts from the LOCAL entry —
    // short — and grows twice, the way the real chain grows it. Production
    // compiles the branch out — dist-artifacts forbids the dataset marker.
    if (__E2E__ && document.documentElement.dataset.kivaraE2eBatches === '1') {
      const timers = [
        window.setTimeout(() => {
          if (closed) return;
          adoptEntry({
            ...(local ?? { token, type: 'word' as const, translation: 'marcos' }),
            monolingual: 'A rigid structure that surrounds or holds something; one of the still images a video is built from.',
            examples: ['The frames arrived this morning.', 'The video ships 24 frames per second.'],
            synonyms: ['shell', 'framework', 'border', 'setting'],
            phonetic: 'freɪmz',
            audio: [{ url: 'https://e2e-audio.kivara/framez-us.mp3', accent: 'US', source: 'e2e-audio' }],
            vip: {
              definitions: [
                { source: 'e2e-dict', text: 'A rigid structure that surrounds or holds something.' },
                { source: 'e2e-dict', text: 'One of the still images a video is built from.' },
              ],
            },
          });
        }, 1200),
        window.setTimeout(() => {
          if (closed) return;
          setState((prev) => ({
            ...prev,
            entry: prev.entry
              ? {
                  ...prev.entry,
                  vip: {
                    ...prev.entry.vip,
                    examples: [
                      { source: 'e2e-dict', text: 'The frames arrived this morning.' },
                      { source: 'e2e-dict', text: 'The video ships 24 frames per second.' },
                    ],
                    collocations: undefined,
                  },
                }
              : prev.entry,
          }));
        }, 1900),
        window.setTimeout(() => {
          if (closed) return;
          setState((prev) => ({ ...prev, resolving: false, enriching: false, remoteLoading: false, aiLoading: false }));
        }, 2600),
      ];
      return () => {
        closed = true;
        timers.forEach((t) => window.clearTimeout(t));
      };
    }
    const stream = openResolveWordStream(
      {
        kind: 'resolve-word',
        token,
        sentence,
        sourceLang,
        includeAi,
        ...(nativeHint.trim() ? { nativeHint: nativeHint.trim(), nativeHintKind } : {}),
        ...(target ? { target } : {}),
      } satisfies ResolveWordStreamRequest,
      {
        onMessage: (msg) => {
          if (closed) return;
          switch (msg.phase) {
            case 'local':
              setState((prev) => ({ ...prev, localEntry: msg.entry }));
              adoptEntry(msg.entry, {
                resolving:
                  !!(msg.entry && (msg.entry.translation ?? '').trim() &&
                  (msg.entry.translation ?? '').trim() !== '—')
                    ? false
                    : true,
              });
              break;
            case 'translation':
              // NOT contextual: this phase fires at t≈1ms with the pack's
              // static hit (or a sentence-less translate) — no ranking yet.
              // hasContextualEntry stays false until 'enrichment' lands.
              adoptEntry(msg.entry, {
                resolving: false,
                remoteLoading: false,
                remoteError: null,
                source: msg.cached ? 'cache' : msg.provider,
              });
              break;
            case 'enrichment':
              adoptEntry(msg.entry, {
                resolving: false,
                remoteLoading: false,
                hasContextualEntry: !!msg.entry,
              });
              break;
            case 'ai':
              setState((prev) => ({ ...prev, ai: msg.data, aiLoading: false, aiError: null }));
              break;
            case 'error':
              setState((prev) =>
                msg.scope === 'ai'
                  ? { ...prev, aiLoading: false, aiError: msg.message }
                  : {
                      ...prev,
                      remoteLoading: false,
                      remoteError: prev.entry ? prev.remoteError : msg.message,
                    },
              );
              break;
            case 'done':
              setState((prev) => ({
                ...prev,
                resolving: false,
                enriching: false,
                remoteLoading: false,
                aiLoading: false,
                needsAccess: msg.needsAccess ?? [],
              }));
              break;
          }
        },
        onDisconnected: () => {
          setState((prev) => ({
            ...prev,
            resolving: false,
            enriching: false,
            remoteLoading: false,
            aiLoading: false,
            remoteError: prev.entry ? null : 'stream disconnected',
          }));
          void fallbackResolve();
        },
      },
    );

    async function fallbackResolve() {
      if (fellBack) return;
      fellBack = true;
      try {
        const resp = (await sendMessage(
          'RESOLVE_WORD',
          {
            token,
            sentence,
            sourceLang,
            includeAi,
            ...(nativeHint.trim() ? { nativeHint: nativeHint.trim(), nativeHintKind } : {}),
            ...(target ? { target } : {}),
          },
          'background',
        )) as ResolveWordResponse;
        if (closed) return;
        const localWave = resp.waves.find((w) => w.stage === 'local');
        const localEntry = localWave && localWave.stage === 'local' ? localWave.entry : null;
        const aiWave = resp.waves.find((w) => w.stage === 'ai');
        // Richest available entry (remote/enrichment wave carries the
        // merged entry) wins for DISPLAY; localEntry above stays the save's
        // local fallback lane.
        const richEntry = richestEntryFromWaves(resp.waves);
        setState((prev) => ({
          ...prev,
          localEntry: localEntry ?? prev.localEntry ?? null,
          entry: richEntry ?? localEntry ?? prev.entry,
          hasContextualEntry: richEntry != null && richEntry !== localEntry,
          resolving: false,
          enriching: false,
          remoteLoading: false,
          aiLoading: false,
          needsAccess: resp.needsAccess ?? [],
          ai: aiWave && aiWave.stage === 'ai' ? aiWave.data : prev.ai,
        }));
      } catch {
        if (closed) return;
        setState((prev) => ({
          ...prev,
          resolving: false,
          enriching: false,
          remoteLoading: false,
          aiLoading: false,
        }));
      }
    }

    return () => {
      closed = true;
      stream.close();
      stopPronunciation();
    };
  }, [token, sentence, sourceLang, includeAi, disabled, nativeHint, nativeHintKind, target]);

  return state;
}

/* ── Presentation helpers ───────────────────────────────────────────────── */

/*
 * Card colour semantics (same as overlay and panel):
 *   sky/orange -> word state only (mark sample)   green -> in Anki
 *   amber      -> pending / action needed         red   -> error
 *   indigo     -> interaction                     fuchsia -> enriched (AI/VIP)
 * Metadata (CEFR, type, frequency, synonyms...) stays neutral.
 */
const SECTION_LABEL =
  'kvl-control-text text-[11px] leading-4 font-semibold text-zinc-500 dark:text-zinc-400';
/** The prototype's cap for the card BODY (`max-h-[420px]`). */
const CARD_BODY_CAP = 420;
const META_BADGE =
  'kvl-control-text inline-flex items-center gap-1 h-5 px-2 rounded-full text-[11px] leading-none font-medium text-zinc-700 dark:text-zinc-300 bg-black/[0.045] dark:bg-white/[0.06] ring-1 ring-inset ring-black/[0.065] dark:ring-white/[0.075] shrink-0 whitespace-nowrap normal-case [&>svg]:size-3';
const META_CHIP =
  'kvl-control-text inline-flex items-center h-5 px-2 rounded-full text-[11px] leading-none font-medium text-zinc-700 dark:text-zinc-300 bg-black/[0.045] dark:bg-white/[0.06] ring-1 ring-inset ring-black/[0.065] dark:ring-white/[0.075] normal-case';
const IPA_PILL =
  'font-mono text-[11px] leading-none text-zinc-600 dark:text-zinc-300 bg-black/[0.045] dark:bg-white/[0.06] ring-1 ring-inset ring-black/[0.065] dark:ring-white/[0.075] h-5 px-2 rounded-full inline-flex items-center shrink-0 normal-case';
const RECESSED =
  'rounded-xl bg-black/[0.03] dark:bg-white/[0.035] ring-1 ring-inset ring-black/[0.065] dark:ring-white/[0.07]';

/** Quick-key map for the status shortcuts (same values the selector sends). */
const STATUS_BY_KEY: Record<string, WordStatus | undefined> = {
  '1': 'new',
  '2': 'learning',
  '3': 'known',
};

const SOURCE_LABEL: Record<string, string> = {
  mymemory: 'MyMemory', lingva: 'Lingva', libretranslate: 'LibreTranslate', deepl: 'DeepL',
  google: 'Google Translate', freeDictionary: 'FreeDict', datamuse: 'Datamuse',
  cambridge: 'Cambridge', oxfordLearners: 'Oxford', longman: 'Longman', collins: 'Dictionary.com',
  merriamWebster: 'Merriam-Webster', ozdic: 'Oxford Coll.', reverso: 'Reverso', linguee: 'Linguee',
  wordReference: 'WordReference', spanishDict: 'SpanishDict', tatoeba: 'Tatoeba', wordfreq: 'wordfreq',
};

/** Is this candidate a short lexical gloss (≤5 words, no sentence end)? */
function isShortGloss(v: string | undefined): boolean {
  const s = String(v ?? '').trim();
  return !!s && s !== '—' && !/[.?!¿¡]/.test(s) && s.split(/\s+/).length <= 5;
}

/**
 * The SAVE gloss: what the user READ travels, in the order they saw it —
 * the AI's SHORT contextual translation first, then the displayed
 * (context-ranked) translation, then the local bundle entry as offline
 * fallback. The AI's long `contextualDefinition` never travels here: it
 * rides its own `ai-definition` lane (a definition is not a gloss, and the
 * worker rejects non-lexical candidates anyway). Placeholders never travel.
 */
export function saveGloss(
  localEntry: DictionaryEntry | null | undefined,
  displayed: string | undefined,
  contextual?: string | undefined,
): string | undefined {
  if (isShortGloss(contextual)) return String(contextual).trim();
  const shown = String(displayed ?? '').trim();
  if (shown && shown !== '—') return shown;
  const local = String(localEntry?.translation ?? '').trim();
  return local && local !== '—' ? local : undefined;
}

/**
 * Where the saving gloss came from: 'contextual' when it is the AI's short
 * nuanced translation or the displayed (already context-ranked) one;
 * 'local-default' when only the bundle's sense-default gloss is available
 * (the worker's enrichment winner then outranks it).
 */
export function saveGlossSource(
  localEntry: DictionaryEntry | null | undefined,
  displayed: string | undefined,
  contextual?: string | undefined,
  hasContextualEntry?: boolean,
): 'contextual' | 'local-default' {
  void localEntry;
  if (isShortGloss(contextual)) return 'contextual';
  const shown = String(displayed ?? '').trim();
  // The displayed gloss only counts as contextual once a context-ranked
  // entry actually arrived; before that it is the bundle's sense-default
  // painted instantly, and the worker's enrichment winner must outrank it.
  if (hasContextualEntry && shown && shown !== '—') return 'contextual';
  return 'local-default';
}

/**
 * The richest entry a one-shot RESOLVE_WORD response carries: the remote
 * wave's merged entry (enrichment already folded in by the SW) first, then
 * the local wave's entry. Pure so the fallback path is unit-testable.
 */
export function richestEntryFromWaves(
  waves: ResolveWordResponse['waves'],
): DictionaryEntry | null {
  const localWave = waves.find((w) => w.stage === 'local');
  const local = localWave && localWave.stage === 'local' ? localWave.entry : null;
  const remote = waves.find((w) => w.stage === 'remote');
  if (remote && remote.stage === 'remote') {
    // Full merged entry when the wave carries one (streaming enrichment);
    // otherwise fold the remote translation onto the local entry — the
    // same adoption the streaming path performs phase by phase.
    const full = (remote as unknown as { entry?: DictionaryEntry }).entry;
    if (full) return full;
    const tr = (remote.translation ?? '').trim();
    if (tr && tr !== '—') {
      return { ...(local ?? { token: '', type: 'word' as const, translation: tr }), translation: tr };
    }
  }
  return local;
}

/** Provider attribution. No secret ever reaches this string. */
function formatSource(source: string | null | undefined): string {
  if (!source) return '\u2014';
  if (source.startsWith('pack:')) {
    const title = source.slice(5).trim();
    return title ? `${t('popover.pack')}: ${title}` : t('popover.pack');
  }
  if (source === 'dictionary') return t('popover.offlineDict');
  if (source === 'cache') return t('popover.cache');
  if (source === 'chain') return t('popover.chain');
  if (source === 'offline') return t('popover.offlineDict');
  return SOURCE_LABEL[source] ?? source;
}

function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Highlight whole occurrences (plus inflectional suffixes on 3+ letter words). */
function renderSentenceWithHighlight(sentence: string, word: string): React.ReactNode {
  const flat = sentence.replace(/\s*\n\s*/g, ' ');
  if (!word) return flat;
  const core = escapeRegExp(word).replace(/\s+/g, '\\s+');
  const suffix = word.length >= 3 ? '\\p{L}*' : '';
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(${core}${suffix})(?![\\p{L}\\p{N}])`, 'giu');
  const parts = flat.split(re);
  return parts.map((p, i) =>
    i % 2 === 1
      ? <span key={i} className="font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-500/[0.12] dark:bg-indigo-400/[0.16] rounded px-1 py-px">{p}</span>
      : <React.Fragment key={i}>{p}</React.Fragment>,
  );
}

function SkeletonLine({ width }: { width: string }) {
  return <div className="h-3 rounded bg-zinc-900/[0.06] dark:bg-white/[0.07] animate-pulse" style={{ width }} />;
}

function LoadingCard({ hasSentence }: { hasSentence?: boolean }) {
  return (
    <div className="space-y-2.5 py-0.5" aria-label={t('wp.loading')} role="status">
      <SkeletonLine width="60%" />
      <SkeletonLine width="42%" />
      {hasSentence && (
        <div className={`${RECESSED} px-3 py-2.5 space-y-1.5`}>
          <SkeletonLine width="92%" />
          <SkeletonLine width="78%" />
        </div>
      )}
      <div className="flex gap-1.5 pt-0.5">
        <div className="h-5 w-12 rounded-full bg-black/[0.05] dark:bg-white/[0.06] animate-pulse" />
        <div className="h-5 w-16 rounded-full bg-black/[0.05] dark:bg-white/[0.06] animate-pulse" />
        <div className="h-5 w-11 rounded-full bg-black/[0.05] dark:bg-white/[0.06] animate-pulse" />
      </div>
    </div>
  );
}

function ChipRow({ label, items }: { label: string; items: string[] }) {
  return (
    <div className="grid grid-cols-[88px_1fr] items-start gap-x-2">
      <span className={`${SECTION_LABEL} pt-0.5 truncate`} title={label}>{label}</span>
      <div className="flex flex-wrap gap-1 min-w-0">
        {items.map((s) => (
          <span key={s} className={META_CHIP}>{s}</span>
        ))}
      </div>
    </div>
  );
}

function PopoverAction({ icon, label, title, href, iconOnly }: { icon: React.ReactNode; label: string; title?: string; href?: string; iconOnly?: boolean }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        // PR #170: never blur. For a keyboard user that moved the focus to
        // <body>, which closed the card and resumed the video under the
        // press of Enter; the card owns its focus lifecycle instead.
        if (!href) return;
        // The site's page can intercept window.open; the SW has chrome.tabs.
        // sendMessage rejects asynchronously (SW asleep, no receiver yet) — a
        // synchronous try/catch never sees that rejection, so the fallback
        // lives in .catch instead of a sync catch block.
        chrome.runtime
          .sendMessage({ type: 'OPEN_URL', url: href })
          .catch(() => window.open(href, '_blank', 'noopener,noreferrer'));
      }}
      title={title}
      aria-label={label}
      className={`${iconOnly ? 'w-8 shrink-0' : 'flex-1 min-w-0'} h-10 flex items-center justify-center ${iconOnly ? '' : 'gap-1.5 px-2 whitespace-nowrap'} text-[12px] font-semibold text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white hover:bg-black/[0.04] dark:hover:bg-white/[0.05] transition-colors normal-case outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500/45`}
    >
      {icon}{!iconOnly && label}
    </button>
  );
}

function PopoverDivider() {
  return <div className="w-px my-2.5 bg-black/[0.07] dark:bg-white/[0.08]" />;
}

/* ── Pronunciation chain (repo logic) ───────────────────────────────────── */

type PronunciationSource = { url: string; source?: string | null };

let activePronunciation: HTMLAudioElement | null = null;
let chainToken = 0;

function stopPronunciation(): void {
  chainToken += 1;
  const audio = activePronunciation;
  activePronunciation = null;
  try {
    audio?.pause();
  } catch {
    /* no-op */
  }
}

export function playPronunciation(ordered: PronunciationSource[], onExhausted: () => void): void {
  if (ordered.length === 0) {
    onExhausted();
    return;
  }
  stopPronunciation();
  const mine = ++chainToken;

  const attempt = (candidates: PronunciationSource[]) => {
    if (candidates.length === 0) {
      if (mine === chainToken) onExhausted();
      return;
    }
    const [head, ...rest] = candidates;
    const audio = new Audio();
    activePronunciation = audio;
    audio.src = head.url;
    // ONE advance per candidate: play()'s rejection AND the element's error
    // event (a URL blocked by the page's CSP media-src, or a dead CDN, fails
    // AFTER play() resolved) both move the chain on; the flag keeps the two
    // from double-firing.
    let advanced = false;
    const giveUp = () => {
      if (advanced || mine !== chainToken) return;
      advanced = true;
      try {
        audio.pause();
      } catch {
        /* no-op */
      }
      attempt(rest);
    };
    audio.onerror = giveUp;
    audio.play().catch(giveUp);
  };
  attempt(ordered);
}

/* ── Component ──────────────────────────────────────────────────────────── */

export function WordPopover({
  visible,
  cardTheme = 'dark',
  onMouseEnter,
  onMouseLeave,
  token,
  lookupToken,
  sentence = '',
  sourceLang = 'en',
  languageMismatch,
  includeAi = false,
  kind,
  mweKind,
  lemma,
  isExpanded,
  isSaved,
  isQueued = false,
  parentMWE,
  onClose,
  onToggleExpand,
  onRejoinParent,
  onSave,
  onDecisionChange,
  onSeeInAnki,
  onAddContext,
  statusSlot,
  status,
  statusDetail,
  onStatusChange,
  onStatusClear,
  portalContainer = null,
  anchorIndex,
  nativeHint = '',
  nativeHintKind = 'unknown',
  target,
}: WordPopoverProps) {
  const canonicalToken = lookupToken ?? token;
  const resolved = useResolveWord(canonicalToken, sentence, sourceLang, includeAi, !!languageMismatch, nativeHint, nativeHintKind, target);
  const rank = useWordRank(canonicalToken, sourceLang);
  // The card's height is capped, but the header GROWS when the badges and the
  // phonetic arrive — the body's scroll area absorbs that growth so the
  // action row stays inside the card, visible and clickable. Without this the
  // enrichment pushed the actions below the card's clip and the save click
  // landed on nothing (C2). Runs after every content batch too: the body's
  // box does not change when only its content grows, so a box observer would
  // never fire.
  const fitBodyToCap = useCallback(() => {
    const el = ref.current;
    const body = bodyRef.current;
    if (!el || !body) return;
    const cap = parseFloat(el.style.maxHeight || '') || el.offsetHeight;
    const inner = body.parentElement;
    if (!inner) return;
    // The card's scrollable bodyRef is only PART of the card's content: the
    // VIP/AI sections render between it and the action row, and they grow
    // with the enrichment too. The cap must be reduced by the CHROME — header
    // plus action bar — measured live, or the action row ends up below the
    // card's clip and the save click lands on nothing.
    //
    // The previous formula used `body.offsetTop + body.offsetHeight`, which
    // includes the body's own height: each enrichment batch re-squeezed the
    // box by another body-height and the card bounced (that bounce is why the
    // E2E `dy` assertion was deleted). The measurement below is idempotent.
    const header = inner.firstElementChild as HTMLElement | null;
    const actions = inner.lastElementChild as HTMLElement | null;
    const actionsH = actions && actions !== body ? actions.offsetHeight : 0;
    const chromeNow = (header && header !== body ? header.offsetHeight : 0) + actionsH;
    const wanted = Math.max(40, cap - chromeNow);
    if (Math.abs((parseFloat(body.style.maxHeight || '0') || 0) - wanted) > 1) {
      body.style.maxHeight = `${wanted}px`;
    }
  }, []);
  useEffect(() => {
    if (!visible) return;
    fitBodyToCap();
  }, [visible, resolved.entry, resolved.resolving, resolved.enriching, resolved.remoteLoading, resolved.aiLoading, fitBodyToCap]);




  const ref = useRef<HTMLDivElement>(null);
  const arrowRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const pointerOverCard = usePointerOverCard();
  const [placement, setPlacement] = useState<'top' | 'bottom'>('top');
  // The reservation measured at open for the CARD (chrome + body). The chrome
  // is frozen so enrichment cannot move the header, but the action bar can
  // still grow after open (the status detail lands a beat later and adds its
  // caption). `fitBody` keeps the reserved body height and grows the card by
  // that delta; shrinking the body instead left the save row below the card's
  // max-height, where the hover bridge covered the click.
  const geometryRef = useRef<{ chrome: number } | null>(null);
  /** Body height reserved by the placement; the card grows around it. */
  const bodyCapRef = useRef(0);
  /** Total height reserved at open; chrome growth must never exceed it or a
   *  bottom-pinned (top-side) card would push its header out of the frame. */
  const placedCapRef = useRef(0);
  // The hover bridge that spans the word↔card gap: hovering it counts as
  // being inside the card for the close timer.
  const bridgeRef = useRef<HTMLDivElement>(null);
  const sideRef = useRef<'top' | 'bottom'>('top');
  // The entry animation runs ONCE at mount and then the class goes away: a
  // content batch that re-rendered the card used to re-run it, and the scale
  // flash moved the header while the card was open (C2).
  const [entryAnim, setEntryAnim] = useState(true);

  // The position is decided ONCE at open, from the frame alone, and never
  // recomputed from the content: the card reserves the max height of its side
  // from the first paint, so the enrichment filling in cannot move the header
  // (C2's real cause). The card is mid-entry (scale .95) when measured, so
  // width comes from `offsetWidth`, not rects.
  useLayoutEffect(() => {
    if (!visible) {
      geometryRef.current = null;
      placedCapRef.current = 0;
      return;
    }
    const el = ref.current;
    if (!el) return;
    // The anchor is the token span when the card renders through the portal.
    const anchor = anchorIndex != null
      ? (el.getRootNode() as ShadowRoot | null)?.querySelector<HTMLElement>(`[data-tok-idx="${anchorIndex}"]`) ?? null
      : el.parentElement;
    const parent = anchor ?? el.parentElement;
    if (!el || !parent) return;
    const boundary = portalContainer ?? (el.closest('[data-popover-boundary]') as HTMLElement | null);
    if (!boundary) return;

    const place = () => {
      const pad = 8;
      // The word↔card gap the prototype renders (`mb-3.5`/`mt-3.5`, 14 px).
      // The hover bridge spans exactly this gap, so a hand can cross it.
      const gap = 14;
      const pr = parent.getBoundingClientRect();
      const b = boundary.getBoundingClientRect();
      // Ancestor scale (the subtitle plate can be scaled): rects are screen
      // units, offsetHeight is layout units.
      const scale = parent.offsetHeight > 0 && pr.height > 0 ? pr.height / parent.offsetHeight : 1;
      const body = bodyRef.current;
      if (!body) return;

      // The chrome (header + footer) is measured once at open; the reservation
      // then comes from the pure frame calculation, never from the content.
      if (!geometryRef.current) {
        geometryRef.current = { chrome: el.offsetHeight - body.offsetHeight };
      }
      // The prototype also clamps the card's OWN width against the frame
      // (`Math.min(352, Math.max(260, room))`), so a narrow boundary — a small
      // player — cannot leave the card overhanging it.
      el.style.maxWidth = `${Math.min(352, Math.max(260, (b.width - pad * 2) / scale))}px`;
      const placement = computePopoverPlacement({
        parent: {
          top: pr.top,
          bottom: pr.bottom,
          left: pr.left,
          width: pr.width,
          height: pr.height,
          offsetHeight: parent.offsetHeight,
        },
        boundary: { top: b.top, bottom: b.bottom, left: b.left, right: b.right },
        cardWidth: el.offsetWidth || 352,
        chrome: geometryRef.current.chrome,
        scale,
        pad,
        gap,
        // The prototype caps the card BODY at 420 px (`max-h-[420px]`) and
        // rides its chrome on top, so the cap travels with the measured chrome.
        cardCap: geometryRef.current.chrome + CARD_BODY_CAP,
      });

      // PIN the card in the boundary's own coordinate space: explicit top and
      // left (the boundary is unscaled, so screen px are local px), the CSS
      // anchor classes overridden. Whatever re-wraps in the plate from now on
      // cannot move the card.
      if (__E2E__) console.log('[kvl-e2e] place', JSON.stringify({
        pr: { l: Math.round(pr.left), t: Math.round(pr.top), w: Math.round(pr.width) },
        b: { l: Math.round(b.left), t: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height) },
        cw: el.offsetWidth,
        chrome: geometryRef.current.chrome,
        left: Math.round(placement.leftEdge),
        top: Math.round(placement.topOffset),
        bodyMax: Math.round(placement.bodyMaxHeight),
      }));
      // PIN the card in the boundary's own coordinate space by its WORD-NEAR
      // edge. For a top-side card the word is below, so the BOTTOM edge is the
      // one that must never move (the action row lives there); growth/shrink
      // happens on the far/top edge. For a bottom-side card the TOP edge is
      // the near edge and stays pinned via topOffset.
      if (placement.side === 'top' && placement.bottomOffset !== undefined) {
        el.style.bottom = `${placement.bottomOffset}px`;
        el.style.top = 'auto';
      } else {
        el.style.top = `${placement.topOffset}px`;
        el.style.bottom = 'auto';
      }
      el.style.left = `${placement.leftEdge}px`;
      el.style.right = 'auto';
      el.style.transform = 'none';
      // Tailwind v4 moves translate-x utilities to the standalone 'translate'
      // property — neutralise it too or the card stays shifted half its width
      // (the owner's measured "right edge at the word's x").
      el.style.translate = 'none';
      el.style.marginLeft = '0px';
      // The card's height FOLLOWS its content up to the reservation decided at
      // open: a low-content word gets a short card, the enrichment grows it
      // inside the cap, and when the stream is done and the content is smaller
      // the card shrinks back. Crucially the WORD-NEAR edge stays pinned by
      // place() (bottom for a top-side card, top for a bottom-side card), so
      // the action row on that edge never moves — only the far edge does.
      el.style.height = 'auto';
      bodyCapRef.current = placement.bodyMaxHeight;
      placedCapRef.current = geometryRef.current.chrome + placement.bodyMaxHeight;
      el.style.maxHeight = `${placedCapRef.current}px`;
      body.style.maxHeight = `${placement.bodyMaxHeight}px`;
      // The arrow has to keep pointing at the word after the clamp: `left-1/2`
      // only works while the card is centred on it.
      if (arrowRef.current) arrowRef.current.style.left = `${placement.arrowLeft}px`;
      if (bridgeRef.current) {
        if (placement.side === 'top') {
          bridgeRef.current.style.top = '100%';
          bridgeRef.current.style.bottom = 'auto';
        } else {
          bridgeRef.current.style.bottom = '100%';
          bridgeRef.current.style.top = 'auto';
        }
        bridgeRef.current.style.left = `${placement.bridgeLeft}px`;
        bridgeRef.current.style.width = `${placement.bridgeWidth}px`;
        // Span the MEASURED gap plus the word's NEAR THIRD. Two reasons:
        //   • the frame's `gapPx` is derived from the pre-shrink card height
        //     and lands a couple of px short of the card's real near edge,
        //     leaving a dead sliver right where the hand leaves the word;
        //   • the hand leaves through the word's near edge OR its near corners
        //     (a card whose action row sits off to one side), and a hit test
        //     only fires on the point it lands on — so the zone has to reach
        //     into the word, not just up to its edge. The near third covers
        //     that while leaving the word's centre and far half hoverable, so
        //     word-to-word switching (pointer walking the text's midline) is
        //     untouched. This is place(), not a hot path.
        const cardRect = el.getBoundingClientRect();
        const trueGap = placement.side === 'top'
          ? pr.top - cardRect.bottom
          : cardRect.top - pr.bottom;
        const bite = Math.max(6, Math.round(pr.height / 3));
        bridgeRef.current.style.height = `${Math.max(0, Math.max(placement.gapPx, trueGap)) + bite}px`;
      }
      if (sideRef.current !== placement.side) {
        sideRef.current = placement.side;
        setPlacement(placement.side);
      }
    };

    place();
    let ro: ResizeObserver | null = null;
    // The card's height is capped, but the header GROWS when the badges and
    // the phonetic arrive — the body's scroll area absorbs that growth so the
    // action row stays inside the card, visible and clickable. Without this
    // the enrichment pushed the actions below the card's clip and the save
    // click landed on nothing (C2).
    const fitBody = () => {
      const body = bodyRef.current;
      const inner = body?.parentElement;
      if (!body || !inner) return;
      const header = inner.firstElementChild as HTMLElement | null;
      const actions = inner.lastElementChild as HTMLElement | null;
      const actionsH = actions && actions !== body ? actions.offsetHeight : 0;
      const chromeNow = (header?.offsetHeight ?? 0) + actionsH;
      // The card's total height was reserved at open from the frame; chrome
      // growth shrinks the scrollable body inside that cap instead of pushing
      // the far edge out of the player (a bottom-pinned card would otherwise
      // lift its header/pronunciation button off-screen on small players).
      const placedCap = placedCapRef.current > 0
        ? placedCapRef.current
        : (geometryRef.current?.chrome ?? 0) + Math.max(40, bodyCapRef.current);
      const total = Math.min(placedCap, chromeNow + Math.max(40, bodyCapRef.current));
      const wantedBody = Math.max(0, total - chromeNow);
      if (Math.abs((parseFloat(el.style.maxHeight || '0') || 0) - total) > 1) {
        el.style.maxHeight = `${total}px`;
      }
      if (Math.abs((parseFloat(body.style.maxHeight || '0') || 0) - wantedBody) > 1) {
        body.style.maxHeight = `${wantedBody}px`;
      }
    };
    fitBody();
    let bodyRo: ResizeObserver | null = null;
    if (typeof ResizeObserver === 'function' && bodyRef.current) {
      bodyRo = new ResizeObserver(fitBody);
      const inner = bodyRef.current.parentElement;
      const header = inner?.firstElementChild;
      const actions = inner?.lastElementChild;
      if (header && header !== bodyRef.current) bodyRo.observe(header);
      if (actions && actions !== bodyRef.current) bodyRo.observe(actions);
      bodyRo.observe(bodyRef.current);
    }
    if (typeof ResizeObserver === 'function') {
      // The BOUNDARY may resize (the player changed size) — that re-clamps.
      // The card's own content growth must NOT re-place it: the observer on
      // `el` is what made the header jump while the enrichment filled in.
      ro = new ResizeObserver(place);
      ro.observe(boundary);
    }
    window.addEventListener('resize', place);
    return () => {
      ro?.disconnect();
      bodyRo?.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [visible, token, canonicalToken, anchorIndex, portalContainer]);

  // Escape in the card closes it; the overlay returns focus to the token.
  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (!pointerOverCard.current) return;
      if (event.defaultPrevented) return;
      event.stopPropagation();
      event.preventDefault();
      (onClose ?? onMouseLeave)();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      pointerOverCard.current = false;
    };
  }, [visible, onClose, onMouseLeave, pointerOverCard]);

  const meta: DictionaryEntry = useMemo(
    () => (resolved.entry
      ? { ...resolved.entry, token }
      : {
          token,
          type: token.includes(' ') ? 'phrase' : 'word',
          translation: resolved.remoteLoading ? '' : '—',
        }),
    [resolved.entry, resolved.remoteLoading, token],
  );
  const isMWE = kind === 'mwe';
  const isPhrasal = isMWE && mweKind === 'phrasal';
  const hasEntry = !!resolved.entry;
  const noDict = kind === 'unknown' && !hasEntry;
  const resolvedLemma = lemma ?? meta.lemmaOf;
  const showLemma = !!resolvedLemma && resolvedLemma !== token.toLowerCase();
  const showSentence = !!sentence.trim() && sentence.trim().toLowerCase() !== token.trim().toLowerCase();
  const source = resolved.source ?? meta.source ?? null;
  const freqWinner = meta.vip?.frequencyEvidence?.length
    ? pickFrequencyWinner(meta.vip.frequencyEvidence)
    : undefined;
  const isResolving = resolved.resolving;
  const ai = resolved.ai;

  const cleanHeadword = (resolved.entry?.token || canonicalToken).replace(/["'‘’“”...]/g, '').trim();
  const headword = token.trim();
  // The contextual sense the card can actually show: the AI's definition
  // tailored to this cue. It only exists when the AI wave ran and answered —
  // the card never fabricates one for the sentence quote to lean on.
  const sceneSense = (resolved.ai?.contextualDefinition ?? '').trim();
  const defineUrl =
    sourceLang.startsWith('en')
      ? `https://dictionary.cambridge.org/dictionary/english-spanish/${encodeURIComponent(cleanHeadword)}`
      : `https://www.wordreference.com/${encodeURIComponent(sourceLang.slice(0, 2))}es/${encodeURIComponent(cleanHeadword)}`;
  const searchQuery = sentence ? `${headword} "${sentence.slice(0, 60)}"` : headword;
  const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(searchQuery)}`;

  const pronounce = useCallback(() => {
    const audioSources = meta.audio ?? [];
    if (audioSources.length > 0) {
      const ordered = [
        ...audioSources.filter((a) => a.source !== 'googleTtsFallback'),
        ...audioSources.filter((a) => a.source === 'googleTtsFallback'),
      ];
      playPronunciation(ordered, () => speakSynthesized(cleanHeadword, sourceLang));
      return;
    }
    speakSynthesized(cleanHeadword, sourceLang);
  }, [meta, cleanHeadword, sourceLang]);

  // Quick keys while the card is open and visible: 1/2/3 set the word status,
  // P pronounces. Text fields, modal dialogs and modified keys keep their own
  // meaning — the card never steals a keystroke the page is using.
  //
  // Both guards must resolve through a CLOSED shadow root: a page-side listener
  // gets `e.target` retargeted to the host, so a `tagName` check reported "not
  // typing" and typing 1/2/3 (or p) in the rail search, the quick card editor or
  // any panel field changed the word status instead; `VocabTestDialog`
  // (`[aria-modal="true"]`) was invisible for the same reason.
  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (eventPathIsEditable(e)) return;
      const el = e.target as HTMLElement | null;
      if (el && typeof el.closest === 'function' && el.closest('[aria-modal="true"]')) return;
      const closedActive = eventClosedRoot(e)?.activeElement;
      if (closedActive instanceof Element && closedActive.closest('[aria-modal="true"]')) return;
      const status = STATUS_BY_KEY[e.key];
      if (status && onStatusChange) {
        e.preventDefault();
        onStatusChange(status);
        return;
      }
      if (e.key === 'p' || e.key === 'P') {
        e.preventDefault();
        pronounce();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visible, onStatusChange, pronounce]);

  const decisionGloss = saveGloss(resolved.localEntry, meta.translation, ai?.nuancedTranslation);
  const decisionGlossSource = saveGlossSource(resolved.localEntry, meta.translation, ai?.nuancedTranslation, resolved.hasContextualEntry);
  const resolvedSense = resolved.entry?.vip?.sense ?? null;
  const currentDecision = buildContextDecision({
    target,
    sense: resolvedSense,
    pos: resolvedSense?.pos,
    mainGloss: decisionGloss,
    nativeHint,
    nativeHintKind,
  });
  useEffect(() => {
    onDecisionChange?.(currentDecision);
  }, [onDecisionChange, currentDecision]);

  if (!visible) return null;

  const handleSaveClick = (e: React.MouseEvent, forceNewSense = false) => {
    if (forceNewSense) onSave(e, canonicalToken, decisionGloss, decisionGlossSource, currentDecision, true);
    else onSave(e, canonicalToken, decisionGloss, decisionGlossSource, currentDecision);
  };

  const handleSpeak = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    // PR #170: no blur here either — with the pointer parked away from the
    // word, Enter on this button used to send the focus to <body>, and the
    // card closed (resuming the video) mid-listen.
    pronounce();
  };

  const card = (
    <div
      ref={ref}
      // The card is a Kivara hover zone: `overKivaraZone` resolves the pointer
      // through the root, so without this attribute a pointer resting on the
      // card read "not over Kivara" and App's resume watchdog played the video
      // in the middle of a lookup.
      data-kivara-hover-zone="true"
      onMouseEnter={() => {
        pointerOverCard.current = true;
        onMouseEnter();
      }}
      onMouseLeave={() => {
        pointerOverCard.current = false;
        onMouseLeave();
      }}
      // A keyboard user reaches the card with Tab, and that arrives as FOCUS,
      // not as a pointer: the session must start (and stay) alive exactly as it
      // does for a hand.
      onFocusCapture={() => {
        pointerOverCard.current = true;
        onMouseEnter();
      }}
      // ...and it only ends when focus leaves the card AND the word it belongs
      // to: the card is portaled NEXT TO the word's wrapper, not inside it, so
      // a single `contains` cannot answer that.
      onBlur={(e) => {
        const root = e.currentTarget.getRootNode() as ParentNode;
        // The prototype reads `relatedTarget` only (see SubtitleOverlay's token
        // wrapper): an `activeElement` fallback finds the OLD element on the
        // way out and answers "still inside", so the card was kept by a blur
        // that left the session for good.
        const related = (e.relatedTarget as Node | null) ?? null;
        if (related && e.currentTarget.contains(related)) return;
        const anchor = anchorIndex != null
          ? root.querySelector?.(`[data-tok-idx="${anchorIndex}"]`) ?? null
          : null;
        if (related && anchor && (anchor === related || anchor.contains(related))) return;
        pointerOverCard.current = false;
        onMouseLeave();
      }}
      role="dialog"
      onAnimationEnd={(e) => { if (e.target === e.currentTarget) setEntryAnim(false); }}
      aria-modal="false"
      aria-label={`${t('popover.dictionaryLabel')} — ${token}`}
      className={`kvl-ui ${entryAnim ? 'kvl-fade-in ' : ''}${cardTheme === 'auto' ? '' : cardTheme + ' '}pointer-events-auto absolute left-1/2 -translate-x-1/2 w-[min(352px,calc(100vw-24px))] z-[40] ${
        // Only the OUTER placement mirrors. The 7px word↔card gap is pinned
        // imperatively by place() (measured against the token, bridged), so
        // the mock's mt-3/mb-3 margin would double it.
        placement === 'top' ? 'bottom-full slide-in-from-bottom-1' : 'top-full slide-in-from-top-1'
      }`}
      style={{
        pointerEvents: 'auto',
        textShadow: 'none',
        fontSize: '13px',
        fontWeight: 400,
        letterSpacing: 'normal',
        lineHeight: 1.4,
        whiteSpace: 'normal',
      }}
    >
      <div className="flex flex-col bg-white dark:bg-[#14141b] ring-1 ring-black/[0.09] dark:ring-white/[0.10] rounded-2xl shadow-[0_22px_52px_-12px_rgba(0,0,0,.42)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,.055),0_26px_60px_-14px_rgba(0,0,0,.88)] overflow-hidden text-left text-zinc-900 dark:text-white">
        {/* Header — text only. Every clickable control lives in the pinned
            edge action bar below/above so nothing here drifts as content lands. */}
        <div className="flex items-start justify-between gap-2.5 px-4 py-3 border-b border-black/[0.06] dark:border-white/[0.065]">
          <button
            type="button"
            onClick={handleSpeak}
            title={t('popover.pronounceKeyHint')}
            aria-label={t('popover.playPronunciation')}
            className="w-7.5 h-7.5 rounded-full bg-indigo-500/[0.10] dark:bg-indigo-400/[0.15] ring-1 ring-inset ring-indigo-500/[0.18] dark:ring-indigo-400/[0.24] hover:bg-indigo-500/[0.18] dark:hover:bg-indigo-400/[0.22] text-indigo-600 dark:text-indigo-300 flex items-center justify-center shrink-0 kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45"
          >
            <Volume2 size={14} className="shrink-0" />
          </button>
          <div className="min-h-[30px] flex-1 min-w-0 flex items-center gap-1.5 flex-wrap">
            <span className="kvl-display text-zinc-900 dark:text-white font-bold text-[17px] leading-5 normal-case">{headword}</span>
            {showLemma && (
              <span
                className={`text-[11.5px] leading-4 ${MUTED} normal-case`}
                title={t('popover.lemmaTitle', { lemma: resolvedLemma })}
              >
                → {resolvedLemma}
              </span>
            )}
            {meta.level && (
              <span className={`${META_BADGE} font-semibold`} title={t('wp.cefrLevel', { level: meta.level })}>
                {meta.level.toUpperCase()}
              </span>
            )}
            {isPhrasal && <span className={META_BADGE}>{t('popover.phrasal')}</span>}
            {isMWE && !isPhrasal && <span className={META_BADGE}>{t('popover.mwe')}</span>}
            {noDict && <span className={META_BADGE}>{t('popover.noDict')}</span>}
            {isSaved && (
              <span className="flex items-center gap-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-500/[0.10] dark:bg-emerald-400/[0.14] h-5 px-2 rounded-full shrink-0 normal-case">
                <Check size={12} weight="bold" /> {t('wp.inYourDeck')}
              </span>
            )}
            {isQueued && (
              <span className="flex items-center gap-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300 bg-amber-500/[0.12] dark:bg-amber-400/[0.14] h-5 px-2 rounded-full shrink-0 normal-case">
                <Clock size={12} weight="bold" /> {t('queue.inQueue')}
              </span>
            )}
          </div>
          {meta.phonetic && (
            <span className="h-[30px] shrink-0 inline-flex items-center">
              <span className={IPA_PILL}>{meta.phonetic}</span>
            </span>
          )}
        </div>

        {/* Body */}
        <div ref={bodyRef} data-kvl-card-body className="flex-1 min-h-0 px-4 py-3 space-y-3 overflow-y-auto kvl-scroll max-h-[420px]">
          {languageMismatch ? (
            <LanguageMismatchNotice
              track={languageMismatch.track}
              learning={languageMismatch.learning}
              platform={languageMismatch.platform}
            />
          ) : isResolving ? (
            <LoadingCard hasSentence={showSentence} />
          ) : (
            <>
              <div className="space-y-1 normal-case">
                <div className="text-[15px] font-semibold text-zinc-900 dark:text-white leading-snug">{meta.translation || '—'}</div>
                {meta.bilingual && meta.bilingual !== meta.translation && (
                  <div className="text-[12px] leading-[17px] text-zinc-600 dark:text-zinc-300">{meta.bilingual}</div>
                )}
                {meta.monolingual && (
                  <div className="text-[12px] leading-[17px] text-zinc-500 dark:text-zinc-400 italic">{meta.monolingual}</div>
                )}
                {(meta.vip?.sense?.alternativeTranslations?.length ?? 0) > 0 && (
                  <div className="text-[11.5px] leading-4 text-zinc-500 dark:text-zinc-400">
                    <span className="text-[10px] font-semibold uppercase tracking-[0.07em] text-zinc-400 dark:text-zinc-500">
                      {t('popover.otherMeanings')}:
                    </span>{' '}
                    {meta.vip!.sense!.alternativeTranslations.slice(0, 4).join(' · ')}
                  </div>
                )}
              </div>

              {/* One recessed block for the scene: the contextual sense when the
                  resolver has one, then the quote this word was looked up in. */}
              {(sceneSense || showSentence) && (
                <div className={`${RECESSED} px-3 py-2.5 normal-case`}>
                  {sceneSense && (
                    <div className="space-y-1">
                      <div className="flex items-center gap-1.5">
                        <Sparkles size={11.5} className={CLS_WORDPO_2} />
                        <span className={SECTION_LABEL}>{t('popover.inThisScene')}</span>
                      </div>
                      <div className="text-[13px] leading-[18px] font-semibold text-zinc-900 dark:text-white">
                        {sceneSense}
                      </div>
                    </div>
                  )}
                  {showSentence && (
                    <div className={`${sceneSense ? 'mt-2 pt-2 border-t border-black/[0.06] dark:border-white/[0.065]' : ''} text-[12.5px] leading-[18px] text-zinc-700 dark:text-zinc-200`}>
                      “{renderSentenceWithHighlight(sentence, headword)}”
                    </div>
                  )}
                </div>
              )}

              {meta.examples && meta.examples.length > 0 && (
                <div>
                  <div className={`${SECTION_LABEL} mb-1.5`}>{t('wp.examples')}</div>
                  <div className="space-y-1.5">
                    {meta.examples.slice(0, 2).map((ex, i) => (
                      <div key={i} className="text-[12px] leading-[17px] text-zinc-600 dark:text-zinc-300 border-l-2 border-zinc-900/[0.10] dark:border-white/[0.12] pl-2.5 normal-case">
                        {renderSentenceWithHighlight(ex, headword)}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {((meta.synonyms && meta.synonyms.length > 0)
                || (meta.antonyms && meta.antonyms.length > 0)
                || (meta.collocations && meta.collocations.length > 0)
                || rank !== null || !!freqWinner) && (
                <div className="space-y-1.5 pt-0.5">
                  {meta.synonyms && meta.synonyms.length > 0 && (
                    <ChipRow label={t('cards.synonyms')} items={meta.synonyms.slice(0, 8)} />
                  )}
                  {meta.antonyms && meta.antonyms.length > 0 && (
                    <ChipRow label={t('cards.antonyms')} items={meta.antonyms.slice(0, 6)} />
                  )}
                  {meta.collocations && meta.collocations.length > 0 && (
                    <ChipRow label={t('popover.combinations')} items={meta.collocations.slice(0, 8)} />
                  )}
                  <FrequencyBadge
                    rank={rank}
                    fallback={freqWinner}
                    fallbackTitle={freqWinner ? `${formatSource(freqWinner.source)} · ${freqWinner.corpus ?? freqWinner.scale}` : undefined}
                  />
                </div>
              )}

              {meta.vip?.examples && meta.vip.examples.length > 0 && (
                <div className="pt-0.5">
                  <div className="flex items-center gap-1.5 mb-1.5">
                    <Sparkles size={11} className="text-fuchsia-500 dark:text-fuchsia-400 shrink-0" />
                    <span className={SECTION_LABEL}>{t('wp.vipExamples')}</span>
                  </div>
                  <div className="space-y-1.5">
                    {meta.vip.examples.slice(0, 3).map((ex, i) => (
                      <div key={i} className="border-l-2 border-fuchsia-400/45 dark:border-fuchsia-500/45 pl-2.5 space-y-0.5 normal-case">
                        <div className="text-[12px] leading-[17px] text-zinc-700 dark:text-zinc-200">{renderSentenceWithHighlight(ex.text, headword)}</div>
                        {ex.translation && <div className="text-[11.5px] leading-4 text-zinc-500 dark:text-zinc-400 italic">{ex.translation}</div>}
                        <div className="text-[11px] leading-4 text-zinc-400 dark:text-zinc-500">{formatSource(ex.source)}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {(meta.vip?.etymology || meta.vip?.mnemonic) && (
                <div className="space-y-2 pt-0.5">
                  {meta.vip?.etymology && (
                    <div className="space-y-1 normal-case">
                      <div className={SECTION_LABEL}>{t('cards.etymology')}</div>
                      <div className="text-[12px] leading-[17px] text-zinc-600 dark:text-zinc-300 border-l-2 border-zinc-900/[0.10] dark:border-white/[0.12] pl-2.5">{meta.vip.etymology}</div>
                    </div>
                  )}
                  {meta.vip?.mnemonic && (
                    <div className="space-y-1 normal-case">
                      <div className={SECTION_LABEL}>{t('cards.mnemonic')}</div>
                      <div className="text-[12px] leading-[17px] text-zinc-600 dark:text-zinc-300 border-l-2 border-zinc-900/[0.10] dark:border-white/[0.12] pl-2.5">{meta.vip.mnemonic}</div>
                    </div>
                  )}
                </div>
              )}

              {meta.vip?.imageUrl && (
                <img
                  src={meta.vip.imageUrl}
                  alt={headword}
                  className="w-full h-24 object-cover rounded-xl ring-1 ring-black/[0.08] dark:ring-white/[0.10]"
                  onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }}
                />
              )}

              {resolved.remoteError && !meta.translation && (
                <div className="text-[11px] text-rose-700 dark:text-rose-300/80 normal-case">
                  {t('wp.translateFailed')}: {resolved.remoteError}
                </div>
              )}

              {source && source !== 'dictionary' && (
                <div className="text-[11px] text-zinc-500 normal-case pt-0.5">
                  <span className="text-zinc-400 dark:text-zinc-600">{t('popover.viaPrefix')}</span>{formatSource(source)}
                </div>
              )}

              {/* Slower extras are still streaming: a subtle footer, never a
                  second skeleton over the already-painted essentials. */}
              {resolved.enriching && (
                <div className="flex items-center gap-1.5 pt-1 text-[11px] text-zinc-500 normal-case">
                  <span className="inline-flex gap-0.5" aria-hidden="true">
                    {[0, 150, 300].map((d) => (
                      <span key={d} className="w-1 h-1 rounded-full bg-indigo-400/70 animate-pulse" style={{ animationDelay: `${d}ms` }} />
                    ))}
                  </span>
                  <span>{t('popover.loadingMore')}</span>
                </div>
              )}
            </>
          )}


        {/* AI block (wave 3). Full-bleed: the negative margin cancels the
            body's padding so the border-t reaches the card edges while the
            content stays aligned with the rest of the body. */}
        {!isResolving && includeAi && (resolved.aiLoading || ai || resolved.aiError) && (
          <div data-kvl-ai-block className="-mx-4 px-4 py-2.5 border-t border-black/[0.06] dark:border-white/[0.065] space-y-1.5">
            <div className="flex items-center gap-1.5">
              <Sparkles size={12} className="text-fuchsia-500 dark:text-fuchsia-400 shrink-0" />
              <span className="kvl-control-text text-[11.5px] font-semibold text-zinc-800 dark:text-zinc-100">{t('popover.ai')}</span>
              {ai?.cached && <span className="text-[11px] text-zinc-400 dark:text-zinc-500 normal-case">{t('popover.cacheTag')}</span>}
            </div>
            {resolved.aiLoading && !ai ? (
              <div className="space-y-1 py-0.5">
                <SkeletonLine width="90%" />
                <SkeletonLine width="60%" />
              </div>
            ) : (
              <>
                {ai?.synonyms && ai.synonyms.length > 0 && (
                  <div className={CLS_WORDPO_1}>
                    <span className={MUTED}>{t('popover.synonymsPrefix')}</span>{ai.synonyms.join(', ')}
                  </div>
                )}
                {ai?.collocations && ai.collocations.length > 0 && (
                  <div className={CLS_WORDPO_1}>
                    <span className={MUTED}>{t('wp.collocations')}: </span>{ai.collocations.join(', ')}
                  </div>
                )}
                {ai?.nuancedTranslation && (
                  <div className={CLS_WORDPO_1}>
                    <span className={MUTED}>{t('wp.nuance')}: </span>{ai.nuancedTranslation}
                  </div>
                )}
                {ai?.register && (
                  <div className={CLS_WORDPO_1}>
                    <span className={MUTED}>{t('wp.register')}: </span>{ai.register}
                  </div>
                )}
                {resolved.aiError && !ai && (
                  <div className="text-[11.5px] leading-[17px] text-rose-700 dark:text-rose-300/80 normal-case">{t('popover.aiFailed')}{resolved.aiError}</div>
                )}
              </>
            )}
          </div>
        )}

        {/* Sources held back for a missing host permission: the ONE action
            that can fix them is opening the right Settings section. */}
        {resolved.needsAccess.length > 0 && (
          <button
            type="button"
            data-testid="kivara-needs-access"
            onClick={(e) => {
              e.stopPropagation();
              // PR #170: the focus stays in the card (see PopoverAction).
              void sendMessage('OPEN_SETTINGS', { section: 'perm' }, 'background').catch(() => {});
            }}
            title={resolved.needsAccess.map((n) => n.source).join(', ')}
            className="-mx-4 w-[calc(100%+2rem)] flex items-center justify-center gap-1.5 px-4 h-8 text-[11.5px] font-medium text-amber-700 dark:text-amber-200 bg-amber-500/12 hover:bg-amber-500/18 border-t border-amber-500/20 transition-colors normal-case"
          >
            <KeyRound size={12} />
            {t('popover.needsAccess')} ({resolved.needsAccess.length})
          </button>
        )}

        {/* MWE drill-down */}
        {isMWE && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onToggleExpand(); }}
            aria-label={isExpanded ? t('popover.joinPhrase') : t('popover.splitWords')}
            className="-mx-4 w-[calc(100%+2rem)] flex items-center justify-between gap-2 px-4 h-9 text-[12px] font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white hover:bg-black/[0.025] dark:hover:bg-white/[0.035] border-t border-black/[0.06] dark:border-white/[0.065] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500/45"
          >
            <span className="flex items-center gap-1.5">
              <ChevronsLeftRight size={13} className={CLS_WORDPO_2} />
              <span className="normal-case">{isExpanded ? t('popover.joinPhrase') : t('popover.splitWords')}</span>
            </span>
            <span aria-hidden="true" className="flex items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400 normal-case">
              <span>{t('popover.or')}</span>
              <kbd className="kvl-control-text inline-flex items-center h-5 px-1.5 rounded-[7px] text-[10.5px] font-semibold leading-none text-zinc-600 dark:text-zinc-200 bg-zinc-50 dark:bg-white/[0.07] ring-1 ring-inset ring-black/[0.10] dark:ring-white/[0.10] whitespace-nowrap">{t('ovl.kbdAltScroll')}</kbd>
            </span>
          </button>
        )}

        {/* Rejoin the split expression this word belongs to */}
        {parentMWE && !isMWE && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onRejoinParent(parentMWE); }}
            className="-mx-4 w-[calc(100%+2rem)] flex items-center justify-center gap-1.5 px-4 h-9 text-[12px] font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-950 dark:hover:text-white hover:bg-black/[0.025] dark:hover:bg-white/[0.035] border-t border-black/[0.06] dark:border-white/[0.065] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500/45"
          >
            <Link2 size={13} className={CLS_WORDPO_2} />
            <span className="normal-case">{t('popover.joinWith', { phrase: parentMWE })}</span>
          </button>
        )}

        {/* The full status detail block (source/reason caption) lives in the
            scroll body; the three tappable status buttons are in the pinned
            edge bar above. */}
        {statusSlot}

        </div>

        {/* Edge action bar. MOCK FIDELITY: the internal order NEVER inverts —
            Header → Body → extra blocks → Estado → Definir | Buscar | Guardar,
            top to bottom, in BOTH placements. Only the outer positioning, the
            arrow and the hover bridge mirror when the card opens downward. */}
        <div
          data-kvl-card-actions
          className="flex flex-col overflow-hidden border-t border-black/[0.06] dark:border-white/[0.065]"
        >
          {status && onStatusChange && (
            <WordStatusSelector
              token={canonicalToken}
              status={status}
              detail={statusDetail}
              isSaved={isSaved}
              onChange={onStatusChange}
              onClear={onStatusClear ?? (() => {})}
              onAddContext={isSaved && onAddContext
                ? () => onAddContext(new MouseEvent('click') as unknown as React.MouseEvent)
                : undefined}
            />
          )}
          {isSaved && (
            <button
              type="button"
              aria-label={t('wp.saveOtherSense')}
              title={t('wp.saveOtherSenseTitle')}
              onClick={(e) => handleSaveClick(e, true)}
              className="w-full h-9 flex items-center justify-center gap-1.5 px-3 border-t border-black/[0.06] dark:border-white/[0.065] text-[12px] font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-500/[0.07] hover:bg-indigo-500/[0.13] transition-colors normal-case"
            >
              <Plus size={13} className="shrink-0" /> {t('wp.saveOtherSense')}
            </button>
          )}
          <div className="flex items-stretch h-10 border-t border-black/[0.06] dark:border-white/[0.065]">
            <PopoverAction
              icon={<BookOpen size={13.5} className="shrink-0" />}
              label={t('wp.define')}
              title={t('wp.openInDictionary')}
              href={defineUrl}
            />
            <PopoverDivider />
            <PopoverAction
              icon={<Search size={13.5} className="shrink-0" />}
              label={t('wp.search')}
              title={t('popover.searchGoogleTitle')}
              href={searchUrl}
            />
            {(isSaved || isQueued) && <PopoverDivider />}
            {isSaved ? (
              <button
                type="button"
                onClick={onSeeInAnki ?? ((e) => e.stopPropagation())}
                className="flex-1 min-w-0 flex items-center justify-center gap-1.5 px-2 h-10 text-[12px] font-semibold whitespace-nowrap text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 hover:bg-emerald-500/15 transition-colors normal-case"
                title={t('popover.alreadySaved')}
              >
                <Eye size={13.5} className="shrink-0" /> {t('wp.seeInAnki')}
              </button>
            ) : isQueued ? (
              <button
                type="button"
                aria-disabled="true"
                onClick={(e) => e.stopPropagation()}
                className="flex-1 min-w-0 flex items-center justify-center gap-1.5 px-2 h-10 text-[12px] font-semibold whitespace-nowrap text-amber-700 dark:text-amber-300 bg-amber-500/10 cursor-default normal-case"
                title={t('queue.alreadyQueued')}
              >
                <Clock size={13} className="shrink-0" /> {t('queue.inQueue')}
              </button>
            ) : (
              <button
                type="button"
                aria-label={t('wp.save')}
                onClick={(e) => handleSaveClick(e, false)}
                className="flex-1 min-w-0 flex items-center justify-center gap-1.5 px-2 h-10 text-[12px] font-semibold whitespace-nowrap bg-indigo-600 hover:bg-indigo-700 dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white transition-colors normal-case"
              >
                <Plus size={13} className="shrink-0" /> {t('wp.save')}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Arrow anchored to the token even when the card is clamped */}
      <div
        ref={arrowRef}
        data-kivara-hover-zone="true"
        aria-hidden="true"
        className={`absolute left-1/2 -translate-x-1/2 w-3 h-3 rotate-45 bg-white dark:bg-[#14141b] border-black/[0.09] dark:border-white/[0.10] ${
          placement === 'top' ? '-bottom-1.5 border-r border-b' : '-top-1.5 border-l border-t'
        }`}
      />
      {/* The word↔card hover bridge: spanning this gap counts as being
          inside the card for the close timer, so a hand that leaves the word
          towards the card never lets it close. The geometry is written
          imperatively in place() (no render race with the card's shrink), and
          it is deliberately hit-testable (`pointerEvents` left at the card's
          `auto`): the card is portaled NEXT TO the word, so a `mouseenter` on
          the card — or on this descendant of it — is the only thing that
          cancels the word's 80 ms close timer, and the bridged gap is what
          keeps a slow hand inside the session while it crosses over. With
          `pointerEvents: 'none'` the zone was invisible to the hit test and
          the card closed mid-crossing. */}
      <div ref={bridgeRef} data-kivara-hover-zone="true" aria-hidden="true" style={{ position: 'absolute' }} />
      {/* Second bridge over the card's near edge; it also mirrors the placement
          in CSS (`top-full`/`bottom-full`) and covers the first tick before
          place() writes the imperative geometry. */}
      <div data-kivara-hover-zone="true" className={`absolute left-0 right-0 h-3 ${placement === 'top' ? 'top-full' : 'bottom-full'}`} aria-hidden="true" />
    </div>
  );
  // Through the portal the card is a child of the popover boundary: its
  // position is pinned in the boundary's own space and nothing that re-wraps
  // in the plate (dual caption, badges, marks) can move it.
  return portalContainer ? createPortal(card, portalContainer) : card;
}

export function speakSynthesized(text: string, lang: string): void {
  try {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      // An engine with ZERO voices (headless embedders, stripped Linux
      // setups) silently plays nothing: fall straight to the background TTS
      // instead of pretending to speak.
      if (window.speechSynthesis.getVoices().length === 0) {
        void sendMessage('TTS_SPEAK', { text, lang: lang || 'en' }, 'background').catch(() => {});
        return;
      }
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = lang || 'en-US';
      utter.rate = 0.95;
      // An utterance that errors mid-flight (engine crash, forbidden lang)
      // must still be heard: one fallback, guarded against double-send.
      let fellBack = false;
      utter.onerror = () => {
        if (fellBack) return;
        fellBack = true;
        void sendMessage('TTS_SPEAK', { text, lang: lang || 'en' }, 'background').catch(() => {});
      };
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utter);
      return;
    }
  } catch {
    /* fall through */
  }
  void sendMessage('TTS_SPEAK', { text, lang: lang || 'en' }, 'background').catch(() => {});
}
