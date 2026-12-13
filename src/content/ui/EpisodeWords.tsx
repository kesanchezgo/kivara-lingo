/**
 * Words of the episode — the «Words» view of the transcript
 * (docs/REDESIGN-V2.md §5.1, §5.3; ported from the prototype).
 *
 * Only the current episode: review the new words before watching and fix
 * marks (for example after marking a run of words as known). What is already
 * in Anki says so; the list never creates a second card.
 *
 * Four things beyond the plain list, all ported from the prototype:
 *  - search over label, gloss and surface forms (case/accent-insensitive);
 *  - the episode's comprehensibility bar, computed with `episodeCoverage`;
 *  - the «+» action hands the word to the capture flow (`onSaveWord`), and
 *    falls back to the status write when the host did not wire it;
 *  - «×N» walks every cue of the word instead of always seeking the first.
 *
 * Real size: a 45-minute episode has ~5,000–7,000 running words and ~1,000–
 * 1,500 distinct lemmas, so the list is a full-height column with a fixed
 * filter on top and pages of 40 (the next page loads on scroll or with the
 * «show more» button, which is keyboard reachable).
 *
 * Per LEMMA (like the status): «was», «were» and «aren't» count as «be».
 * Order: frequency in the episode, then alphabetical.
 *
 * The transcript rail itself is F6; this module ships the view and its
 * vocabulary builder, so F6 only wires the rail (and the seek callback, which
 * must go through the platform PlaybackController).
 */
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Check, Clock, Plus, Search, X } from '../../ui/icons';
import { t, useLocale } from '../../shared/i18n';
import { foldForSearch } from '../../shared/study/textSearch';
import { tokenizeSentence } from '../nlp/tokenize';
import { lookupDictionary } from '../nlp/dictionary';
import { normalizeStatusKey, type WordStatus } from '../../shared/study/wordStatus';
import { StatusGlyph, MARK_INK, isLearnableToken } from './wordMarks';
import { Badge, FilterChips, FOCUS, buttonCls } from '../../ui/primitives/settings-primitives';
import { inputCls } from '../../ui/primitives/controls';
import { COVERAGE_MIN, COVERAGE_OPTIMAL, episodeCoverage } from '../../app/components/tabs/episodeCoverage';
import type { CreateCardKind, TranslationMode } from '../../shared/types';
import type { StudyBinding } from './study';
import { useQueuedWordKeys } from './queued-words';
import { useKivaraStore } from '../../shared/use-kivara-store';

const PAGE_SIZE = 40;
const FILTERS: readonly WordStatus[] = ['new', 'learning', 'known'];

/** Shared skin: one copy for every element that wears it (§8). */
const CLS_EPISOD_1 =
  'px-6 py-10 text-center text-[12px] leading-[18px] text-zinc-500 dark:text-zinc-400';

export interface EpisodeWord {
  /** Status key of the first appearance (the lemma). */
  key: string;
  label: string;
  /** Learner-language gloss of the lemma (search; the row does not paint it). */
  gloss?: string;
  level?: string;
  count: number;
  /** Index of the cue of the first appearance. */
  firstCue: number;
  /** Every cue where the lemma appears, in order (`cues[0] === firstCue`). */
  cues?: number[];
  /** Start of each occurrence cue, in ms (aligned with `cues`). */
  cueStarts?: number[];
  /** Text of each occurrence cue (aligned with `cues`), for the i+1 pick. */
  cueTexts?: string[];
  /** Start of that cue, in ms (the jump title). */
  start: number;
  expr: boolean;
  /** Surface forms in the episode, when they differ from the label. */
  forms: string[];
}

/** A cue as the adapter hands it over (only what the vocabulary needs). */
export interface EpisodeCue { text: string; start: number }

/** What the row's «+» hands to the capture flow (the prototype's shape). */
export interface EpisodeSaveWord {
  text: string;
  kind: CreateCardKind;
  key?: string;
  offset: number;
  note?: string;
}

