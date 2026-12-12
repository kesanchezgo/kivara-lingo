import type { TranslateResponse } from '../../shared/types';
import { coalesceTranslation, readTranslation, rememberTranslation } from './translation-cache';

/**
 * The per-line translation units of a cue, in the plate's order.
 *
 * The dual caption translates and caches PER MEMBER LINE, not per cue blob:
 * `SubtitleOverlay` reads the cache per member line during render, and
 * `translationCacheKey` collapses inner whitespace (and trims), so the keys
 * this helper writes are exactly the keys the overlay reads. A long cue the
 * platform split with `<br/>` (`"a\nb"`) must therefore be warmed as TWO
 * units — "a" and "b" — never as the joined "a b", or the prefetch lands under
 * a key the overlay never reads and the translation row arrives a whole round
 * trip late. Measured before the fix: 0/2 cache hits for a two-line cue.
 */
export function cueTranslationLines(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (line) out.push(line);
  }
  return out;
}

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
 * Kick the translation of a cue the instant it ARRIVES, one coalesced request
 * per member line, fire-and-forget.
 *
 * The plate only asks for its own line in a POST-commit effect, so in the cold
 * case (the first cue after a load, or the destination of a seek) the request
 * started a whole commit late. Starting it here, from the adapter's cue-change
 * callback — a moment BEFORE React commits the new active cue — gives the
 * round trip a head start, and `coalesceTranslation` guarantees the plate's own
 * request for the same line joins this one instead of firing a second provider
 * call. The primary line never waits: nothing here is awaited.
 *
 * `start` performs the actual provider call (it lives at the call site, so this
 * module keeps no dependency on the bridge transport). A line already in the
 * cache is skipped; the answer is remembered under exactly the per-line key the
 * plate reads during render (see `cueTranslationLines`).
 */
export function warmCueTranslation(
  text: string,
  sourceLang: string,
  targetLang: string,
  start: (line: string) => Promise<unknown>,
): void {
  for (const line of cueTranslationLines(text)) {
    if (readTranslation(line, sourceLang, targetLang)) continue;
    void coalesceTranslation(line, sourceLang, targetLang, () => start(line))
      .then((response) =>
        rememberTranslation(line, sourceLang, targetLang, response as TranslateResponse | null),
      )
      .catch(() => {
        /* best-effort: the plate still requests the on-screen cue itself */
      });
  }
}
