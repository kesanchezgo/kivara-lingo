/**
 * Per-platform CSS for the "Limpieza visual" toggles in Settings:
 *  - `hideUI`     → hide chrome (controls, top bar, hover scrim).
 *  - `hideShadows` → hide the gradient overlays players draw on top/bottom of
 *                    the video to make their UI readable. These re-appear on
 *                    pointermove and are the "sombra cuando se pasa el mouse"
 *                    the user reports on HBO Max.
 *
 * Selectors are intentionally broad — players ship class-name suffix hashes
 * on every release, so we anchor on stable substrings and `data-testid`s.
 * Kivara's UI is inside Shadow DOM, so the broad selectors can't reach it.
 */
import type { SubtitleSource } from '../platform-adapters/types';

type Platform = SubtitleSource['platform'] | 'generic';

interface PlatformRules {
  hideUI: string[];
  hideShadows: string[];
}

// Common selectors to add ON TOP of the per-platform list when the user
// enables the toggle. Kept conservative because broad attribute selectors
// like `[class*="Gradient" i]` can match unintended elements on
// platforms (e.g. YouTube has gradient styles on thumbnails sidebar).
//
// Empty by default — every platform should opt-in to its own selectors
// rather than relying on these broad matches that have caused YouTube
// videos to render as black rectangles in the past.
const COMMON_HIDE_UI: string[] = [];

const COMMON_HIDE_SHADOWS: string[] = [];

const RULES: Record<Platform, PlatformRules> = {
  youtube: {
    hideUI: [
      '.ytp-chrome-top',
      '.ytp-chrome-bottom',
      '.ytp-gradient-top',
      '.ytp-gradient-bottom',
      '.ytp-pause-overlay',
      '.ytp-ce-element',
      '.ytp-iv-player-content',
      '.ytp-suggested-action',
    ],
    hideShadows: [
      '.ytp-gradient-top',
      '.ytp-gradient-bottom',
      '.ytp-shadow-content',
    ],
  },
  netflix: {
    hideUI: [
      '[data-uia="player-controls"]',
      '[data-uia="watch-video-bottom-controls"]',
      '.PlayerControlsNeo__bottom-controls',
      '.PlayerControlsNeo__top-controls',
      '.watch-video--bottom-controls-container',
    ],
    hideShadows: [
      '.watch-video--bottom-gradient',
      '.watch-video--top-gradient',
      '[class*="Gradient" i][class*="player" i]',
    ],
  },
  disney: {
    hideUI: [
      '.controls__container',
      '.controls__wrap',
      '.controls__bg-overlay',
      '.controls-bottom-wrap',
      '.controls-top-wrap',
    ],
    hideShadows: [
      '.controls__bg-overlay',
      '[class*="gradient" i][class*="controls" i]',
    ],
  },
  hbo: {
    // Max's player is a styled-components tree under `Fuse-Web-Play`. We
    // only target VISUAL chrome — control bars, headers, footers and the
    // autohider — never the root containers (`LayerContainer`,
    // `OverlayRootContainer`, `OverlayContainer-Fuse-Web-Play`). Hiding
    // those breaks the keyboard listeners HBO Max attaches at the player
    // root, which is why Space stopped pausing the video as soon as the
    // user toggled "Ocultar UI". Anchor strings here are stable across
    // releases.
    hideUI: [
      // Generic testid-style fallbacks (older Max builds expose these).
      '[data-testid="player-overlay"]',
      '[data-testid="player-controls"]',
      '[data-testid="controls-container"]',
      // Current Max/HBO chrome containers.
      '[class*="ControlsContainer"]',
      '[class*="ControlsHeader"]',
      '[class*="ControlsCenter"]',
      '[class*="ControlsCenterInfoContainer"]',
      '[class*="ControlsFooter"]',
      '[class*="ControlsFooterTop"]',
      '[class*="ControlsFooterBottom"]',
      // AutohiderContainer is the visual fade wrapper for the chrome —
      // hiding it is fine because the underlying root containers
      // (LayerContainer, OverlayRootContainer) keep the keyboard
      // listeners alive.
      '[class*="AutohiderContainer"]',
      '[class*="PlayerDrawer"]',
      '[class*="PlayerButton"]',
      '[class*="ScrubberContainer"]',
      '[class*="ScrubberInput"]',
      '[class*="ScrubberTime"]',
      '[class*="ScrubberTopInfo"]',
      '[class*="BottomTrinity"]',
      '[class*="CenterTrinity"]',
      '[class*="CastTrinity"]',
      '[class*="CastContainer"]',
      '[class*="DiscoveryTabsContainer"]',
      '[class*="ContentDiscoveryContainer"]',
      // Older variant names kept for safety.
      '[class*="PlayerControls"]',
      '[class*="player-controls"]',
      '[class*="ControlsOverlay"]',
      '[class*="controls-overlay"]',
      '[class*="ControlBar"]',
      '[class*="control-bar"]',
      '[class*="TopBar"][class*="player" i]',
    ],
    hideShadows: [
      // Targeted: only the named gradient containers. Broad `[class*="gradient"]`
      // matches accidentally on stable styled-components hashes — caused
      // black-screen reports on YouTube and unwanted hits on Max overlays.
      '[class*="TopGradient"]',
      '[class*="BottomGradient"]',
      '[class*="ControlsCenterGradient"]',
      '[class*="HoverOverlay"]',
      '[class*="hover-overlay"]',
    ],
  },
  prime: {
    hideUI: [
      '.atvwebplayersdk-overlays-container',
      '.atvwebplayersdk-bottompanel-container',
      '.atvwebplayersdk-toppanel-container',
      '.atvwebplayersdk-hideabletopbuttons-container',
    ],
    hideShadows: [
      '.atvwebplayersdk-gradient',
      '[class*="atvwebplayersdk"][class*="gradient" i]',
    ],
  },
  // mapple.fun: su fila de controles la oculta la hoja de la BARRA PROPIA
  // (`OWNED_BAR_SELECTORS`), no el cleanup general — el cleanup sólo esconde
  // capas decorativas que el usuario pide quitar.
  mapple: { hideUI: [], hideShadows: [] },
  generic: { hideUI: [], hideShadows: [] },
};

