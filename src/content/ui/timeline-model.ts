/**
 * Pure timeline model: dialogue density and the cue under the pointer.
 *
 * Both are computed from the REAL episode cues, never from a demo list. The
 * bands merge cues separated by at most 2.5 s so intros, credits and long
 * silences read as empty at a glance; `cueIndexAt` prefers the cue that
 * contains the instant and otherwise answers the nearest one (the hover pill
 * still has something to say in a gap).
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

const DIALOGUE_GAP_MS = 2_500;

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
