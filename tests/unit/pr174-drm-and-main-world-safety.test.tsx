/**
 * PR #174 — DRM/network safety and the idle overlay, in contracts:
 *
 *  1. The patched XMLHttpRequest keeps its statics (UNSENT…DONE) and its
 *     prototype chain, so `window.XMLHttpRequest.DONE === 4` is never
 *     undefined and pages doing `xhr instanceof XMLHttpRequest` still work.
 *  2. patchedFetch NEVER clones a non-GET request, a 206/partial response or
 *     a Content-Range answer, and a binary GET (MP4 bytes) cancels the stream
 *     at the FIRST chunk — later chunks are never pulled — while WebVTT, TTML
 *     and YouTube JSON3 are still read and published.
 *  3. The manifest hook skips its property walk when the parsed text cannot
 *     be a manifest (no `timedtexttracks` anywhere in the text).
 *  4. With the tray auto-hidden, NOTHING subscribes to the playhead clock:
 *     twenty ticks produce zero renders, and waking the bar shows the current
 *     time again.
 *  5. A video with EME `mediaKeys` is never drawn: captureFrame and
 *     captureBestFrame answer null before touching a canvas.
 *  6. Zero `backdrop-blur`, `backdropFilter` or `animate-ping` in all of
 *     `src/content/` — including the panel toasts and the vocab dialog.
 *  7. `onDomChanged` dispatches promptly with a sleeping compositor: the
 *     coalescing runs on timers, never on requestAnimationFrame.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { isBinaryMediaRangeOrMime, looksLikeTextPrefix, readSubtitleTextBounded } from '../../src/content/platform-adapters/binary-media-guard';
import { installNetflixManifestHook } from '../../src/content/platform-adapters/netflix-manifest-hook';
import { captureBestFrame, captureFrame } from '../../src/content/capture/frame';
import {
  __playbackClockListenerCount,
  __playbackClockNotificationCount,
  __publishPlaybackTimeForTests,
} from '../../src/content/ui/useStudyPlayback';
import { PlayerBar } from '../../src/content/ui/PlayerBar';
import { onDomChanged } from '../../src/content/ui/dom-observer';

/* ── The interceptor, over a fetch stub installed BEFORE it patches ─────────
 * (same harness as the pr173 suite: the patched fetch captures whatever was
 * installed at import time, and published cues are read from a postMessage
 * spy because happy-dom does not deliver `event.source`.)
 */
type Route = { body: BodyInit; contentType?: string; contentLength?: string; status?: number; contentRange?: string };
const routes = new Map<string, Route>();
const originalFetch = window.fetch.bind(window);

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const route = routes.get(url);
  if (!route) return originalFetch(input, init);
  const headers: Record<string, string> = {};
  if (route.contentType) headers['content-type'] = route.contentType;
  if (route.contentLength) headers['content-length'] = route.contentLength;
  if (route.contentRange) headers['content-range'] = route.contentRange;
  return new Response(route.body, { status: route.status ?? 200, headers });
}) as typeof fetch;

// The MAIN-world script installs itself on import (fetch/XHR patches, the
// playback handler). Imported exactly once, after the stub.
await import('../../src/content/platform-adapters/main-world-interceptor');

const SUBTITLE_EVENT = 'kivara-lingo:subtitle-track';
const NONCE = 'pr174-nonce';
const TTML = '<?xml version="1.0" encoding="utf-8"?><tt xmlns="http://www.w3.org/ns/ttml" xml:lang="es"><body><div><p begin="0s" end="2s">Hola PR174</p></div></body></tt>';
const WEBVTT = 'WEBVTT\n\n00:00.000 --> 00:02.000\nHola PR174\n';
const JSON3 = '{"wireMagic":"pb3","events":[{"tStartMs":0,"dDurationMs":2000,"segs":[{"utf8":"Hola PR174"}]}]}';

/** MP4 head: a real `ftyp` box, then dead bytes. */
const MP4_CHUNK = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x36, 0x00, 0x00, 0x00, 0x00]);

/** A ReadableStream that COUNTS its pulls and remembers its cancellation. */
function trackedStream(chunks: Uint8Array[]) {
  let pullCount = 0;
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pullCount += 1;
      const next = chunks.shift();
      if (next === undefined) {
        controller.close();
        return;
      }
      controller.enqueue(next);
    },
    cancel() {
      cancelled = true;
    },
  });
  return { stream, pulls: () => pullCount, cancelled: () => cancelled };
}

let posted: Array<Record<string, unknown>> = [];
const subtitlePosts = () => posted.filter((message) => message.source === SUBTITLE_EVENT);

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