interface BuildOpts {
  hideUI: boolean;
  hideShadows: boolean;
  platform?: SubtitleSource['platform'];
  /**
   * Point 4: TRUE while the pointer is idle over the video (the chrome hides),
   * FALSE on pointer activity (the chrome shows again). Defaults to true so
   * callers that don't track the pointer keep the previous always-hidden
   * behavior.
   */
  controlsIdle?: boolean;
}

const NL = String.fromCharCode(10);

/**
 * Rule separator for a selector LIST. A CSS selector list needs a COMMA
 * between its selectors: joined with a newline alone, `A\nB\nC { … }` is ONE
 * descendant selector ("C inside B inside A") that matches nothing at all —
 * the whole cleanup sheet was inert on every platform until this was fixed.
 */
const SEP = ',' + NL;

/**
 * Native player surfaces that live INSIDE the chrome we hide, or in portals
 * anchored to it. ONE canonical list: the cleanup sheet exempts them and the
 * owned bar uses the same list to decide when to yield the pointer.
 *
 * `[role="menu"]` / `[role="dialog"]` are deliberately NOT here — they match
 * unrelated page nodes. The runtime check scopes those two to the player root.
 */
export const NATIVE_POPUP_SELECTORS: readonly string[] = [
  '[data-uia="selector-audio-subtitle"]',
  '[data-uia="selector-audio"]',
  '[data-uia="selector-subtitle"]',
  '[data-uia="episodes-selector"]',
  '[data-uia="episode-selector"]',
  '[data-uia="episodes-selector-container"]',
  '[data-uia="player-episodes"]',
  '[data-uia="player-menu"]',
];

/** Generic menu/dialog containers, only meaningful INSIDE the player. */
const SCOPED_POPUP_SELECTORS: readonly string[] = ['[role="menu"]', '[role="dialog"]'];

