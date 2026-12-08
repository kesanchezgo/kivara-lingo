/**
 * The track's language: a DECLARATION or a subtitle route, never a guess.
 *
 * Regression (measured on Netflix): the CDN URL of a perfectly English track
 * looks like
 *
 *   https://ipv4-c042-fra001-ix.1.oca.nflxvideo.net/?o=AQE-fra-token
 *
 * and the ISO 639-2 fallback used to run its regex over the WHOLE URL string.
 * `fra` matched the `-fra001-` datacentre code, so the track was labelled
 * French and the overlay raised "tu pista está en francés" for a file whose
 * TTML simply declared no `xml:lang`. Two independent holes, both closed here:
 * `xml:lang` is now read with either quote style on any container that can
 * carry it (`<tt>`, `<body>`, `<div>`), and URL inference is limited to
 * explicit query parameters and `<marker>/<lang>/` subtitle routes.
 */
import { describe, expect, it } from 'vitest';
import { detectTrackLanguage } from '../../src/content/platform-adapters/parsers';

/** A real-shaped Netflix TTML: no `xml:lang` anywhere. */
const TTML_NO_LANG = `<?xml version="1.0" encoding="utf-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:tts="http://www.w3.org/ns/ttml#styling">
  <body><div><p begin="0t" end="10000000t">All right, all right.</p></div></body>
</tt>`;

const tt = (attrs: string, inner = '<body><div/></body>') =>
  `<?xml version="1.0" encoding="utf-8"?>\n<tt ${attrs}>${inner}</tt>`;

describe('detectTrackLanguage · declared language', () => {
  it('reads xml:lang with double quotes on the tt root', () => {
    expect(detectTrackLanguage('https://cdn.example.com/x.ttml', tt('xml:lang="es"'))).toBe('es');
  });

  it('reads xml:lang with single quotes on the tt root', () => {
    expect(detectTrackLanguage('https://cdn.example.com/x.ttml', tt("xml:lang='es'"))).toBe('es');
  });

  it('reads xml:lang declared on body or div when the root has none', () => {
    expect(detectTrackLanguage('https://cdn.example.com/x.ttml', tt('', '<body xml:lang="pt-BR"><div/></body>'))).toBe('pt');
    expect(detectTrackLanguage('https://cdn.example.com/x.ttml', tt('', "<body><div xml:lang='de-AT'/></body>"))).toBe('de');
  });

  it('still lets the WebVTT header win over anything in the URL', () => {
    expect(detectTrackLanguage('https://ipv4-c042-fra001-ix.1.oca.nflxvideo.net/x.vtt', 'WEBVTT\nLanguage: en\n')).toBe('en');
  });
});

describe('detectTrackLanguage · the URL is a last resort', () => {
  it('never reads a language out of a Netflix CDN host or its opaque token', () => {
    for (const url of [
      'https://ipv4-c042-fra001-ix.1.oca.nflxvideo.net/?o=AQE-fra-token',
      'https://ipv4-c010-fra001-ix.1.oca.nflxvideo.net/t/ttml?o=AQE-fra-token',
      'https://ipv6-c003-fra001-ix.1.oca.nflxvideo.net/muxed/segment-1.dfxp?o=AQE-spa-token',
      'https://occ-0-1234-1235.1.nflxso.net/dnm/api/v6/abc/en/AAAABQ.ttml',
    ]) {
      expect(detectTrackLanguage(url, TTML_NO_LANG), url).toBeNull();
    }
  });

  it('accepts an explicit language parameter', () => {
    expect(detectTrackLanguage('https://www.youtube.com/api/timedtext?lang=en&tlang=es', '')).toBe('es');
    expect(detectTrackLanguage('https://cdn.example.com/timedtext?language=pt-BR', '')).toBe('pt');
    expect(detectTrackLanguage('https://cdn.example.com/x?locale=it', '')).toBe('it');
  });

  it('accepts a language segment inside a subtitle route', () => {
    expect(detectTrackLanguage('https://cdn.example.com/t/sub/es-419/segment-1.vtt', '')).toBe('es');
    expect(detectTrackLanguage('https://cdn.example.com/subtitles/spa/segment-1.vtt', '')).toBe('es');
    expect(detectTrackLanguage('https://cdn.example.com/subs/es/segment-1.vtt', '')).toBe('es');
  });

  it('ignores path segments that are not a subtitle route', () => {
    // `/en/` here is a folder in a stream path, not a caption route: nothing in
    // the URL says "these cues are English", so the honest answer is null.
    expect(detectTrackLanguage('https://cdn.example.com/en/movie/master.m3u8', TTML_NO_LANG)).toBeNull();
    expect(detectTrackLanguage('https://cdn.example.com/subs/segment-1.vtt', '')).toBeNull();
    expect(detectTrackLanguage('https://cdn.example.com/subs/index.m3u8', '')).toBeNull();
  });
});
