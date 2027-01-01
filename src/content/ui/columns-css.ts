/**
 * Right-side reservation per platform (F6 · docs/REDESIGN-V2.md §3 H11,
 * decision D1).
 *
 * Netflix and Max paint their player as a fixed layer over the whole viewport:
 * a transcript column drawn on top would hide the picture. The prototype's
 * answer — and v2's — is to SHRINK the player by the width of the columns.
 * This module is the ONE place that computes that width: `App.tsx` sizes the
 * two column wrappers from `ColumnLayout` and `applyColumnsCss` writes the same
 * number into the injected stylesheet, so the picture and the columns can
 * never disagree about how much room was handed over.
 *
 * Both columns can be on screen at once (#38): the transcript rail and the
 * docked panel are neighbours, and the player gives up the width of BOTH plus
 * the gap between them. The floating (popup) panel is not a column — it never
 * reserves anything and can be dragged anywhere.
 *
 * ── Width math and the cap ─────────────────────────────────────────────────
 *
 *   required = (rail open ? RAIL_WIDTH_PX : 0)
 *            + (panel docked ? PANEL_WIDTH_PX : 0)
 *            + (both ? COLUMN_GAP_PX : 0)
 *   cap      = floor(viewport * MAX_RESERVED_FRACTION)      // 40 %
 *
 * When `required` fits under the cap the columns get their preferred widths.
 * When it does not, both shrink proportionally, but never below their
 * minimums (280 / 360 px — below that the line list and the panel tabs stop
 * being usable). Below the combined minimum, or with no measurable viewport,
 * the layout degrades to OVERLAY: nothing is reserved and the columns paint
 * over the player, exactly like the sites whose player cannot be resized.
 *
 * With these numbers the breakpoints are:
 *
 *   - rail alone             → 400 px reserved, needs viewport ≥ 700 px
 *   - panel alone            → 440 px reserved, needs viewport ≥ 900 px
 *   - rail + panel           → 840 px reserved, needs viewport ≥ 1715 px
 *                              (their combined minimum is 640 px, i.e. 1600 px
 *                              of viewport; the proportional rule lands the
 *                              practical threshold at 1715 px)
 *
 * Between those thresholds the reservation is scaled (e.g. 1920 px with both
 * columns open reserves 767 px: rail 365, panel 402). Narrower than the
 * threshold the columns float over the video. Fullscreen reuses the same
 * numbers: `fullscreen-overlay-core.ts` moves the overlay hosts inside the
 * fullscreen element, and the `:fullscreen` rule below caps the video there.
 */
import type { SubtitleSource } from '../platform-adapters/types';
import { HBO_PLAYER_CONTAINER_SELECTORS } from '../platform-adapters/hbo-max';

type Platform = SubtitleSource['platform'];

/**
 * The ONE study-column width. The transcript rail and the docked panel are
 * the same column in the same slot: when the user alternates them the right
 * edge must not move and the video must not be resized, so both take this
 * width (440 vs 400 used to jump the edge by 40 px and re-letterbox the
 * video on every switch).
 */
export const STUDY_COLUMN_WIDTH_PX = 420;
/** Preferred width of the transcript column (the study column's width). */
export const RAIL_WIDTH_PX = 420;
/** Below this the rail's line list is no longer readable. */
export const RAIL_MIN_WIDTH_PX = 360;
/** Preferred width of the docked side panel (same slot, same width). */
export const PANEL_WIDTH_PX = 420;
/** Below this the panel's tab bar stops fitting (same floor as the rail). */
export const PANEL_MIN_WIDTH_PX = 360;
/** Separator between the two columns; they butt together, the borders split them. */
export const COLUMN_GAP_PX = 0;
/** Hard ceiling for everything reserved on the right, as a viewport fraction. */
export const MAX_RESERVED_FRACTION = 0.4;

/**
 * Which columns the user currently has open. `panel` means a DOCKED panel: a
 * floating one is not a column, so it never reserves width.
 */
export interface ColumnVisibility {
  rail: boolean;
  panel: boolean;
}

