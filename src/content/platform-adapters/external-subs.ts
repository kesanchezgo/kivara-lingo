/**
 * Adaptador para plataformas que reproducen el vídeo pero NO traen subtítulos.
 *
 * Medido en mapple.fun (2026-12-13): su reproductor dice «No hay subtítulos
 * disponibles» y lo único que ofrece es «Subir subtítulo». Sin texto, la app no
 * tiene nada que enseñar, así que las dos líneas se piden al addon libre
 * (ver `src/background/external-subtitles.ts`): el idioma que aprende el usuario
 * como línea principal y su nativo (español: Latino primero) como segunda.
 *
 * El resto del contrato es el de cualquier adaptador: se sondea el `<video>`,
 * se publica la línea activa por tiempo y `getAltCueAt` resuelve la nativa. Se
 * reutilizan los mismos ayudantes que el adaptador interceptado
 * (`findActiveCues`/`lastStartedCue`), así que la placa se comporta igual —
 * incluida la regla del prototipo de mantener la línea en pausa.
 */
import { sendMessage } from 'webext-bridge/content-script';
import type { ExternalSubtitlesRequest, ExternalSubtitlesResponse, MediaInfo } from '../../shared/types';
import { createMediaPlaybackController } from './playback';
import type { CueListener, PlaybackController, SubtitleCue, SubtitleSource } from './types';
import { cuesFromRawTrack, findActiveCues, lastStartedCue, pickBestAltCue } from './tracks';
import { cuesFromCapturedSubtitle, onCapturedSubtitle } from './captured-subtitle';
import type { RawCue } from './parsers';

/** Lo que hace falta saber del título que se está viendo. */
export interface ExternalSubtitlesIdentity {
  kind: 'series' | 'movie';
  title: string;
  year?: number;
  season?: number;
  episode?: number;
}

/** Por debajo de esto el desfase es ruido de segmentación, no un release movido. */
const MATERIAL_OFFSET_MS = 400;
/** Cuánto puede separarse una diferencia de la mediana y seguir siendo «la misma». */
const CONSISTENCY_TOLERANCE_MS = 300;
/** Fracción mínima de diferencias que tienen que estar de acuerdo. */
const CONSISTENT_SHARE = 0.6;

/**
 * El desplazamiento entre las dos pistas, en milisegundos.
 *
 * Para qué sirve: las dos líneas pueden venir de releases distintos y un
 * release puede estar desplazado ENTERO respecto al vídeo (un WEB-DL contra un
 * HDTV: 2,5 s). Si eso pasa, la segunda línea de la placa cae en otra frase y
 * el rail en la correcta; esto lo corrige.
 *
 * Medido en mapple.fun (Agatha S1E1, 2026-12-13) — el caso REAL de hoy:
 *   EN 446 líneas empieza en 13,333 s; ES 386 líneas empieza en 10,666 s.
 *   Delta al cue más cercano (mediana) por tramos: inicio −1 ms · ¼ −1 ms ·
 *   medio 0 ms · ¾ −1 ms · final 0 ms.
 * Es decir: las DOS pistas ya están alineadas con el vídeo, y la diferencia de
 * 2,667 s es SÓLO la primera línea del español (una frase que el inglés no
 * tiene). La frase equivocada que se vio salía de buscar la nativa por tiempo
 * sin mirar el rango de la frase fuente; eso lo resuelve `pickBestAltCue`
 * eligiendo por SOLAPAMIENTO, no un desfase global.
 *
 * Por eso el estimador es conservador: sólo mueve las pistas si el desfase es
 * MATERIAL (≥ 400 ms) y CONSISTENTE (la mayoría de las diferencias pegadas a la
 * mediana). El ruido de segmentación —una pista fusiona líneas, la otra no— no
 * basta para desplazar una pista que estaba bien.
 */
