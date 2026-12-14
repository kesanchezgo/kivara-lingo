/**
 * mapple.fun: reproduce el vídeo, pero NO trae subtítulos.
 *
 * Medido el 2026-12-13 en `/watch/tv/138501-1-1`:
 *   · un solo `<video>` (HLS por hls.js sobre un proxy), sin `<track>` ni
 *     `textTracks`;
 *   · el m3u8 es una playlist de segmentos: no declara `#EXT-X-MEDIA` de
 *     subtítulos;
 *   · su propio menú dice «No hay subtítulos disponibles» y sólo ofrece
 *     «Subir subtítulo».
 *
 * Así que las dos líneas se piden al addon libre (ver `external-subs.ts` y
 * `background/external-subtitles.ts`), y la identidad del vídeo sale de la
 * propia página: la URL lleva el id de TMDB, la temporada y el episodio, y el
 * reproductor pinta «S1 E1 · Agatha All Along».
 */
import type { MediaInfo } from '../../shared/types';
import { useKivaraStore } from '../../shared/use-kivara-store';
import { createExternalSubtitleAdapter, type ExternalSubtitlesIdentity } from './external-subs';
import { createSiteCaptionsControl } from './site-captions';
import type { SubtitleSource } from './types';

/** `/watch/tv/138501-1-1` → serie; `/watch/movie/138501` → película. */
const WATCH_TV = /^\/watch\/tv\/(\d+)(?:-(\d+)-(\d+))?/i;
const WATCH_MOVIE = /^\/watch\/movie\/(\d+)/i;

/**
 * El nombre del show, tal como lo pinta el reproductor.
 *
 * Su propio subtítulo de cabecera es `S1 E1 · Agatha All Along`; el `<h1>` de la
 * página es el título DEL EPISODIO («Encontrad la Senda»), que no sirve para
 * buscar la serie. Cuando el chrome aún no se ha pintado no hay nombre: el
 * adaptador reintenta.
 */
export function showNameFromPage(doc: Document = document): string | null {
  // La cabecera estática de la ficha: `Agatha All Along · S1 E1` — el nombre va
  // ANTES del separador. Está siempre, no depende del chrome del reproductor.
  for (const el of Array.from(doc.querySelectorAll('h1, h2, h3, p, span, div'))) {
    const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (!text || text.length > 70) continue;
    const before = /^(.+?)\s*·\s*S\d+\s*E\d+$/i.exec(text);
    if (before?.[1]) return before[1].trim();
  }
  // El subtítulo del propio chrome del reproductor: `S1 E1 · Agatha All Along`.
  const controls = doc.querySelector('.mapple-controls-subtitle')?.textContent ?? '';
  const afterDot = controls.split('·').slice(1).join('·').trim();
  if (afterDot) return afterDot;
  // Otra variante del chrome: cualquier nodo corto con «S1 E1 · Nombre».
  for (const el of Array.from(doc.querySelectorAll('h1, h2, h3, span, div'))) {
    const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (text.length === 0 || text.length > 70) continue;
    const match = /S\d+\s*E\d+\s*·\s*(.+)$/i.exec(text);
    if (match?.[1]) return match[1].trim();
  }
  return null;
}

export interface MappleIdentityOptions {
  href?: string;
  doc?: Document;
}

/** La identidad del vídeo en pantalla (o `null` mientras falte el nombre). */
export function readMappleIdentity(options: MappleIdentityOptions = {}): ExternalSubtitlesIdentity | null {
  const href = options.href ?? window.location.pathname;
  const doc = options.doc ?? document;
  const movie = WATCH_MOVIE.exec(href);
  const series = WATCH_TV.exec(href);
  if (!movie && !series) return null;
  const title = showNameFromPage(doc);
  if (!title) return null;
  if (movie) return { kind: 'movie', title };
  return {
    kind: 'series',
    title,
    season: series?.[2] ? Number(series[2]) : 1,
    episode: series?.[3] ? Number(series[3]) : 1,
  };
}

/** Los metadatos que la tarjeta y el rail muestran. */
function mappleMediaInfo(): MediaInfo | null {
  const identity = readMappleIdentity();
  if (!identity) return null;
  return {
    platform: 'generic',
    title: identity.title,
    ...(identity.kind === 'series' ? { series: identity.title } : {}),
    ...(identity.season !== undefined ? { season: identity.season } : {}),
    ...(identity.episode !== undefined ? { episode: identity.episode } : {}),
  } as MediaInfo;
}

export function createMappleAdapter(): SubtitleSource | null {
  const video = document.querySelector<HTMLVideoElement>('video');
  if (!video) return null;
  const siteCaptions = createSiteCaptionsControl();
  return createExternalSubtitleAdapter({
    // Su propia entrada en las tablas por plataforma: barra propia, reserva de
    // columnas y ocultado de SU fila de controles.
    platform: 'mapple',
    identity: () => readMappleIdentity(),
    getVideo: () => document.querySelector<HTMLVideoElement>('video'),
    // Los mismos ajustes que en el resto de plataformas: lo que aprende y su
    // idioma nativo. La segunda línea prefiere español Latino dentro del addon.
    learnLang: () => primary(useKivaraStore.getState().translate.sourceLang || 'en'),
    nativeLang: () => primary(useKivaraStore.getState().translate.targetLanguage || 'es'),
    getMediaInfo: () => mappleMediaInfo(),
    // Los subtítulos que el usuario suba a mano en el sitio se apagan mientras
    // los nuestros están puestos (y se devuelven si fuimos nosotros).
    nativeCaptions: siteCaptions,
  });
}

/** El subtag primario, en minúsculas (`es-419` → `es`). */
function primary(lang: string): string {
  return lang.trim().toLowerCase().split(/[-_]/)[0];
}