/**
 * The native popups BOTH Netflix sheets must keep usable — ONE list.
 *
 * `#kivara-owned-bar-netflix` (`App.tsx:552`) and `#kivara-cleanup-netflix`
 * (`App.tsx:614`) target the same row, and the cleanup sheet mounts LAST, so
 * it wins every `!important` tie. A shorter or differently scoped list there
 * silently re-hides a popup the owned bar had just exempted.
 *
 * The generic role containers are SCOPED to the player subtree: a bare
 * `[role="menu"]` would also match unrelated menus elsewhere on the page.
 * The runtime check (`nativePopupOpen`) scopes the same two to the player root.
 */
export const NETFLIX_POPUP_CSS_SELECTORS: readonly string[] = [
  ...NATIVE_POPUP_SELECTORS,
  '.watch-video [role="menu"]',
  '.watch-video [role="dialog"]',
  '[data-uia="watch-video"] [role="menu"]',
  '[data-uia="watch-video"] [role="dialog"]',
];

/**
 * Is a native popup open? The scoped selectors are matched under `scope`
 * (the player root) so a page-level dialog never makes the bar yield.
 */
/** Our own hosts: a dialog of OURS is not a native popup. */
const OUR_HOST_SELECTOR = '#kivara-lingo-host, #kivara-lingo-video-host, #kivara-lingo-bar-slot';
/**
 * Our own chrome markers. A host selector alone is not enough: in the unit
 * suites the overlay renders without its host, and our menus must never count as
 * a native popup wherever they are mounted.
 */
const OUR_OWN_CHROME_SELECTOR = '[data-kvl-player-bar], [data-kvl-player-top], [data-kvl-track-popover], [data-kvl-episodes-popover]';

/**
 * Marca en el DOM de un menú del SITIO que lo hemos abierto NOSOTROS para
 * leerlo y pulsarlo (el espejo `PlatformMenuPopover`). Ese menú queda invisible
 * —su chrome está oculto— pero su `[role="dialog"]` haría que este detector
 * creyera que hay un popup nativo y nuestra propia chrome se retiraría,
 * cerrándose el menú que acabábamos de abrir. Medido: pasaba con los ajustes de
 * mapple, cuyo panel es `[data-player-settings="panel"][role="dialog"]`.
 */
export const MIRRORED_MENU_ATTR = 'data-kvl-mirror';
/**
 * Y una marca GLOBAL, en `<html>`, mientras el espejo está abierto. Es la que
 * resuelve la carrera: el panel del sitio tarda un turno en montarse, así que
 * el detector puede verlo ANTES de que la marca llegue a su nodo y retirarnos la
 * chrome — con ella, el menú recién abierto. Con esta marca global el detector
 * sabe que cualquier diálogo del sitio es nuestro mientras leemos.
 */
export const MIRROR_OPEN_ATTR = 'data-kvl-mirror-open';
const OUR_MIRRORED_MENU_SELECTOR = `[${MIRRORED_MENU_ATTR}]`;

/**
 * A popup only counts while it OCCUPIES SPACE.
 *
 * This is the difference between "the tray yields to Netflix's drawer" and "the
 * tray is dead": a node that is present but `display: none` (or zero-size — the
 * closed shell of a menu, or the autoplay-blocked layer leaving one behind) used
 * to latch the flag ON for the rest of the episode, and the bar kept
 * `pointer-events: none` — play, seek, the menus and the tabs all stopped
 * answering, which is exactly what the owner reported as «se bugea todo /
 * cuando pongo play no funciona».
 */
function popupOccupiesSpace(el: Element): boolean {
  return el.getClientRects().length > 0;
}

export function nativePopupOpen(scope: ParentNode | null = document): boolean {
  // Mientras el espejo lee un menú del sitio, ese menú es NUESTRO.
  if (typeof document !== 'undefined' && document.documentElement.hasAttribute(MIRROR_OPEN_ATTR)) return false;
  const root = scope ?? document;
  return NATIVE_POPUP_SELECTORS.some((selector) => Array.from(document.querySelectorAll(selector)).some(popupOccupiesSpace))
    || SCOPED_POPUP_SELECTORS.some((selector) => Array.from(root.querySelectorAll(selector))
      // PR #172: our own menus are `role="dialog"` too. Counting them made the
      // tray yield — and the open menu close itself — the instant it opened.
      // A real popup belongs to the PAGE, never to our hosts.
      .some((el) => popupOccupiesSpace(el)
        && !el.closest(OUR_HOST_SELECTOR) && !el.closest(OUR_OWN_CHROME_SELECTOR)
        && !el.closest(OUR_MIRRORED_MENU_SELECTOR)));
}

