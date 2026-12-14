import { parseAny } from './parsers';

/**
 * El subtítulo que el usuario SUBE a mano en el reproductor del sitio.
 *
 * Medido en mapple.fun (2026-12-13): «Subir subtítulo» monta un panel con un
 * `input[type=file]` que acepta `.srt` (máx. 1 MB). Ese archivo es un subtítulo
 * que el usuario eligió para ESTE vídeo, así que es mejor fuente que cualquier
 * addon: la app lo usa como su línea principal (y la segunda sigue siendo la
 * nativa del addon, o la traducción si no hay).
 *
 * El mundo principal lee el archivo (ahí está el `input`) y lo publica por el
 * bus; este módulo es el canal entre ese mensaje y el adaptador, para que el
 * adaptador no tenga que conocer el bus.
 */
export interface CapturedSubtitle {
  /** El nombre del archivo, tal cual lo eligió el usuario. */
  name: string;
  /** Su contenido en texto. */
  text: string;
}

export interface CapturedCue {
  start: number;
  end: number;
  text: string;
}

type Listener = (subtitle: CapturedSubtitle) => void;

const listeners = new Set<Listener>();

/** Escucha los subtítulos que el usuario elige en la página. */
export function onCapturedSubtitle(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Publica un archivo capturado (lo llama el bus, con el nonce ya validado). */
export function publishCapturedSubtitle(subtitle: CapturedSubtitle): void {
  for (const listener of [...listeners]) {
    try {
      listener(subtitle);
    } catch {
      /* un suscriptor roto no puede tumbar a los demás */
    }
  }
}

/**
 * El archivo capturado, convertido en cues — o `null` si no lo es.
 *
 * Se apoya en el mismo `parseAny` que los subtítulos del addon (SRT, VTT, TTML,
 * JSON3): si no reconoce el archivo o no saca ni una línea con tiempos, se
 * descarta y la app sigue con lo que tenía. Así un archivo que no es un
 * subtítulo nunca sustituye a la pista buena.
 */
export function cuesFromCapturedSubtitle(subtitle: CapturedSubtitle): CapturedCue[] | null {
  const cues = parseAny(subtitle.name, subtitle.text);
  const usable = cues.filter(
    (cue) => Number.isFinite(cue.start) && Number.isFinite(cue.end) && cue.end > cue.start && !!cue.text.trim(),
  );
  if (usable.length === 0) return null;
  return usable
    .map((cue) => ({ start: cue.start, end: cue.end, text: cue.text }))
    .sort((a, b) => a.start - b.start);
}
