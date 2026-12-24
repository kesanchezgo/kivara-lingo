import { SubtitleSource, SubtitleCue, CueListener } from './types';
import { getDomMediaInfo } from './media-info';
import { createMediaPlaybackController } from './playback';
import { cuesFromTextTracks, lastStartedCue } from './tracks';

/** Small order-sensitive string hash. Only used to fold the cue text into the
 *  cue identity so a caption that GROWS changes it; not a cryptographic value. */
function hashText(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function attachGenericHtml5(video: HTMLVideoElement): SubtitleSource {
  const listeners: CueListener[] = [];
  let currentActiveCue: SubtitleCue | null = null;
  let activeTrack: TextTrack | null = null;
  /** F6: subscribers of the full track. */
  const trackCueListeners: Array<(cues: SubtitleCue[]) => void> = [];

  const fullTrack = (): SubtitleCue[] =>
    cuesFromTextTracks(video, activeTrack?.language || 'en', 'generic');

  const notifyTrackListeners = () => {
    const cues = fullTrack();
    if (cues.length === 0) return;
    trackCueListeners.forEach((listener) => {
      try {
        listener(cues);
      } catch {
        /* one bad subscriber must not break the others */
      }
    });
  };

  const handleCueChange = () => {
    if (!activeTrack) return;
    const activeCues = activeTrack.activeCues;
    if (activeCues && activeCues.length > 0) {
      // Merge EVERY active cue, the way YouTube does. A player that splits a
      // line across two VTTCues used to render only `activeCues[0]`, so half
      // of each bilingual line silently disappeared.
      const texts: string[] = [];
      let firstStart = Infinity;
      let lastEnd = 0;
      let rawAlign: VTTCue['align'] | undefined;
      for (let i = 0; i < activeCues.length; i += 1) {
        const nativeCue = activeCues[i] as VTTCue;
        if (typeof nativeCue.text === 'string' && nativeCue.text) texts.push(nativeCue.text);
        firstStart = Math.min(firstStart, nativeCue.startTime * 1000);
        lastEnd = Math.max(lastEnd, nativeCue.endTime * 1000);
        if (!rawAlign && nativeCue.align) rawAlign = nativeCue.align;
      }
      if (texts.length === 0 || !Number.isFinite(firstStart)) {
        currentActiveCue = null;
        listeners.forEach(l => l([]));
        return;
      }
      currentActiveCue = {
        // STABLE id derived from the cue window AND the text: the window
        // alone does not change when a player ADDS a cue to the current
        // window (a two-line caption arriving as two VTTCues with the same
        // start/end), so the identity looked unchanged while the rendered
        // line had actually grown — and the hover/translate state went stale.
        id: `${firstStart}-${lastEnd}-${hashText(texts.join('\n'))}`,
        start: firstStart,
        end: lastEnd,
        text: texts.join('\n'),
        language: activeTrack.language || 'en',
        align: rawAlign as SubtitleCue['align'],
      };
      listeners.forEach(l => l([currentActiveCue!]));
    } else if (video.paused) {
      // Manual pause / AutoPause past the cue end: retain the last started
      // cue while the player is paused, matching intercepted/external and the
      // prototype's plate rule. A real seek/next-cue replaces it naturally.
      const held = currentActiveCue ?? lastStartedCue(fullTrack(), video.currentTime * 1000);
      if (held) {
        const changed = !currentActiveCue || currentActiveCue.id !== held.id
          || currentActiveCue.text !== held.text;
        currentActiveCue = held;
        if (changed) listeners.forEach(l => l([held]));
        return;
      }
      currentActiveCue = null;
      listeners.forEach(l => l([]));
    } else {
      currentActiveCue = null;
      listeners.forEach(l => l([]));
    }
  };

  const bindTrack = (track: TextTrack) => {
    if (activeTrack) {
      // Removes OUR OWN handler only. The old `oncuechange = null` could
      // clear a DIFFERENT adapter's callback on the same shared <video>
      // — SPA navigations that re-use one player and the "previous
      // adapter is still shutting down" window (see mountFor in
      // index.tsx) run two adapters on the same TextTrack for a moment.
      activeTrack.removeEventListener('cuechange', handleCueChange);
    }
    activeTrack = track;
    track.mode = 'hidden'; // Hide the native one
    track.addEventListener('cuechange', handleCueChange);
    // Trigger immediately in case there's already an active cue
    handleCueChange();
    // The full track may have finished loading at the same moment.
    notifyTrackListeners();
  };

  // Try to find existing
  const existingTrack = Array.from(video.textTracks).find(t => t.kind === 'subtitles' || t.kind === 'captions');
  if (existingTrack) {
    bindTrack(existingTrack);
  }

  // Listen for added tracks
  const onAddTrack = (e: Event) => {
    const track = (e as { track?: TextTrack }).track;
    if (track && (track.kind === 'subtitles' || track.kind === 'captions')) {
      bindTrack(track);
    }
  };
  const handleSeeked = () => {
    if (!activeTrack) return;
    if (!video.paused) {
      handleCueChange();
      return;
    }
    const destination = lastStartedCue(fullTrack(), video.currentTime * 1000);
    const changed = destination
      ? (!currentActiveCue || currentActiveCue.id !== destination.id || currentActiveCue.text !== destination.text)
      : currentActiveCue !== null;
    currentActiveCue = destination;
    if (changed) listeners.forEach(l => l(destination ? [destination] : []));
  };

  video.textTracks.addEventListener('addtrack', onAddTrack);
  video.addEventListener('pause', handleCueChange);
  video.addEventListener('seeked', handleSeeked);

  return {
    platform: 'generic',
    onCueChange(listener) {
      listeners.push(listener);
    },
    getCurrentTime() {
      return video.currentTime * 1000;
    },
    getActiveCue() {
      return currentActiveCue;
    },
    hideNativeSubtitles() {
      if (activeTrack) activeTrack.mode = 'hidden';
    },
    showNativeSubtitles() {
      if (activeTrack) activeTrack.mode = 'showing';
    },
    getMediaInfo() {
      return getDomMediaInfo('generic');
    },
    getTrackCues() {
      return fullTrack();
    },
    onTrackCues(cb) {
      trackCueListeners.push(cb);
      const initial = fullTrack();
      if (initial.length > 0) {
        try {
          cb(initial);
        } catch {
          /* keep the subscription */
        }
      }
      return () => {
        const index = trackCueListeners.indexOf(cb);
        if (index !== -1) trackCueListeners.splice(index, 1);
      };
    },
    playback: createMediaPlaybackController(() => video, { platform: 'generic' }),
    destroy() {
      // The generic adapter is used on any page with a <video>, and SPA
      // navigation there replaces the element. Unbinding the track and
      // dropping the addtrack listener stops the previous one from pushing
      // cues into a React tree that no longer exists.
      video.textTracks.removeEventListener('addtrack', onAddTrack);
      video.removeEventListener('pause', handleCueChange);
      video.removeEventListener('seeked', handleSeeked);
      if (activeTrack) {
        activeTrack.removeEventListener('cuechange', handleCueChange);
        activeTrack = null;
      }
      listeners.length = 0;
      trackCueListeners.length = 0;
      currentActiveCue = null;
    }
  };
}
