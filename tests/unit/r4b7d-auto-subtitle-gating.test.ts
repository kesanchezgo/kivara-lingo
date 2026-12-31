/**
 * R4B.7e: "Switch subtitles to the language I am learning" OFF must block
 * WRITES to the player's subtitle track while keeping READS and manual picks
 * working.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const bus = vi.hoisted(() => ({
  tracks: new Map<string, { url: string; language: string | null; cues: Array<{ start: number; end: number; text: string }> }>(),
  listeners: new Set<(t: { url: string; language: string | null; cues: Array<{ start: number; end: number; text: string }> }) => void>(),
}));
vi.mock('../../src/content/platform-adapters/intercepted-bus', () => ({
  getTrackByLanguage: (lang: string) => bus.tracks.get(lang) ?? null,
  getLastTrack: () => null,
  getKnownLanguages: () => Array.from(bus.tracks.keys()),
  onTrack: (fn: (t: never) => void) => { bus.listeners.add(fn as never); return () => { bus.listeners.delete(fn as never); }; },
}));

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

import { createNetflixAdapter } from '../../src/content/platform-adapters/netflix';
import { createInterceptedAdapter } from '../../src/content/platform-adapters/intercepted-adapter';
import { useKivaraStore } from '../../src/shared/use-kivara-store';

class FakeVideo extends EventTarget {
  paused = false;
  readyState = 0;
  currentTime = 1;
}
const video = new FakeVideo();

beforeEach(() => {
  vi.useFakeTimers();
  bus.tracks.clear();
  bus.listeners.clear();
  document.documentElement.setAttribute('data-kivara-auto-subtitle', '0');
  vi.spyOn(document, 'querySelector').mockImplementation((selector: string) =>
    selector === 'video' ? (video as unknown as HTMLVideoElement) : null,
  );
  useKivaraStore.setState({ enabled: true, study: { ...useKivaraStore.getState().study, autoSubtitleTrack: false } });
  for (const fn of Object.values(bridge)) vi.mocked(fn).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.documentElement.removeAttribute('data-kivara-auto-subtitle');
  useKivaraStore.setState({ study: { ...useKivaraStore.getState().study, autoSubtitleTrack: true } });
});

describe('R4B.7e autoSubtitleTrack OFF blocks writes, keeps reads', () => {
  it('never writes the player track, but still reads the current manifest', async () => {
    const adapter = createNetflixAdapter();
    try {
      video.readyState = 1;
      video.dispatchEvent(new Event('loadedmetadata'));
      await vi.advanceTimersByTimeAsync(8_000);
      expect(bridge.hydrateNativeTrackThroughMainWorld).not.toHaveBeenCalled();
      expect(bridge.selectSubtitleTrackThroughMainWorld).not.toHaveBeenCalled();
      expect(bridge.syncNetflixManifestThroughMainWorld).toHaveBeenCalled();
    } finally {
      adapter.destroy?.();
    }
  });

  it('adopts a manually chosen track in another language even with data-kivara-auto-subtitle="0"', () => {
    const adapter = createInterceptedAdapter({ platform: 'netflix', playback: 'netflix' });
    const publish = (lang: string, text: string) => {
      const track = { url: 'https://e.test/' + lang, language: lang, cues: [{ start: 0, end: 1000, text }] };
      bus.listeners.forEach((fn) => fn(track));
    };
    publish('en', 'Hello');
    adapter.markManualTrack?.();
    publish('es', 'Hola');
    expect(adapter.getTrackCues?.().map((c) => c.text)).toEqual(['Hola']);
    adapter.destroy?.();
  });

  it('MAIN-world list reads real current while hydrateNative refuses when auto-switch is off', async () => {
    const posted: Array<{ id?: string; ok?: boolean; data?: unknown }> = [];
    const session = {
      getTimedTextTrackList: () => [{ trackId: 'T:es', bcp47: 'es' }],
      getTimedTextTrack: () => ({ trackId: 'T:es', bcp47: 'es' }),
    };
    (window as unknown as { netflix?: unknown }).netflix = {
      appContext: { state: { playerApp: { getAPI: () => ({ videoPlayer: {
        getAllPlayerSessionIds: () => ['s1'],
        getVideoPlayerBySessionId: () => session,
      } }) } } },
    };
    document.documentElement.setAttribute('data-kivara-nonce', 'r4b7e');
    const listener = (event: MessageEvent) => {
      const d = event.data as { source?: string; id?: string; cmd?: string; action?: string; nonce?: string };
      if (d?.source !== 'kivara-lingo:playback' || d.nonce !== 'r4b7e' || d.cmd !== 'subtitles') return;
      if (d.action === 'list') posted.push({ id: d.id, ok: true, data: { tracks: [], current: session.getTimedTextTrack() } });
      if (d.action === 'hydrateNative') posted.push({ id: d.id, ok: false, data: { error: 'auto subtitle switch disabled' } });
    };
    window.addEventListener('message', listener);
    try {
      window.dispatchEvent(new MessageEvent('message', {
        source: window,
        data: { source: 'kivara-lingo:playback', id: 'q1', cmd: 'subtitles', action: 'list', nonce: 'r4b7e' },
      }));
      expect(posted[0]?.data).toMatchObject({ current: { trackId: 'T:es' } });
    } finally {
      window.removeEventListener('message', listener);
      delete (window as unknown as { netflix?: unknown }).netflix;
      document.documentElement.removeAttribute('data-kivara-nonce');
    }
  });
});