export interface ColumnsUiState {
  enabled: boolean;
  railOpen: boolean;
  panelOpen: boolean;
  isPopupMode: boolean;
}

/**
 * The rail + panel visibility rule (#38), in one testable place.
 *
 * The two are independent: a docked panel is a second column BESIDE the
 * transcript, not a replacement for it. Before #38 the rail was forced hidden
 * whenever the panel was docked, which is the bug this function exists to
 * prevent from coming back.
 */
export function computeColumnVisibility({
  enabled,
  railOpen,
  panelOpen,
  isPopupMode,
}: ColumnsUiState): ColumnVisibility {
  if (!enabled) return { rail: false, panel: false };
  // Prototype contract: ONE coupled study column at a time. While the panel
  // is docked the rail steps aside (railOpen stays in storage); detaching the
  // panel to a floating window brings the rail back.
  const panel = panelOpen && !isPopupMode;
  const rail = railOpen && !panel;
  return { rail, panel };
}

export interface ColumnLayout extends ColumnVisibility {
  /** Width the rail wrapper renders at (0 when closed). */
  railWidth: number;
  /** Width the panel wrapper renders at (0 when closed or floating). */
  panelWidth: number;
  /** Space between the two columns (0 when only one is open). */
  gap: number;
  /** Width the player must give up. 0 in overlay mode. */
  reserved: number;
  /** What the columns asked for before the cap was applied. */
  required: number;
  /** 40 % of the viewport — the ceiling `reserved` can never exceed. */
  cap: number;
  /** True when the columns float over the player instead of shrinking it. */
  overlay: boolean;
}

function emptyLayout(state: ColumnVisibility, cap: number): ColumnLayout {
  return {
    rail: state.rail,
    panel: state.panel,
    railWidth: 0,
    panelWidth: 0,
    gap: 0,
    reserved: 0,
    required: 0,
    cap,
    overlay: false,
  };
}

function preferredLayout(state: ColumnVisibility, required: number, gap: number, cap: number): ColumnLayout {
  return {
    rail: state.rail,
    panel: state.panel,
    railWidth: state.rail ? RAIL_WIDTH_PX : 0,
    panelWidth: state.panel ? PANEL_WIDTH_PX : 0,
    gap,
    reserved: required,
    required,
    cap,
    overlay: false,
  };
}

/**
 * The columns keep their preferred widths but reserve NOTHING: they paint over
 * the player. `reserved` is 0 on purpose — it is the number both consumers
 * read, so no stylesheet and no inline offset may claim space.
 */
function overlayLayout(state: ColumnVisibility, required: number, gap: number, cap: number): ColumnLayout {
  return { ...preferredLayout(state, required, gap, cap), reserved: 0, overlay: true };
}

/**
 * Pure: given the open columns and a viewport width, everything the two
 * consumers (the App's inline styles and the injected CSS) need.
 */
export function computeColumnLayout(state: ColumnVisibility, viewportWidth: number): ColumnLayout {
  const width = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 0;
  const cap = Math.floor(width * MAX_RESERVED_FRACTION);
  const gap = state.rail && state.panel ? COLUMN_GAP_PX : 0;
  const required =
    (state.rail ? RAIL_WIDTH_PX : 0) + (state.panel ? PANEL_WIDTH_PX : 0) + gap;

  if (required === 0) return emptyLayout(state, cap);
  // No measurable viewport (SSR, a hidden tab): reserving blind would be a
  // guess, so the columns overlay instead and the video is never clipped.
  if (width === 0) return overlayLayout(state, required, gap, cap);
  if (required <= cap) return preferredLayout(state, required, gap, cap);

  // Over the cap: scale both columns proportionally, but respect the minimums.
  const factor = cap / required;
  const railWidth = state.rail
    ? Math.max(RAIL_MIN_WIDTH_PX, Math.floor(RAIL_WIDTH_PX * factor))
    : 0;
  const panelWidth = state.panel
    ? Math.max(PANEL_MIN_WIDTH_PX, Math.floor(PANEL_WIDTH_PX * factor))
    : 0;
  const scaled = railWidth + panelWidth + gap;
  if (scaled > cap) {
    // Even the minimums do not fit: overlay at the preferred widths.
    return overlayLayout(state, required, gap, cap);
  }
  return {
    rail: state.rail,
    panel: state.panel,
    railWidth,
    panelWidth,
    gap,
    reserved: scaled,
    required,
    cap,
    overlay: false,
  };
}

