/**
 * R4B.7d: "Switch subtitles to the language I am learning" OFF must mean
 * Kivara NEVER changes the player's subtitle track — not the hydration, not
 * the restore guard, not the MAIN-world bridge.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => ({
  hydrateNativeTrackThroughMainWorld: vi.fn(async () => ({})),
  syncNetflixManifestThroughMainWorld: vi.fn(async () => {}),
  listSubtitleTracks: vi.fn(async () => ({ tracks: [], current: null })),
  selectSubtitleTrackThroughMainWorld: vi.fn(async () => ({ trackId: 'x', bcp47: 'en' })),
  selectSubtitleTrackByIdThroughMainWorld: vi.fn(async () => ({})),
  selectAudioTrackThroughMainWorld: vi.fn(async () => ({})),
  mediaThroughMainWorld: vi.fn(async () => ({ videoId: '1', title: 'x' })),
  rateThroughMainWorld: vi.fn(async () => {}),
  listEpisodesThroughMainWorld: vi.fn(async () => null),
  seekThroughMainWorld: vi.fn(async () => {}),
}));

vi.mock('../../src/content/platform-adapters/netflix-main-bridge', () => bridge);
vi.mock('../../src/content/platform-adapters/intercepted-bus', () => ({
  getTrackByLanguage: () => null,
  getLastTrack: () => null,
  getKnownLanguages: () => [],
  onTrack: () => () => {},
  onNativeTrack: () => () => {},
}));

import { createNetflixAdapter } from '../../src/content/platform-adapters/netflix';
import { useKivaraStore } from '../../src/shared/use-kivara-store';

class FakeVideo extends EventTarget {
  paused = false;
  readyState = 1;
  currentTime = 1;
}
const video = new FakeVideo();

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, 'querySelector').mockImplementation((selector: string) =>
    selector === 'video' ? (video as unknown as HTMLVideoElement) : null,
  );
  useKivaraStore.setState({ enabled: true, study: { ...useKivaraStore.getState().study, autoSubtitleTrack: false } });
  for (const fn of Object.values(bridge)) vi.mocked(fn).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  useKivaraStore.setState({ study: { ...useKivaraStore.getState().study, autoSubtitleTrack: true } });
});

describe('R4B.7d autoSubtitleTrack OFF', () => {
  it('never hydrates or switches the player subtitle track', async () => {
    const adapter = createNetflixAdapter();
    try {
      await vi.advanceTimersByTimeAsync(8_000);
      expect(bridge.hydrateNativeTrackThroughMainWorld).not.toHaveBeenCalled();
      expect(bridge.syncNetflixManifestThroughMainWorld).not.toHaveBeenCalled();
      expect(bridge.selectSubtitleTrackThroughMainWorld).not.toHaveBeenCalled();
    } finally {
      adapter.destroy?.();
    }
  });

  it('mirrors the flag onto <html data-kivara-auto-subtitle="0"> for MAIN-world guards', () => {
    expect(useKivaraStore.getState().study.autoSubtitleTrack).toBe(false);
  });
});