/**
 * Wake the site's detached control row without touching our stylesheet.
 *
 * Netflix removes its buttons after a few idle seconds; synthetic activity
 * makes it remount them. The previous implementation removed
 * `#kivara-owned-bar-*` for 400 ms so the native row could be clicked — that
 * showed BOTH bars on top of each other. Our row is `visibility: hidden`, so
 * the native node is clickable either way.
 */
export function wakeNativeRow(root: HTMLElement | null, video: HTMLVideoElement | null): void {
  const target = root ?? video;
  if (!target) return;
  const init: MouseEventInit = { bubbles: true, clientX: 320, clientY: 200 };
  try {
    target.dispatchEvent(new MouseEvent('pointermove', init));
    target.dispatchEvent(new MouseEvent('mousemove', init));
  } catch {
    /* a detached node: the caller's click is still attempted */
  }
}

export function buildCleanupCss({ hideUI, hideShadows, controlsIdle = true, platform }: BuildOpts): string {
  if (!hideUI && !hideShadows) return '';

  const rules = RULES[platform ?? 'generic'] ?? RULES.generic;

  // The two toggles are two RULES with different declarations, so their
  // selector lists are built SEPARATELY, from the list each selector comes
  // from. The previous version merged them and re-sorted the result by a guess
  // about the selector's NAME (`/gradient/i`), which left every real shadow
  // whose name has no "gradient" in it — `.ytp-shadow-content`,
  // `.controls__bg-overlay`, `[class*="HoverOverlay"]` — without `opacity: 0`.
  const uiSelectors = Array.from(new Set(
    hideUI && controlsIdle ? [...rules.hideUI, ...COMMON_HIDE_UI] : [],
  ));
  // A selector the chrome rule already hides does not need a second rule: the
  // chrome's `visibility` wins, and `opacity: 0` there would make an
  // interactive descendant impossible to restore.
  const shadowSelectors = Array.from(new Set(
    hideShadows ? [...rules.hideShadows, ...COMMON_HIDE_SHADOWS] : [],
  )).filter((selector) => !uiSelectors.includes(selector));

  // We use `visibility: hidden` instead of `display: none` on purpose:
  // hiding the chrome should never tear down its DOM subtree, because some
  // players (notably HBO Max) attach keyboard listeners on the controls or
  // their parents. With `display: none` the listeners never fire — Space
  // stops pausing, F stops fullscreening, etc.
  //
  // `opacity: 0` is NOT used on chrome: an ancestor at zero opacity makes
  // every descendant invisible no matter what the descendant declares, so a
  // native CC / episodes menu opened while the chrome is idle disappeared.
  // `visibility` is overridable, which is what the popup exemptions do.
  // Shadows keep their fade: they have no interactive descendants and the
  // fade is the effect the setting exists for.
  const blocks: string[] = [];
  if (uiSelectors.length > 0) {
    blocks.push(`${uiSelectors.join(SEP)} {
    visibility: hidden !important;
    pointer-events: none !important;
  }`);
  }
  if (shadowSelectors.length > 0) {
    blocks.push(`${shadowSelectors.join(SEP)} {
    visibility: hidden !important;
    opacity: 0 !important;
    pointer-events: none !important;
  }`);
  }
  if (platform === 'netflix' && uiSelectors.length > 0) {
    // The chrome is hidden but its native popups must stay usable.
    blocks.push(`${NETFLIX_POPUP_CSS_SELECTORS.join(SEP)} {
    visibility: visible !important;
    opacity: 1 !important;
    pointer-events: auto !important;
  }`);
  }
  return blocks.join(NL + NL);
}

/**
 * Injects (or removes) a cleanup `<style>` element keyed off `platform`. Idempotent.
 */
export function applyCleanupCss(opts: BuildOpts): void {
  const id = `kivara-cleanup-${opts.platform ?? 'generic'}`;
  const existing = document.getElementById(id) as HTMLStyleElement | null;
  const css = buildCleanupCss(opts);
  if (!css) {
    existing?.remove();
    return;
  }
  const style = existing ?? document.createElement('style');
  style.id = id;
  style.textContent = css;
  if (!existing) document.documentElement.appendChild(style);
}

