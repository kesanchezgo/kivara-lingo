/**
 * PR #173 — GPU/DRM safety and interceptor hardening, in four contracts:
 *
 *  1. Nothing mounted over the DRM <video> carries `backdrop-filter` or an
 *     infinite ping animation (Windows: DirectComposition/MPO readback storm,
 *     TDR, green frames).
 *  2. The MAIN-world interceptor never clones or decodes binary media —
 *     `/range/` segments, media MIME types, oversized payloads — while real
 *     TTML/WEBVTT/MPD bodies still reach the parser (fixture parity: the
 *     `nflxvideo.net/sub/.../seg.xml?o=…` shape must keep publishing cues).
 *  3. The tray's ROOT is not a subscriber of the 10 Hz playhead clock: only
 *     the leaves that draw it (SeekBar, TimeReadout) re-render per tick.
 *  4. The whole chrome shares ONE coalesced MutationObserver, and no watcher
 *     ever subscribes `characterData`.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { extractNetflixEpisodesCatalog } from '../../src/content/platform-adapters/netflix-episodes';
import {
  MAX_SUBTITLE_BYTES,
  isBinaryMediaRangeOrMime,
  looksLikeTextPrefix,
} from '../../src/content/platform-adapters/binary-media-guard';
import {
  __playbackClockListenerCount,
  __publishPlaybackTimeForTests,
} from '../../src/content/ui/useStudyPlayback';
import { PlayerBar } from '../../src/content/ui/PlayerBar';
import { PlayerSkipPrompt } from '../../src/content/ui/PlayerSkipPrompt';
import { __sharedDomObserver } from '../../src/content/ui/dom-observer';

/* ── The interceptor, over a fetch stub installed BEFORE it patches ─────────
 * The patched `window.fetch` captures whatever was installed at import time,
 * so the stub goes first and routes by URL. (happy-dom cannot deliver
 * `event.source` either, so the published cues are read from a postMessage
 * spy, exactly like the pr172 bridge tests.)
 */
type Route = { body: BodyInit; contentType?: string; contentLength?: string };
const routes = new Map<string, Route>();
const originalFetch = window.fetch.bind(window);

window.fetch = (async (input: RequestInfo | URL) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const route = routes.get(url);
  if (!route) return originalFetch(input);
  const headers: Record<string, string> = {};
  if (route.contentType) headers['content-type'] = route.contentType;
  if (route.contentLength) headers['content-length'] = route.contentLength;
  return new Response(route.body, { headers });
}) as typeof fetch;

// The MAIN-world script installs itself on import (fetch/XHR patches, the
// playback handler). It must be imported exactly once, after the stub.
await import('../../src/content/platform-adapters/main-world-interceptor');

const SUBTITLE_EVENT = 'kivara-lingo:subtitle-track';
const NONCE = 'pr173-nonce';
const TTML = '<?xml version="1.0" encoding="utf-8"?><tt xmlns="http://www.w3.org/ns/ttml" xml:lang="es"><body><div><p begin="0s" end="2s">Hola desde el interceptador</p></div></body></tt>';
const WEBVTT = 'WEBVTT\n\n00:00.000 --> 00:02.000\nHola desde el interceptador\n';

/** 1.5 MB of MP4: a real `ftyp` box header, then dead bytes. */
function mp4ArrayBuffer(): ArrayBuffer {
  const buffer = new ArrayBuffer(1_500_000);
  new Uint8Array(buffer).set([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x36], 0);
  return buffer;
}

let posted: Array<Record<string, unknown>> = [];
const subtitlePosts = () => posted.filter((message) => message.source === SUBTITLE_EVENT);

beforeEach(() => {
  posted = [];
  routes.clear();
  document.documentElement.setAttribute('data-kivara-nonce', NONCE);
  vi.spyOn(window, 'postMessage').mockImplementation((message: unknown) => {
    posted.push(message as Record<string, unknown>);
  });
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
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
});

