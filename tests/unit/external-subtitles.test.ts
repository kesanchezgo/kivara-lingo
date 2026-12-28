/**
 * El addon libre de subtítulos (OpenSubtitles vía Stremio) para plataformas sin
 * pista propia: mapple.fun dice «No hay subtítulos disponibles», así que las dos
 * líneas salen de aquí — sin clave y sin cuenta.
 *
 * Lo medido en la página real manda en las formas: Cinemeta responde a
 * `/catalog/{kind}/top/search=…` con metadatos (y su búsqueda es difusa, así que
 * hay que puntuar), el addon responde a `/subtitles/{kind}/{tt}[:S:E].json` con
 * entradas que traen `url`, `lang` y `subtitleFileName`, y el archivo es SRT con
 * URL directa.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearExternalSubtitleCache,
  getExternalSubtitles,
  pickSubtitle,
  resolveImdbId,
} from '../../src/background/external-subtitles';

const SRT_EN = '1\n00:00:13,333 --> 00:00:15,333\n[Agnes humming]\n\n2\n00:01:20,000 --> 00:00:22,000\nHello there.\n';
const SRT_ES = '1\n00:00:13,333 --> 00:00:15,333\n[Agnes tararea]\n\n2\n00:01:20,000 --> 00:00:22,000\nHola.\n';

interface Script {
  cinemeta?: Array<{ id: string; name: string; releaseInfo?: string }>;
  subtitles?: Array<Record<string, string>>;
  srt?: Record<string, string>;
  failSubtitles?: boolean;
}

function installFetch(script: Script): string[] {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      if (url.includes('cinemeta')) {
        return new Response(JSON.stringify({ metas: script.cinemeta ?? [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/subtitles/')) {
        if (script.failSubtitles) return new Response('', { status: 502 });
        return new Response(JSON.stringify({ subtitles: script.subtitles ?? [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      const srt = Object.entries(script.srt ?? {}).find(([key]) => url.includes(key));
      if (srt) return new Response(srt[1], { status: 200, headers: { 'content-type': 'text/plain' } });
      return new Response('', { status: 404 });
    }),
  );
  return calls;
}

beforeEach(() => clearExternalSubtitleCache());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('título → id de IMDb', () => {
  it('puntúa: el nombre exacto gana a los parecidos', async () => {
    installFetch({
      cinemeta: [
        { id: 'tt34543026', name: 'Found You All Along', releaseInfo: '2024' },
        { id: 'tt15571732', name: 'Agatha All Along', releaseInfo: '2024' },
      ],
    });
    expect(await resolveImdbId('Agatha All Along', 'series', 2024)).toBe('tt15571732');
  });

  it('sin coincidencia razonable no baja subtítulos de otra serie', async () => {
    installFetch({ cinemeta: [{ id: 'tt99999999', name: 'Otra cosa' }] });
    expect(await resolveImdbId('Agatha All Along', 'series')).toBeNull();
  });
});

describe('elección de pista', () => {
  const entries = [
    { url: 'u1', lang: 'eng', subtitleFileName: 'Agatha.S01E01.en.srt' },
    { url: 'u2', lang: 'spa', subtitleFileName: 'Agatha.S01E01.CASTELLANO.srt' },
    { url: 'u3', lang: 'spa', subtitleFileName: 'Agatha.S01E01.LATINO.srt' },
  ];

  it('en español prefiere Latino sobre castellano', () => {
    expect(pickSubtitle(entries, 'es')?.url).toBe('u3');
  });

  it('sin Latino, cae a la genérica antes que al castellano', () => {
    const list = [
      { url: 'a', lang: 'spa', subtitleFileName: 'Agatha.S01E01.CASTELLANO.srt' },
      { url: 'b', lang: 'spa', subtitleFileName: 'Agatha.S01E01.[spa].srt' },
    ];
    expect(pickSubtitle(list, 'es')?.url).toBe('b');
  });

  it('en inglés toma la primera', () => {
    expect(pickSubtitle(entries, 'en')?.url).toBe('u1');
  });

  it('sin entradas del idioma no elige nada', () => {
    expect(pickSubtitle(entries, 'de')).toBeNull();
  });
});

describe('las dos líneas de un episodio', () => {
  const subs = [
    { url: 'https://subs5.strem.io/en/1', lang: 'eng', subtitleFileName: 'Agatha.S01E01.en.srt' },
    { url: 'https://subs5.strem.io/es/1', lang: 'spa', subtitleFileName: 'Agatha.S01E01.LATINO.srt' },
  ];

  it('devuelve la que aprende y la nativa, ya parseadas en cues', async () => {
    installFetch({
      cinemeta: [{ id: 'tt15571732', name: 'Agatha All Along' }],
      subtitles: subs,
      srt: {
        '/en/1': SRT_EN,
        '/es/1': SRT_ES,
      },
    });
    const res = await getExternalSubtitles({
      kind: 'series', title: 'Agatha All Along', season: 1, episode: 1, learn: 'en', native: 'es',
    });
    expect(res.ok).toBe(true);
    expect(res.imdbId).toBe('tt15571732');
    expect(res.source?.lang).toBe('en');
    expect(res.source?.cues[1]).toEqual({ start: 80_000, end: 82_000, text: 'Hello there.' });
    expect(res.native?.lang).toBe('es');
    expect(res.native?.cues[1].text).toBe('Hola.');
  });

  it('pide el episodio en la ruta del addon', async () => {
    const calls = installFetch({
      cinemeta: [{ id: 'tt15571732', name: 'Agatha All Along' }],
      subtitles: subs,
      srt: { '/en/1': SRT_EN, '/es/1': SRT_ES },
    });
    await getExternalSubtitles({
      kind: 'series', title: 'Agatha All Along', season: 1, episode: 3, learn: 'en', native: 'es',
    });
    expect(calls.some((u) => u.includes('/subtitles/series/tt15571732:1:3.json'))).toBe(true);
  });

  it('cachea por episodio e idiomas', async () => {
    const calls = installFetch({
      cinemeta: [{ id: 'tt15571732', name: 'Agatha All Along' }],
      subtitles: subs,
      srt: { '/en/1': SRT_EN, '/es/1': SRT_ES },
    });
    const request = {
      kind: 'series' as const, title: 'Agatha All Along', season: 1, episode: 1, learn: 'en', native: 'es',
    };
    await getExternalSubtitles(request);
    const after1 = calls.length;
    await getExternalSubtitles(request);
    expect(calls.length).toBe(after1);
  });

  it('sin id, sin lista o sin archivo lo dice con un motivo (nunca lanza)', async () => {
    installFetch({ cinemeta: [] });
    expect((await getExternalSubtitles({ kind: 'series', title: 'Nada', learn: 'en', native: 'es' })).error).toBe('no-imdb-id');

    clearExternalSubtitleCache();
    installFetch({ cinemeta: [{ id: 'tt15571732', name: 'Agatha All Along' }], subtitles: [] });
    expect((await getExternalSubtitles({ kind: 'series', title: 'Agatha All Along', learn: 'en', native: 'es' })).error)
      .toBe('no-subtitles');

    clearExternalSubtitleCache();
    installFetch({
      cinemeta: [{ id: 'tt15571732', name: 'Agatha All Along' }],
      subtitles: [{ url: 'u', lang: 'eng', subtitleFileName: 'x.srt' }],
      failSubtitles: false,
      srt: {},
    });
    const res = await getExternalSubtitles({ kind: 'series', title: 'Agatha All Along', learn: 'en', native: 'es' });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('no-track-for-language');
  });

  it('el addon caído no rompe: cae al siguiente host', async () => {
    const calls = installFetch({
      cinemeta: [{ id: 'tt15571732', name: 'Agatha All Along' }],
      subtitles: subs,
      srt: { '/en/1': SRT_EN, '/es/1': SRT_ES },
    });
    // El primero contesta 502 → el segundo host debe intentarse.
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      if (url.includes('cinemeta')) return new Response(JSON.stringify({ metas: [{ id: 'tt15571732', name: 'Agatha All Along' }] }), { status: 200 });
      if (url.includes('opensubtitles-v3')) return new Response('', { status: 502 });
      if (url.includes('/subtitles/')) return new Response(JSON.stringify({ subtitles: subs }), { status: 200 });
      if (url.includes('/en/1')) return new Response(SRT_EN, { status: 200 });
      return new Response('', { status: 404 });
    });
    clearExternalSubtitleCache();
    const res = await getExternalSubtitles({ kind: 'series', title: 'Agatha All Along', season: 1, episode: 1, learn: 'en', native: 'es' });
    expect(res.ok).toBe(true);
    expect(calls.some((u) => u.includes('opensubtitles.strem.io/subtitles'))).toBe(true);
  });
});

describe('R4B.6 endurecimiento de red y payload', () => {
  it.each([
    'http://127.0.0.1:8765/sub.srt',
    'http://192.168.1.1/sub.srt',
    'file:///etc/passwd',
  ])('rechaza entry.url no público sin hacer fetch: %s', async (badUrl) => {
    const calls = installFetch({
      cinemeta: [{ id: 'tt15571732', name: 'Agatha All Along' }],
      subtitles: [{ url: badUrl, lang: 'eng', subtitleFileName: 'Agatha.S01E01.en.srt' }],
      srt: {},
    });
    const res = await getExternalSubtitles({
      kind: 'series', title: 'Agatha All Along', season: 1, episode: 1, learn: 'en', native: 'es',
    });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('no-track-for-language');
    expect(calls.some((u) => u === badUrl)).toBe(false);
    expect(calls).toHaveLength(2);
  });

  it('rechaza una redirección a loopback sin leer el cuerpo', async () => {
    const getReader = vi.fn(() => {
      throw new Error('el cuerpo no debe leerse');
    });
    const cancel = vi.fn(async () => {});
    const text = vi.fn(async () => {
      throw new Error('el cuerpo no debe leerse');
    });
    const redirected = {
      ok: true,
      status: 200,
      url: 'http://127.0.0.1:8765/redirected.srt',
      headers: new Headers(),
      body: { getReader, cancel },
      text,
    } as unknown as Response;
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      if (url.includes('cinemeta')) {
        return new Response(JSON.stringify({ metas: [{ id: 'tt15571732', name: 'Agatha All Along' }] }), { status: 200 });
      }
      if (url.includes('/subtitles/')) {
        return new Response(JSON.stringify({
          subtitles: [{ url: 'https://subs5.strem.io/redirect', lang: 'eng', subtitleFileName: 'Agatha.S01E01.en.srt' }],
        }), { status: 200 });
      }
      return redirected;
    }));

    const res = await getExternalSubtitles({
      kind: 'series', title: 'Agatha All Along', season: 1, episode: 1, learn: 'en', native: 'es',
    });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('no-track-for-language');
    expect(calls).not.toContain('http://127.0.0.1:8765/redirected.srt');
    expect(getReader).not.toHaveBeenCalled();
    expect(text).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalled();
  });

  it('rechaza kind con path traversal sin hacer fetch', async () => {
    const spy = vi.fn();
    vi.stubGlobal('fetch', spy);
    const res = await getExternalSubtitles({
      kind: '../evil' as never, title: 'Agatha All Along', learn: 'en', native: 'es',
    });
    expect(res).toEqual({ ok: false, error: 'invalid-kind' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('descarta season/episode inválidos y normaliza learn/native no-string', async () => {
    const calls = installFetch({
      cinemeta: [{ id: 'tt15571732', name: 'Agatha All Along' }],
      subtitles: [{ url: 'https://subs5.strem.io/en/1', lang: 'eng', subtitleFileName: 'Agatha.S01E01.en.srt' }],
      srt: { '/en/1': SRT_EN },
    });
    const res = await getExternalSubtitles({
      kind: 'series',
      title: 'Agatha All Along',
      season: -1,
      episode: 1.5,
      learn: 'en',
      native: { lang: 'es' } as unknown as string,
    });
    expect(res.ok).toBe(true);
    expect(res.source?.lang).toBe('en');
    expect(res.native).toBeUndefined();
    expect(calls.some((u) => u.includes('/subtitles/series/tt15571732.json'))).toBe(true);
  });
});
