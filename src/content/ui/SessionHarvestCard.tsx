/**
 * Session harvest at the end of the episode's dialogue (ported from the
 * prototype's `SessionHarvestCard`).
 *
 * When playback crosses the end of the last cue the episode is over: this
 * card shows how much of its vocabulary the learner already knows, projects
 * the gain of the words they understood from context, and marks the selected
 * ones as known in one click — with the same Undo the rest of the study
 * surfaces offer.
 *
 * The vocabulary and its running-word counts come from
 * `buildEpisodeVocabulary` (the builder the «Words» view uses); the shares use
 * `episodeCoverage`, so the harvest can never disagree with the Vocabulary
 * tab. Words already in Anki are not offered again.
 *
 * Dismissing is final for the episode: App keeps the dismissed key and does
 * not reopen until the media identity changes.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Check, GraduationCap, ListChecks, RotateCcw, SkipForward, Sparkles, X } from '../../ui/icons';
import { sendMessage } from 'webext-bridge/content-script';
import { t } from '../../shared/i18n';
import { resolveCardTheme } from '../../shared/card-theme';
import { aiConfigured } from '../../shared/ai-configured';
import { useKivaraStore } from '../../shared/use-kivara-store';
import { frequency } from '../../shared/study/frequency';
import type { AiHarvestResponse, AiHarvestSuggestion } from '../../shared/types';
import {
  Button, FOCUS, IconButton, IconMedallion, surface, tx,
} from '../../ui/primitives/settings-primitives';
import { MARK_INK } from './wordMarks';
import { useQueuedWordKeys } from './queued-words';
import { episodeCoverage } from '../../app/components/tabs/episodeCoverage';
import type { EpisodeWord } from './EpisodeWords';
import type { StudyBinding } from './study';
import { normalizeStatusKey, type WordStatus } from '../../shared/study/wordStatus';

export interface SessionHarvestCardProps {
  open: boolean;
  /** Full vocabulary of the episode (`buildEpisodeVocabulary`). */
  words: readonly EpisodeWord[];
  /** Language the words belong to: the queue is read for THAT language. */
  lang?: string;
  study: StudyBinding;
  cardTheme?: 'dark' | 'light' | 'auto';
  isDarkMode?: boolean;
  onClose: () => void;
  onReplayEpisode: () => void;
  onNextEpisode?: () => void;
  /** R4B: save the AI-suggested words as cards in one click. */
  onCreateCards?: (items: Array<{ word: string; key: string; gloss?: string }>) => void;
}

interface HarvestWord {
  key: string;
  label: string;
  gloss?: string;
  level?: string;
  count: number;
}

/** Same palette as the Vocabulary tab and the «Words» view. */
const COVERAGE_FILL: Record<WordStatus, string> = {
  known: 'bg-zinc-400 dark:bg-zinc-500',
  learning: 'bg-[var(--kvl-ink-learning)]',
  new: 'bg-[var(--kvl-ink-new)]',
};

const RECESSED = surface.recessed;
const ROW_FOCUS = 'outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500/45';
const META_BADGE = 'kvl-control-text text-[10.5px] font-semibold text-zinc-600 dark:text-zinc-300 bg-black/[0.055] dark:bg-white/[0.07] h-5 inline-flex items-center px-2 rounded-full shrink-0 tabular-nums';
const COVERAGE_MARKS = [80, 95] as const;

