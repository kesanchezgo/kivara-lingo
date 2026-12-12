import type { TranslateResponse } from '../../shared/types';
import { cueTranslationText } from './caption-text';
import { coalesceTranslation, readTranslation, rememberTranslation } from './translation-cache';

/**
 * The translation UNIT of a cue — one text, re-exported here so the warmer and
 * every caller name it the same way. See `caption-text.ts` for why it is the
 * whole cue and never one unit per caption line.
 */
export { cueTranslationText };

/**
 * The index of the cue that is ON SCREEN at `anchorStart` (a time in ms), or
 * the nearest one at/after it, or -1 when none.
 *
 * The App prefetch used to warm `slice(activeIdx + 1, activeIdx + 7)` — it
 * started at the NEXT cue, so the cue the learner was looking at was never
 * covered by any warmer and its second line fell a whole provider round trip
 * behind (and, when the provider was slower than the cue's life, never painted
 * at all). The same index resolution also has to survive a SEEK: after
 * `seeked` the adapter has not necessarily published the destination cue yet,
 * so the old code resolved the window from the PREVIOUS cue's start. This
 * helper resolves from the NEW time (`video.currentTime * 1000`) instead.
 *
 * `anchorStart` may be either a cue START (the active-cue path) or any time
 * inside a cue (the seek path): the containing interval wins, an exact start
 * within 50 ms is the fallback for zero-length cues, and the first cue at/after
 * the anchor is the last resort.
 */
export function prefetchWindowStart(
  cues: readonly { start: number; end: number }[],
  anchorStart: number,
): number {
  let index = cues.findIndex((cue) => anchorStart >= cue.start && anchorStart < cue.end);
  if (index >= 0) return index;
  index = cues.findIndex((cue) => Math.abs(cue.start - anchorStart) < 50);
  if (index >= 0) return index;
  return cues.findIndex((cue) => cue.start >= anchorStart);
}

/**
 * Kick the translation of a cue the instant it ARRIVES, ONE coalesced request
 * for the whole cue, fire-and-forget.
 *
 * The plate only asks for its own line in a POST-commit effect, so in the cold
 * case (the first cue after a load, or the destination of a seek) the request
 * started a whole commit late. Starting it here, from the adapter's cue-change
 * callback — a moment BEFORE React commits the new active cue — gives the
 * round trip a head start, and `coalesceTranslation` guarantees the plate's own
 * request for the same text joins this one instead of firing a second provider
 * call. The primary line never waits: nothing here is awaited.
 *
 * ONE unit per cue (the prototype's `Cue.native` is one string): the request is
 * the whole cue, and the answer is remembered under exactly the key the plate
 * reads during render (see `cueTranslationText`). Splitting a wrapped cue into
 * one request per caption line used to double the round trips and freeze the
 * platform's wrap into the translation.
 *
 * `start` performs the actual provider call (it lives at the call site, so this
 * module keeps no dependency on the bridge transport).
 */
export function warmCueTranslation(
  text: string,
  sourceLang: string,
  targetLang: string,
  start: (line: string) => Promise<unknown>,
): void {
  const unit = cueTranslationText(text);
  if (!unit) return;
  if (readTranslation(unit, sourceLang, targetLang)) return;
  void coalesceTranslation(unit, sourceLang, targetLang, () => start(unit))
    .then((response) =>
      rememberTranslation(unit, sourceLang, targetLang, response as TranslateResponse | null),
    )
    .catch(() => {
      /* best-effort: the plate still requests the on-screen cue itself */
    });
}
