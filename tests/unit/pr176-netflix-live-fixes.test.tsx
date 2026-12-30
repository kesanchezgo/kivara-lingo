/**
 * PR #176 — Netflix live fixes, in contracts:
 *
 *  1. The bus survives the FIRST mount on /watch (the manifest lands before
 *     the video element does) and is only dropped on a REAL video change.
 *  2. The manifest hook walks deep modern MSL envelopes (depth 6, budgeted)
 *     and the native-track download uses the page's ORIGINAL fetch, so no
 *     ghost primary track is published through patchedFetch.
 *  3. A `syncManifest` command over the bridge republishes the session's
 *     timed-text tracks when the JSON.parse hook missed the manifest.
 *  4. The translation cache normalizes es_419 / es-419 / es to one bucket,
 *     TRANSLATE results are remembered, and an in-flight request is not
 *     cancelled by a re-render with the same text.
 *  5. The episode catalog reads Netflix's REAL relational Falcor graph
 *     (seasons[si].episodes["0"] → ref videos[epId]).
 *  6. The tray's series controls stay visible while Netflix unmounts its own
 *     bar, and fullscreen columns reserve the strip on the fullscreen
 *     element's CHILDREN, not on the UA-ignored video.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { extractManifestTracks } from '../../src/content/platform-adapters/netflix-manifest-hook';
import * as manifestHookModule from '../../src/content/platform-adapters/netflix-manifest-hook';
import { translationCacheKey, readTranslation } from '../../src/content/ui/translation-cache';
import { extractNetflixEpisodesCatalog } from '../../src/content/platform-adapters/netflix-episodes';
import { buildColumnsCss, applyColumnsCss } from '../../src/content/ui/columns-css';
import { rememberTranslation } from '../../src/content/ui/translation-cache';
import { PlayerBar } from '../../src/content/ui/PlayerBar';
import { SubtitleOverlay } from '../../src/content/ui/SubtitleOverlay';
import * as bridgeModule from '../../src/content/platform-adapters/netflix-main-bridge';

// PR #176: the unit environment cannot complete a MAIN-world bridge round
// trip (happy-dom does not deliver postMessage replies), so the catalog the
// PlayerBar reads comes from the REAL relational extractor over a REAL graph,
// with only the transport stubbed.
vi.mock('../../src/content/platform-adapters/netflix-main-bridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/content/platform-adapters/netflix-main-bridge')>();
  const { extractNetflixEpisodesCatalog } = await import('../../src/content/platform-adapters/netflix-episodes');
  const atom = (value: unknown) => ({ $type: 'atom', value });
  const ref = (...path: Array<string | number>) => ({ $type: 'ref', value: path });
  const cache = {
    videos: {
      '80057281': { summary: atom({ type: 'episode', id: 80057281 }), ancestor: ref('videos', 70001), title: atom('Episodio actual') },
      '80057282': { summary: atom({ type: 'episode', id: 80057282 }), ancestor: ref('videos', 70001), title: atom('Segundo') },
      '70001': { summary: atom({ id: 70001, type: 'show', title: 'La serie' }), seasonList: { '0': ref('seasons', 9001) } },
    },
    seasons: {
      '9001': { summary: atom({ id: 9001, seq: 1, name: 'Temporada 1' }), episodes: { '0': ref('videos', '80057281'), '1': ref('videos', '80057282') } },
    },
  };
  return {
    ...actual,
    listEpisodesThroughMainWorld: () =>
      Promise.resolve(extractNetflixEpisodesCatalog({ netflix: { falcorCache: cache } }, '80057281')),
    listAudioTracks: () => Promise.resolve({ tracks: [], current: null }),
    listSubtitleTracks: () => Promise.resolve({ tracks: [], current: null }),
    navigateEpisodeThroughMainWorld: vi.fn(async () => {}),
  };
});

/* ── The interceptor, so the bridge commands have a MAIN-world counterpart ── */
await import('../../src/content/platform-adapters/main-world-interceptor');

const SUBTITLE_EVENT = 'kivara-lingo:subtitle-track';
const MANIFEST_EVENT = 'kivara-lingo:netflix-manifest';
const NONCE = 'pr176-nonce';