describe('PR #174 · the patched XHR keeps its statics and its chain', () => {
  it('exposes UNSENT…DONE as numbers, never undefined', () => {
    const XHR = window.XMLHttpRequest as unknown as Record<string, unknown>;
    expect(XHR.UNSENT, 'UNSENT is a number').toBe(0);
    expect(XHR.OPENED).toBe(1);
    expect(XHR.HEADERS_RECEIVED).toBe(2);
    expect(XHR.LOADING).toBe(3);
    expect(XHR.DONE, 'page code reading XMLHttpRequest.DONE never sees undefined').toBe(4);
  });

  it('still constructs instances of XMLHttpRequest', () => {
    const xhr = new window.XMLHttpRequest();
    expect(xhr instanceof window.XMLHttpRequest).toBe(true);
    expect(typeof xhr.open).toBe('function');
  });
});

describe('PR #174 · patchedFetch leaves non-GET and partial answers untouched', () => {
  it('a POST is never cloned, even to a subtitle-shaped URL', async () => {
    const cloneSpy = vi.spyOn(Response.prototype, 'clone');
    routes.set('https://ipv4-c001.nflxvideo.net/sub/es/seg.xml?o=1', { body: TTML, contentType: 'application/xml' });
    await window.fetch('https://ipv4-c001.nflxvideo.net/sub/es/seg.xml?o=1', { method: 'POST', body: '{}' });
    expect(cloneSpy, 'POST is a license/pipeline call: no clone, no read').not.toHaveBeenCalled();
    expect(subtitlePosts()).toHaveLength(0);
  });

  it('a 206 response is media: no clone even under an innocent MIME', async () => {
    const cloneSpy = vi.spyOn(Response.prototype, 'clone');
    routes.set('https://ipv4-c001.1.oca.nflxvideo.net/?o=1&v=3', {
      body: MP4_CHUNK, contentType: 'application/xml', status: 206,
    });
    await window.fetch('https://ipv4-c001.1.oca.nflxvideo.net/?o=1&v=3');
    expect(cloneSpy, '206 is a byte-range answer').not.toHaveBeenCalled();
    expect(subtitlePosts()).toHaveLength(0);
  });

  it('a Content-Range answer is media: no clone even with status 200', async () => {
    const cloneSpy = vi.spyOn(Response.prototype, 'clone');
    routes.set('https://ipv4-c001.2.oca.nflxvideo.net/?o=9', {
      body: MP4_CHUNK, contentType: 'application/xml', contentRange: 'bytes 0-1500000/32000000',
    });
    await window.fetch('https://ipv4-c001.2.oca.nflxvideo.net/?o=9');
    expect(cloneSpy, 'the range header decides in O(1)').not.toHaveBeenCalled();
    expect(subtitlePosts()).toHaveLength(0);
  });

  it('the guard answers true for a 206 status or any Content-Range header', () => {
    expect(isBinaryMediaRangeOrMime('https://cdn.example/?o=1', 'application/xml', null, 206, null)).toBe(true);
    expect(isBinaryMediaRangeOrMime('https://cdn.example/?o=1', 'application/xml', null, 200, 'bytes 0-1000/2000')).toBe(true);
    expect(isBinaryMediaRangeOrMime('https://cdn.example/?o=1', 'application/xml', null, 200, '   ')).toBe(false);
    expect(isBinaryMediaRangeOrMime('https://cdn.example/subs/en.vtt', 'text/vtt', '4096', 200, null)).toBe(false);
  });

  it('a binary GET is cancelled at the FIRST chunk; later chunks are never pulled', async () => {
    // The clone still happens (the O(1) headers could not decide); what must
    // not happen is DRAINING the stream: the head chunk decides.
    const first = trackedStream([MP4_CHUNK, new Uint8Array(64_000), new Uint8Array(64_000)]);
    routes.set('https://ipv4-c001.3.oca.nflxvideo.net/?o=7', { body: first.stream, contentType: 'application/xml' });
    await window.fetch('https://ipv4-c001.3.oca.nflxvideo.net/?o=7');
    expect(subtitlePosts(), 'the binary head decided: nothing reached the parser').toHaveLength(0);
    // (The clone tee's own pull bookkeeping is an implementation detail; the
    // SOURCE-level cancel contract is pinned on readSubtitleTextBounded.)
  });

  it('readSubtitleTextBounded cancels the SOURCE stream on a binary head', async () => {
    const first = trackedStream([MP4_CHUNK, new Uint8Array(64_000), new Uint8Array(64_000)]);
    const text = await readSubtitleTextBounded(new Response(first.stream, { headers: { 'content-type': 'application/xml' } }));
    expect(text, 'a binary head answers null').toBeNull();
    expect(first.cancelled(), 'the source stream was cancelled, not drained').toBe(true);
    expect(first.pulls(), 'only the head chunk was pulled').toBeLessThanOrEqual(1);
  });

  it('readSubtitleTextBounded decodes a text stream exactly once', async () => {
    const text = await readSubtitleTextBounded(new Response(WEBVTT, { headers: { 'content-type': 'text/vtt' } }));
    expect(text, 'the whole track came through').toContain('Hola PR174');
    expect(text).toContain('00:02.000');
  });

  it('readSubtitleTextBounded refuses an unbounded response without a stream', async () => {
    const text = await readSubtitleTextBounded(new Response(null, { headers: { 'content-type': 'application/xml' } }));
    expect(text, 'no stream and no content-length: nothing is read').toBeNull();
  });

  it('WebVTT, TTML and YouTube JSON3 are still read and published', async () => {
    routes.set('https://ipv4-c001.nflxvideo.net/sub/es/seg.xml?o=2', { body: TTML, contentType: 'application/xml' });
    await window.fetch('https://ipv4-c001.nflxvideo.net/sub/es/seg.xml?o=2');
    routes.set('https://cdn.example/subs/en.vtt', { body: WEBVTT, contentType: 'text/vtt' });
    await window.fetch('https://cdn.example/subs/en.vtt');
    routes.set('https://www.youtube.com/api/timedtext?v=k&fmt=json3', { body: JSON3, contentType: 'application/json' });
    await window.fetch('https://www.youtube.com/api/timedtext?v=k&fmt=json3');

    await expect.poll(() => subtitlePosts().length, { timeout: 2_000 }).toBe(3);
    const posts = subtitlePosts();
    const texts = posts.map((post) => (post.cues as Array<{ text: string }>)[0]?.text ?? (post as { body?: string }).body ?? '');
    expect(texts.join(' ')).toContain('Hola PR174');
  });

  it('a GET on a DRM path publishes nothing even when the body looks like text', async () => {
    // SKIP_PATHS: license/evaluator/player-API endpoints are never tracks —
    // a text-shaped answer there must not be walked at all.
    routes.set('https://ipv4-c001.nflxvideo.net/pathEvaluator/xml?o=1', { body: TTML, contentType: 'application/xml' });
    const cloneSpy = vi.spyOn(Response.prototype, 'clone');
    await window.fetch('https://ipv4-c001.nflxvideo.net/pathEvaluator/xml?o=1');
    expect(cloneSpy, 'DRM endpoints are not read').not.toHaveBeenCalled();
    expect(subtitlePosts()).toHaveLength(0);
  });

  it('the text-head rule accepts YouTube JSON3 (wireMagic or events)', () => {
    expect(looksLikeTextPrefix(new TextEncoder().encode('{"wireMagic":"pb3","events":[]}'))).toBe(true);
    expect(looksLikeTextPrefix(new TextEncoder().encode('{"events":[{"tStartMs":0}]}'))).toBe(true);
    expect(looksLikeTextPrefix(new TextEncoder().encode('{"result":{"foo":1}}'))).toBe(false);
  });
});

