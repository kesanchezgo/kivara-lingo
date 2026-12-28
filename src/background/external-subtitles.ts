/**
 * Subtítulos de un addon LIBRE para plataformas que no traen pista propia.
 *
 * Medido en mapple.fun (2026-12-13): su reproductor no ofrece subtítulos —su
 * propio menú dice «No hay subtítulos disponibles» y lo único que deja es
 * «Subir subtítulo»—, así que la app no tiene de dónde leer la línea que
 * aprende el usuario. Estos addons públicos de Stremio resuelven justo eso, sin
 * clave y sin cuenta:
 *
 *   1. `v3-cinemeta.strem.io` — metadatos: pasa un TÍTULO a un id de IMDb
 *      (`/catalog/series/top/search=…` → `tt…`).
 *   2. `opensubtitles-v3.strem.io` — la lista de subtítulos de ese id
 *      (`/subtitles/series/tt…:S:E.json`), cada entrada con su URL directa.
 *
 * De ahí salen las DOS líneas que pide el dueño: el idioma que aprende y el
 * nativo (si es español, **Latino primero**), sin traducción de por medio —
 * son subtítulos reales de la plataforma, no MT.
 *
 * Corre en el service worker: hay permiso de host para esos dominios, así que
 * no hay CORS y la respuesta se cachea por episodio.
 */
import type { RawCue } from '../content/platform-adapters/parsers';
import { parseAny } from '../content/platform-adapters/parsers';
import { assertPublicHttpUrl, fetchTextWithLimits } from '../shared/net-guard';

/** Addons de subtítulos, en orden de preferencia. */
const SUBTITLE_ADDONS = [
  'https://opensubtitles-v3.strem.io',
  'https://opensubtitles.strem.io',
] as const;

/** Metadatos (título → id de IMDb). */
const CINEMETA_HOST = 'https://v3-cinemeta.strem.io';

const TIMEOUT_MS = 9_000;
const MAX_BODY_BYTES = 2 * 1024 * 1024;

export interface ExternalSubtitleRequest {
  /** `series` o `movie`: el addon usa la misma palabra. */
  kind: 'series' | 'movie';
  /** El título que muestra la plataforma (para resolver el id de IMDb). */
  title: string;
  year?: number;
  /** Temporada y episodio (sólo series). */
  season?: number;
  episode?: number;
  /** Idioma que aprende el usuario (dos letras). */
  learn: string;
  /** Su idioma nativo (dos letras). */
  native: string;
  /** Bypass de la caché (tests). */
  noCache?: boolean;
}

export interface ExternalSubtitleTrack {
  lang: string;
  /** Nombre del archivo elegido, para poder explicar de dónde salió. */
  file?: string;
  cues: RawCue[];
}

export interface ExternalSubtitleResponse {
  ok: boolean;
  error?: string;
  imdbId?: string;
  source?: ExternalSubtitleTrack;
  native?: ExternalSubtitleTrack;
}

interface AddonSubtitle {
  id?: string;
  url?: string;
  lang?: string;
  subtitleFileName?: string;
}

/** Una entrada del catálogo de Cinemeta. */
interface CinemetaMeta {
  id?: string;
  name?: string;
  releaseInfo?: string;
}

const cache = new Map<string, ExternalSubtitleResponse>();
const CACHE_CAP = 64;

/** Test hook: la caché es de proceso (un worker reiniciado la pierde). */
export function clearExternalSubtitleCache(): void {
  cache.clear();
}

function cachePut(key: string, value: ExternalSubtitleResponse): void {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > CACHE_CAP) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

const norm = (text: string): string =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

function nonNegativeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

async function fetchBoundedText(url: string): Promise<string> {
  assertPublicHttpUrl(url);
  return fetchTextWithLimits(url, { timeoutMs: TIMEOUT_MS, maxBytes: MAX_BODY_BYTES });
}

async function getJson(url: string): Promise<unknown | null> {
  try {
    return JSON.parse(await fetchBoundedText(url)) as unknown;
  } catch {
    return null;
  }
}

/**
 * Título (+ año) → id de IMDb.
 *
 * La búsqueda de Cinemeta es difusa («Agatha All Along» devuelve también «Found
 * You All Along»), así que se puntúa: nombre EXACTO primero, luego el que
 * empieza por el título, y como desempate el año. Sin coincidencia razonable se
 * devuelve `null` en vez de bajar un subtítulo de otra serie.
 */
export async function resolveImdbId(
  title: string,
  kind: 'series' | 'movie',
  year?: number,
): Promise<string | null> {
  const wanted = norm(title);
  if (!wanted) return null;
  const json = (await getJson(
    `${CINEMETA_HOST}/catalog/${kind}/top/search=${encodeURIComponent(title)}.json`,
  )) as { metas?: CinemetaMeta[] } | null;
  const metas = json?.metas ?? [];
  let best: { id: string; score: number } | null = null;
  for (const meta of metas) {
    const id = meta.id;
    if (!id || !/^tt\d+/.test(id)) continue;
    const name = norm(meta.name ?? '');
    let score = 0;
    if (name === wanted) score += 100;
    else if (name.startsWith(wanted) || wanted.startsWith(name)) score += 60;
    else if (name.includes(wanted)) score += 30;
    else continue;
    if (year && meta.releaseInfo && String(meta.releaseInfo).includes(String(year))) score += 20;
    if (!best || score > best.score) best = { id, score };
  }
  return best?.id ?? null;
}

