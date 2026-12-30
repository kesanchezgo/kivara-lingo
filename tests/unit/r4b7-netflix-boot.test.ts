/**
 * R4B.7: zero Cadmium traffic at t = 0 on Netflix.
 *
 * createNetflixAdapter used to start the track watcher and the MAIN-world
 * metadata probe immediately on mount, before the <video> had loadedmetadata.
 * Both are now deferred until readyState >= 1 / loadedmetadata / canplay plus
 * a settling window, and destroy() cancels the pending timer and listeners.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class FakeVideo extends EventTarget {
  readyState = 0;
}
const video = new FakeVideo();

vi.mock('../../src/content/platform-adapters/netflix-main-bridge', () => ({
  mediaThroughMainWorld: vi.fn(async () => ({ videoId: '80077375', title: 'Test' })),
  listSubtitleTracks: vi.fn(async () => ({ tracks: [], current: null })),
  selectSubtitleTrackThroughMainWorld: vi.fn(async () => ({ trackId: 'x', bcp47: 'en' })),
  rateThroughMainWorld: vi.fn(async () => {}),
  listEpisodesThroughMainWorld: vi.fn(async () => null),
  navigateEpisodeThroughMainWorld: vi.fn(async () => {}),
  seekThroughMainWorld: vi.fn(async () => {}),
}));

import * as bridge from '../../src/content/platform-adapters/netflix-main-bridge';
import { createNetflixAdapter } from '../../src/content/platform-adapters/netflix';

beforeEach(() => {
  vi.useFakeTimers();
  video.readyState = 0;
  vi.spyOn(document, 'querySelector').mockImplementation((selector: string) =>
    selector === 'video' ? (video as unknown as HTMLVideoElement) : null,
  );
  vi.mocked(bridge.mediaThroughMainWorld).mockClear();
  vi.mocked(bridge.listSubtitleTracks).mockClear();
  vi.mocked(bridge.selectSubtitleTrackThroughMainWorld).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('R4B.7 Netflix adapter boot deferral', () => {
  it('sends zero MAIN-world commands before loadedmetadata', () => {
    const adapter = createNetflixAdapter();
    vi.advanceTimersByTime(200);
    expect(bridge.mediaThroughMainWorld).not.toHaveBeenCalled();
    expect(bridge.listSubtitleTracks).not.toHaveBeenCalled();
    expect(bridge.selectSubtitleTrackThroughMainWorld).not.toHaveBeenCalled();
    adapter.destroy?.();
  });

  it('probes only after loadedmetadata + settling window', async () => {
    const adapter = createNetflixAdapter();
    video.readyState = 1;
    video.dispatchEvent(new Event('loadedmetadata'));
    await vi.advanceTimersByTimeAsync(350);
    expect(bridge.mediaThroughMainWorld).toHaveBeenCalledTimes(1);
    adapter.destroy?.();
  });

  it('cancels pending boot work on destroy()', async () => {
    const adapter = createNetflixAdapter();
    video.readyState = 1;
    video.dispatchEvent(new Event('loadedmetadata'));
    adapter.destroy?.();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(bridge.mediaThroughMainWorld).not.toHaveBeenCalled();
    expect(bridge.listSubtitleTracks).not.toHaveBeenCalled();
  });

  it('does not start when bootVideo left the DOM and fires loadedmetadata later', async () => {
    const adapter = createNetflixAdapter();
    const remove = vi.spyOn(video, 'removeEventListener');
    adapter.destroy?.();
    expect(remove.mock.calls.some((c) => c[0] === 'loadedmetadata')).toBe(true);
    expect(remove.mock.calls.some((c) => c[0] === 'canplay')).toBe(true);
    video.dispatchEvent(new Event('loadedmetadata'));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(bridge.mediaThroughMainWorld).not.toHaveBeenCalled();
    expect(bridge.listSubtitleTracks).not.toHaveBeenCalled();
  });
});
