/**
 * Pure timeline model: dialogue density and the cue under the pointer.
 *
 * Both are computed from the REAL episode cues, never from a demo list. The
 * bands merge cues separated by at most `DIALOGUE_GAP_MS`, so intros, credits
 * and long silences read as empty at a glance.
 *
 * The gap is SCENE-level (8 s), not the prototype's own 1.4 s
 * (PlayerTimeline.tsx:27-35). The prototype's 1.4 s is right for its demo
 * cues because those sit back to back; on a real SDH track it is measured at
 * 213 five-pixel slivers over a 1435 px track — a dashed line, the opposite
 * of the prototype's continuous block. The cause is not the threshold: real
 * speech leaves ~2.6 s between sentences, so even 2.5 s still yields ~200
 * bands. Merging up to 8 s recovers the prototype's APPEARANCE (one band per
 * spoken scene) without inventing data — a real silence (a scene change, the
 * intro, the credits) is longer than 8 s and still splits, so nothing is
 * painted where nobody speaks. The colour, minimum width and opacity stay
 * the prototype's exact ones (they live in PlayerBar's density-band span).
 *
 * `cueIndexAt` prefers the cue that contains the instant and otherwise answers
 * the nearest one (the hover pill still has something to say in a gap).
 */
export interface TimelineCue {
  start: number;
  end: number;
  text: string;
}

export interface DialogueBand {
  start: number;
  end: number;
}

/** Merge cues up to 8 s apart: real sentences sit ~2.6 s apart, so the 1.4 s
 *  the prototype uses (fine for its back-to-back demo cues) paints a dashed
 *  line of 213 five-pixel slivers on a real SDH track. 8 s keeps a whole
 *  spoken scene as one block while a real break — the intro, a scene change,
 *  the credits — is still longer and stays empty. */
const DIALOGUE_GAP_MS = 8_000;

/** Merge consecutive cues whose gap is <= `maxGapMs`. */
export function mergeDialogueBands(
  cues: readonly TimelineCue[],
  maxGapMs = DIALOGUE_GAP_MS,
): DialogueBand[] {
  const sorted = cues
    .filter((cue) => Number.isFinite(cue.start) && Number.isFinite(cue.end) && cue.end > cue.start)
    .sort((a, b) => a.start - b.start);
  const bands: DialogueBand[] = [];
  for (const cue of sorted) {
    const last = bands[bands.length - 1];
    if (last && cue.start - last.end <= maxGapMs) {
      last.end = Math.max(last.end, cue.end);
    } else {
      bands.push({ start: cue.start, end: cue.end });
    }
  }
  return bands;
}

/** Index of the cue containing `ms`, else the nearest cue (-1 with no cues). */
export function cueIndexAt(cues: readonly TimelineCue[], ms: number): number {
  if (!cues.length) return -1;
  let best = -1;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < cues.length; index += 1) {
    const cue = cues[index];
    if (ms >= cue.start && ms <= cue.end) return index;
    const distance = ms < cue.start ? cue.start - ms : ms - cue.end;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  }
  return best;
}
