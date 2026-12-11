/**
 * "Explain sentence" card (docs/REDESIGN-V2.md §5.1, §7 F6/F7).
 *
 * Ported from the prototype's `player/SentenceExplain.tsx`. The view is
 * complete; the request is the F7 `AiPort` (`AI_EXPLAIN_SENTENCE`). The
 * transcript rail only renders the ✦ action when `aiConfigured(store.ai)` —
 * so an unconfigured extension never shows a button that can only fail.
 *
 * The card explains, and (when the rail wires the handlers) saves the
 * expressions it detects and replays the cue it describes. Without those
 * optional props it stays a pure read-only explanation, as before.
 */
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { Check, Play, Plus, Sparkles, Timer, X } from '../../ui/icons';
import { t } from '../../shared/i18n';
import { Badge, surface, tx } from '../../ui/primitives/settings-primitives';
import { SLOW_REPLAY_RATE } from '../platform-adapters/playback';
import type { AiPort } from '../../ui/ports/ai';
import type { SentenceExplanation } from '../../shared/types';
import type { SubtitleCue } from '../platform-adapters/types';

const CHIP =
  'text-[11px] leading-none text-zinc-600 dark:text-zinc-300 bg-black/[0.05] dark:bg-white/[0.065] ring-1 ring-inset ring-black/[0.07] dark:ring-white/[0.085] h-5 inline-flex items-center px-2 rounded-full whitespace-nowrap';
/** IPA between slashes: monospaced, same pill as the word card's phonetics. */
const IPA = `${CHIP} font-mono`;
const SAY = `${CHIP} font-medium`;
const TERM = 'font-medium text-zinc-800 dark:text-zinc-100';
const SECTION = 'px-3.5 py-2.5 border-t border-zinc-900/[0.06] dark:border-white/[0.06]';

/** The rate the «slow» listen button replays at, as the labels print it. */
const SLOW_RATE = `${SLOW_REPLAY_RATE}×`;

/** Small action pills inside the card: save an expression / hear the cue. */
const CHIP_BTN =
  'shrink-0 inline-flex items-center gap-1 h-5 px-2 rounded-full text-[10.5px] font-semibold kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45';
const SAVE_BTN = `${CHIP_BTN} text-indigo-700 dark:text-indigo-300 bg-indigo-500/[0.10] dark:bg-indigo-400/[0.14] hover:bg-indigo-500/[0.18] dark:hover:bg-indigo-400/[0.22]`;
const DECK_TAG =
  'shrink-0 inline-flex items-center gap-1 h-5 px-2 rounded-full text-[10.5px] font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 dark:bg-emerald-400/[0.13]';
const LISTEN_BTN = `${CHIP_BTN} tabular-nums text-zinc-700 dark:text-zinc-200 bg-zinc-900/[0.05] dark:bg-white/[0.07] hover:bg-zinc-900/[0.09] dark:hover:bg-white/[0.12]`;
const LISTEN_SLOW_BTN = `${CHIP_BTN} tabular-nums text-indigo-700 dark:text-indigo-300 bg-indigo-500/[0.10] dark:bg-indigo-400/[0.15] hover:bg-indigo-500/[0.18] dark:hover:bg-indigo-400/[0.22]`;

/**
 * Quoted fragments and bare IPA are highlighted. A slash glued to a word
 * ("solo/a") is not IPA.
 */