export function SessionHarvestCard({
  open,
  words,
  lang,
  study,
  cardTheme = 'auto',
  isDarkMode = true,
  onClose,
  onReplayEpisode,
  onNextEpisode,
  onCreateCards,
}: SessionHarvestCardProps) {
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set());
  const [suggestions, setSuggestions] = useState<AiHarvestSuggestion[]>([]);
  const [suggestState, setSuggestState] = useState<'idle' | 'loading' | 'done' | 'error'>('idle');
  const [creating, setCreating] = useState(false);
  const ai = useKivaraStore((s) => s.ai);
  const aiOn = aiConfigured(ai);
  const dialogRef = useRef<HTMLDivElement>(null);
  // A word already QUEUED (saved earlier this session, not yet in Anki) is not
  // a new find any more: offering it again is how the harvest card asked for
  // the same card twice.
  const queuedKeys = useQueuedWordKeys(lang);

  const resolvedTheme = resolveCardTheme(cardTheme, isDarkMode);

  useEffect(() => {
    if (!open) return;
    setUnchecked(new Set());
    setSuggestions([]);
    setSuggestState('idle');
    // The primary action owns the keyboard when the card opens; nothing is
    // scrolled, nothing traps focus — Escape closes.
    dialogRef.current?.querySelector<HTMLButtonElement>('[data-harvest-primary]')?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const { coverage, newWords, savedCount, learningCount } = useMemo(() => {
    const knownInDeck = words.filter((word) => study.inAnki(word.key)).length;
    const learning = words.filter((word) => study.statusOf(word.key) === 'learning').length;
    const fresh: HarvestWord[] = words
      .filter(
        (word) =>
          study.statusOf(word.key) === 'new' &&
          !study.inAnki(word.key) &&
          !queuedKeys.has(normalizeStatusKey(word.key)),
      )
      .map((word) => ({
        key: word.key,
        label: word.label,
        gloss: word.gloss,
        level: word.level,
        count: word.count,
      }));
    return {
      coverage: episodeCoverage(words, study.statusOf),
      newWords: fresh,
      savedCount: knownInDeck,
      learningCount: learning,
    };
  }, [words, study, queuedKeys]);

  if (!open) return null;

  const selected = newWords.filter((word) => !unchecked.has(word.key));
  const selectedRunning = selected.reduce((sum, word) => sum + word.count, 0);
  const total = coverage.total;
  const baseKnownPct = coverage.knownPct;
  const learningPct = coverage.pct('learning');
  const baseNewPct = coverage.pct('new');
  const projectedKnown = Math.min(total, coverage.occ.known + selectedRunning);
  const projectedPct = total > 0 ? Math.round((projectedKnown / total) * 100) : 0;
  const projectedNew = Math.max(0, coverage.occ.new - selectedRunning);
  const remainingNewPct = Math.max(0, 100 - projectedPct - learningPct);
  const share = (count: number) => (total > 0 ? (count / total) * 100 : 0);

  const toggleWord = (key: string) => {
    setUnchecked((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const allSelected = newWords.length > 0 && selected.length === newWords.length;
  const toggleAll = () => {
    if (allSelected) setUnchecked(new Set(newWords.map((word) => word.key)));
    else setUnchecked(new Set());
  };

  const confirmHarvest = () => {
    if (selected.length === 0) {
      onClose();
      return;
    }
    const previous = new Map<string, WordStatus | null>(
      selected.map((word) => [word.key, study.userStatusOf(word.key) ?? null]),
    );
    selected.forEach((word) => study.setStatus(word.key, 'known'));
    const n = selected.length;
    toast(n === 1 ? t('ovl.knewRestDoneOne') : t('ovl.knewRestDone', { n }), {
      duration: 5000,
      action: {
        label: t('recent.undo'),
        onClick: () => {
          // Only words still marked «known» go back: if the user edited one by
          // hand in the meantime (learning/new), that later choice wins.
          previous.forEach((status, key) => {
            if (study.userStatusOf(key) === 'known') study.setStatus(key, status);
          });
        },
      },
    });
    onClose();
  };

  const replayEpisode = () => {
    onClose();
    onReplayEpisode();
  };

  const suggestWithAi = async () => {
    if (!aiOn || newWords.length < 2 || suggestState === 'loading') return;
    setSuggestState('loading');
    try {
      const sourceLang = (lang || 'en').slice(0, 2);
      // Local frequency filter: already-saved/queued words are excluded by
      // newWords; very common basic words (top 300) are left out as low value.
      let ranks = frequency.peek(sourceLang);
      if (!ranks) ranks = await frequency.get(sourceLang);
      const candidates = newWords
        .map((word) => {
          const rank = ranks?.rankOf(word.key) ?? null;
          return { word, rank };
        })
        .filter(({ rank }) => rank == null || rank > 300)
        .map(({ word, rank }) => ({
          word: word.label,
          ...(word.gloss ? { gloss: word.gloss } : {}),
          ...(word.level ? { level: word.level } : {}),
          count: word.count,
          ...(rank != null ? { frequencyRank: rank } : {}),
        }));
      if (candidates.length < 2) {
        setSuggestState('error');
        return;
      }
      const response = (await sendMessage(
        'AI_HARVEST_SUGGEST',
        {
          lang: sourceLang,
          nativeLang: ai.nativeLanguage || undefined,
          words: candidates,
        },
        'background',
      )) as AiHarvestResponse;
      if (response?.ok) {
        setSuggestions(response.suggestions ?? []);
        setSuggestState('done');
      } else {
        setSuggestState('error');
      }
    } catch {
      setSuggestState('error');
    }
  };

  const createSuggested = () => {
    if (!onCreateCards || suggestions.length === 0 || creating) return;
    const norm = (v: string) => v.trim().toLowerCase();
    const items = suggestions
      .map((suggestion) => {
        const word = newWords.find(
          (candidate) => norm(candidate.label) === norm(suggestion.word) || norm(candidate.key) === norm(suggestion.word),
        );
        return word
          ? { word: word.label, key: word.key, ...(word.gloss ? { gloss: word.gloss } : {}) }
          : null;
      })
      .filter((item): item is { word: string; key: string; gloss?: string } => item !== null);
    if (items.length > 0) {
      setCreating(true);
      onCreateCards(items);
    }
  };

  const nextEpisode = () => {
    onClose();
    onNextEpisode?.();
  };

  return (
    <div
      data-chrome
      data-session-harvest
      onClick={(event) => {
        event.stopPropagation();
        onClose();
      }}
      onDoubleClick={(event) => event.stopPropagation()}
      className="kvl-ui pointer-events-auto absolute inset-0 z-[80] bg-zinc-950/55 dark:bg-black/70 flex items-center justify-center p-4 sm:p-6 kvl-view-enter"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="false"
        aria-label={t('harvest.title')}
        onClick={(event) => event.stopPropagation()}
        className={`kvl-ui ${resolvedTheme} w-full max-w-[460px] flex flex-col overflow-hidden ${surface.overlay} text-zinc-900 dark:text-zinc-100 kvl-card-pop`}
      >
        <header className={`shrink-0 px-5 pt-4 pb-3.5 border-b ${surface.hairB} flex items-center gap-3`}>
          <IconMedallion>
            <GraduationCap size={17} />
          </IconMedallion>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className={`${tx.title} truncate`}>{t('harvest.title')}</h2>
              <span className="kvl-control-text shrink-0 text-[10.5px] font-semibold text-indigo-600 dark:text-indigo-300 bg-indigo-500/[0.08] dark:bg-indigo-400/[0.12] h-5 inline-flex items-center px-2 rounded-full">
                {t('harvest.badge')}
              </span>
            </div>
            <p className={`${tx.small} mt-0.5 truncate`}>
              {t('harvest.subtitle', { pct: baseKnownPct, saved: savedCount })}
            </p>
          </div>
          <IconButton
            onClick={onClose}
            title={t('harvest.close')}
            aria-label={t('harvest.close')}
            className="-mr-1.5"
          >
            <X size={16} />
          </IconButton>
        </header>

        <div className="px-5 py-4 space-y-4">
          <div className={`${RECESSED} ${MARK_INK} px-3.5 py-3 space-y-2.5`} data-harvest-coverage>
            <div className="flex items-baseline justify-between gap-2">
              <span className={tx.label}>{t('ws.coverage')}</span>
              <span
                data-harvest-pct
                data-known={baseKnownPct}
                data-projected={projectedPct}
                data-learning={learningPct}
                data-new={remainingNewPct}
                className="kvl-num text-[13px] font-semibold text-zinc-900 dark:text-white"
              >
                {baseKnownPct}%
                {projectedPct > baseKnownPct && (
                  <span data-harvest-projected className="kvl-stage-swap inline-block text-indigo-600 dark:text-indigo-300"> → {projectedPct}%</span>
                )}
              </span>
            </div>
            <div className="relative">
              <div
                data-harvest-bar
                role="img"
                aria-label={t('ws.coverageAria', {
                  known: baseKnownPct,
                  learning: learningPct,
                  fresh: baseNewPct,
                })}
                className="flex gap-px h-1.5 rounded-full overflow-hidden bg-zinc-900/[0.07] dark:bg-white/[0.08]"
              >
                <span
                  data-harvest-segment="known"
                  className={`h-full transition-[width] duration-300 ease-[var(--kvl-ease)] ${COVERAGE_FILL.known}`}
                  style={{ width: `${share(coverage.occ.known)}%` }}
                />
                {selectedRunning > 0 && (
                  <span
                    data-harvest-segment="projected"
                    className="h-full transition-[width] duration-300 ease-[var(--kvl-ease)] bg-indigo-500 dark:bg-indigo-400"
                    style={{ width: `${share(selectedRunning)}%` }}
                  />
                )}
                <span
                  data-harvest-segment="learning"
                  className={`h-full transition-[width] duration-300 ease-[var(--kvl-ease)] ${COVERAGE_FILL.learning}`}
                  style={{ width: `${share(coverage.occ.learning)}%` }}
                />
                <span
                  data-harvest-segment="new"
                  className={`h-full transition-[width] duration-300 ease-[var(--kvl-ease)] ${COVERAGE_FILL.new}`}
                  style={{ width: `${share(projectedNew)}%` }}
                />
              </div>
              {COVERAGE_MARKS.map((mark) => (
                <span
                  key={mark}
                  aria-hidden="true"
                  data-harvest-mark={mark}
                  className="absolute top-1/2 -translate-y-1/2 w-px h-2.5 bg-zinc-700/70 dark:bg-zinc-200/70"
                  style={{ left: `${mark}%` }}
                />
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11.5px] leading-4 text-zinc-500 dark:text-zinc-400 tabular-nums">
              <span data-harvest-legend="known" className="inline-flex items-center gap-1.5">
                <span className={`w-2 h-2 rounded-[3px] ${COVERAGE_FILL.known}`} />
                {t('ws.ep.filterKnown')} {baseKnownPct}%
              </span>
              {selected.length > 0 && (
                <span data-harvest-legend="gain" className="kvl-stage-swap inline-flex items-center gap-1.5 font-medium text-indigo-600 dark:text-indigo-300">
                  <span className="w-2 h-2 rounded-[3px] bg-indigo-500 dark:bg-indigo-400" />
                  {t('harvest.gainLegend', { n: selected.length })}
                </span>
              )}
              <span data-harvest-legend="learning" className="inline-flex items-center gap-1.5">
                <span className={`w-2 h-2 rounded-[3px] ${COVERAGE_FILL.learning}`} />
                {t('ws.ep.filterLearning')} {learningPct}%
              </span>
              {remainingNewPct > 0 && (
                <span data-harvest-legend="new" className="inline-flex items-center gap-1.5">
                  <span className={`w-2 h-2 rounded-[3px] ${COVERAGE_FILL.new}`} />
                  {t('ws.ep.filterNew')} {remainingNewPct}%
                </span>
              )}
              <span data-harvest-stats className="inline-flex items-center gap-2 text-zinc-400 dark:text-zinc-400">
                <span>{t('harvest.savedStat', { n: savedCount })}</span>
                <span aria-hidden="true">·</span>
                <span>{t('harvest.learningStat', { n: learningCount })}</span>
                <span aria-hidden="true">·</span>
                <span>{t('harvest.newStat', { n: newWords.length })}</span>
              </span>
            </div>
          </div>

          {newWords.length > 0 ? (
            <div className="space-y-2">
              <div className="flex items-baseline justify-between gap-2">
                <div className="min-w-0">
                  <span className="kvl-control-text text-[11.5px] font-semibold text-zinc-500 dark:text-zinc-400">
                    {t('harvest.prompt')}
                  </span>
                  <p className="text-[11.5px] leading-4 text-zinc-400 dark:text-zinc-500">
                    {t('harvest.promptHint')}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={toggleAll}
                  className={`kvl-control-text shrink-0 text-[11.5px] font-semibold text-indigo-600 dark:text-indigo-300 hover:underline underline-offset-2 rounded px-1 -mr-1 ${FOCUS}`}
                >
                  {allSelected ? t('harvest.selectNone') : t('harvest.selectAll')}
                </button>
              </div>

              {aiOn && newWords.length >= 2 && (
                <div className="flex flex-wrap items-center gap-2" data-harvest-ai-row>
                  <Button
                    variant="soft"
                    size="sm"
                    data-harvest-suggest
                    disabled={suggestState === 'loading'}
                    icon={<Sparkles size={12.5} />}
                    onClick={() => void suggestWithAi()}
                  >
                    {suggestState === 'loading' ? t('harvest.suggestLoading') : t('harvest.suggest')}
                  </Button>
                  {suggestions.length > 0 && onCreateCards && (
                    <Button
                      variant="primary"
                      size="sm"
                      data-harvest-create-suggested
                      disabled={creating}
                      icon={<ListChecks size={12.5} />}
                      onClick={createSuggested}
                    >
                      {t('harvest.createSuggested', { n: suggestions.length })}
                    </Button>
                  )}
                  {suggestState === 'error' && (
                    <span className="text-[11.5px] text-zinc-400 dark:text-zinc-500">{t('harvest.suggestError')}</span>
                  )}
                </div>
              )}

              <div
                role="group"
                aria-label={t('harvest.prompt')}
                className={`${RECESSED} divide-y divide-black/[0.06] dark:divide-white/[0.065] max-h-[184px] overflow-y-auto kvl-scroll`}
              >
                {newWords.map((word) => {
                  const checked = !unchecked.has(word.key);
                  const norm = (v: string) => v.trim().toLowerCase();
                  const suggestion = suggestions.find(
                    (s) => norm(s.word) === norm(word.label) || norm(s.word) === norm(word.key),
                  );
                  return (
                    <button
                      key={word.key}
                      type="button"
                      role="checkbox"
                      aria-checked={checked}
                      data-harvest-word={word.label}
                      data-harvest-suggested={suggestion ? '1' : undefined}
                      onClick={() => toggleWord(word.key)}
                      className={`w-full flex items-center gap-2.5 px-3.5 min-h-[38px] py-1.5 text-left hover:bg-black/[0.025] dark:hover:bg-white/[0.035] transition-colors ${ROW_FOCUS}`}
                    >
                      <span
                        aria-hidden="true"
                        className={`w-4 h-4 rounded-full shrink-0 inline-flex items-center justify-center transition-colors duration-150 ${
                          checked
                            ? 'bg-indigo-600 dark:bg-indigo-500 text-white'
                            : 'bg-transparent ring-1 ring-inset ring-black/[0.18] dark:ring-white/[0.22]'
                        }`}
                      >
                        {checked && <Check size={10} weight="bold" className="kvl-check-pop" />}
                      </span>
                      <span className={`text-[13px] leading-[18px] font-medium shrink-0 transition-colors ${
                        checked ? 'text-zinc-900 dark:text-zinc-100' : 'text-zinc-500 dark:text-zinc-400'
                      }`}>
                        {word.label}
                      </span>
                      {suggestion && (
                        <Sparkles
                          size={12}
                          className="shrink-0 text-indigo-500 dark:text-indigo-300"
                          aria-label={t('harvest.suggestedBadge')}
                        />
                      )}
                      {suggestion?.reason ? (
                        <span className="min-w-0 flex-1 truncate text-[11.5px] leading-4 text-indigo-600 dark:text-indigo-300" title={suggestion.reason}>
                          {suggestion.reason}
                        </span>
                      ) : word.gloss && (
                        <span className="min-w-0 flex-1 truncate text-[12px] leading-4 text-zinc-500 dark:text-zinc-400">
                          {word.gloss}
                        </span>
                      )}
                      {word.level && (
                        <span className={`ml-auto ${META_BADGE}`} title={t('wp.cefrLevel', { level: word.level })}>
                          {word.level}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <p className={tx.small}>{t('harvest.allKnown')}</p>
          )}
        </div>

        <footer className={`shrink-0 px-5 py-3 border-t ${surface.hairB} flex flex-wrap items-center justify-between gap-2`}>
          <Button
            variant="ghost"
            size="sm"
            data-harvest-replay
            icon={<RotateCcw size={13.5} />}
            onClick={replayEpisode}
          >
            {t('harvest.replay')}
          </Button>

          <div className="flex items-center gap-2 ml-auto">
            {onNextEpisode && selected.length > 0 && (
              <Button
                variant="secondary"
                size="sm"
                data-harvest-next
                icon={<SkipForward size={12.5} fill="currentColor" />}
                onClick={nextEpisode}
              >
                {t('harvest.nextShort')}
              </Button>
            )}
            {selected.length > 0 ? (
              <Button
                variant="primary"
                size="sm"
                data-harvest-primary
                data-harvest-confirm
                icon={<ListChecks size={13.5} />}
                onClick={confirmHarvest}
              >
                {selected.length === 1 ? t('harvest.confirmOne') : t('harvest.confirm', { n: selected.length })}
              </Button>
            ) : onNextEpisode ? (
              <Button
                variant="primary"
                size="sm"
                data-harvest-primary
                data-harvest-next-primary
                icon={<SkipForward size={13} fill="currentColor" />}
                onClick={nextEpisode}
              >
                {t('player.nextEpisode')}
              </Button>
            ) : (
              <Button
                variant="primary"
                size="sm"
                data-harvest-primary
                data-harvest-done
                onClick={onClose}
              >
                {t('harvest.done')}
              </Button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