let posted: Array<Record<string, unknown>> = [];
const postsOf = (source: string) => posted.filter((message) => message.source === source);

function installNetflixSession(getTimedTextTrackList: () => unknown, currentVideoId = '80057281'): void {
  (window as Window & { netflix?: unknown }).netflix = {
    appContext: {
      state: {
        playerApp: {
          getAPI: () => ({
            videoPlayer: {
              getAllPlayerSessionIds: () => ['s1'],
              getVideoPlayerBySessionId: () => ({
                seek: () => {},
                getTimedTextTrackList,
                getCurrentVideoId: () => currentVideoId,
              }),
            },
          }),
        },
      },
    },
  };
}

beforeEach(() => {
  posted = [];
  document.documentElement.setAttribute('data-kivara-nonce', NONCE);
  document.documentElement.removeAttribute('data-kivara-source-lang');
  document.documentElement.removeAttribute('data-kivara-target-lang');
  document.body.innerHTML = '';
  for (const style of Array.from(document.querySelectorAll('style[id^="kivara-"]'))) style.remove();
  document.documentElement.removeAttribute('data-kvl-columns');
  vi.spyOn(window, 'postMessage').mockImplementation((message: unknown) => {
    posted.push(message as Record<string, unknown>);
  });
});

afterEach(() => {
  cleanup();
  delete (window as Window & { netflix?: unknown }).netflix;
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

const barProps = () => ({
  playing: true,
  duration: 3_725_000,
  autoPauseCue: false,
  loopCue: false,
  speed: 1,
  railOpen: false,
  panelOpen: false,
  onTogglePlay: vi.fn(),
  onPrev: vi.fn(),
  onReplay: vi.fn(),
  onReplaySlow: vi.fn(),
  onNext: vi.fn(),
  onToggleAutoPause: vi.fn(),
  onToggleLoop: vi.fn(),
  onSpeed: vi.fn(),
  onToggleRail: vi.fn(),
  onTogglePanel: vi.fn(),
  onSeek: vi.fn(),
  onWakeNative: vi.fn(),
  // La barra decide sus controles por plataforma (tabla `player-controls`).
  platform: 'netflix' as const,
});

/** Relational Falcor, the shape real Netflix ships. */
const atom = (value: unknown): Record<string, unknown> => ({ $type: 'atom', value });
const ref = (...path: Array<string | number>): Record<string, unknown> => ({ $type: 'ref', value: path });

function relationalCache() {
  return {
    videos: {
      '80057281': {
        summary: atom({ type: 'episode', id: 80057281 }),
        ancestor: ref('videos', 70001),
        title: atom('Episodio actual'),
        runtime: atom(2100),
        contextualSynopsis: atom({ text: 'Sinopsis del actual' }),
      },
      '80057282': { summary: atom({ type: 'episode', id: 80057282 }), ancestor: ref('videos', 70001), title: atom('Segundo') },
      '80057283': { summary: atom({ type: 'episode', id: 80057283 }), ancestor: ref('videos', 70001), title: atom('Tercero'), runtime: atom(60_000) },
      '70001': {
        summary: atom({ id: 70001, type: 'show', title: 'La serie' }),
        seasonList: { '0': ref('seasons', 9001), '1': ref('seasons', 9002) },
      },
    },
    seasons: {
      '9001': {
        summary: atom({ id: 9001, seq: 1, name: 'Temporada 1' }),
        episodes: { '0': ref('videos', '80057281'), '1': ref('videos', '80057282') },
      },
      '9002': {
        summary: atom({ id: 9002, seq: 2, name: 'Temporada 2' }),
        episodes: { '0': ref('videos', '80057283') },
      },
    },
  };
}

describe('PR #176 · the bus survives the first mount on /watch', () => {
  it('only a REAL media change (A → B) may drop the bus', () => {
    const source = readFileSync('src/content/index.tsx', 'utf-8');
    expect(source).toContain('function shouldClearBusOnNavigation');
    // …it is computed BEFORE the video wait (the manifest lands during it)…
    const handlerAt = source.indexOf('async function handleNavigation()');
    const scope = source.slice(handlerAt);
    const waitAt = scope.indexOf('await waitForVideo(');
    const decisionAt = scope.indexOf('const nextMediaId = currentMediaId();');
    expect(decisionAt, 'the media id is read at the very top of handleNavigation')
      .toBeGreaterThanOrEqual(0);
    expect(decisionAt).toBeLessThan(waitAt);
    // …and the mount task no longer clears the bus on the way INTO a video.
    const taskStart = source.indexOf('nav mount task running');
    const mountFor = source.indexOf('await mountFor(', taskStart);
    const inTask = source.slice(taskStart, mountFor);
    expect(inTask, 'no clearBus inside the mount task').not.toContain('clearBus()');
  });

  it('the decision is: first mount keeps, same video keeps, A→B drops', () => {
    // The seam is defined in index.tsx; reading the source is not enough —
    // evaluate the actual rule through the defined helper.
    const source = readFileSync('src/content/index.tsx', 'utf-8');
    const match = /function shouldClearBusOnNavigation[\s\S]*?\n}/.exec(source);
    expect(match, 'the helper is defined').not.toBeNull();
    const factory = new Function(
      match![0]
        .replace(/: string \| null/g, '')
        .replace(/: boolean/g, '') + '\nreturn shouldClearBusOnNavigation;',
    );
    const shouldClear = factory() as (last: string | null, next: string | null) => boolean;
    expect(shouldClear(null, '80057281'), 'first mount: keep the manifest tracks').toBe(false);
    expect(shouldClear('80057281', '80057281'), 'same video: keep (hot re-enable)').toBe(false);
    expect(shouldClear('80057281', '80057282'), 'A → B: drop the old tracks').toBe(true);
    expect(shouldClear('80057281', null), 'leaving the watch route: drop').toBe(true);
  });

  it('hydration that changes the target language re-publishes the manifests', () => {
    const source = readFileSync('src/content/index.tsx', 'utf-8');
    expect(source).toContain('onFinishHydration');
    const at = source.indexOf('function resyncTargetLangAfterHydration');
    const body = source.slice(at, source.indexOf('}', at));
    expect(body).toContain('syncTargetLangToDOM()');
    expect(body).toContain('reprocessLastNetflixManifest()');
    expect(body).toContain('reprocessLastDashManifest()');
  });
});

describe('PR #176 · the manifest hook reads modern envelopes', () => {
  it('finds timedtexttracks three and five levels deep', () => {
    const track = { bcp47: 'es', isNoneTrack: false, ttDownload: [{ url: 'https://cdn.example/es.ttml' }] };
    expect(extractManifestTracks({ version: 2, result: [{ timedtexttracks: [track] }] })).not.toBeNull();
    expect(extractManifestTracks({ result: { playManifests: [{ timedtexttracks: [track] }] } })).not.toBeNull();
    expect(extractManifestTracks({ value: { manifests: { x: { timedtexttracks: [track] } } } })).not.toBeNull();
    expect(extractManifestTracks({ a: { b: { c: { d: { e: { timedtexttracks: [track] } } } } } })).not.toBeNull();
  });

  it('a huge decoy envelope cannot hang or throw the walk', () => {
    const decoy: Record<string, unknown> = { done: true };
    for (let i = 0; i < 900; i += 1) decoy[`n${i}`] = { child: { ...decoy } };
    expect(extractManifestTracks(decoy)).toBeNull();
  });

  it('extractTrackUrl is exported for the session sync path', () => {
    const helper = (manifestHookModule as unknown as { extractTrackUrl?: unknown }).extractTrackUrl;
    expect(helper, 'shared, not duplicated').toBeTypeOf('function');
    const run = helper as (track: unknown) => string | null;
    expect(run({ ttDownload: [{ url: 'https://cdn.example/es.ttml' }] })).toBe('https://cdn.example/es.ttml');
    expect(run(null)).toBeNull();
  });
});

describe('PR #176 · the native-track download and the session sync', () => {
  it('the manifest callback downloads through origFetch, never patchedFetch', () => {
    const source = readFileSync('src/content/platform-adapters/main-world-interceptor.ts', 'utf-8');
    expect(source).not.toContain('window.fetch(picked.ttDownloadUrl)');
    // PR #178: the receiver is explicit (`.call(window)`) — WebIDL-strict builds
    // reject a detached fetch call.
    expect(source).toContain('origFetch.call(window, picked.ttDownloadUrl)');
  });

  it('a syncManifest command republishes the session tracks', async () => {
    installNetflixSession(() => [
      { trackId: 'T:es', bcp47: 'es', isNoneTrack: false },
      { trackId: 'T:none', bcp47: '', isNoneTrack: true },
    ]);
    window.dispatchEvent(new MessageEvent('message', {
      source: window,
      data: { source: 'kivara-lingo:playback', id: 'sync-1', nonce: NONCE, cmd: 'subtitles', action: 'syncManifest' },
    }));
    await expect.poll(() => postsOf(MANIFEST_EVENT).length, { timeout: 2_000 }).toBe(1);
    const manifest = postsOf(MANIFEST_EVENT)[0];
    const tracks = manifest.tracks as Array<{ bcp47?: string }>;
    expect(tracks, 'both session tracks travel to the bus').toHaveLength(2);
    expect(manifest.nativeBody ?? null).toBeNull();
  });

  it('the bridge exposes syncNetflixManifestThroughMainWorld', async () => {
    const sync = (bridgeModule as unknown as { syncNetflixManifestThroughMainWorld?: unknown })
      .syncNetflixManifestThroughMainWorld;
    expect(sync, 'exported from netflix-main-bridge').toBeTypeOf('function');
    const posted = vi.fn();
    const stub = vi.spyOn(window, 'postMessage').mockImplementation(posted as never);
    void (sync as () => Promise<unknown>)().catch(() => {});
    await Promise.resolve();
    expect(posted.mock.calls.some((call) => {
      const payload = call[0] as { cmd?: string; action?: string; source?: string };
      return payload?.source === 'kivara-lingo:playback' && payload?.cmd === 'subtitles' && payload?.action === 'syncManifest';
    }), 'the command went out').toBe(true);
    stub.mockRestore();
  });

  it('netflix.ts asks for the session manifest when the bus has no native track', () => {
    const source = readFileSync('src/content/platform-adapters/netflix.ts', 'utf-8');
    expect(source).toContain('syncNetflixManifestThroughMainWorld');
    expect(source).toContain('1500');
    const destroyAt = source.indexOf('destroy()');
    expect(source.slice(destroyAt, destroyAt + 400), 'the retry timer dies with the adapter').toContain('clearTimeout');
  });
});

describe('PR #176 · the translation cache and the overlay', () => {
  it('collapses es_419, es-419 and es into one bucket; empty falls back to en', () => {
    expect(translationCacheKey('hola', 'en', 'es_419'))
      .toBe(translationCacheKey('hola', 'en', 'es-419'));
    expect(translationCacheKey('hola', 'en', 'es_419'))
      .toBe(translationCacheKey('hola', 'en', 'es'));
    expect(translationCacheKey('hi', 'en', ''))
      .toBe(translationCacheKey('hi', 'en', 'en'));
    expect(translationCacheKey('hi', '  en-US ', 'es')).toBe(translationCacheKey('hi', 'en', 'es'));
  });

  it('valid TRANSLATE results are remembered for the next render', async () => {
    const OverlayProps = {
      subtitleStyles: { keepNativeLineBreaks: false } as never,
      cue: { text: 'Hello there', language: 'en', start: 0, end: 9000 },
      altCue: null,
      mode: 'learning' as const,
      saveRequestKey: null,
      onSaveCard: vi.fn(async () => ({ ok: true })),
      onTokenHoverChange: () => {},
    };
    const translate = vi.fn(async () => ({ ok: true, translatedText: 'Hola allá' }));
    vi.doMock('webext-bridge/content-script', () => ({
      sendMessage: translate,
    }));
    try {
      const { SubtitleOverlay: Fresh } = await import('../../src/content/ui/SubtitleOverlay');
      render(<div data-popover-boundary><Fresh {...(OverlayProps as unknown as Parameters<typeof SubtitleOverlay>[0])} /></div>);
      await waitFor(() => expect(translate).toHaveBeenCalled(), { timeout: 2_000 });
      await vi.waitFor(() => {
        expect(readTranslation('Hello there', 'en', 'es'), 'the answer outlives the render').toBe('Hola allá');
      }, { timeout: 2_000 });
    } finally {
      vi.doUnmock('webext-bridge/content-script');
      vi.resetModules();
    }
  });
});

describe('PR #176 · the real relational Falcor graph', () => {
  it('builds the catalog from seasons[].episodes refs and bare summaries', () => {
    const catalog = extractNetflixEpisodesCatalog(
      { netflix: { falcorCache: relationalCache() } },
      '80057281',
    );
    expect(catalog?.currentVideoId).toBe('80057281');
    expect(catalog?.seasons).toHaveLength(2);
    const [seasonOne, seasonTwo] = catalog!.seasons;
    expect(seasonOne.number).toBe(1);
    expect(seasonOne.episodes.map((episode) => episode.id)).toEqual(['80057281', '80057282']);
    expect(seasonOne.episodes[0].title, 'the node-level title atom unwraps').toBe('Episodio actual');
    expect(seasonOne.episodes[0].current).toBe(true);
    expect(seasonOne.episodes[0].durationSec, 'runtime in seconds stays seconds').toBe(2100);
    expect(seasonOne.episodes[0].synopsis).toBe('Sinopsis del actual');
    expect(seasonTwo.number).toBe(2);
    expect(seasonTwo.episodes[0].id).toBe('80057283');
    expect(seasonTwo.episodes[0].durationSec, '60000 ms folds to seconds').toBe(60);
    expect(seasonTwo.episodes[0].number, 'the season position is the fallback number').toBe(1);
  });

  it('a movie still answers null, and a sibling series never leaks in', () => {
    const cache = relationalCache();
    (cache.videos as Record<string, unknown>)['80057281'] = { summary: atom({ type: 'movie', id: 80057281 }) };
    expect(extractNetflixEpisodesCatalog({ netflix: { falcorCache: cache } }, '80057281')).toBeNull();

    const other = relationalCache();
    // The current episode carries NO ancestor: only its own season answers.
    delete (other.videos['80057281'] as Record<string, unknown>).ancestor;
    const catalog = extractNetflixEpisodesCatalog({ netflix: { falcorCache: other } }, '80057281');
    expect(catalog?.seasons.map((season) => season.number)).toEqual([1]);
    expect(catalog?.seasons[0].episodes.map((episode) => episode.id)).toEqual(['80057281', '80057282']);
  });
});

describe('PR #176 · the series controls outlive the native bar', () => {
  function mountBar(props: Record<string, unknown> = {}) {
    return render(<div data-popover-boundary><PlayerBar {...barProps()} {...props} /></div>);
  }
  const episodesButton = () => screen.queryByRole('button', { name: 'Episodios' });
  const nextButton = () => screen.queryByRole('button', { name: 'Siguiente episodio' });

  it('a native selector seen once keeps the button for the whole episode', async () => {
    const native = document.createElement('button');
    native.setAttribute('data-uia', 'control-episodes-selector');
    document.body.appendChild(native);
    mountBar();
    await waitFor(() => expect(episodesButton()).not.toBeNull(), { timeout: 2_000 });
    // Netflix unmounts its own bar after ~3 s of rest: the sticky answer holds.
    native.remove();
    await expect.poll(() => episodesButton(), { timeout: 2_000, message: 'sticky across the native teardown' })
      .not.toBeNull();
  });

  it('isSeries keeps Episodios even without a native sighting', () => {
    mountBar({ isSeries: true });
    expect(episodesButton(), 'the series flag is enough').not.toBeNull();
  });

  it('the controls reset when the video changes to a film', async () => {
    const native = document.createElement('button');
    native.setAttribute('data-uia', 'control-episodes-selector');
    document.body.appendChild(native);
    const videoA = document.createElement('video');
    Object.defineProperty(videoA, 'currentSrc', { value: 'blob:a', configurable: true });
    const page = mountBar({ video: videoA, isSeries: true });
    await waitFor(() => expect(episodesButton()).not.toBeNull(), { timeout: 2_000 });
    native.remove();

    const videoB = document.createElement('video');
    Object.defineProperty(videoB, 'currentSrc', { value: 'blob:film', configurable: true });
    page.rerender(<div data-popover-boundary><PlayerBar {...barProps()} video={videoB} /></div>);
    await expect.poll(() => episodesButton(), { timeout: 2_000, message: 'a film resets the sticky' })
      .toBeNull();
  });

  it('Siguiente episodio appears from the catalog and navigates as a fallback', async () => {
    vi.useFakeTimers();
    try {
      installNetflixSession(() => [], '80057281');
      (window as Window & { netflix?: unknown }).netflix = {
        appContext: {
          state: {
            playerApp: {
              getAPI: () => ({
                videoPlayer: {
                  getAllPlayerSessionIds: () => ['s1'],
                  getVideoPlayerBySessionId: () => ({
                    seek: () => {},
                    getCurrentVideoId: () => '80057281',
                  }),
                },
              }),
            },
          },
        },
        falcorCache: relationalCache(),
      };
      const assign = vi.fn();
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: { ...window.location, assign, pathname: '/watch/80057281' },
      });

      const video = document.createElement('video');
      Object.defineProperty(video, 'currentSrc', { value: 'blob:ep', configurable: true });
      mountBar({ video });
      // The deferred catalog read (2.5 s, PR #173) fills nextEpisodeId.
      await act(async () => { await vi.advanceTimersByTimeAsync(2_700); });
      expect(nextButton(), 'the catalog knows what is next').not.toBeNull();
      const bridge = await import('../../src/content/platform-adapters/netflix-main-bridge');
      vi.mocked(bridge.navigateEpisodeThroughMainWorld).mockRejectedValueOnce(new Error('no SPA route'));
      fireEvent.click(nextButton()!);
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      expect(assign, 'no native node: the catalog id navigates').toHaveBeenCalledWith('https://www.netflix.com/watch/80057282');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('PR #176 · fullscreen columns reserve on the container children', () => {
  it('windowed rules opt out of :fullscreen; fullscreen rules hit the children', () => {
    const css = buildColumnsCss({ platform: 'netflix', enabled: true, state: { rail: true, panel: false }, viewportWidth: 1600 });
    expect(css).toContain(':not(:fullscreen):not(:-webkit-full-screen)');
    expect(css).not.toContain(':fullscreen video');
    expect(css).toContain(':fullscreen > *:not(#kivara-lingo-host):not(style):not(script)');
    expect(css).toContain('width: calc(100% - 420px) !important');
    // PR #176 («reserva en los hijos») MÁS el arreglo medido después: en pantalla
    // completa se estrecha el hijo y NO se mueve. `right: 420px` sobre un hijo
    // posicionado lo desplazaba a la izquierda (vídeo en x = −417 en mapple, con
    // la barra fuera de pantalla); ahora es `right: auto`.
    const fullscreenBlock = css.slice(css.indexOf(':fullscreen > *'));
    expect(fullscreenBlock).toContain('right: auto !important');
    expect(fullscreenBlock).not.toMatch(/right:\s*\d+px/);
  });

  it('Netflix is never nudged with a synthetic resize', () => {
    // PR #177: the synthetic resize on a DRM player is TDR territory. The
    // sheet updates in place; the player re-styles from the CSS change alone.
    const events: string[] = [];
    const listener = () => events.push('resize');
    window.addEventListener('resize', listener);
    try {
      applyColumnsCss({ platform: 'netflix', enabled: true, state: { rail: true, panel: false }, viewportWidth: 1600 });
      applyColumnsCss({ platform: 'netflix', enabled: false, state: { rail: false, panel: false }, viewportWidth: 1600 });
      expect(events, 'zero synthetic resizes on a DRM player').toEqual([]);
    } finally {
      window.removeEventListener('resize', listener);
      for (const style of Array.from(document.querySelectorAll('style[id^="kivara-"]'))) style.remove();
      document.documentElement.removeAttribute('data-kvl-columns');
    }
  });

  it('App re-measures on webkit fullscreen changes WITHOUT dispatching a resize', () => {
    const source = readFileSync('src/content/ui/App.tsx', 'utf-8');
    expect(source).toContain("'webkitfullscreenchange'");
    // PR #177: the re-measure is App's own innerWidth read — never a synthetic
    // resize at the page.
    expect(source).not.toContain("dispatchEvent(new Event('resize'))");
    expect(source).toContain('syncAfterFullscreen');
  });
});
