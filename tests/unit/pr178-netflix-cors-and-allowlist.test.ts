/**
 * PR #178 — Netflix CORS reality, in contracts:
 *
 *  Real Netflix (`netflix.com` → `*.oca.nflxvideo.net`) does not expose
 *  `Content-Range`/`Content-Length`: reading them from an XHR logs
 *  `Refused to get unsafe header` and answers null. With the header guard
 *  blind, the blind `nflxvideo.net?o=` matcher kept cloning progressive MSE
 *  streams (on /browse trailers too) and blocked the Cadmium boot.
 *
 *  1. OFF `/watch` the interceptor is inert: zero clones, zero header reads,
 *     and the JSON.parse manifest hook neither fetches nor publishes previews.
 *  2. ON `/watch`, an Open Connect segment (`text/plain`, no exposed headers)
 *     is NEVER cloned.
 *  3. The patched XHR never reads the unsafe headers, and reusing one instance
 *     for a later POST forgets the previous GET.
 *  4. A `?o=` URL the manifest named IS intercepted and published (its cues
 *     reach the bus), and an explicit text MIME on the CDN is also accepted —
 *     while media MIMEs there never are.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/* ── The fetch stub goes in BEFORE the interceptor patches window.fetch ─────
 * The patched fetch captures whatever was installed at import time; the
 * routes below answer by URL. A counter records every network hit so the
 * "manifest hook must not fetch on /browse" contract is observable.
 */
type Route = { body: BodyInit; contentType?: string; status?: number; contentRange?: string };
const routes = new Map<string, Route>();
const networkHits = vi.fn();

const originalFetch = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  networkHits(url);
  const route = routes.get(url);
  if (!route) return originalFetch(input);
  const headers: Record<string, string> = {};
  if (route.contentType) headers['content-type'] = route.contentType;
  if (route.contentRange) headers['content-range'] = route.contentRange;
  return new Response(route.body, { status: route.status ?? 200, headers });
}) as typeof fetch;

// The manifest hook installs itself only on a Netflix origin (checked at
// import): the location must already be a Netflix WATCH route here. The other
// tests move it freely afterwards — the interceptor reads it live.
Object.defineProperty(window, 'location', {
  configurable: true,
  value: new URL('https://www.netflix.com/watch/80057281'),
});
await import('../../src/content/platform-adapters/main-world-interceptor');

const SUBTITLE_EVENT = 'kivara-lingo:subtitle-track';
const MANIFEST_EVENT = 'kivara-lingo:netflix-manifest';
const NONCE = 'pr178-nonce';
const TTML = '<?xml version="1.0" encoding="utf-8"?><tt xmlns="http://www.w3.org/ns/ttml" xml:lang="es"><body><div><p begin="0s" end="2s">Hola PR178</p></div></body></tt>';
const CDN_SEGMENT = 'https://ipv4-c001.1.oca.nflxvideo.net/?o=1&v=3';
const CDN_TRACK = 'https://ipv4-c001.1.oca.nflxvideo.net/?o=1&v=99';

let posted: Array<Record<string, unknown>> = [];
const postsOf = (source: string) => posted.filter((message) => message.source === source);

/** Point `window.location` at a Netflix route (both fetches read it live). */
function atNetflix(path: string): void {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: new URL(`https://www.netflix.com${path}`),
  });
}

