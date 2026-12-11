/**
 * The episode metadata does not wait for the subtitle track.
 *
 * The owner saw the owned player bar render its bare back arrow on Netflix:
 * no title, no `T1 E8 · Chapter Eight`. The cause was this hook — it read
 * `adapter.getMediaInfo()` INSIDE the cue publish, so
 *   · a player whose captions are off (or whose track has not arrived yet)
 *     never read the metadata at all, and
 *   · a read that happened while the site's own title node was not on screen
 *     ("Netflix", which `officialTitleFrom` rightly rejects) stuck for the
 *     whole episode, because nothing re-read it when the title DID appear.
 *
 * The metadata now rides its own light timer, on top of the read that still
 * happens when a track changes.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEpisode } from '../../src/content/ui/useEpisode';
import type { MediaInfo, SubtitleCue, SubtitleSource } from '../../src/content/platform-adapters/types';

const cue = (start: number, end: number, text = 'line'): SubtitleCue => ({
  id: `${start}`, start, end, text, language: 'en',
});

const media = (over: Partial<MediaInfo> = {}): MediaInfo => ({
  platform: 'netflix',
  title: 'Chapter Two',
  series: 'After Hours',
  season: 1,
  episode: 2,
  url: 'https://www.netflix.com/watch/1',
  ...over,
});

/** An adapter whose metadata and cues can be changed from the test. */
function makeAdapter(init: { cues?: SubtitleCue[]; media?: MediaInfo | null }) {
  let cues = init.cues ?? [];
  // `getMediaInfo` is OPTIONAL on the port: absent means "this player exposes no
  // metadata", which is the state the title arrives out of.
  const holder: { info?: MediaInfo } = init.media ? { info: init.media } : {};
  let pushed: ((next: SubtitleCue[]) => void) | null = null;
  // Only the three members the hook touches: a full adapter needs a player.
  const adapter = {
    platform: 'netflix',
    getTrackCues: () => cues,
    getMediaInfo: () => holder.info as MediaInfo,
    onTrackCues: (fn: (next: SubtitleCue[]) => void) => { pushed = fn; return () => { pushed = null; }; },
  } as unknown as SubtitleSource;
  return {
    adapter,
    setCues(next: SubtitleCue[]) { cues = next; pushed?.(next); },
    setMedia(next: MediaInfo | null) { if (next) holder.info = next; else delete holder.info; },
  };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('useEpisode · the metadata owns its own clock', () => {
  it('reads the metadata even with no subtitle track at all', () => {
    const harness = makeAdapter({ cues: [], media: media() });
    const { result } = renderHook(() => useEpisode(harness.adapter));
    expect(result.current.media, 'no cue ever arrived, and the title is still there').toEqual(media());
    expect(result.current.cues).toEqual([]);
  });

  it('picks up a title that only appears later', () => {
    const harness = makeAdapter({ cues: [cue(0, 2_000)], media: null });
    const { result } = renderHook(() => useEpisode(harness.adapter));
    expect(result.current.media).toBeNull();

    // The site's own chrome mounts a few seconds in — the same node Netflix
    // only renders while its controls are up.
    act(() => { harness.setMedia(media()); });
    act(() => { vi.advanceTimersByTime(2_000); });
    expect(result.current.media?.title).toBe('Chapter Two');
  });

  it('keeps the same object when nothing changed, so the bar does not re-render', () => {
    const harness = makeAdapter({ cues: [cue(0, 2_000)], media: media() });
    const { result } = renderHook(() => useEpisode(harness.adapter));
    const first = result.current.media;
    act(() => { vi.advanceTimersByTime(6_000); });
    expect(result.current.media, 'a fresh deep-equal object every 2 s would re-render the player').toBe(first);
  });

  it('follows a new episode on the same adapter', () => {
    const harness = makeAdapter({ cues: [cue(0, 2_000)], media: media() });
    const { result } = renderHook(() => useEpisode(harness.adapter));
    act(() => {
      harness.setMedia(media({ title: 'Chapter Three', episode: 3, url: 'https://www.netflix.com/watch/2' }));
      vi.advanceTimersByTime(2_000);
    });
    expect(result.current.media?.episode).toBe(3);
  });

  it('stops reading once the adapter is gone', () => {
    const harness = makeAdapter({ cues: [cue(0, 2_000)], media: media() });
    const { result, rerender } = renderHook(
      ({ adapter }: { adapter: SubtitleSource | null }) => useEpisode(adapter),
      { initialProps: { adapter: harness.adapter as SubtitleSource | null } },
    );
    rerender({ adapter: null });
    act(() => { harness.setMedia(media({ title: 'Late' })); });
    act(() => { vi.advanceTimersByTime(6_000); });
    expect(result.current.media, 'a torn-down hook never publishes again').toBeNull();
  });
});
