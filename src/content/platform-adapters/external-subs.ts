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
import type { RawCue } from './parsers';

/** Lo que hace falta saber del título que se está viendo. */
export interface ExternalSubtitlesIdentity {
  kind: 'series' | 'movie';
  title: string;
  year?: number;
  season?: number;
  episode?: number;
}

export interface ExternalSubtitleAdapterOptions {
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
}

const RETRY_DELAYS_MS = [1_000, 3_000, 8_000, 15_000];

export function createExternalSubtitleAdapter(opts: ExternalSubtitleAdapterOptions): SubtitleSource {
  const listeners: CueListener[] = [];
  const trackListeners: Array<(cues: SubtitleCue[]) => void> = [];
  let sourceCues: SubtitleCue[] = [];
  let nativeCues: SubtitleCue[] = [];
  let activeCue: SubtitleCue | null = null;
  let lastEmittedId: string | null = null;
  let pollHandle: number | null = null;
  let retryHandle: number | null = null;
  let attempts = 0;
  let loadedKey: string | null = null;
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
  const playback: PlaybackController = createMediaPlaybackController(getVideo);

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
      sourceCues = cuesFromRawTrack(parsed.source.cues as RawCue[], parsed.source.lang, 'external');
      nativeCues = parsed.native
        ? cuesFromRawTrack(parsed.native.cues as RawCue[], parsed.native.lang, 'external')
        : [];
      loadedKey = key;
      attempts = 0;
      lastEmittedId = null;
      notifyTrack();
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

  void load();
  startPolling();

  return {
    platform: 'generic',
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
      /* la plataforma no pinta subtítulos propios: no hay nada que ocultar */
    },
    showNativeSubtitles() {
      /* idem */
    },
    getMediaInfo() {
      return opts.getMediaInfo?.() ?? null;
    },
    _load: load,
    destroy() {
      destroyed = true;
      stopPolling();
      if (retryHandle !== null) window.clearTimeout(retryHandle);
      retryHandle = null;
    },
  } as SubtitleSource & { _load: () => Promise<void> };
}