export function computeTrackOffsetMs(
  source: readonly { start: number }[],
  native: readonly { start: number }[],
): number {
  if (source.length < 4 || native.length < 4) return 0;
  const diffs: number[] = [];
  for (const cue of source.slice(0, 60)) {
    let nearest = Number.POSITIVE_INFINITY;
    let delta = 0;
    for (const other of native) {
      const distance = Math.abs(other.start - cue.start);
      if (distance < nearest) {
        nearest = distance;
        delta = other.start - cue.start;
      }
    }
    if (nearest < 8_000) diffs.push(delta);
  }
  if (diffs.length < 5) return 0;
  diffs.sort((a, b) => a - b);
  const median = diffs[Math.floor(diffs.length / 2)] ?? 0;
  // Más de 20 s de desfase no es un recorte de intro: es otra pista o nada.
  if (Math.abs(median) > 20_000) return 0;
  if (Math.abs(median) < MATERIAL_OFFSET_MS) return 0;
  const agreeing = diffs.filter((delta) => Math.abs(delta - median) <= CONSISTENCY_TOLERANCE_MS).length;
  return agreeing / diffs.length >= CONSISTENT_SHARE ? median : 0;
}

export interface ExternalSubtitleAdapterOptions {
  /** La plataforma para las tablas por sitio (barra propia, columnas, chrome). */
  platform?: SubtitleSource['platform'];
  /** La identidad del vídeo en pantalla, o `null` mientras la página no la dice. */
  identity: () => ExternalSubtitlesIdentity | null;
  getVideo: () => HTMLVideoElement | null;
  /** Idioma que aprende el usuario (dos letras). */
  learnLang: () => string;
  /** Su idioma nativo (dos letras). */
  nativeLang: () => string;
  /** Metadatos para la tarjeta y el rail (título, serie, temporada…). */
  getMediaInfo?: () => MediaInfo | null;
  /** Reintentos de carga (por defecto 4, con espera creciente). */
  maxAttempts?: number;
  /**
   * Los subtítulos PROPIOS del sitio, si los tiene (mapple permite subir un
   * archivo a mano). Sin esto, su texto se pintaría ENCIMA del nuestro.
   */
  nativeCaptions?: {
    /** Apagarlos. Sólo si estaban encendidos; el llamador recuerda si fue él. */
    hide: () => void;
    /** Volver a encenderlos SÓLO si los apagamos nosotros. */
    show: () => void;
    /** Insistir en el apagado una ventana (el sitio los enciende tarde). */
    holdOffFor?: (windowMs: number) => void;
  };
}

const RETRY_DELAYS_MS = [1_000, 3_000, 8_000, 15_000];