beforeEach(() => {
  posted = [];
  routes.clear();
  networkHits.mockClear();
  document.documentElement.setAttribute('data-kivara-nonce', NONCE);
  vi.spyOn(window, 'postMessage').mockImplementation((message: unknown) => {
    posted.push(message as Record<string, unknown>);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PR #178 · inert off the watch route', () => {
  it('a /browse fetch is never cloned — the trailer segment does not exist for us', async () => {
    atNetflix('/browse');
    const cloneSpy = vi.spyOn(Response.prototype, 'clone');
    routes.set(CDN_SEGMENT, { body: new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]), contentType: 'text/plain' });
    await window.fetch(CDN_SEGMENT);
    expect(cloneSpy, 'zero clones on /browse').not.toHaveBeenCalled();
    expect(postsOf(SUBTITLE_EVENT)).toHaveLength(0);
    expect(postsOf(MANIFEST_EVENT)).toHaveLength(0);
  });

  it('the JSON.parse manifest hook neither fetches nor publishes a /browse preview', async () => {
    atNetflix('/browse');
    networkHits.mockClear();
    window.JSON.parse(JSON.stringify({
      result: {
        timedtexttracks: [
          { bcp47: 'es', ttDownload: [{ url: 'https://nflxvideo.net/sub/es/preview.xml' }] },
        ],
      },
    }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(networkHits, 'no auxiliary download for a trailer preview').not.toHaveBeenCalled();
    expect(postsOf(MANIFEST_EVENT), 'and nothing published to the bus').toHaveLength(0);
  });

  it('an XHR opened on /browse is not registered', () => {
    atNetflix('/browse');
    const xhr = new window.XMLHttpRequest();
    expect(() => xhr.open('GET', CDN_TRACK)).not.toThrow();
    // No load handler work is observable directly; the contract is that the
    // GET never becomes an interception target — a registered URL would show
    // up in the bus the moment a subtitle body arrives.
    const body = new TextEncoder().encode(TTML);
    const buffer = new ArrayBuffer(body.length);
    new Uint8Array(buffer).set(body);
    Object.defineProperty(xhr, 'responseType', { value: 'arraybuffer', configurable: true });
    Object.defineProperty(xhr, 'response', { value: buffer, configurable: true });
    (xhr as unknown as { getResponseHeader: (name: string) => string | null }).getResponseHeader = () => 'application/xml';
    xhr.dispatchEvent(new Event('load'));
    expect(postsOf(SUBTITLE_EVENT), 'no reads for /browse XHRs').toHaveLength(0);
  });
});

describe('PR #178 · an Open Connect segment on /watch is never read', () => {
  it('a text/plain ?o= URL with no exposed headers answers untouched', async () => {
    atNetflix('/watch/80057281');
    const cloneSpy = vi.spyOn(Response.prototype, 'clone');
    routes.set(CDN_SEGMENT, {
      body: new Uint8Array(1024), contentType: 'text/plain',
    });
    await window.fetch(CDN_SEGMENT);
    expect(cloneSpy, 'the blind ?o= matcher is gone: 0 clones').not.toHaveBeenCalled();
    expect(postsOf(SUBTITLE_EVENT)).toHaveLength(0);
  });

  it('a media MIME or an absent MIME on the CDN also answers untouched', async () => {
    atNetflix('/watch/80057281');
    const cloneSpy = vi.spyOn(Response.prototype, 'clone');
    routes.set('https://ipv4-c002.oca.nflxvideo.net/?o=7', { body: new Uint8Array(64), contentType: 'application/octet-stream' });
    await window.fetch('https://ipv4-c002.oca.nflxvideo.net/?o=7');
    routes.set('https://ipv4-c003.oca.nflxvideo.net/?o=8', { body: new Uint8Array(64) });
    await window.fetch('https://ipv4-c003.oca.nflxvideo.net/?o=8');
    expect(cloneSpy).not.toHaveBeenCalled();
    expect(postsOf(SUBTITLE_EVENT)).toHaveLength(0);
  });
});

describe('PR #178 · the patched XHR reads no unsafe headers', () => {
  function stubXhr(url: string, options: { status?: number; contentType?: string | null; body?: ArrayBuffer }) {
    const xhr = new window.XMLHttpRequest();
    xhr.open('GET', url);
    const headerReads: string[] = [];
    Object.defineProperty(xhr, 'status', { value: options.status ?? 200, configurable: true });
    Object.defineProperty(xhr, 'responseType', { value: 'arraybuffer', configurable: true });
    Object.defineProperty(xhr, 'response', { value: options.body, configurable: true });
    (xhr as unknown as { getResponseHeader: (name: string) => string | null }).getResponseHeader = (name: string) => {
      headerReads.push(name.toLowerCase());
      if (name.toLowerCase() === 'content-type') return options.contentType ?? null;
      return null;
    };
    return { xhr, headerReads };
  }

  it('never asks for content-range or content-length', () => {
    atNetflix('/watch/80057281');
    const body = new TextEncoder().encode(TTML);
    const buffer = new ArrayBuffer(body.length);
    new Uint8Array(buffer).set(body);
    const { xhr, headerReads } = stubXhr(CDN_TRACK, { contentType: 'video/mp4', body: buffer });
    xhr.dispatchEvent(new Event('load'));
    expect(headerReads, 'only the CORS-safelisted content-type is read')
      .not.toContain('content-range');
    expect(headerReads).not.toContain('content-length');
  });

  it('a 206 answers without reading even the content-type', () => {
    atNetflix('/watch/80057281');
    const { xhr, headerReads } = stubXhr(CDN_SEGMENT, { status: 206, contentType: 'video/mp4' });
    xhr.dispatchEvent(new Event('load'));
    expect(headerReads, 'status alone decided').toEqual([]);
    expect(postsOf(SUBTITLE_EVENT)).toHaveLength(0);
  });

  it('a reused instance forgets the previous GET when it opens a POST', () => {
    atNetflix('/watch/80057281');
    const { xhr } = stubXhr(CDN_TRACK, { contentType: 'application/xml', body: new ArrayBuffer(8) });
    // Same instance, now a license POST: interceptUrl must be cleared first.
    xhr.open('POST', 'https://www.netflix.com/nq/msl_v1/cadmium/pbo_licenses/1');
    const body = new TextEncoder().encode(TTML);
    const buffer = new ArrayBuffer(body.length);
    new Uint8Array(buffer).set(body);
    Object.defineProperty(xhr, 'response', { value: buffer, configurable: true });
    xhr.dispatchEvent(new Event('load'));
    expect(postsOf(SUBTITLE_EVENT), 'the POST response is never read').toHaveLength(0);
  });
});

describe('PR #178 · the manifest allowlist is what the CDN answers', () => {
  it('a URL named by the manifest is intercepted and its cues published', async () => {
    atNetflix('/watch/80057281');
    // The page JSON.parses its manifest: every ttDownloadUrl is remembered.
    window.JSON.parse(JSON.stringify({
      result: {
        timedtexttracks: [
          { bcp47: 'es', ttDownload: [{ url: CDN_TRACK }] },
        ],
      },
    }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    // The CDN answers the ACTIVE track with a lying text/plain MIME.
    routes.set(CDN_TRACK, { body: TTML, contentType: 'text/plain' });
    await window.fetch(CDN_TRACK);
    await expect.poll(() => postsOf(SUBTITLE_EVENT).length, { timeout: 2_000 }).toBe(1);
    const cues = postsOf(SUBTITLE_EVENT)[0].cues as Array<{ text: string }>;
    expect(cues[0].text).toContain('Hola PR178');
  });

  it('an explicit text MIME on the CDN is accepted; /sub/ paths and extensions too', async () => {
    atNetflix('/watch/80057281');
    routes.set('https://ipv4-c004.oca.nflxvideo.net/?o=1&v=41', { body: TTML, contentType: 'application/ttml+xml' });
    await window.fetch('https://ipv4-c004.oca.nflxvideo.net/?o=1&v=41');
    routes.set('https://ipv4-c005.nflxvideo.net/sub/es/seg.xml?o=1', { body: TTML, contentType: 'application/xml' });
    await window.fetch('https://ipv4-c005.nflxvideo.net/sub/es/seg.xml?o=1');
    await expect.poll(() => postsOf(SUBTITLE_EVENT).length, { timeout: 2_000 }).toBe(2);
  });
});

/**
 * Medido en vivo (2026-12-14): en la sesión de Netflix el gancho del manifiesto
 * no ve NADA — 131 cargas grandes de `JSON.parse` y ni una con
 * `timedtexttracks`/`ttDownload*` — así que la lista blanca se quedaba vacía y
 * la respuesta del CDN (215 KB de TTML, 200 `text/xml`) no se leía: la app se
 * quedaba sin cues mientras los subtítulos de Netflix sí se pintaban.
 *
 * La URL firmada SÍ está: `session.getTimedTextTrack()` es el descriptor
 * público (11 claves, ninguna URL), pero el playgraph trae `hydrated: true` con
 * `urls: [{ cdnId, url }]` — TRES CDNs. La sincronización tiene que recordarlas.
 */
describe('2026-12-14 · el playgraph alimenta la lista blanca cuando el manifiesto no llega', () => {
  const PLAYBACK_CMD = 'kivara-lingo:playback';
  const PLAYGRAPH_CDN = 'https://ipv4-c010-bog001.1.oca.nflxvideo.net/?o=1&v=296&e=1797316496&t=FIRMADO';

  /** Descriptor público sin URL + playgraph hidratado con la URL firmada. */
  function stubNetflixSession(urls: string[]): void {
    const descriptor = {
      trackId: 'T:2:1;1;en;0;0;0;0;',
      bcp47: 'en',
      displayName: 'Inglés',
      trackType: 'ASSISTIVE',
      rawTrackType: 'CLOSEDCAPTIONS',
      isNoneTrack: false,
      isForcedNarrative: false,
      isImageBased: false,
    };
    const session = {
      // `netflixSessionPlayer()` only accepts a session with a real `seek`.
      seek: () => undefined,
      getCurrentTime: () => 0,
      getTimedTextTrackList: () => [descriptor],
      getTimedTextTrack: () => descriptor,
      setTimedTextTrack: () => undefined,
      playgraphManager: {
        playbackStrategy: {
          segmentManager: {
            currSession: {
              player: {
                playback: {
                  tracks: {
                    timedTextTrack: {
                      ...descriptor,
                      hydrated: true,
                      downloadableId: '1878521154',
                      urls: urls.map((url, index) => ({ cdnId: 67484 + index, url })),
                    },
                  },
                },
              },
            },
          },
        },
      },
    };
    (window as unknown as { netflix: unknown }).netflix = {
      appContext: {
        state: {
          playerApp: {
            getAPI: () => ({
              videoPlayer: {
                getAllPlayerSessionIds: () => ['s1'],
                getVideoPlayerBySessionId: () => session,
              },
            }),
          },
        },
      },
    };
  }

  /** El comando que manda el mundo aislado al pedir la sincronización. */
  function pedirSincronizacion(tracks: unknown[]): void {
    window.dispatchEvent(new MessageEvent('message', {
      data: { source: PLAYBACK_CMD, cmd: 'subtitles', action: 'syncManifest', id: 'pr178-sync', tracks, nonce: NONCE },
      source: window,
    }));
  }

  it('una URL del playgraph hace legible la respuesta `?o=` del CDN (sin extensión de subtítulo)', async () => {
    atNetflix('/watch/80057281');
    stubNetflixSession([PLAYGRAPH_CDN]);
    // El descriptor público no trae URL: es el camino muerto, como en la realidad.
    pedirSincronizacion([{ trackId: 'T:2:1;1;en;0;0;0;0;', bcp47: 'en' }]);
    await new Promise((resolve) => setTimeout(resolve, 30));
    // El CDN responde con un MIME que miente, como hace Open Connect.
    routes.set(PLAYGRAPH_CDN, { body: TTML, contentType: 'text/plain' });
    await window.fetch(PLAYGRAPH_CDN);
    await expect.poll(() => postsOf(SUBTITLE_EVENT).length, { timeout: 2_000 }).toBe(1);
    const cues = postsOf(SUBTITLE_EVENT)[0].cues as Array<{ text: string }>;
    expect(cues[0].text).toContain('Hola PR178');
  });

  /**
   * Y el caso que de verdad cierra el hueco: medido en vivo el 2026-12-14, con
   * la tapa de Netflix pintando texto, la red mostraba CERO peticiones a las
   * URLs del playgraph — el reproductor no pide el TTML desde la página, así que
   * capturar su respuesta era imposible. La app lo descarga por su cuenta.
   */
  it('descarga la fuente por su cuenta cuando el reproductor no pide el TTML', async () => {
    atNetflix('/watch/80057281');
    networkHits.mockClear();
    stubNetflixSession([PLAYGRAPH_CDN]);
    routes.set(PLAYGRAPH_CDN, { body: TTML, contentType: 'text/xml' });
    pedirSincronizacion([{ trackId: 'T:2:1;1;en;0;0;0;0;', bcp47: 'en' }]);
    // Nadie más pide esa URL: la descarga la app y publica las cues.
    await expect.poll(() => postsOf(SUBTITLE_EVENT).length, { timeout: 2_000 }).toBe(1);
    expect(networkHits, 'la descarga la hizo nuestra app').toHaveBeenCalledWith(PLAYGRAPH_CDN);
    const evento = postsOf(SUBTITLE_EVENT)[0];
    expect((evento.cues as Array<{ text: string }>)[0].text).toContain('Hola PR178');
    // El idioma manda la PISTA (la app busca su fuente por el idioma que pidió).
    expect(evento.language).toBe('en');
    expect(evento.url).toBe(PLAYGRAPH_CDN);
  });
});