describe('PR #173 · the binary media guard', () => {
  it('rejects byte-range URLs, media MIME types and oversized payloads', () => {
    expect(isBinaryMediaRangeOrMime('https://ipv4-c001.oca.nflxvideo.net/range/0-1850432?o=1&v=2')).toBe(true);
    expect(isBinaryMediaRangeOrMime('https://cdn.example/manifest.mpd?range=0-1500000')).toBe(true);
    expect(isBinaryMediaRangeOrMime('https://cdn.example/seg', 'video/mp4')).toBe(true);
    expect(isBinaryMediaRangeOrMime('https://cdn.example/seg', 'audio/mp4; codecs="mp4a.40.2"')).toBe(true);
    expect(isBinaryMediaRangeOrMime('https://cdn.example/seg', 'application/octet-stream')).toBe(true);
    expect(isBinaryMediaRangeOrMime('https://cdn.example/font', 'font/woff2')).toBe(true);
    expect(isBinaryMediaRangeOrMime('https://cdn.example/seg', null, String(MAX_SUBTITLE_BYTES + 1))).toBe(true);
    // A real subtitle in the very same CDN shape is NOT binary:
    expect(isBinaryMediaRangeOrMime('https://ipv4-c001.nflxvideo.net/sub/es/seg.xml?o=12345', 'application/xml', '18432')).toBe(false);
    expect(isBinaryMediaRangeOrMime('https://cdn.example/subs/en.vtt', 'text/vtt', '4096')).toBe(false);
    expect(isBinaryMediaRangeOrMime('https://cdn.example/live.mpd', 'application/dash+xml')).toBe(false);
  });

  it('decides from the first 512 bytes: subtitles yes, MP4 boxes no', () => {
    expect(looksLikeTextPrefix(new TextEncoder().encode(WEBVTT))).toBe(true);
    expect(looksLikeTextPrefix(new TextEncoder().encode(TTML))).toBe(true);
    expect(looksLikeTextPrefix(new TextEncoder().encode('<MPD xmlns="urn:mpeg:dash:schema:mpd:2011">'))).toBe(true);
    expect(looksLikeTextPrefix(new TextEncoder().encode('<tt xmlns="http://www.w3.org/ns/ttml">'))).toBe(true);
    // UTF-16LE WEBVTT: NUL bytes, but a legitimate track.
    const utf16 = new Uint8Array(WEBVTT.length * 2);
    for (let i = 0; i < WEBVTT.length; i += 1) {
      utf16[i * 2] = WEBVTT.charCodeAt(i) & 0xff;
      utf16[i * 2 + 1] = WEBVTT.charCodeAt(i) >> 8;
    }
    expect(looksLikeTextPrefix(utf16), 'UTF-16 subtitles are text too').toBe(true);
    // Encrypted media: NULs and a box name, no signature anywhere.
    const binary = new Uint8Array(1024);
    binary.set([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32], 0);
    expect(looksLikeTextPrefix(binary)).toBe(false);
    expect(looksLikeTextPrefix(new Uint8Array(0))).toBe(false);
  });
});