/** Distinct vocabulary of a track, per lemma. Pure: same cues, same list. */
export function buildEpisodeVocabulary(cues: readonly EpisodeCue[], lang = 'en'): EpisodeWord[] {
  const byLemma = new Map<string, EpisodeWord & { formSet: Set<string>; cueSet: Set<number> }>();
  cues.forEach((cue, i) => {
    for (const tok of tokenizeSentence(cue.text, new Set(), lang)) {
      const expr = tok.kind === 'mwe';
      // Same criterion as the subtitle marks: expressions and vocabulary,
      // never proper nouns or punctuation.
      if (!isLearnableToken(tok)) continue;
      const lemma = normalizeStatusKey(tok.lemma ?? tok.key);
      if (!lemma) continue;
      const seen = byLemma.get(lemma);
      if (seen) {
        seen.count += 1;
        seen.formSet.add(tok.text);
        seen.cueSet.add(i);
        continue;
      }
      const entry = lookupDictionary(lemma, lang);
      byLemma.set(lemma, {
        key: lemma,
        label: entry && !entry.lemmaOf ? entry.token : lemma,
        gloss: entry?.translation,
        level: entry?.level,
        count: 1,
        firstCue: i,
        start: cue.start,
        expr,
        forms: [],
        formSet: new Set([tok.text]),
        cueSet: new Set([i]),
      });
    }
  });
  return [...byLemma.values()].map(({ formSet, cueSet, ...word }) => {
    // Sorted so `cues[0]` really is `firstCue` and the occurrence cursor has
    // a stable order across renders.
    const occurrences = [...cueSet].sort((a, b) => a - b);
    return {
      ...word,
      cues: occurrences,
      cueStarts: occurrences.map((cueIndex) => cues[cueIndex].start),
      cueTexts: occurrences.map((cueIndex) => cues[cueIndex].text),
      forms: [...formSet].filter((form) => form.toLowerCase() !== word.label.toLowerCase()),
    };
  });
}

/** mm:ss of a cue start. */
function fmtTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  return `${minutes}:${String(total % 60).padStart(2, '0')}`;
}

const FILTER_LABEL: Record<WordStatus, string> = {
  new: 'ws.ep.filterNew', learning: 'ws.ep.filterLearning', known: 'ws.ep.filterKnown',
};
const EMPTY_LABEL: Record<WordStatus, string> = {
  new: 'ws.ep.emptyNew', learning: 'ws.ep.emptyLearning', known: 'ws.ep.emptyKnown',
};
/** Coverage segments, same palette as the Vocabulary tab's episode group. */
const COVERAGE_FILL: Record<WordStatus, string> = {
  known: 'bg-zinc-400 dark:bg-zinc-500',
  learning: 'bg-[var(--kvl-ink-learning)]',
  new: 'bg-[var(--kvl-ink-new)]',
};
/** Left-to-right order of the bar segments, as the prototype paints them. */
const COVERAGE_ORDER: readonly WordStatus[] = ['known', 'learning', 'new'];
/** Verdict label of each comprehension band (the prototype's short Badge). */
const COMP_LABEL: readonly { at: number; key: string; tone: 'emerald' | 'indigo' | 'amber' }[] = [
  { at: COVERAGE_OPTIMAL, key: 'ws.ep.compOptimal', tone: 'emerald' },
  { at: COVERAGE_MIN, key: 'ws.ep.compGood', tone: 'indigo' },
  { at: 0, key: 'ws.ep.compDense', tone: 'amber' },
];
/** Band of a known share: first threshold it clears (95%, then 80%, else dense). */
const compBand = (knownPct: number) => COMP_LABEL.find((band) => knownPct >= band.at) ?? COMP_LABEL[COMP_LABEL.length - 1];
const META_BADGE = 'text-[10.5px] font-semibold text-zinc-600 dark:text-zinc-300 bg-black/[0.055] dark:bg-white/[0.07] h-5 inline-flex items-center px-2 rounded-full shrink-0 tabular-nums';
/** Row action: appears on hover or focus (always on touch screens), like «Undo» in Recent. */
const ROW_ACTION = 'opacity-0 group-hover/w:opacity-100 group-focus-within/w:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity';
/** Main action per status: new and learning → known; known → new. */
const nextStatus = (s: WordStatus): WordStatus => (s === 'known' ? 'new' : 'known');