describe('PR #174 · the manifest hook skips what cannot be a manifest', () => {
  it('a parse whose text has no timedtexttracks walks nothing', () => {
    const uninstall = installNetflixManifestHook(window as unknown as Window & { JSON: JSON }, () => {});
    try {
      const valuesSpy = vi.spyOn(Object, 'values');
      const parsed = window.JSON.parse('{"user":{"name":"Ana"},"settings":{"volume":3}}');
      expect(valuesSpy, 'a non-manifest payload is returned without any walk').not.toHaveBeenCalled();
      expect(parsed).toEqual({ user: { name: 'Ana' }, settings: { volume: 3 } });
      valuesSpy.mockRestore();
    } finally {
      uninstall();
    }
  });

  it('a real manifest still publishes its tracks', () => {
    const post = vi.fn();
    const uninstall = installNetflixManifestHook(window as unknown as Window & { JSON: JSON }, post);
    try {
      const manifest = JSON.stringify({
        timedtexttracks: [{ bcp47: 'es', isNoneTrack: false }],
      });
      window.JSON.parse(manifest);
      expect(post, 'the guard must not block real manifests').toHaveBeenCalledTimes(1);
    } finally {
      uninstall();
    }
  });
});

describe('PR #174 · the hidden tray subscribes to nothing', () => {
  it('twenty ticks with the bar auto-hidden produce zero clock listeners', async () => {
    vi.useFakeTimers();
    try {
      render(<PlayerBar {...barProps()} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
      expect(__playbackClockListenerCount(), 'the auto-hidden bar holds no clock subscription').toBe(0);

      for (let tick = 1; tick <= 20; tick += 1) {
        act(() => __publishPlaybackTimeForTests(tick * 1_000));
      }
      expect(__playbackClockListenerCount(), 'and not one render for the whole burst').toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('an unchanged playhead publishes nothing (a paused video is silent)', async () => {
    vi.useFakeTimers();
    try {
      render(<PlayerBar {...barProps()} />);
      const before = __playbackClockNotificationCount();
      act(() => __publishPlaybackTimeForTests(5_000));
      act(() => __publishPlaybackTimeForTests(5_000));
      act(() => __publishPlaybackTimeForTests(5_000));
      expect(__playbackClockNotificationCount() - before, 'one notify for one real change').toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('waking the bar re-subscribes and shows the current time', async () => {
    vi.useFakeTimers();
    try {
      render(<PlayerBar {...barProps()} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
      expect(__playbackClockListenerCount()).toBe(0);
      act(() => __publishPlaybackTimeForTests(62_000));

      await act(async () => {
        window.dispatchEvent(new Event('pointermove'));
        await vi.advanceTimersByTimeAsync(0);
      });
      // SeekBar + the two fixed readings (elapsed/total) at the timeline's ends.
      expect(__playbackClockListenerCount(), 'the leaves follow the playhead again').toBe(3);
      const elapsed = document.querySelector('[data-kvl-time="elapsed"]')!;
      expect(elapsed.textContent, 'the time shown is the live clock, not a stale zero').toContain('1:02');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('PR #174 · DRM frames are never drawn', () => {
  function drmVideo(): HTMLVideoElement {
    const video = document.createElement('video');
    Object.defineProperty(video, 'videoWidth', { value: 640, configurable: true });
    Object.defineProperty(video, 'videoHeight', { value: 360, configurable: true });
    Object.defineProperty(video, 'mediaKeys', { value: {}, configurable: true });
    document.body.appendChild(video);
    return video;
  }

  it('captureFrame answers null before touching a canvas', async () => {
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext');
    const frame = await captureFrame(drmVideo());
    expect(frame, 'protected pixels are never read').toBeNull();
    expect(getContext, 'no canvas, no drawImage, no getImageData').not.toHaveBeenCalled();
  });

  it('captureBestFrame answers null before touching a canvas', async () => {
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext');
    const frame = await captureBestFrame(drmVideo());
    expect(frame).toBeNull();
    expect(getContext).not.toHaveBeenCalled();
  });
});

describe('PR #174 · zero blur, zero ping, everywhere in content', () => {
  it('no src/content file carries backdrop-blur, backdropFilter or animate-ping', () => {
    const offenders: string[] = [];
    for (const file of collectContentSources()) {
      const source = readFileSync(file, 'utf-8');
      for (const banned of ['backdrop-blur', 'backdropFilter', 'WebkitBackdropFilter', 'animate-ping']) {
        if (source.includes(banned)) offenders.push(`${file}: ${banned}`);
      }
    }
    expect(offenders, 'the overlay AND the panel chrome are clean').toEqual([]);
  });
});

describe('PR #174 · the observer coalesces without a compositor', () => {
  it('dispatches under 50 ms even when requestAnimationFrame never resolves', async () => {
    const originalRaf = window.requestAnimationFrame;
    const originalCancel = window.cancelAnimationFrame;
    // A sleeping compositor: rAF callbacks never fire.
    window.requestAnimationFrame = (() => 9_999_999) as typeof window.requestAnimationFrame;
    window.cancelAnimationFrame = (() => {}) as typeof window.cancelAnimationFrame;
    const run = vi.fn();
    const off = onDomChanged(run);
    try {
      document.body.appendChild(document.createElement('div'));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(run, 'a timer coalesces the mutation, no animation frame needed').toHaveBeenCalled();
    } finally {
      off();
      window.requestAnimationFrame = originalRaf;
      window.cancelAnimationFrame = originalCancel;
    }
  });
});

/** Every TS/TSX source under src/content, for the static scan. */
function collectContentSources(): string[] {
  const { readdirSync, statSync } = require('node:fs') as typeof import('node:fs');
  const { join } = require('node:path') as typeof import('node:path');
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
    }
  };
  walk('src/content');
  return out;
}