describe('PR #173 · patchedFetch never touches media', () => {
  it('a /range/ video segment is returned untouched and never cloned', async () => {
    const cloneSpy = vi.spyOn(Response.prototype, 'clone');
    const segment = new Response('irrelevant');
    routes.set('https://ipv4-c001.oca.nflxvideo.net/range/0-1500000?o=1', { body: mp4ArrayBuffer(), contentType: 'video/mp4' });
    vi.stubGlobal('Response', Response);
    const response = await window.fetch('https://ipv4-c001.oca.nflxvideo.net/range/0-1500000?o=1');
    expect(response).toBeDefined();
    expect(cloneSpy, 'the stream was not cloned').not.toHaveBeenCalled();
    expect(subtitlePosts(), 'and nothing reached the parser').toHaveLength(0);
    expect(segment).toBeDefined();
  });

  it('a huge payload stops the clone at the headers; a headerless MP4 stops at the signature gate', async () => {
    // Header path: content-length says media — no byte is read, no clone.
    const cloneSpy = vi.spyOn(Response.prototype, 'clone');
    routes.set('https://ipv4-c001.nflxvideo.net/sub/es/seg.xml?o=12345', {
      body: TTML, contentType: 'application/xml', contentLength: String(MAX_SUBTITLE_BYTES + 1),
    });
    await window.fetch('https://ipv4-c001.nflxvideo.net/sub/es/seg.xml?o=12345');
    expect(cloneSpy, 'the headers alone decide, before any clone').not.toHaveBeenCalled();
    expect(subtitlePosts()).toHaveLength(0);

    // No headers at all, fast-match URL, MP4 body: the clone is unavoidable
    // (the signature check needs text), but the parser never sees it.
    routes.set('https://ipv4-c001.nflxvideo.net/sub/es/seg.xml?o=67890', { body: mp4ArrayBuffer() });
    await window.fetch('https://ipv4-c001.nflxvideo.net/sub/es/seg.xml?o=67890');
    expect(cloneSpy).toHaveBeenCalledTimes(1);
    expect(subtitlePosts(), 'a binary without headers never reaches the parser').toHaveLength(0);
  });

  it('the TTML fixture shape still publishes its cues', async () => {
    routes.set('https://ipv4-c001.nflxvideo.net/sub/es/seg.xml?o=12345', { body: TTML, contentType: 'application/xml' });
    await window.fetch('https://ipv4-c001.nflxvideo.net/sub/es/seg.xml?o=12345');
    // PR #174: the read is now bounded (stream reads), so the publish lands a
    // tick later than `.text()` did — poll for it.
    await expect.poll(() => subtitlePosts().length, { timeout: 2_000 }).toBe(1);
    const posts = subtitlePosts();
    const cues = posts[0].cues as Array<{ text: string }>;
    expect(cues.length).toBe(1);
    expect(cues[0].text).toContain('Hola desde el interceptador');
  });
});

describe('PR #173 · PatchedXHR never decodes media', () => {
  function stubXhr(url: string, options: { body?: ArrayBuffer; contentType?: string | null; contentLength?: string | null }) {
    const xhr = new window.XMLHttpRequest();
    xhr.open('GET', url);
    const reads = { count: 0 };
    Object.defineProperty(xhr, 'responseType', { value: 'arraybuffer', configurable: true });
    Object.defineProperty(xhr, 'response', {
      configurable: true,
      get() {
        reads.count += 1;
        return options.body;
      },
    });
    (xhr as unknown as { getResponseHeader: (name: string) => string | null }).getResponseHeader = (name: string) => {
      const header = name.toLowerCase();
      if (header === 'content-type') return options.contentType ?? null;
      if (header === 'content-length') return options.contentLength ?? null;
      return null;
    };
    return { xhr, reads };
  }

  it('a range segment aborts in O(1): the body is never read', () => {
    const { xhr, reads } = stubXhr('https://ipv4-c001.oca.nflxvideo.net/range/0-1500000?o=1', {
      body: mp4ArrayBuffer(), contentType: 'video/mp4',
    });
    xhr.dispatchEvent(new Event('load'));
    expect(reads.count, 'the ArrayBuffer was never touched').toBe(0);
    expect(subtitlePosts()).toHaveLength(0);
  });

  it('an MP4 body under a lying XML MIME is rejected by the 512-byte prefix', () => {
    const decodeSpy = vi.spyOn(TextDecoder.prototype, 'decode');
    const { xhr, reads } = stubXhr('https://ipv4-c001.nflxvideo.net/sub/es/seg.xml?o=12345', {
      body: mp4ArrayBuffer(), contentType: 'application/xml',
    });
    xhr.dispatchEvent(new Event('load'));
    expect(reads.count, 'the buffer was read, to sniff it').toBeGreaterThan(0);
    expect(subtitlePosts(), 'no cues out of encrypted video').toHaveLength(0);
    const decoded = decodeSpy.mock.calls.map((call) => (call[0] as Uint8Array | undefined)?.length ?? 0);
    expect(decoded.length, 'the prefix was decoded').toBeGreaterThan(0);
    expect(Math.max(...decoded), 'nothing bigger than the 512-byte head was decoded').toBeLessThanOrEqual(512);
  });

  it('a WEBVTT body in an ArrayBuffer still publishes its cues', () => {
    const text = new TextEncoder().encode(WEBVTT);
    const buffer = new ArrayBuffer(text.length);
    new Uint8Array(buffer).set(text);
    const { xhr } = stubXhr('https://cdn.example/subs/en.vtt', { body: buffer, contentType: 'text/vtt', contentLength: String(text.length) });
    xhr.dispatchEvent(new Event('load'));
    const posts = subtitlePosts();
    expect(posts, 'the cue reached the bus').toHaveLength(1);
    expect((posts[0].cues as Array<{ text: string }>)[0].text).toContain('Hola desde el interceptador');
  });
});