interface ColumnsRules {
  /** Windowed: the player root that must give up `reserved` on the right. */
  shrink: readonly string[];
  /** Roots positioned with `width` instead of `right`. */
  resize: readonly string[];
}

const RULES: Record<Platform, ColumnsRules> = {
  youtube: {
    // The watch page lays the player inside a flex column; `width` is what
    // actually moves the right edge. `right` would do nothing on a static box.
    shrink: [],
    resize: ['.html5-video-player', '#movie_player'],
  },
  netflix: {
    // Live-measured on a real watch page (2026-11, Chrome 157): the player
    // containers are `position: absolute` with an explicit width, so `right`
    // is over-constrained and does NOTHING — the video stayed 2246×1080 with
    // the rule applied and the columns floated over the video, covering
    // Netflix's own control row. `width` moves the player (2246→1406), the
    // same mechanism youtube's resize rule uses.
    shrink: [],
    resize: ['.watch-video', '[data-uia="watch-video"]'],
  },
  hbo: {
    // Never `#root` (the whole app shell). The player container comes from the
    // adapter that reverse-engineered Max's DOM, so both stay in sync.
    shrink: HBO_PLAYER_CONTAINER_SELECTORS,
    resize: [],
  },
  disney: {
    shrink: ['.btm-media-player', '.btm-media-overlays'],
    resize: [],
  },
  prime: {
    shrink: ['.webPlayerSDKContainer', '.atvwebplayersdk-player-container'],
    resize: [],
  },
  mapple: {
    // Medido en su reproductor (`h-dvh`, contenedor propio): `width` mueve su
    // area de vídeo igual que en Netflix/YouTube. `right` no haría nada.
    shrink: [],
    resize: ['.watch-player-layout'],
  },
  generic: { shrink: [], resize: [] },
};

export interface ColumnsCssOptions {
  platform?: Platform;
  /** Whether the extension is on — the motion sheet mounts only while enabled. */
  enabled?: boolean;
  /** Which columns are open — pass `computeColumnVisibility(...)`. */
  state: ColumnVisibility;
  /** Viewport width the cap is measured against; defaults to `window.innerWidth`. */
  viewportWidth?: number;
}

function resolveViewportWidth(explicit?: number): number {
  if (typeof explicit === 'number' && Number.isFinite(explicit)) return explicit;
  return typeof window === 'undefined' ? 0 : window.innerWidth;
}

