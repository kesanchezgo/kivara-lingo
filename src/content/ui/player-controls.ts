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
export type NativeControlId = 'episodes' | 'tracks' | 'nextEpisode' | 'settings' | 'sources' | 'cast' | 'fullscreen' | 'report';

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
  {
    // Respaldo de nuestro botón de pantalla completa en Netflix.
    id: 'fullscreen',
    selectors: ['[data-uia^="control-fullscreen-"]'],
    labelKey: 'player.fullscreen',
  },
  {
    /**
     * La bandera del reproductor («reportar un problema»). Nuestro chrome oculta
     * la fila de arriba entera, así que sin esto se perdería. Se pinta en la
     * barra de ARRIBA y sólo mientras el control exista en la página: en la
     * vista minimizada de Netflix su chrome no se monta (medido: ningún nodo
     * `data-uia` de arriba, ni con nuestras hojas fuera ni despertando el
     * puntero), así que allí no hay nada que ofrecer y no se inventa.
     */
    id: 'report',
    selectors: ['[data-uia="control-flag-button"]'],
    labelKey: 'player.reportProblem',
  },
];

const MAPPLE_BRIDGES: readonly NativeControlBridge[] = [
  {
    // Respaldo de NUESTRO botón de pantalla completa: la barra le pide
    // `requestFullscreen` al contenedor del reproductor de la plataforma y, si
    // el navegador lo rechaza (p. ej. ventana ocluida), pulsa el control del
    // sitio. Antes esto estaba fijo a Netflix y en mapple no hacía nada.
    id: 'fullscreen',
    selectors: ['[aria-label="Enter fullscreen"]', '[aria-label="Exit fullscreen"]'],
    labelKey: 'player.fullscreen',
  },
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

/**
 * Qué puentes pinta la barra de ARRIBA, por plataforma.
 *
 * La de abajo pinta los de su sitio (episodios, pistas, siguiente…); arriba van
 * los que en el reproductor del sitio viven arriba: la bandera de Netflix.
 * `Record<MediaPlatform, …>` para que TypeScript obligue a declararlo al añadir
 * una plataforma.
 */
const TOP_BAR_BRIDGES: Record<MediaPlatform, readonly NativeControlId[]> = {
  netflix: ['report'],
  mapple: [],
  youtube: [],
  disney: [],
  hbo: [],
  prime: [],
  generic: [],
};

/** Los controles del sitio que esta plataforma ofrece en la barra de arriba. */
export function topBarBridges(platform: MediaPlatform | undefined): readonly NativeControlBridge[] {
  const ids = TOP_BAR_BRIDGES[platform ?? 'generic'] ?? [];
  return ids
    .map((id) => nativeBridge(platform, id))
    .filter((bridge): bridge is NativeControlBridge => bridge !== null);
}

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

/**
 * Cómo se VUELVE desde el reproductor, por plataforma.
 *
 * La barra superior pinta un botón «Volver» (el chevron del prototipo). Antes
 * estaba fijo a Netflix: `[data-uia="control-nav-back"]` y
 * `resolvePlayerRoot('netflix', …)`, así que en cualquier otro sitio pulsaba un
 * nodo de Netflix inexistente y caía a `history.back()`.
 */
export interface BackRule {
  /** El botón propio del sitio, si lo tiene (se despierta y se pulsa). */
  selectors?: readonly string[];
  /**
   * A dónde ir cuando el sitio no trae botón: la ficha del título, calculada
   * desde la URL del reproductor. Es el destino de la miga del sitio y de su
   * «Volver a detalles» (mapple: `/watch/tv/138501-1-1` → `/tv/138501`).
   */
  href?: (url: URL) => string | null;
}

const BACK_RULES: Record<MediaPlatform, BackRule> = {
  netflix: { selectors: ['[data-uia="control-nav-back"]'] },
  mapple: {
    href: (url) => {
      const match = /^\/watch\/(tv|movie)\/(\d+)/i.exec(url.pathname);
      return match ? `/${match[1].toLowerCase()}/${match[2]}` : null;
    },
  },
  youtube: {},
  disney: {},
  hbo: {},
  prime: {},
  generic: {},
};

/** La regla de «volver» de esta plataforma (nunca `null`: sin regla, sólo se pinta el botón). */
export function backRule(platform: MediaPlatform | undefined): BackRule {
  return BACK_RULES[platform ?? 'generic'] ?? {};
}

/**
 * Un menú del SITIO que nuestra chrome ofrece en su diseño (espejo): el popover
 * lo lee del DOM del sitio (`native-menus.ts`) y lo dibuja con nuestras clases;
 * al elegir una fila, la acción la ejecuta el nodo del sitio.
 */
export interface PlatformMenu {
  /** Qué lee el espejo. */
  kind: 'settings' | 'sources' | 'episodes' | 'actions' | 'breadcrumb';
  /** Cómo se abre el menú del sitio antes de leerlo (se pulsa sin mostrarlo). */
  selectors: readonly string[];
  /** Etiqueta del chip/fila (i18n). */
  labelKey: string;
}

const MAPPLE_MENUS: readonly PlatformMenu[] = [
  {
    kind: 'actions',
    // Medido: `nav.watch-options` (dentro del layout) con su disparador; el
    // menú se monta DENTRO del nav y se desmonta al cerrarse. Trae «Volver a
    // detalles», «Next: S1E2», favorito, ver juntos, comentario, cambiar
    // servidor e info — el equivalente a las migas y a las acciones del sitio.
    selectors: ['.watch-options-trigger'],
    labelKey: 'player.watchOptions',
  },
  {
    kind: 'episodes',
    selectors: ['[aria-label^="Episodes"]', '[aria-label^="Episodios"]'],
    labelKey: 'player.episodes',
  },
  {
    kind: 'settings',
    selectors: ['[aria-label="Settings"]', '[aria-label="Ajustes"]'],
    labelKey: 'player.videoSettings',
  },
  {
    kind: 'sources',
    selectors: ['[aria-label^="Seleccionar fuente"]', '[aria-label^="Select video source"]'],
    labelKey: 'player.videoSources',
  },
];

const PLATFORM_MENUS: Record<MediaPlatform, readonly PlatformMenu[]> = {
  netflix: [],
  mapple: MAPPLE_MENUS,
  youtube: [],
  disney: [],
  hbo: [],
  prime: [],
  generic: [],
};

/** El menú declarado para ese tipo, o `null` si la plataforma no lo tiene. */
export function platformMenu(
  platform: MediaPlatform | undefined,
  kind: PlatformMenu['kind'],
): PlatformMenu | null {
  return (PLATFORM_MENUS[platform ?? 'generic'] ?? []).find((menu) => menu.kind === kind) ?? null;
}

/** El primer selector del menú (el orden es la preferencia entre variantes de idioma). */
export function platformMenuSelector(menu: PlatformMenu): string {
  return menu.selectors.join(', ');
}