describe('PR #173 · the tray root is not a 10 Hz render surface', () => {
  it('only SeekBar and the two time readings subscribe to the playhead clock', () => {
    render(<PlayerBar {...barProps()} />);
    // THREE leaves, not two: the clock is now split into the two fixed ends of
    // the timeline (elapsed + total), and BOTH have to follow the playhead. The
    // point of this test stands — the tray ROOT is still not a subscriber.
    expect(__playbackClockListenerCount(), 'the root must not be a clock subscriber').toBe(3);
  });

  it('the tray reads the playhead synchronously, and the buffer only on progress', () => {
    const source = readFileSync('src/content/ui/PlayerBar.tsx', 'utf-8');
    // The buffer used to sync on every playback frame ().
    expect(source, 'no per-frame setState from the seek bar').not.toContain('timeupdate');
    // The ±10 s buttons read the clock without subscribing to it.
    expect(source).toContain('readPlaybackTimeMs()');
    // Only the two leaves subscribe: SeekBar and TimeReadout.
    expect(source.split('usePlaybackTimeMs(')).toHaveLength(3);
  });

  it('the clock still drives the leaves', () => {
    render(<PlayerBar {...barProps()} />);
    // The elapsed reading is the one that follows the playhead (the total one
    // shows the duration); both are plain readings now, not a toggle button.
    const elapsed = () => document.querySelector('[data-kvl-time="elapsed"]')!.textContent;
    act(() => __publishPlaybackTimeForTests(3_725_000));
    expect(elapsed(), 'the leaf re-rendered with the tick').toContain('1:02:05');
    act(() => __publishPlaybackTimeForTests(62_000));
    expect(elapsed()).toContain('1:02');
  });
});

describe('PR #173 · one shared, coalesced observer', () => {
  it('PlayerBar and the skip pill share the ONE observer, and teardown disconnects it', () => {
    const bar = render(<PlayerBar {...barProps()} />);
    const pill = render(<PlayerSkipPrompt visible popupOpen={false} barHeightPx={64} />);
    const shared = __sharedDomObserver();
    expect(shared, 'one observer for the whole chrome, not one per watcher').not.toBeNull();
    bar.unmount();
    pill.unmount();
    expect(__sharedDomObserver(), 'the last unsubscribe disconnects it').toBeNull();
  });

  it('the skip pill re-resolves when Netflix mounts its button', async () => {
    render(<PlayerSkipPrompt visible popupOpen={false} barHeightPx={64} />);
    expect(document.querySelector('[data-kvl-skip-prompt]')).toBeNull();
    const button = document.createElement('button');
    button.setAttribute('data-uia', 'player-skip-intro');
    button.textContent = 'Saltar intro';
    document.body.appendChild(button);
    await expect.poll(
      () => !!document.querySelector('[data-kvl-skip-prompt]'),
      { timeout: 3_000 },
    ).toBe(true);
  });

  it('no watcher ever subscribes text mutations, and consumers build no observer of their own', () => {
    for (const file of [
      'src/content/ui/dom-observer.ts',
      'src/content/ui/PlayerBar.tsx',
      'src/content/ui/PlayerSkipPrompt.tsx',
    ]) {
      const source = readFileSync(file, 'utf-8');
      expect(source, `${file}: text mutations are the 10 Hz render`).not.toContain('characterData');
      if (file !== 'src/content/ui/dom-observer.ts') {
        expect(source, `${file}: no private observer`).not.toContain('new MutationObserver');
      }
    }
    expect(readFileSync('src/content/ui/dom-observer.ts', 'utf-8').split('new MutationObserver')).toHaveLength(2);
  });
});