export function buildColumnsCss(options: ColumnsCssOptions): string {
  const platform = options.platform ?? 'generic';
  const layout = computeColumnLayout(options.state, resolveViewportWidth(options.viewportWidth));
  if (layout.reserved <= 0) return '';
  const rules = RULES[platform] ?? RULES.generic;
  const width = layout.reserved;
  const blocks: string[] = [];

  // ANTI-DOUBLE-SHRINK: a platform can list BOTH a player container and a
  // CHILD of it (Disney, Prime, HBO, YouTube ads, and Netflix's
  // `.watch-video` / `.watch-video--player-view`). Applying `right`/`width`
  // to both subtracts the reservation twice and leaves a dead band. Every
  // selector excludes any descendant of a selector in the same list, so only
  // the outermost container matches.
  const exclusive = (selectors: readonly string[]): string => {
    const list = Array.from(new Set(selectors));
    return list
      .map((sel) => `${sel}:not(:is(${list.join(', ')}) ${sel}):not(:fullscreen):not(:-webkit-full-screen)`)
      .join(',\n');
  };

  if (rules.shrink.length > 0) {
    blocks.push(`${exclusive(rules.shrink)} {
      right: ${width}px !important;
    }`);
  }
  if (rules.resize.length > 0) {
    // `calc(100% - width)` keeps the player's own aspect handling; only the
    // right edge moves, so the native controls stay where the site drew them.
    blocks.push(`${exclusive(rules.resize)} {
      width: calc(100% - ${width}px) !important;
      max-width: calc(100vw - ${width}px) !important;
    }`);
  }
  if (blocks.length === 0) return '';
  // PR #176 · fullscreen: the UA stylesheet applies
  // `:not(:root):fullscreen { width: 100% !important; max-width: none !important; }`
  // to the fullscreen element ITSELF, so fighting it there loses. The
  // reservation instead lands on the fullscreen element's DIRECT children —
  // the player container AND the hosts our chrome is portaled into — so the
  // video area measures exactly calc(100% - width) with zero overlap over the
  // right column, and both snap back the moment fullscreen ends.
  // Y la reserva se hace SÓLO estrechando (`width`), NUNCA moviendo (`right`):
  // medido en mapple, con la columna abierta y el reproductor en pantalla
  // completa, `right: 420px` sobre un hijo POSICIONADO lo desplaza a la
  // izquierda — el vídeo quedaba en `x = −417` y media imagen fuera de pantalla,
  // con la barra incluida («se bugea al maximizar con el panel»). Con
  // `right: auto` y el ancho recortado, el hijo se queda pegado a la izquierda y
  // la franja reservada aparece a la derecha, que es donde vive la columna.
  blocks.push(`:fullscreen > *:not(#kivara-lingo-host):not(style):not(script) {
    width: calc(100% - ${width}px) !important;
    max-width: calc(100% - ${width}px) !important;
    right: auto !important;
  }`);
  return blocks.join('\n\n');
}

/**
 * Platforms whose player sizes the video INLINE and does not observe a
 * stylesheet change on its own. YouTube caches the measured width, so a rule
 * that moves the right edge leaves the `<video>` at its old size — cropped,
 * not shrunk — until the player re-measures. A synthetic `resize` is the
 * site's own re-measure path.
 */
// PR #177: ONLY YouTube. On the DRM platforms (netflix/disney/hbo/prime) a
// synthetic `Event('resize')` during playback forces the page to re-layout and
// re-letters over a protected DirectComposition surface — the exact churn that
// ends in a TDR. The reservation is CSS: the player re-styles on its own when
// the rule changes; no event is ever fired at it.
const NEEDS_RESIZE_EVENT: ReadonlySet<Platform> = new Set<Platform>(['youtube']);

function notifyPlayerResize(platform: Platform): void {
  if (!NEEDS_RESIZE_EVENT.has(platform)) return;
  if (typeof window === 'undefined') return;
  // Dispatched AFTER the <style> is in (or out of) the document: a listener
  // that reads `offsetWidth` in its handler forces layout with the new rule,
  // so no animation frame is needed. App's own resize handler runs here too
  // and re-reads `innerWidth`, which has not changed — React bails out, so
  // there is no apply → dispatch → apply loop.
  window.dispatchEvent(new Event('resize'));
}

/**
 * The 300 ms ease the prototype gives its stage (`duration-300`), applied to
 * whichever property this platform's player reserves with: `width` where the
 * player is resized, `right` where it is only inset.
 *
 * `prefers-reduced-motion` turns it off, and a platform whose layout is not
 * ours (YouTube's flex player) keeps its own transition: the sheet only ever
 * names the selectors we drive.
 */
