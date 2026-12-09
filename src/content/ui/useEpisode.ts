/**
 * Episode boundary (F6 · docs/REDESIGN-V2.md §4.2 EpisodePort).
 *
 * One hook hands the view the three things it needs from the platform: the
 * full subtitle track (which can grow while the player loads it), the
 * best-effort episode metadata, and the PlaybackController that owns every
 * seek. The rail, the episode words view and the study bar all read from here;
 * nothing in the view touches the adapter directly.
 */
import { useEffect, useMemo, useState } from 'react';
import type { MediaInfo, PlaybackController, SubtitleCue, SubtitleSource } from '../platform-adapters/types';

export interface Episode {
  cues: SubtitleCue[];
  media: MediaInfo | null;
  controller: PlaybackController | null;
}

/** How often to re-read a track the adapter only exposes synchronously. */
const TRACK_POLL_MS = 1500;
/**
 * How often the episode METADATA is looked at, on its own clock.
 *
 * It used to be read only when the cue list changed, which tied the title to
 * the subtitle track: a player whose captions are off never published a cue, so
 * the top bar rendered its bare back arrow — and on Netflix the title node only
 * exists while the site's own controls are up, so a read that happened during
 * the first (title-less) seconds stuck for the whole episode.
 */
const MEDIA_POLL_MS = 2000;

/** The fields the chrome shows. `url` moves with the episode. */
function sameMedia(a: MediaInfo | null, b: MediaInfo | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.title === b.title
    && a.series === b.series
    && a.season === b.season
    && a.episode === b.episode
    && a.url === b.url;
}

export function useEpisode(adapter: SubtitleSource | null): Episode {
  const [cues, setCues] = useState<SubtitleCue[]>([]);
  const [media, setMedia] = useState<MediaInfo | null>(null);

  useEffect(() => {
    if (!adapter) {
      setCues([]);
      setMedia(null);
      return;
    }
    let disposed = false;
    let unsubscribe: (() => void) | null = null;
    const readMedia = () => {
      if (disposed) return;
      let next: MediaInfo | null = null;
      try {
        next = adapter.getMediaInfo?.() ?? null;
      } catch {
        next = null;
      }
      setMedia((prev) => (sameMedia(prev, next) ? prev : next));
    };
    const publish = (next: SubtitleCue[]) => {
      if (disposed || next.length === 0) return;
      setCues(next);
      // A new track is also the moment the metadata is worth re-reading: the
      // adapter has just had its first look at the page.
      readMedia();
    };

    const initial = adapter.getTrackCues?.() ?? [];
    publish(initial);
    readMedia();
    if (adapter.onTrackCues) {
      unsubscribe = adapter.onTrackCues(publish);
    }
    // A player that exposes nothing push-based (Max before its first segment
    // arrives, a DASH download finishing late) is polled lightly; the guard
    // skips the state write when the list is unchanged.
    let previous = initial;
    const handle = window.setInterval(() => {
      const next = adapter.getTrackCues?.() ?? [];
      if (next === previous || next.length === previous.length) return;
      previous = next;
      publish(next);
    }, TRACK_POLL_MS);
    // The metadata rides its own timer, so a title that appears late (or a
    // player with no subtitle track at all) still reaches the bar.
    const mediaHandle = window.setInterval(readMedia, MEDIA_POLL_MS);

    return () => {
      disposed = true;
      unsubscribe?.();
      window.clearInterval(handle);
      window.clearInterval(mediaHandle);
    };
  }, [adapter]);

  return useMemo(
    () => ({ cues, media, controller: adapter?.playback ?? null }),
    [adapter, cues, media],
  );
}