export interface EpisodeWordsProps {
  words: readonly EpisodeWord[];
  study: StudyBinding;
  /** Seek to a cue: F6 routes it through the platform PlaybackController. */
  onSeek?: (cueIndex: number) => void;
  /**
   * Hand a word to the capture flow. Without it, the row's «+» falls back to
   * the existing status write (mark the word known).
   */
  onSaveWord?: (cueIndex: number, word: EpisodeSaveWord) => void;
  /** A capture is running: «+» waits. */
  capturing?: boolean;
  /** Episode language, for the i+1 check (the builder's value). */
  lang?: string;
  /**
   * Translation visibility for the inline gloss. Defaults to the shared study
   * preference so the rail (which passes it) and this view never disagree.
   */
  translation?: TranslationMode;
  /**
   * Is this panel the one on screen? The rail keeps both of its views mounted
   * and hides the other with `display: none`, which CLAMPS a scroller's offset
   * to 0 in Chromium. Defaults to true for a standalone mount.
   */
  active?: boolean;
  /**
   * Where to come back to, when this panel is shown again. The RAIL measures it
   * at the instant of the switch (it owns the view): a scroll listener cannot
   * be trusted for that, because the clamp on hide and the user's own last
   * scroll arrive as ONE coalesced event (measured: the listener only ever saw
   * `top=0`), so recording that value would send the list back to the top.
   */
  restoreScroll?: number;
}