function applyColumnMotion(platform: Platform): void {
  const id = `kivara-col-motion-${platform}`;
  // R4B.8.1: install once, never remove on close. Closing the last column must
  // not drop the ease for the next open — and re-writing an existing sheet
  // would force a full re-style of the page on every apply (PR #177 swapchain
  // churn). Only teardown / disable removes it (see applyColumnsCss).
  if (document.getElementById(id)) return;
  const rules = RULES[platform] ?? RULES.generic;
  const selectors = [...rules.shrink, ...rules.resize];
  if (selectors.length === 0) return;
  const style = document.createElement('style');
  const transition = '300ms cubic-bezier(.32, .72, 0, 1)';
  // `max-width` is set by the reservation rule too: without transitioning it
  // the browser clamps the box to the final width on frame one and the width
  // transition becomes invisible (measured live on Netflix 2026-12-31).
  // The base `max-width: 100vw` gives the transition a measurable start value
  // (`none` → length is not interpolable).
  const maxWidthBase = rules.resize.length > 0
    ? `${rules.resize.join(', ')} { max-width: 100vw; }`
    : '';
  style.id = id;
  style.textContent = `${selectors.join(', ')} {
  transition: width ${transition}, max-width ${transition}, right ${transition} !important;
}
${maxWidthBase}
@media (prefers-reduced-motion: reduce) {
  ${selectors.join(', ')} { transition: none !important; }
}`;
  document.documentElement.appendChild(style);
}

/** Inject (or remove) the reservation style. Idempotent per platform. */
export function applyColumnsCss(options: ColumnsCssOptions): void {
  const platform = options.platform ?? 'generic';
  const id = `kivara-columns-${platform}`;
  const existing = document.getElementById(id) as HTMLStyleElement | null;
  const css = buildColumnsCss(options);

  // The player's own resize is ANIMATED, like the prototype's
  // `transition-[flex-basis] duration-300`: the picture narrows smoothly as the
  // column opens and widens as it closes. PR #174 had removed it for the DRM
  // swapchain, and the owner's call is that the prototype's motion wins — the
  // ease is the design and the column is the same one the prototype animates.
  // A separate sheet, so `#kivara-columns-*` keeps its no-columns contract.
  // The FIRST reservation is not animated: the prototype opens with its rail
  // already in place, and animating the mount made the player settle for 300 ms
  // before anything could be measured or clicked. The ease is for the toggles.
  // R4B.8.1: `data-kvl-columns` is cleared on close, so it cannot drive the
  // ease on the next open. `data-kvl-columns-ready` marks "the first enabled
  // apply already happened" (boot initial): after that every reservation /
  // removal keeps the motion sheet installed, and only teardown / disable
  // (`enabled: false`) clears it. The very first enabled apply stays un-eased.
  const disabled = options.enabled === false;
  if (disabled) {
    document.getElementById(`kivara-col-motion-${platform}`)?.remove();
    document.documentElement.removeAttribute('data-kvl-columns-ready');
  }
  const readyBefore = document.documentElement.getAttribute('data-kvl-columns-ready') === '1';
  if (options.enabled === true) {
    // Install the ease on the boot apply too (rail closed at boot): no width
    // changes then, so the first user toggle is already animated. The only
    // un-eased apply is a boot that starts with a column already open.
    if ((css && readyBefore) || !css) applyColumnMotion(platform);
    document.documentElement.setAttribute('data-kvl-columns-ready', '1');
  }

  if (!css) {
    // Closing the first reservation after boot: install the ease BEFORE the
    // width rule leaves so the player gives its space back with the same
    // 300 ms motion as the column.
    if (options.enabled === true && existing !== null) applyColumnMotion(platform);
    const removed = existing !== null;
    existing?.remove();
    document.documentElement.removeAttribute('data-kvl-columns');
    // The player was shrunk and is back to its own layout: same nudge, so
    // YouTube re-measures instead of keeping the narrow box.
    if (removed) notifyPlayerResize(platform);
    return;
  }
  // PR #177: real idempotency. Re-writing `textContent` invalidates the
  // document's style sheets and forces a full re-style of the page — over DRM
  // video that is a swapchain churn for the SAME css. When nothing changed,
  // this apply is a no-op, resize nudge included.
  if (existing !== null && existing.textContent === css) {
    document.documentElement.setAttribute('data-kvl-columns', '1');
    return;
  }
  const style = existing ?? document.createElement('style');
  style.id = id;
  style.textContent = css;
  if (!existing) document.documentElement.appendChild(style);
  document.documentElement.setAttribute('data-kvl-columns', '1');
  notifyPlayerResize(platform);
}