export function createExternalSubtitleAdapter(opts: ExternalSubtitleAdapterOptions): SubtitleSource {
  const listeners: CueListener[] = [];
  const trackListeners: Array<(cues: SubtitleCue[]) => void> = [];
  let sourceCues: SubtitleCue[] = [];
  let nativeCues: SubtitleCue[] = [];
  const nativeTrackListeners = new Set<() => void>();
  let activeCue: SubtitleCue | null = null;
  let lastEmittedId: string | null = null;
  let pollHandle: number | null = null;
  let retryHandle: number | null = null;
  let attempts = 0;
  let loadedKey: string | null = null;
  /** El usuario subió un subtítulo al reproductor del sitio: manda ese. */
  let userSource = false;
  let loading = false;
  let destroyed = false;
  let lastVideo: HTMLVideoElement | null = null;

  const getVideo = (): HTMLVideoElement | null => {
    const video = opts.getVideo();
    if (video) lastVideo = video;
    return video ?? lastVideo;
  };

  // The element only: these sites hand us a plain <video>, like the generic
  // adapter (no player-API bridge, no rate bridge).
  const playback: PlaybackController = createMediaPlaybackController(getVideo, { platform: opts.platform });

  const notifyTrack = () => {
    trackListeners.forEach((listener) => {
      try {
        listener(sourceCues);
      } catch {
        /* one bad subscriber must not break the others */
      }
    });
  };

  /** La línea activa, con la misma regla que el adaptador interceptado. */
  function pickCueAt(timeMs: number, holdLine: boolean): SubtitleCue | null {
    let active = findActiveCues(sourceCues, timeMs);
    if (active.length === 0) {
      if (!holdLine) return null;
      const last = lastStartedCue(sourceCues, timeMs);
      if (!last) return null;
      active = [last];
    }
    const start = active[0].start;
    const end = active.reduce((max, cue) => Math.max(max, cue.end), active[0].end);
    return {
      id: `external-${active.map((cue) => `${cue.start}-${cue.end}`).join('|')}`,
      start,
      end,
      text: active.map((cue) => cue.text).join('\n'),
      language: active[0].language,
      align: active[0].align,
    };
  }

  function tick(): void {
    const video = getVideo();
    if (!video) return;
    const at = video.currentTime * 1000;
    const cue = pickCueAt(at, video.paused);
    if (cue?.id !== lastEmittedId) {
      activeCue = cue;
      lastEmittedId = cue?.id ?? null;
      listeners.forEach((listener) => listener(cue ? [cue] : []));
    }
  }

  const keyOf = (identity: ExternalSubtitlesIdentity, learn: string, native: string): string =>
    [identity.kind, identity.title.toLowerCase(), identity.season ?? '', identity.episode ?? '', learn, native].join('|');

  function scheduleRetry(): void {
    if (destroyed || retryHandle !== null) return;
    if (attempts >= (opts.maxAttempts ?? RETRY_DELAYS_MS.length)) return;
    const delay = RETRY_DELAYS_MS[Math.min(attempts, RETRY_DELAYS_MS.length - 1)];
    attempts += 1;
    retryHandle = window.setTimeout(() => {
      retryHandle = null;
      loadedKey = null; // vuelve a intentarlo con la misma identidad
      void load();
    }, delay);
  }

  /**
   * Pide las dos pistas al service worker. Nunca lanza: sin identidad todavía
   * (la página tarda en pintar su título) o sin subtítulos en el addon, se
   * reintenta con espera creciente y la app sigue funcionando sin línea.
   */
  async function load(): Promise<void> {
    if (destroyed || loading) return;
    const identity = opts.identity();
    if (!identity?.title) {
      scheduleRetry();
      return;
    }
    const learn = opts.learnLang();
    const native = opts.nativeLang();
    const key = keyOf(identity, learn, native);
    if (loadedKey === key) return;
    loading = true;
    try {
      const request: ExternalSubtitlesRequest = {
        kind: identity.kind,
        title: identity.title,
        year: identity.year,
        season: identity.season,
        episode: identity.episode,
        learn,
        native,
      };
      const response = (await sendMessage('EXTERNAL_SUBTITLES', request, 'background')) as unknown as
        | ExternalSubtitlesResponse
        | string
        | null;
      const parsed: ExternalSubtitlesResponse | null =
        typeof response === 'string' ? (JSON.parse(response) as ExternalSubtitlesResponse) : response;
      if (!parsed?.ok || !parsed.source) {
        loadedKey = null;
        scheduleRetry();
        return;
      }
      if (!userSource) sourceCues = cuesFromRawTrack(parsed.source.cues as RawCue[], parsed.source.lang, 'external');
      nativeCues = parsed.native
        ? cuesFromRawTrack(parsed.native.cues as RawCue[], parsed.native.lang, 'external')
        : [];
      /**
       * Si las dos pistas vienen de releases desplazados entre sí, se alinean
       * (`computeTrackOffsetMs` sólo actúa con un desfase material y
       * consistente). El rail recibe la pista YA corregida por
       * `getNativeTrack`, así que las dos superficies dicen lo mismo.
       */
      const offset = userSource ? 0 : computeTrackOffsetMs(sourceCues, nativeCues);
      if (offset !== 0) {
        nativeCues = nativeCues.map((cue) => ({
          ...cue,
          start: Math.max(0, cue.start - offset),
          end: Math.max(0, cue.end - offset),
        }));
      }
      loadedKey = key;
      attempts = 0;
      lastEmittedId = null;
      notifyTrack();
      nativeTrackListeners.forEach((listener) => {
        try {
          listener();
        } catch {
          /* one bad subscriber must not break the others */
        }
      });
      tick();
    } catch {
      loadedKey = null;
      scheduleRetry();
    } finally {
      loading = false;
    }
  }

  const startPolling = (): void => {
    if (pollHandle !== null) return;
    pollHandle = window.setInterval(tick, 50);
  };
  const stopPolling = (): void => {
    if (pollHandle !== null) window.clearInterval(pollHandle);
    pollHandle = null;
  };

  /**
   * El subtítulo que el usuario sube a mano (mapple: «Subir subtítulo») sustituye
   * a lo que traiga el addon: es SU archivo, para ESTE vídeo. La segunda línea
   * sigue siendo la nativa del addon.
   */
  const offCaptured = onCapturedSubtitle((subtitle) => {
    const cues = cuesFromCapturedSubtitle(subtitle);
    if (!cues) return;
    sourceCues = cuesFromRawTrack(cues as RawCue[], opts.learnLang(), 'external');
    userSource = true;
    loadedKey = `user:${subtitle.name}`;
    lastEmittedId = null;
    /**
     * Al subir un archivo, el sitio ENCIENDE sus propios subtítulos (medido en
     * mapple: su interruptor pasa a «Hide captions»), y ese texto se pintaría
     * encima de nuestra placa. Como los nuestros están puestos, se apagan otra
     * vez aquí — el mismo camino que usa la app al arrancar.
     */
    if (opts.nativeCaptions?.holdOffFor) opts.nativeCaptions.holdOffFor(4_000);
    else opts.nativeCaptions?.hide();
    notifyTrack();
    tick();
  });

  void load();
  startPolling();

  return {
    platform: opts.platform ?? 'generic',
    onCueChange(listener: CueListener) {
      listeners.push(listener);
    },
    onTrackCues(cb: (cues: SubtitleCue[]) => void) {
      trackListeners.push(cb);
      if (sourceCues.length) cb(sourceCues);
      return () => {
        const at = trackListeners.indexOf(cb);
        if (at >= 0) trackListeners.splice(at, 1);
      };
    },
    getTrackCues() {
      return sourceCues;
    },
    /**
     * La segunda línea la sirve ESTE adaptador: el rail la lee de aquí, así que
     * enseña el mismo texto que la placa (y no una traducción distinta).
     */
    getNativeTrack() {
      if (nativeCues.length === 0) return null;
      return {
        language: opts.nativeLang(),
        cues: nativeCues.map((cue) => ({ start: cue.start, end: cue.end, text: cue.text })),
      };
    },
    onNativeTrack(cb: () => void) {
      nativeTrackListeners.add(cb);
      return () => nativeTrackListeners.delete(cb);
    },
    getActiveCue() {
      return activeCue;
    },
    getCurrentTime() {
      return playback.currentTimeMs();
    },
    /** La segunda línea: la nativa descargada, alineada por tiempo con la fuente. */
    getAltCueAt(timeMs: number, lang: string, sourceRange?: { start: number; end: number }) {
      if (nativeCues.length === 0) return null;
      const hit = pickBestAltCue(nativeCues, timeMs, sourceRange);
      if (!hit) return null;
      return { ...hit, language: lang || hit.language };
    },
    getPlayback() {
      return playback;
    },
    playback,
    hideNativeSubtitles() {
      // Si el sitio trae sus propios subtítulos (mapple: los que el usuario
      // sube a mano), se apagan mientras los nuestros están puestos.
      opts.nativeCaptions?.hide();
    },
    showNativeSubtitles() {
      opts.nativeCaptions?.show();
    },
    getMediaInfo() {
      return opts.getMediaInfo?.() ?? null;
    },
    _load: load,
    destroy() {
      destroyed = true;
      offCaptured();
      stopPolling();
      if (retryHandle !== null) window.clearTimeout(retryHandle);
      retryHandle = null;
    },
  } as SubtitleSource & { _load: () => Promise<void> };
}