function EpisodeWordsView({
  words, study, onSeek, onSaveWord, capturing = false, lang = 'en', translation, active = true, restoreScroll,
}: EpisodeWordsProps) {
  const locale = useLocale();
  const storeTranslation = useKivaraStore((state) => state.study.translation);
  const mode = translation ?? storeTranslation;
  // Words already waiting in the send queue for THIS language: their rows show
  // the amber clock and hide the «+» instead of offering a duplicate save.
  const queuedKeys = useQueuedWordKeys(lang);
  const [filter, setFilter] = useState<WordStatus>('new');
  /** Row 1 shows the chips by default; the magnifier swaps the field in. */
  const [searchOpen, setSearchOpen] = useState(false);
  const [shown, setShown] = useState(PAGE_SIZE);
  const [query, setQuery] = useState('');
  const [occStep, setOccStep] = useState<Record<string, number>>({});
  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const filterRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  // After marking, the row leaves the list: focus goes to the next one (or to the filter when empty).
  const pendingFocus = useRef<number | null>(null);

  const { statusOf } = study;

  const { groups, counts } = useMemo(() => {
    const grouped: Record<WordStatus, (EpisodeWord & { status: WordStatus })[]> = { new: [], learning: [], known: [] };
    words.forEach((word) => {
      const status = statusOf(word.key);
      grouped[status].push({ ...word, status });
    });
    const collator = new Intl.Collator(locale, { sensitivity: 'base' });
    FILTERS.forEach((status) => grouped[status].sort((a, b) => b.count - a.count || collator.compare(a.label, b.label)));
    return { groups: grouped, counts: { new: grouped.new.length, learning: grouped.learning.length, known: grouped.known.length } };
  }, [words, statusOf, locale]);

  // Same math as the Vocabulary tab: every running word counts, verdict by share.
  const coverage = useMemo(() => episodeCoverage(words, statusOf), [words, statusOf]);
  const comp = compBand(coverage.knownPct);
  const share = (status: WordStatus) => (coverage.total ? (coverage.occ[status] / coverage.total) * 100 : 0);

  // Search ignores the status filter (like the prototype) and folds case and
  // accents, so «cancion» finds «canción» and «RAN» finds «ran».
  const trimmedQuery = query.trim();
  const foldedQuery = foldForSearch(trimmedQuery);
  const searching = foldedQuery.length > 0;
  const searchResults = useMemo(() => {
    if (!searching) return null;
    const collator = new Intl.Collator(locale, { sensitivity: 'base' });
    return [...groups.new, ...groups.learning, ...groups.known]
      .filter((word) => foldForSearch([word.label, word.gloss ?? '', ...word.forms].join(' ')).includes(foldedQuery))
      .sort((a, b) => b.count - a.count || collator.compare(a.label, b.label));
  }, [searching, foldedQuery, groups, locale]);

  const list = searchResults ?? groups[filter];
  const visible = list.slice(0, shown);
  const remaining = list.length - visible.length;
  const hasMore = remaining > 0;

  // Changing filter goes back to the top and to the first page.
  const changeFilter = (next: WordStatus) => {
    setFilter(next);
    setShown(PAGE_SIZE);
    scrollRef.current?.scrollTo({ top: 0 });
  };

  const changeQuery = (next: string) => {
    setQuery(next);
    setShown(PAGE_SIZE);
    scrollRef.current?.scrollTo({ top: 0 });
  };

  // Load at the end: the «show more» button doubles as a sentinel.
  useEffect(() => {
    const el = moreRef.current;
    const root = scrollRef.current;
    if (!hasMore || !el || !root || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setShown((n) => n + PAGE_SIZE);
    }, { root, rootMargin: '0px 0px 160px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [filter, shown, hasMore, searching, foldedQuery]);

  // Coming back from the other view: put the list where the user left it,
  // before paint. `restoreScroll` is the rail's own measurement, taken while
  // this panel was still visible; `0` is a legitimate position (the user may
  // have scrolled back to the top) and is restored as such.
  useLayoutEffect(() => {
    if (!active || restoreScroll === undefined) return;
    const el = scrollRef.current;
    if (!el) return;
    if (Math.abs(el.scrollTop - restoreScroll) >= 2) el.scrollTop = restoreScroll;
  }, [active, restoreScroll]);

  useLayoutEffect(() => {
    const index = pendingFocus.current;
    if (index === null) return;
    pendingFocus.current = null;
    const rows = listRef.current?.querySelectorAll<HTMLButtonElement>('[data-ep-word]');
    if (rows && rows.length) rows[Math.min(index, rows.length - 1)].focus();
    else filterRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
  });

  const mark = (word: EpisodeWord, index: number, status: WordStatus) => {
    const previous = study.userStatusOf(word.key) ?? null;
    pendingFocus.current = index;
    study.setStatus(word.key, status);
    toast(t(status === 'known' ? 'ws.ep.markedKnown' : 'ws.ep.markedNew', { word: word.label }), {
      duration: 5000,
      action: {
        label: t('recent.undo'),
        // Undo only while the row still carries the mark we applied: a manual
        // change made in between must not be reverted by this toast.
        onClick: () => {
          if (study.userStatusOf(word.key) === status) study.setStatus(word.key, previous);
        },
      },
    });
  };

  /**
   * «×N» walks the word's cues: every click seeks the next occurrence and
   * wraps around. Returns the cue list so the row can title the next stop.
   */
  const jumpOccurrence = (word: EpisodeWord) => {
    const occurrences = word.cues && word.cues.length > 0 ? word.cues : [word.firstCue];
    const step = occStep[word.key] ?? 0;
    const at = step % occurrences.length;
    const target = occurrences[at];
    onSeek?.(target);
    if (occurrences.length > 1) {
      setOccStep((previous) => ({ ...previous, [word.key]: step + 1 }));
      toast(t('ws.ep.occStep', {
        i: at + 1,
        n: occurrences.length,
        time: fmtTime(word.cueStarts?.[at] ?? word.start),
      }), { duration: 1600 });
    }
  };

  /**
   * Save through the capture flow. Prefers an occurrence where the word is
   * the only new lemma of the cue (the i+1 criterion, like the transcript's
   * save button); without that, the first occurrence. With no `onSaveWord`
   * the action degrades to the status write this view already owns.
   */
  const saveEpisodeWord = (word: EpisodeWord, index: number) => {
    if (!onSaveWord) {
      mark(word, index, 'known');
      return;
    }
    if (capturing) return;
    const occurrences = word.cues && word.cues.length > 0 ? word.cues : [word.firstCue];
    let bestPos = 0;
    for (let pos = 0; pos < occurrences.length; pos += 1) {
      const text = word.cueTexts?.[pos];
      if (!text) continue;
      const fresh = new Set<string>();
      for (const tok of tokenizeSentence(text, new Set(), lang)) {
        if (!isLearnableToken(tok)) continue;
        const lemma = normalizeStatusKey(tok.lemma ?? tok.key);
        if (lemma && statusOf(lemma) === 'new') fresh.add(lemma);
      }
      if (fresh.size === 1 && fresh.has(word.key)) {
        bestPos = pos;
        break;
      }
    }
    const cueIndex = occurrences[bestPos];
    const cueText = word.cueTexts?.[bestPos] ?? '';
    let offset = 0;
    let surface = word.forms[0] ?? word.label;
    let at = 0;
    for (const tok of tokenizeSentence(cueText, new Set(), lang)) {
      if (isLearnableToken(tok) && normalizeStatusKey(tok.lemma ?? tok.key) === word.key) {
        offset = at;
        surface = tok.text;
        break;
      }
      at += tok.text.length;
    }
    onSaveWord(cueIndex, {
      text: surface,
      kind: word.expr ? 'expression' : 'word',
      key: word.key,
      offset,
      note: word.gloss,
    });
  };

  return (
    <div data-episode-words className={`${MARK_INK} flex-1 min-h-0 flex flex-col @container`}>
      {/* Two fixed rows, as in the prototype: the filters (and the magnifier
          that swaps the field in), then ONE line of comprehensibility. The list
          below may have hundreds of rows, so both rows stay pinned. */}
      <div className="shrink-0 px-4 pt-3 pb-3 space-y-2 border-b border-black/[0.06] dark:border-white/[0.065]">
        <div className="flex items-center gap-1.5">
          <div ref={filterRef} className="min-w-0 flex-1">
            <FilterChips
              ariaLabel={t('ws.ep.filterAria')}
              value={filter}
              onChange={changeFilter}
              options={FILTERS.map((status) => ({
                v: status,
                l: t(FILTER_LABEL[status]),
                count: counts[status],
                // Glyph only when it fits: in the narrowest column the three chips would wrap.
                icon: status === 'known' ? undefined : <span className="inline-flex @max-[380px]:hidden"><StatusGlyph status={status} /></span>,
              }))}
            />
          </div>
          <button
            type="button"
            data-ep-search-toggle=""
            onClick={() => setSearchOpen((open) => !open)}
            aria-expanded={searchOpen}
            aria-label={t('ws.ep.search')}
            title={t('ws.ep.search')}
            className={`shrink-0 w-7 h-7 rounded-full inline-flex items-center justify-center transition-colors ${FOCUS} ${
              searchOpen
                ? 'text-zinc-900 dark:text-white bg-zinc-900/[0.08] dark:bg-white/[0.1]'
                : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-900/[0.06] dark:hover:bg-white/[0.08]'
            }`}
          >
            <Search size={14} />
          </button>
        </div>
        {/* The field exists only while the magnifier is on: nothing hidden
            stays mounted, so there is no ghost field in the focus order nor in
            the accessibility tree (`hidden` keeps both, a mount does not). */}
        {searchOpen && (
        <div className="kvl-toolbar-swap relative">
          <Search
            size={14}
            aria-hidden="true"
            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400 dark:text-zinc-500 pointer-events-none"
          />
          <input
            type="search"
            data-ep-search
            value={query}
            onChange={(event) => changeQuery(event.target.value)}
            placeholder={t('ws.ep.search')}
            aria-label={t('ws.ep.search')}
            spellCheck={false}
            autoComplete="off"
            className={`${inputCls} !pl-8 ${query ? '!pr-8' : ''} [&::-webkit-search-cancel-button]:appearance-none`}
          />
          {query && (
            <button
              type="button"
              onClick={() => changeQuery('')}
              title={t('rail.searchClose')}
              aria-label={t('rail.searchClose')}
              className={`absolute right-1 top-1/2 -translate-y-1/2 w-6 h-6 inline-flex items-center justify-center rounded-full text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-900/[0.06] dark:hover:bg-white/[0.08] ${FOCUS}`}
            >
              <X size={12} weight="bold" />
            </button>
          )}
        </div>
        )}
        {/* Comprehension in ONE line, as the prototype: the share, the bar and
            the verdict badge. The percentage and the verdict are the text a
            screen reader gets, so the bar itself is decorative (`aria-hidden`),
            exactly like the prototype's compact bar. The hooks under test
            (`data-coverage-pct` / `-bar` / `-segment`) survive the sync. */}
        {coverage.total > 0 && (
          <div className="flex items-center justify-between gap-2.5 pt-0.5">
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <span
                data-coverage-pct
                className="kvl-num text-[11.5px] font-semibold text-zinc-700 dark:text-zinc-200 whitespace-nowrap tabular-nums"
              >
                {t('ws.ep.comprehensible', { pct: coverage.knownPct })}
              </span>
              <div
                data-coverage-bar
                aria-hidden="true"
                className="h-1.5 flex-1 max-w-[110px] rounded-full bg-black/[0.07] dark:bg-white/[0.08] overflow-hidden flex"
              >
                {COVERAGE_ORDER.map((status) => (
                  <span
                    key={status}
                    data-coverage-segment={status}
                    className={`h-full transition-[width] duration-300 ease-[var(--kvl-ease)] ${COVERAGE_FILL[status]}`}
                    style={{ width: `${share(status)}%` }}
                  />
                ))}
              </div>
            </div>
            <Badge tone={comp.tone}><span data-coverage-verdict>{t(comp.key)}</span></Badge>
          </div>
        )}
      </div>

      <div ref={scrollRef} data-kvl-words-scroll="" className="flex-1 min-h-0 overflow-y-auto kvl-scroll py-2 [overflow-anchor:none]">
        {list.length === 0 ? (
          <p
            key={searching ? 'empty-search' : `empty-${filter}`}
            className={`kvl-list-fade ${CLS_EPISOD_1}`}
          >
            {searching ? t('ws.ep.searchEmpty', { q: trimmedQuery }) : t(EMPTY_LABEL[filter])}
          </p>
        ) : (
          <ul
            key={searching ? 'list-search' : `list-${filter}`}
            ref={listRef}
            role="list"
            aria-label={t('ws.ep.listAria', {
              status: searching ? t('ws.ep.search') : t(FILTER_LABEL[filter]),
              n: list.length,
            })}
            className="kvl-list-fade px-4 space-y-0.5"
          >
            {visible.map((word, i) => {
              const occurrences = word.cues && word.cues.length > 0 ? word.cues : [word.firstCue];
              const cycle = occurrences.length > 1;
              const at = (occStep[word.key] ?? 0) % occurrences.length;
              const jump = cycle
                ? t('ws.ep.cycleTitle', {
                  i: at + 1,
                  n: occurrences.length,
                  time: fmtTime(word.cueStarts?.[at] ?? word.start),
                })
                : t('ws.ep.jumpTitle', { time: fmtTime(word.start) });
              const occurrenceText = t(word.count === 1 ? 'ws.ep.countOne' : 'ws.ep.count', { n: word.count });
              const saveLabel = t('ws.ep.saveWord', { word: word.label });
              const inDeck = study.inAnki(word.key);
              const inQueue = !inDeck && queuedKeys.has(normalizeStatusKey(word.key));
              return (
                <li
                  key={word.key}
                  role="listitem"
                  data-ep-row={word.label}
                  className="group/w flex items-center gap-2 min-h-[42px] py-1 px-2.5 rounded-xl hover:bg-zinc-950/[0.035] dark:hover:bg-white/[0.035] transition-colors"
                >
                  <span className="w-3 shrink-0 flex items-center justify-center"><StatusGlyph status={word.status} expr={word.expr} tint /></span>
                  <div className="min-w-0 flex-1 flex items-baseline gap-2">
                    <button
                      type="button"
                      data-ep-word
                      // The label's title advertises the occurrence CYCLE, so the
                      // click walks it (the same gesture as the «×N» chip) instead
                      // of jumping to the first cue and staying there.
                      onClick={() => jumpOccurrence(word)}
                      title={[jump, word.forms.join(', ')].filter(Boolean).join(' · ')}
                      className={`shrink-0 max-w-[55%] truncate text-left text-[13px] leading-[18px] font-medium text-zinc-800 dark:text-zinc-100 hover:text-indigo-600 dark:hover:text-indigo-300 rounded px-0.5 -mx-0.5 ${FOCUS}`}
                    >
                      {word.label}
                      <span className="sr-only">{` — ${jump}`}</span>
                    </button>
                    {/* The learner-language gloss, muted next to the headword,
                        following the same translation preference as the plate
                        (blurred, visible or hidden). */}
                    {mode !== 'hidden' && word.gloss && (
                      <span
                        data-ep-gloss
                        className={`min-w-0 truncate text-[12px] leading-4 text-zinc-500 dark:text-zinc-400 ${
                          // Blurred like the plate, and REVEALED by hovering or
                          // focusing the row: the row is `group/w`, so the same
                          // gesture that reveals a blurred caption works here.
                          mode === 'blur'
                            ? 'blur-[3px] select-none group-hover/w:blur-none group-focus-within/w:blur-none'
                            : ''
                        }`}
                      >
                        {word.gloss}
                      </span>
                    )}
                  </div>
                  {/* Green = in Anki, in any status (same as the word card). */}
                  {inDeck && (
                    <span className="shrink-0 inline-flex text-emerald-600 dark:text-emerald-400" title={t('ws.ep.inAnki')} data-in-anki>
                      <Check size={12} weight="bold" aria-hidden="true" className="kvl-check-pop" />
                      <span className="sr-only">{t('ws.ep.inAnki')}</span>
                    </span>
                  )}
                  {/* Amber = already waiting in the send queue (Anki was down). */}
                  {inQueue && (
                    <span className="shrink-0 inline-flex text-amber-600 dark:text-amber-400" title={t('queue.alreadyQueued')} data-in-queue>
                      <Clock size={12} weight="bold" aria-hidden="true" />
                      <span className="sr-only">{t('queue.alreadyQueued')}</span>
                    </span>
                  )}
                  {word.level && <span className={META_BADGE} title={t('wp.cefrLevel', { level: word.level })}>{word.level}</span>}
                  {cycle ? (
                    <button
                      type="button"
                      data-ep-occ
                      onClick={() => jumpOccurrence(word)}
                      title={jump}
                      className={`shrink-0 h-5 px-1.5 rounded-full text-[11.5px] tabular-nums text-indigo-600 dark:text-indigo-300 bg-indigo-500/[0.08] dark:bg-indigo-400/[0.13] hover:bg-indigo-500/[0.16] dark:hover:bg-indigo-400/[0.20] ${FOCUS}`}
                    >
                      <span aria-hidden="true">×{word.count}</span>
                      <span className="sr-only">{`${occurrenceText} — ${jump}`}</span>
                    </button>
                  ) : (
                    <span className="shrink-0 text-[12px] tabular-nums text-zinc-400 dark:text-zinc-500" title={occurrenceText}>
                      <span aria-hidden="true">×{word.count}</span>
                      <span className="sr-only">{occurrenceText}</span>
                    </span>
                  )}
                  {/* Capture-flow save: without a handler it marks the word known. */}
                  {word.status !== 'known' && !inDeck && !inQueue && (
                    <button
                      type="button"
                      data-ep-save
                      disabled={Boolean(onSaveWord) && capturing}
                      onClick={() => saveEpisodeWord(word, i)}
                      title={saveLabel}
                      aria-label={saveLabel}
                      className={`w-6 h-6 shrink-0 rounded-full inline-flex items-center justify-center text-indigo-600 dark:text-indigo-300 bg-indigo-500/[0.10] dark:bg-indigo-400/[0.14] hover:bg-indigo-500/[0.20] dark:hover:bg-indigo-400/[0.24] disabled:opacity-40 ${ROW_ACTION} ${FOCUS}`}
                    >
                      <Plus size={11.5} weight="bold" />
                    </button>
                  )}
                  {/* Learning can also become known (the card stays in Anki). */}
                  <button
                    type="button"
                    onClick={() => mark(word, i, nextStatus(word.status))}
                    aria-label={`${t(word.status === 'known' ? 'ws.ep.markNew' : 'ws.ep.markKnown')}: ${word.label}`}
                    className={`${buttonCls('ghost', 'sm')} !px-2 ${ROW_ACTION}`}
                  >
                    {word.status === 'known' ? <StatusGlyph status="new" /> : <Check size={12} weight="bold" />}
                    {t(word.status === 'known' ? 'ws.ep.markNew' : 'ws.ep.markKnown')}
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {hasMore && (
          <div className="px-4 pt-1">
            <button
              ref={moreRef}
              type="button"
              onClick={() => setShown((n) => n + PAGE_SIZE)}
              className={`w-full h-9 rounded-xl text-[12px] font-medium text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-900/[0.04] dark:hover:bg-white/[0.05] ${FOCUS}`}
            >
              {t('ws.ep.showMore', { n: Math.min(PAGE_SIZE, remaining) })}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** Memoised and with no player props: a new cue does not re-render it. */
export const EpisodeWords = memo(EpisodeWordsView);