/**
 * EVERY bit of Netflix's own player chrome the owned bar replaces.
 *
 * The owner's live test still saw the ← back arrow, the ⚑ flag, the red
 * timeline, the pause screen and the contextual skip buttons: three legacy
 * selectors could not cover a player that ships several generations of
 * class names at once. Exported so the unit suite can prove, selector by
 * selector, that CSS actually applies (see pr171-owned-chrome).
 *
 * Hidden with `visibility: hidden` + `pointer-events: none` and NEVER
 * `opacity: 0`: these nodes have interactive descendants (the native CC and
 * episodes menus), and an ancestor at zero opacity cannot be undone — the
 * popup exemption list depends on being overridable. The gradients are in
 * THIS list for the same reason: `visibility` already makes them invisible.
 */
export const NETFLIX_OWNED_HIDE_SELECTORS: readonly string[] = [
  // Bottom chrome and the red timeline.
  '.watch-video--bottom-controls-container',
  '[data-uia="controls-standard"]',
  '[data-uia="watch-video-bottom-controls"]',
  '[data-uia="player-controls"]',
  '.PlayerControlsNeo__bottom-controls',
  '[data-uia="timeline-bar"]',
  '[data-uia="timeline"]',
  // Top chrome: the back arrow and the flag.
  '.watch-video--back-container',
  '.watch-video--flag-container',
  '.PlayerControlsNeo__top-controls',
  '[data-uia="control-nav-back"]',
  '[data-uia="control-flag-button"]',
  // The site's own title block (`‹ Show` + the episode line). The bar paints
  // its own, so leaving this one visible drew TWO titles — and the small
  // "Netflix" brand line above it. `textContent` still answers, which is what
  // the tags read.
  '[data-uia="video-title"]',
  '.video-title',
  '.watch-video--video-title',
  // While playback has not started, Netflix paints the site's TITLE inside the
  // autoplay-blocked layer: a bare `<h2>Stranger Things</h2>` with NO
  // `data-uia`, only a hashed class, so the layer is the stable anchor. The
  // TITLE and the "Back to Browse" line are what duplicated our own chrome
  // (the bar paints both) — and they are what this hides.
  //
  // The LAYER ITSELF and its play button stay: they are the only control that
  // can start playback in that state (Cadmium ignores an external `play()`
  // while it waits for its own button), so hiding the layer left a black
  // picture nothing could start — «cuando pongo play no funciona».
  '.watch-video--autoplay-blocked h2',
  '.watch-video--autoplay-blocked [data-uia="nfplayer-exit"]',
  // The pause screen and the contextual buttons we re-render ourselves.
  '.watch-video--evidence-overlay-container',
  '[data-uia="evidence-overlay"]',
  '[data-uia="pause-overlay"]',
  '[data-uia="player-skip-intro"]',
  '[data-uia="player-skip-recap"]',
  '[data-uia="player-skip-preplay"]',
  '[data-uia="next-episode-seamless-button"]',
  '[data-uia="next-episode-seamless-button-draining"]',
  // Native gradients.
  '.watch-video--bottom-gradient',
  '.watch-video--top-gradient',
  '[class*="watch-video--"][class*="gradient" i]',
];

/**
 * Which native containers the owned bar hides, per platform. Always-on: our
 * bar replaces this chrome for the whole session, so it does not wait for
 * the pointer to go idle the way the cleanup sheet does.
 */
