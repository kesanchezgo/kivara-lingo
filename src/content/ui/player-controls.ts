/**
 * El juego de controles del reproductor, POR PLATAFORMA, en una sola tabla.
 *
 * Regla (docs/PLATFORM-INTEGRATION.md §3): la barra es NUESTRA y refleja el
 * juego de controles que el sitio ya ofrece. Ningún control nativo se queda
 * suelto por la pantalla ni se ofrece dos veces:
 *
 *   - Lo que la barra implementa ella misma (play, ±10 s, volumen, velocidad,
 *     bucle, auto-pausa, navegación por frases, transcripción, panel, pantalla
 *     completa) no se declara aquí: es común a todas las plataformas.
 *   - Lo que SÓLO el sitio sabe hacer se declara como PUENTE: la barra pinta el
 *     botón y, al pulsarlo, despierta y pulsa el nodo nativo (`nativeClick`),
 *     que es el mismo camino que ya usaba Netflix para «Siguiente episodio».
 *   - Lo que la barra implementa pero el sitio también ofrece (imagen en
 *     imagen) se declara en `OWN_CONTROLS` y el chrome nativo de ese control se
 *     oculta con `OWNED_BAR_SELECTORS` (cleanup-css.ts).
 *
 * Medido en vivo (mapple.fun, 2026-12-13) — su fila `.mapple-controls` tiene:
 * Reproducir · ±10 s · Silenciar + volumen · tiempo/progreso · Episodios (con
 * «E1·42m» y viñetas) · subtítulos · Ajustes (velocidad, subtítulos, fuente 4K,
 * multi-audio) · imagen en imagen · pantalla completa; y, en un cluster ARRIBA a
 * la derecha (`.mapple-netflix-player div.absolute`), «Fuentes de vídeo» (11
 * servidores) y «Enviar a dispositivo».
 *
 * Netflix, para comparar: pistas (`control-audio-subtitle`), episodios
 * (`control-episodes-selector`) y siguiente (`control-next`). Ahí los dos
 * primeros abren NUESTRO menú (el catálogo llega por el puente MAIN-world) y el
 * nodo nativo es sólo el respaldo, así que el selector vive igualmente aquí:
 * una única fuente para «cómo se llama ese control en este sitio».
 */
import type { MediaPlatform } from '../../shared/types';

/** Controles que la barra pinta y resuelve pulsando el control del sitio. */
export type NativeControlId = 'episodes' | 'tracks' | 'nextEpisode' | 'settings' | 'sources' | 'cast';

export interface NativeControlBridge {
  id: NativeControlId;
  /**
   * Nombres del control en el sitio, en orden de preferencia. Los sitios
   * etiquetan sus botones por `aria-label` (mapple) o por `data-uia` (Netflix)
   * y suelen cambiar el idioma de la etiqueta: el segundo selector es el
   * mismo botón en el otro idioma, no otra cosa.
   */
  selectors: readonly string[];
  /** Etiqueta del botón en nuestra barra (i18n). */
  labelKey: string;
}

/**
 * Controles que la barra implementa ella misma y que el sitio también tiene:
 * se ofrece el nuestro y se oculta el suyo.
 */
export type OwnControlId = 'pip';

const NETFLIX_BRIDGES: readonly NativeControlBridge[] = [
  {
    id: 'tracks',
    selectors: ['[data-uia="control-audio-subtitle"]'],
    labelKey: 'player.netflixSubtitles',
  },
  {
    id: 'episodes',
    selectors: ['[data-uia="control-episodes-selector"]', '[data-uia="control-episodes"]'],
    labelKey: 'player.episodes',
  },
  {
    id: 'nextEpisode',
    selectors: ['[data-uia="control-next"]', '[data-uia="next-episode-seamless-button"]'],
    labelKey: 'player.nextEpisode',
  },
];

const MAPPLE_BRIDGES: readonly NativeControlBridge[] = [
  {
    id: 'episodes',
    selectors: ['[aria-label^="Episodes"]', '[aria-label^="Episodios"]'],
    labelKey: 'player.episodes',
  },
  {
    id: 'settings',
    selectors: ['[aria-label="Settings"]', '[aria-label="Ajustes"]'],
    labelKey: 'player.videoSettings',
  },
  {
    id: 'sources',
    selectors: ['[aria-label^="Seleccionar fuente"]', '[aria-label^="Select video source"]'],
    labelKey: 'player.videoSources',
  },
  {
    id: 'cast',
    selectors: ['[aria-label="Enviar a dispositivo"]', '[aria-label="Send to device"]'],
    labelKey: 'player.cast',
  },
];

/**
 * `Record<MediaPlatform, …>` a propósito: al añadir un id nuevo a
 * `MediaPlatform`, TypeScript obliga a declarar aquí sus controles (aunque sea
 * vacío, como los sitios cuyo chrome NO sustituimos enteramente).
 */
export const NATIVE_BRIDGES: Record<MediaPlatform, readonly NativeControlBridge[]> = {
  netflix: NETFLIX_BRIDGES,
  mapple: MAPPLE_BRIDGES,
  youtube: [],
  disney: [],
  hbo: [],
  prime: [],
  generic: [],
};

/** Los controles que la barra pinta por su cuenta en cada plataforma. */
export const OWN_CONTROLS: Record<MediaPlatform, readonly OwnControlId[]> = {
  // Netflix sirve su propia imagen en imagen desde Chrome, no desde su barra.
  netflix: [],
  // Medido: mapple tiene botón propio (`[aria-label="Enter Picture-in-Picture"]`),
  // así que la barra lo ofrece (el suyo queda oculto) para no perder la función.
  mapple: ['pip'],
  youtube: [],
  disney: [],
  hbo: [],
  prime: [],
  generic: [],
};

/** El puente declarado para un control, o `null` si la plataforma no lo tiene. */
export function nativeBridge(
  platform: MediaPlatform | undefined,
  id: NativeControlId,
): NativeControlBridge | null {
  const list = NATIVE_BRIDGES[platform ?? 'generic'] ?? [];
  return list.find((control) => control.id === id) ?? null;
}

/**
 * El selector del control nativo: el ÚNICO sitio donde se nombran los botones
 * por plataforma. Los nombres se unen con `,` —`querySelector` devuelve la
 * PRIMERA coincidencia, así que el orden es la preferencia— y un sitio sin ese
 * control devuelve `null` (y la barra no pinta un botón muerto).
 */
export function bridgeSelector(
  platform: MediaPlatform | undefined,
  id: NativeControlId,
): string | null {
  const selectors = nativeBridge(platform, id)?.selectors ?? [];
  return selectors.length > 0 ? selectors.join(', ') : null;
}

/** ¿La barra pinta este control por su cuenta en esta plataforma? */
export function hasOwnControl(
  platform: MediaPlatform | undefined,
  id: OwnControlId,
): boolean {
  return (OWN_CONTROLS[platform ?? 'generic'] ?? []).includes(id);
}
