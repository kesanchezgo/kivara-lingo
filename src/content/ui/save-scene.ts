/**
 * Pure decisions for the SAVED scene ("create this meaning" / "add this scene").
 * Both the content script and the unit tests call the SAME functions.
 */

export interface SavedSceneFields {
  sentence?: string;
  frame?: string;
  cueStart?: number;
  cueEnd?: number;
  identityKey?: string;
  surface?: string;
}

export interface SavedSceneDecision {
  sentence?: string;
  frame?: string;
  cueStart?: number;
  cueEnd?: number;
  /** Whether the content script must capture a fresh frame. */
  captureFrame: boolean;
}

/**
 * When a saved scene rides along, its sentence, frame and cue window WIN over
 * whatever the video shows now — the user clicked an action on the notice
 * produced by THAT save, typically several cues later.
 */
export function applySavedScene(
  saved: SavedSceneFields | undefined,
  live: SavedSceneFields,
): SavedSceneDecision {
  if (!saved) {
    return {
      sentence: live.sentence,
      frame: live.frame,
      cueStart: live.cueStart,
      cueEnd: live.cueEnd,
      captureFrame: !live.frame,
    };
  }
  return {
    sentence: saved.sentence ?? live.sentence,
    frame: saved.frame ?? live.frame,
    cueStart: saved.cueStart ?? live.cueStart,
    cueEnd: saved.cueEnd ?? live.cueEnd,
    // A saved frame is already in hand: no shutter, no recapture.
    captureFrame: !saved.frame,
  };
}

/**
 * The note a scene belongs to: the SAVED identity, never a re-derived lemma.
 * When `pre` is DEFINED its identityKey travels AS-IS — a phrase-level save
 * sent none, and `??` would wrongly re-derive a word identity from whatever
 * happens to be playing at click time.
 */
export function sceneIdentity(
  pre: { identityKey?: string } | undefined,
  identity: { key: string },
): string | undefined {
  return pre ? pre.identityKey : identity.key;
}

/** The saved surface follows the same rule as the identity key. */
export function sceneSurface(
  pre: { surface?: string } | undefined,
  identity: { surface?: string },
): string | undefined {
  return pre ? pre.surface : identity.surface;
}

export interface EpisodeCueLike {
  text: string;
  start: number;
  end: number;
}

/**
 * The saved scene for an EXPLICIT episode line (rail save on a line that is
 * not the active cue). Sentence, window and neighbours come from THAT cue.
 * Live capture (frame/audio) only makes sense while the playhead is inside
 * the line's window — outside it, the ring buffer no longer holds the scene
 * (or holds a different one), so `captureLive` is false and the worker
 * falls back cleanly (TTS / web image) instead of slicing another scene.
 */
export function episodeLineScene(
  cues: readonly EpisodeCueLike[],
  index: number,
  playheadMs: number | null,
): (SavedSceneFields & { contextLines?: { prev?: string; next?: string }; captureLive: boolean }) | undefined {
  const cue = cues[index];
  if (!cue) return undefined;
  const inWindow = playheadMs != null && playheadMs >= cue.start && playheadMs <= cue.end;
  return {
    sentence: cue.text,
    cueStart: cue.start,
    cueEnd: cue.end,
    contextLines: { prev: cues[index - 1]?.text, next: cues[index + 1]?.text },
    captureLive: inWindow,
  };
}

/**
 * Should the save run `ensureSubtitleAudioReady()` (advance/replay the live
 * line so its audio completes) instead of taking a static anchor?
 *   - A SAVED scene (`pre`) already owns its window: never.
 *   - An explicit rail line OUTSIDE the playhead window: never — replaying
 *     would advance the video away from another scene.
 *   - An explicit rail line INSIDE its window (`captureLive`) with no
 *     saved scene: YES, exactly like an overlay save — the line is playing
 *     now, so completing its audio is correct.
 *   - No explicit scene at all (overlay path): yes.
 */
export function shouldEnsureLiveAudioAnchor(opts: {
  hasSavedScene: boolean;
  captureLive: boolean | null;
}): boolean {
  if (opts.hasSavedScene) return false;
  if (opts.captureLive === false) return false;
  return true;
}

/** One anchor instant: video time, paused state and wall clock taken together. */
export interface SubtitleAudioAnchor {
  videoTimeAtSave?: number;
  videoPausedAtSave?: boolean;
  wallClockAtSave?: number;
}

export function captureAnchor(
  videoTimeAtSave: number | undefined,
  videoPausedAtSave: boolean | undefined,
  wallClockAtSave: number,
): SubtitleAudioAnchor {
  return { videoTimeAtSave, videoPausedAtSave, wallClockAtSave };
}