const OWNED_BAR_SELECTORS: Partial<Record<Platform, string[]>> = {
  netflix: [...NETFLIX_OWNED_HIDE_SELECTORS],
  /**
   * mapple.fun. Todo lo que la barra propia ya pinta se oculta aquí:
   *
   *  - `.mapple-controls`: su fila (play, ±10 s, volumen, ajustes, imagen en
   *    imagen, pantalla completa).
   *  - el cluster de ARRIBA a la derecha, ENTERO: contiene los botones de
   *    «Fuentes de vídeo» y «Enviar a dispositivo». Antes ocultaba sólo los
   *    botones y su pastilla de cristal quedaba VACÍA sobre el vídeo (medido:
   *    115×58 px, fondo `rgba(16,17,21,.78)`, borde y `backdrop-filter:
   *    blur(20px)`) — un botón fantasma. Su menú de fuentes se monta dentro, así
   *    que se re-muestra en `OWNED_BAR_POPUP_SELECTORS`.
   *  - `nav.watch-breadcrumb`: las migas (Home › Series › Título) que el sitio
   *    pinta en la esquina de nuestro propio título.
   *  - `nav.watch-options`: el botón «Watch options» y su menú de acciones
   *    (Volver a detalles, Siguiente, Favorito, Ver juntos, Comentario, Cambiar
   *    servidor, Info). Nuestra barra superior ofrece lo mismo en su chip de
   *    opciones; el menú en sí se exime para poder pulsarlo.
   */
  mapple: [
    '.mapple-controls',
    '.mapple-netflix-player > div.absolute:has([aria-label^="Seleccionar fuente"])',
    'nav.watch-breadcrumb',
    'nav.watch-options',
    // Los dos diálogos que abrimos NOSOTROS para leerlos: se ocultan porque los
    // dibuja el espejo. Medido: sin esto se veían los DOS menús a la vez (el
    // panel de ajustes de 428 px y la lista de episodios, ambos `visible`).
    '[data-player-settings="panel"]',
    '[role="dialog"][aria-label="Episodes"], [role="dialog"][aria-label="Episodios"]',
  ],
};

/**
 * Menús nativos que el chrome oculto NO puede tapar, por plataforma.
 *
 * Regla: si ocultas un contenedor, enumera aquí los menús que viven dentro —o
 * en un portal anclado a él— porque `visibility: hidden` se hereda y el menú se
 * abriría invisible. Netflix los tiene todos dentro de la fila que ocultamos y
 * el usuario los abre con nuestros botones, así que se re-muestran.
 *
 * En mapple NO hay exenciones a propósito: sus menús (fuentes, ajustes,
 * episodios, acciones) se abren por detrás para LEERLOS y los dibuja nuestro
 * espejo (`PlatformMenuPopover`) con su buscador, sus insignias y su estado. El
 * clic funciona igual sobre un nodo oculto, así que no hace falta enseñar el
 * menú del sitio — y enseñarlo sería duplicarlo, justo lo que el dueño pidió
 * evitar.
 */
const OWNED_BAR_POPUP_SELECTORS: Partial<Record<Platform, readonly string[]>> = {
  netflix: NETFLIX_POPUP_CSS_SELECTORS,
  mapple: [],
};

/**
 * Native Netflix surfaces that live INSIDE the row we hide, or in portals
 * anchored to it. Hiding the row must not hide them: the user clicks our CC /
 * Episodes buttons and Netflix opens these. `visibility: hidden` is
 * inheritable, so every popup needs an explicit `visible`; `pointer-events`
 * and `opacity` need the same treatment or the menu renders but cannot be
 * clicked.
 *
 * The list itself is `NETFLIX_POPUP_CSS_SELECTORS`: the cleanup sheet hides
 * the same row and mounts AFTER this one, so both sheets must carry the exact
 * same exemptions.
 */
export function applyOwnedBarCss(enabled: boolean, platform?: Platform): void {
  const id = `kivara-owned-bar-${platform ?? 'generic'}`;
  const existing = document.getElementById(id) as HTMLStyleElement | null;
  const selectors = OWNED_BAR_SELECTORS[platform ?? 'generic'] ?? [];
  if (!enabled || selectors.length === 0) {
    existing?.remove();
    return;
  }
  const style = existing ?? document.createElement('style');
  style.id = id;
  const popups = OWNED_BAR_POPUP_SELECTORS[platform ?? 'generic'] ?? [];
  style.textContent = `${selectors.join(SEP)} {
  visibility: hidden !important;
  pointer-events: none !important;
}
${
  popups.length > 0
    ? `
${popups.join(SEP)} {
  visibility: visible !important;
  opacity: 1 !important;
  pointer-events: auto !important;
}`
    : ''
}`;
  if (!existing) document.documentElement.appendChild(style);
}