/** La lista de subtítulos del addon para un id (y episodio, si es serie). */
async function listSubtitles(
  imdbId: string,
  kind: 'series' | 'movie',
  season?: number,
  episode?: number,
): Promise<AddonSubtitle[]> {
  const id =
    kind === 'series' && season !== undefined && episode !== undefined
      ? `${imdbId}:${season}:${episode}`
      : imdbId;
  for (const host of SUBTITLE_ADDONS) {
    const json = (await getJson(`${host}/subtitles/${kind}/${id}.json`)) as
      | { subtitles?: AddonSubtitle[] }
      | null;
    const list = json?.subtitles;
    if (Array.isArray(list) && list.length > 0) return list;
  }
  return [];
}

/** Los nombres de archivo que suenan a español latinoamericano. */
const LATINO = /latino|latin|latam|latinoam|america|américa/i;
/** …y los que suenan a castellano de España. */
const CASTELLANO = /castell|spain|espa[ñn]a|esp[.-]?es|\[es-es\]/i;

/**
 * Elige UNA entrada para un idioma.
 *
 * Español: **Latino primero** si existe, luego la genérica, y el castellano
 * sólo si no hay nada mejor (el dueño lo pidió explícito). El resto de idiomas:
 * la primera entrada, que es la de más descargas en OpenSubtitles.
 */
export function pickSubtitle(
  list: readonly AddonSubtitle[],
  lang: string,
): AddonSubtitle | null {
  const two = lang.trim().toLowerCase().slice(0, 2);
  const codes: Record<string, string[]> = {
    en: ['eng', 'en'],
    es: ['spa', 'esp', 'es'],
    pt: ['por', 'pob', 'pt'],
    fr: ['fra', 'fre', 'fr'],
    de: ['deu', 'ger', 'de'],
    it: ['ita', 'it'],
  };
  const wanted = codes[two] ?? [two];
  const usable = list.filter((entry) => {
    const code = (entry.lang ?? '').toLowerCase();
    return !!entry.url && wanted.some((w) => code === w || code.startsWith(w));
  });
  if (usable.length === 0) return null;
  if (two !== 'es') return usable[0];
  return (
    usable.find((entry) => LATINO.test(entry.subtitleFileName ?? ''))
    ?? usable.find((entry) => !CASTELLANO.test(entry.subtitleFileName ?? ''))
    ?? usable[0]
  );
}

/** Descarga y parsea un subtítulo (SRT o VTT: los addons sirven ambos). */
async function fetchSubtitleCues(url: string): Promise<RawCue[]> {
  try {
    return parseAny(url, await fetchBoundedText(url));
  } catch {
    return [];
  }
}

function trackFor(list: readonly AddonSubtitle[], lang: string): Promise<ExternalSubtitleTrack | null> {
  const picked = pickSubtitle(list, lang);
  if (!picked?.url) return Promise.resolve(null);
  return fetchSubtitleCues(picked.url).then((cues) =>
    cues.length > 0
      ? { lang, file: picked.subtitleFileName, cues }
      : null,
  );
}

/**
 * Las dos líneas de un episodio: la que aprende el usuario y la nativa.
 *
 * Nunca lanza: sin id, sin lista o sin archivo devuelve `ok:false` con el
 * motivo, y el llamador decide (la app cae a su cadena de traducción).
 */
export async function getExternalSubtitles(
  request: ExternalSubtitleRequest,
): Promise<ExternalSubtitleResponse> {
  const raw = request as unknown as Record<string, unknown>;
  const kind = raw.kind;
  if (kind !== 'series' && kind !== 'movie') return { ok: false, error: 'invalid-kind' };
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (!title) return { ok: false, error: 'no-title' };
  const year = typeof raw.year === 'number' && Number.isFinite(raw.year) ? raw.year : undefined;
  const season = nonNegativeInt(raw.season);
  const episode = nonNegativeInt(raw.episode);
  const learn = typeof raw.learn === 'string' ? raw.learn.trim() : '';
  const native = typeof raw.native === 'string' ? raw.native.trim() : '';
  const key = [
    kind,
    title.toLowerCase(),
    year ?? '',
    season ?? '',
    episode ?? '',
    learn,
    native,
  ].join('|');
  if (!raw.noCache) {
    const hit = cache.get(key);
    if (hit) return hit;
  }

  const imdbId = await resolveImdbId(title, kind, year);
  if (!imdbId) {
    const miss: ExternalSubtitleResponse = { ok: false, error: 'no-imdb-id' };
    cachePut(key, miss);
    return miss;
  }
  const list = await listSubtitles(imdbId, kind, season, episode);
  if (list.length === 0) {
    const miss: ExternalSubtitleResponse = { ok: false, error: 'no-subtitles', imdbId };
    cachePut(key, miss);
    return miss;
  }

  const [source, nativeTrack] = await Promise.all([
    trackFor(list, learn),
    native && native !== learn ? trackFor(list, native) : null,
  ]);
  const response: ExternalSubtitleResponse = {
    ok: !!source,
    ...(source ? { source } : { error: 'no-track-for-language' }),
    ...(nativeTrack ? { native: nativeTrack } : {}),
    imdbId,
  };
  cachePut(key, response);
  return response;
}