describe('PR #173 · the episode catalog stops walking the whole cache', () => {
  it('a film answers null in ONE read — the other video nodes are never touched', () => {
    const reads: string[] = [];
    const videos: Record<string, unknown> = {
      '80000002': { summary: { $type: 'atom', value: { id: 80000002, type: 'movie', runtime: 6000 } } },
    };
    for (let i = 0; i < 3000; i += 1) {
      const key = `7000${String(i).padStart(4, '0')}`;
      Object.defineProperty(videos, key, {
        enumerable: true,
        get: () => {
          reads.push(key);
          return { summary: { $type: 'atom', value: { id: Number(key), type: 'episode', seasonId: 9001, seriesId: 7, episodeNumber: (i % 8) + 1 } } };
        },
      });
    }
    const catalog = extractNetflixEpisodesCatalog({ netflix: { falcorCache: { videos } } }, '80000002');
    expect(catalog, 'a film has no catalog').toBeNull();
    expect(reads, 'the film exit costs the current node, nothing else').toHaveLength(0);
  });

  it('the videos walk is capped: a 700-video cache yields 600 episodes', () => {
    const videos: Record<string, unknown> = {};
    for (let i = 1; i <= 700; i += 1) {
      videos[`8000${String(i).padStart(4, '0')}`] = {
        summary: { $type: 'atom', value: { id: 80000000 + i, type: 'episode', title: `Ep ${i}`, seasonId: 9001, seriesId: 7, episodeNumber: i } },
      };
    }
    const catalog = extractNetflixEpisodesCatalog({ netflix: { falcorCache: { videos } } });
    expect(catalog?.seasons[0].episodes.length, 'the key cap, not the whole cache').toBe(600);
    expect(catalog?.seasons[0].episodes.some((episode) => episode.title === 'Ep 700')).toBe(false);
    expect(catalog?.seasons[0].episodes.some((episode) => episode.title === 'Ep 600')).toBe(true);
  });
});

describe('PR #173 · nothing over the DRM video blurs or pings', () => {
  const OVERLAY_FILES = [
    'src/content/ui/PlayerBar.tsx',
    'src/content/ui/PlayerTopBar.tsx',
    'src/content/ui/StudyBadges.tsx',
    'src/content/ui/PlayerSkipPrompt.tsx',
    'src/content/ui/PlayerTrackPopover.tsx',
    'src/content/ui/PlayerEpisodesPopover.tsx',
    'src/content/ui/StudyBar.tsx',
    'src/content/ui/SubtitleOverlay.tsx',
    'src/content/ui/WordPopover.tsx',
    'src/content/ui/App.tsx',
    'src/content/ui/CaptureOverlay.tsx',
    'src/content/ui/language-mismatch.tsx',
  ];

  it('the overlay sources carry no backdrop-filter and no infinite ping', () => {
    for (const file of OVERLAY_FILES) {
      const source = readFileSync(file, 'utf-8');
      expect(source, `${file}: backdrop-blur`).not.toContain('backdrop-blur');
      expect(source, `${file}: backdropFilter`).not.toContain('backdropFilter');
      expect(source, `${file}: WebkitBackdropFilter`).not.toContain('WebkitBackdropFilter');
      expect(source, `${file}: animate-ping`).not.toContain('animate-ping');
    }
  });

  it('the read while the line plays is a static dot, not an animation', () => {
    const source = readFileSync('src/content/ui/StudyBadges.tsx', 'utf-8');
    expect(source).toContain('rounded-full bg-emerald-400');
    expect(source).not.toContain('animation-duration');
  });
});