const RICH = /«[^»]+»|“[^”]+”|\/[^/\s]+\//g;
function rich(text: string): ReactNode {
  const out: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(RICH)) {
    const token = match[0];
    const at = match.index ?? 0;
    if (token.startsWith('/')) {
      const before = text[at - 1];
      const after = text[at + token.length];
      if (
        (before !== undefined && !/[\s(]/.test(before)) ||
        (after !== undefined && !/[\s.,;:)]/.test(after))
      ) {
        continue;
      }
    }
    if (at > last) out.push(text.slice(last, at));
    out.push(
      token.startsWith('/') ? (
        <span key={at} className={`${IPA} !h-[18px] mx-px align-[1px]`}>
          {token}
        </span>
      ) : (
        <Fragment key={at}>
          {token[0]}
          <span className={TERM}>{token.slice(1, -1)}</span>
          {token[token.length - 1]}
        </Fragment>
      ),
    );
    last = at + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const soundChips = (sounds: string) =>
  sounds.split(' · ').map((part) => (
    <span key={part} className={part.startsWith('/') ? IPA : SAY}>
      {part}
    </span>
  ));

export interface SentenceExplainProps {
  id: string;
  cue: SubtitleCue;
  /** Neighbouring lines, for disambiguation only. */
  prev?: string;
  next?: string;
  lang: string;
  uiLang: string;
  nativeLang: string;
  ai: AiPort;
  onClose: () => void;
  /** Content (and final height) ready: the transcript scrolls it into view. */
  onReady?: () => void;
  /** Replay the explained cue at 1× (the rail's replay action). */
  onPlayCue?: () => void;
  /** Replay the explained cue at the study slow rate (0.75×). */
  onPlayCueSlow?: () => void;
  /**
   * Whether the expression already has a card. Absent means the card cannot
   * know: the expression renders as plain text, exactly as before.
   */
  isExprSaved?: (exprText: string) => boolean;
  /** Save one detected expression. Absent keeps the list read-only. */
  onSaveExpr?: (exprText: string, gloss: string) => void;
  /**
   * A card capture is in flight. The screenshot needs a still, clean frame,
   * so every save button stays disabled until it lands — an expression saved
   * mid-capture produced a card whose picture was taken of the WRONG frame.
   */
  capturing?: boolean;
}

type ExplainState =
  | { status: 'loading' }
  | { status: 'ready'; data: SentenceExplanation }
  /** `detail` is the worker's own message: the localized line is the title. */
  | { status: 'error'; detail: string };

export function SentenceExplain({
  id,
  cue,
  prev,
  next,
  lang,
  uiLang,
  nativeLang,
  ai,
  onClose,
  onReady,
  onPlayCue,
  onPlayCueSlow,
  isExprSaved,
  onSaveExpr,
  capturing = false,
}: SentenceExplainProps) {
  const [state, setState] = useState<ExplainState>({ status: 'loading' });

  useEffect(() => {
    let alive = true;
    setState({ status: 'loading' });
    ai
      .explainSentence({ prev, line: cue.text, next, lang, uiLang, nativeLang })
      .then((data) => {
        if (alive) setState({ status: 'ready', data });
      })
      .catch((err: unknown) => {
        if (alive) {
          setState({
            status: 'error',
            detail: err instanceof Error ? err.message : String(err),
          });
        }
      });
    return () => {
      alive = false;
    };
  }, [ai, cue.text, lang, nativeLang, next, prev, uiLang]);

  useEffect(() => {
    if (state.status === 'ready') requestAnimationFrame(() => onReady?.());
  }, [state.status, onReady]);

  return (
    <div
      id={id}
      role="region"
      aria-label={t('explain.title')}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
      }}
      className={`${surface.group} mt-1 mb-2 ml-[62px] mr-1 overflow-hidden sl-animate-fade-up`}
    >
      <div className="flex items-center justify-between gap-2 pl-3.5 pr-2 h-9">
        <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-zinc-800 dark:text-zinc-100">
          <Sparkles size={13} className="text-fuchsia-500 dark:text-fuchsia-400" />
          {t('explain.title')}
          <Badge tone="fuchsia" className="!h-4 !px-1 text-[10px]">
            {t('explain.badge')}
          </Badge>
        </span>
        <button
          type="button"
          onClick={onClose}
          title={t('explain.close')}
          aria-label={t('explain.close')}
          className="w-6 h-6 rounded-full flex items-center justify-center text-zinc-400 hover:text-zinc-900 dark:hover:text-white hover:bg-zinc-900/[0.06] dark:hover:bg-white/10 kvl-press outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/45"
        >
          <X size={12} weight="bold" />
        </button>
      </div>

      {state.status === 'loading' && (
        <div aria-busy="true" className="px-3.5 pb-3 space-y-2">
          <span className="sr-only" aria-live="polite">
            {t('explain.loading')}
          </span>
          <div className="border-l-2 border-fuchsia-300/40 dark:border-fuchsia-700/40 pl-2.5 space-y-1.5">
            <div className="h-3 w-11/12 rounded bg-zinc-900/[0.06] dark:bg-white/[0.07] animate-pulse" />
            <div className="h-3 w-3/5 rounded bg-zinc-900/[0.06] dark:bg-white/[0.07] animate-pulse" />
          </div>
          <div className="h-2.5 w-4/5 rounded bg-zinc-900/[0.05] dark:bg-white/[0.06] animate-pulse" />
          <div className="h-2.5 w-2/3 rounded bg-zinc-900/[0.05] dark:bg-white/[0.06] animate-pulse" />
        </div>
      )}

      {state.status === 'error' && (
        <div role="alert" className="px-3.5 pb-3">
          <p className="text-[12px] leading-[18px] text-zinc-500 dark:text-zinc-400">
            {t('explain.error')}
          </p>
          {/* The worker's own reason (missing key, upstream 429, timeout…)
              is the actionable half; the localized line is only the title. */}
          <p className="mt-0.5 break-words text-[11px] leading-4 text-zinc-400 dark:text-zinc-500">
            {state.detail}
          </p>
        </div>
      )}

      {state.status === 'ready' && (
        <dl aria-live="polite" className="kvl-view-enter">
          <div className="px-3.5 pb-3">
            <dt className="sr-only">{t('explain.meaning')}</dt>
            <dd className="border-l-2 border-fuchsia-300/70 dark:border-fuchsia-700/60 pl-2.5 text-[13px] leading-[19px] text-zinc-800 dark:text-zinc-100">
              {state.data.meaning}
            </dd>
          </div>

          {state.data.grammar && (
            <div className={SECTION}>
              <dt className={tx.meta}>{t('explain.grammar')}</dt>
              <dd className="mt-1 text-[12px] leading-[18px] text-zinc-600 dark:text-zinc-400">
                {rich(state.data.grammar)}
              </dd>
            </div>
          )}

          {state.data.expressions.length > 0 && (
            <div className={SECTION}>
              <dt className={tx.meta}>{t('explain.expressions')}</dt>
              <dd className="mt-1.5 space-y-1.5 text-[12px] leading-[17px]">
                {state.data.expressions.map((expression) => {
                  const saved = isExprSaved?.(expression.text) ?? false;
                  return (
                    <div
                      key={expression.text}
                      className="flex items-baseline justify-between gap-2"
                    >
                      <div className="min-w-0 flex-1">
                        <span lang={lang} className={TERM}>
                          {expression.text}
                        </span>
                        <span className="text-zinc-400 dark:text-zinc-500 mx-1.5">·</span>
                        <span className="text-zinc-500 dark:text-zinc-400">{expression.gloss}</span>
                      </div>
                      {saved ? (
                        <span className={DECK_TAG}>
                          <Check size={9.5} weight="bold" aria-hidden="true" />
                          <span>{t('explain.inDeck')}</span>
                        </span>
                      ) : onSaveExpr ? (
                        <button
                          type="button"
                          disabled={capturing}
                          onClick={(event) => {
                            event.stopPropagation();
                            if (capturing) return;
                            onSaveExpr(expression.text, expression.gloss);
                          }}
                          className={SAVE_BTN}
                        >
                          <Plus size={9.5} weight="bold" aria-hidden="true" />
                          <span>{t('explain.saveExpr')}</span>
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </dd>
            </div>
          )}

          {state.data.sound.length > 0 && (
            <div className={SECTION}>
              <div className="flex items-center justify-between gap-2">
                <dt className={tx.meta}>{t('explain.sound')}</dt>
                {(onPlayCue || onPlayCueSlow) && (
                  <div className="flex items-center gap-1">
                    {onPlayCue && (
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          onPlayCue();
                        }}
                        title={t('explain.listenNormalTitle')}
                        aria-label={t('explain.listenNormalTitle')}
                        className={LISTEN_BTN}
                      >
                        <Play size={9} fill="currentColor" aria-hidden="true" />
                        <span>{t('explain.listenNormal')}</span>
                      </button>
                    )}
                    {onPlayCueSlow && (
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          onPlayCueSlow();
                        }}
                        title={t('explain.listenSlowTitle', { speed: SLOW_RATE })}
                        aria-label={t('explain.listenSlowTitle', { speed: SLOW_RATE })}
                        className={LISTEN_SLOW_BTN}
                      >
                        <Timer size={10.5} aria-hidden="true" />
                        <span>{t('explain.listenSlow', { speed: SLOW_RATE })}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
              <dd className="mt-1.5 grid grid-cols-[fit-content(48%)_1fr] gap-x-3 gap-y-2 text-[12px] leading-[17px]">
                {state.data.sound.map((sound) => (
                  <Fragment key={sound.phrase}>
                    <span lang={lang} className={`${TERM} leading-5`}>
                      {sound.phrase}
                    </span>
                    <span className="min-w-0">
                      <span className="flex flex-wrap gap-1">{soundChips(sound.sounds)}</span>
                      {sound.note && (
                        <span className="block mt-1 text-zinc-500 dark:text-zinc-400">
                          {rich(sound.note)}
                        </span>
                      )}
                    </span>
                  </Fragment>
                ))}
              </dd>
            </div>
          )}
        </dl>
      )}
    </div>
  );
}
