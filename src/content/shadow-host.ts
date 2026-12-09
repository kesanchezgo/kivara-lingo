/**
 * ShadowHost — hardened mount point for Kivara Lingo's UI inside a host page.
 *
 * The host page (YouTube, Netflix, Disney+, etc.) is treated as adversarial:
 *
 *   1. Its `<html>` font-size is unpredictable (YouTube uses 10px so its own
 *      design system can do simple `rem` math) which silently shrinks every
 *      `rem`-based Tailwind utility — including text sizes, padding, gap,
 *      space-y, border-radius, etc.
 *   2. It can inject heavy global styles (Material Web, Material 3, custom
 *      Roboto stack with tight line-heights) that leak into the shadow tree
 *      via inheritable properties (`color`, `font-family`, `text-shadow`,
 *      `font-variant`, `letter-spacing`, …).
 *   3. Browser extensions running in the same page (Dark Reader, Stylus,
 *      etc.) repaint our colours unless we explicitly opt-out.
 *   4. SPA navigation can rip our host element from the document if we
 *      attach it under `body`.
 *   5. Tailwind v4 registers per-utility defaults via `@property` at the
 *      document level — these don't always propagate into a Shadow Root,
 *      so utilities like `space-y-2`, `shadow-md`, `ring-1`, `border` (which
 *      depends on `--tw-border-style: solid`) silently break.
 *
 * Defence in depth:
 *
 *   - **Frontier**: ShadowRoot with `mode: 'closed'`, so the page can neither
 *     read `host.shadowRoot` nor query into it — the panel's API-key inputs
 *     live inside and must stay invisible to the host.
 *   - **Inheritance cut**: `all: initial` on `:host`, then explicit defaults
 *     for typography, colour-scheme, font smoothing.
 *   - **Token pinning**: every `--text-*`, `--spacing`, `--radius-*` is
 *     redefined in `px` so utilities decouple from `<html>` font-size.
 *   - **Tailwind v4 seed**: every `--tw-*` `@property` has its `initial-value`
 *     replicated as a CSS custom property on `:host` so `var(--tw-…)` never
 *     evaluates to `initial-value` from a missing registration.
 *   - **Stacking context**: `isolation: isolate` + `contain: layout style`
 *     so the host page's `z-index`, `transform`, etc. can't reach inside.
 *   - **Dark Reader opt-out**: `data-darkreader-ignore` on the host element
 *     and a `<meta name="darkreader-lock">` on the document head.
 *   - **High Contrast**: `forced-color-adjust: none` on `:host`.
 *   - **Legacy cleanup**: any prior build's leftover `<style>` or `<link>`
 *     in `document.head` is removed on mount.
 */

import globalsCss from '../styles/globals.css?inline';
import themeCss from '../styles/theme.css?inline';
import tailwindCss from '../styles/tailwind.css?inline';
import { ensureKivaraInter } from '../ui/fonts';
import { BAR_SLOT_ID } from './ui/native-bar-slot';
// Sonner ships its layout/animation CSS as a separate file. Sonner injects
// it into `document.head` at runtime, but our React tree lives inside the
// Shadow DOM where that head-level rule is invisible — without this import
// the toast `<ol>` has no width / position and stretches across the
// viewport instead of centering at the top. Importing inline lets us drop
// the rules into our shadow stylesheet alongside Tailwind.
import sonnerCss from 'sonner/dist/styles.css?inline';

const HOST_ID = 'kivara-lingo-host';
const VIDEO_HOST_ID = 'kivara-lingo-video-host';
const REACT_ROOT_ID = 'kivara-lingo-react-root';
const VIDEO_REACT_ROOT_ID = 'kivara-lingo-video-react-root';
const PORTAL_ROOT_ID = 'kivara-lingo-portal-root';
const VIDEO_PORTAL_ROOT_ID = 'kivara-lingo-video-portal-root';

/**
 * Runs once per page. Drops a Dark Reader lock meta and removes any legacy
 * stylesheet a previous build may have left in the head — those would still
 * be processed by Dark Reader / picked up by the host page's CSS resets.
 */
let pageGuardsApplied = false;

/**
 * Host element → the shadow root mounted inside it.
 *
 * A CLOSED root is unreachable through `element.shadowRoot` — that is the
 * point — so our own modules cannot reach back through the host either. This
 * registry is how they do: the extension holds the reference it created, and
 * the page that hosts it never gets one, so the DOM the secrets live in stays
 * opaque to the page.
 */
const shadowRoots = new WeakMap<HTMLElement, ShadowRoot>();

export function getShadowRoot(host: HTMLElement | null | undefined): ShadowRoot | null {
  if (!host) return null;
  return shadowRoots.get(host) ?? null;
}

/**
 * The closed root mentioned in this path, if any.
 *
 * `event.composedPath()` stops at a CLOSED root's host for a page-side
 * (`window` / `document`) listener: measured in Chromium with a real closed
 * root and a real `keydown` dispatched from an `<input>` inside it
 * (tests/e2e/shadow-composed-path.spec.ts) — the delivered path did not
 * contain the input. jsdom gets this backwards — it delivers the input —
 * which is why the property ships pinned by an e2e test and a unit test
 * alone cannot decide it. `event.target` is retargeted to the host the same
 * way.
 *
 * That gap lands exactly on two guards in App.tsx:
 *   - the shortcut guard (`eventPathIsEditable`, content/utils/keyboard.ts)
 *     needs to know the keydown came from a text control; on a host-
 *     truncated path it reports "not typing" and the global shortcuts fire
 *     while the user types in an API-key field;
 *   - the hover guard (`overKivaraZone` here) needs to know the pointer
 *     dropped onto one of OUR zones; truncated, the cursor sitting on the
 *     subtitle — and the cursor anywhere on the bigger overlay around it —
 *     read "not over Kivara" / "over Kivara" respectively.
 *
 * Both resolve the ONE node each guard asks about, THROUGH the registry only
 * the extension can read (`getShadowRoot`) — `root.activeElement` for the
 * keyboard half, `root.elementFromPoint(x, y)` for the hover half. Neither is
 * a membership check over the whole tree: "the root contains a field /
 * a zone" over-matches a Ctrl+s aimed at a button and keeps the video parked
 * on a pointer over the empty overlay, and both failures are pinned (the
 * hover one, with real mouse coordinates, by the e2e spec).
 */
export function eventClosedRoot(event: Event): ShadowRoot | null {
  if (typeof event.composedPath !== 'function') return null;
  const path = Array.from(event.composedPath());
  for (const node of path) {
    const root = getShadowRoot(node as HTMLElement);
    if (root) return root;
  }
  return null;
}

/**
 * Is the event over one of our hover zones?
 *
 * The DOM resolver, not a presence check: the pointer sits on a zone exactly
 * when `root.elementFromPoint(event.clientX, event.clientY)` lands on (or
 * inside) a `[data-kivara-hover-zone]` element. Everything else — the
 * pointer on the fullscreen overlay's empty area, on the plate's non-subtitle
 * strips, or on the popover but not on a card inside it — reads "not over
 * Kivara", which is what App.tsx's watchdog needs to resume the video.
 */
export function overKivaraZone(event: MouseEvent): boolean {
  const path = typeof event.composedPath === 'function' ? Array.from(event.composedPath()) : [];
  for (const node of path) {
    const root = getShadowRoot(node as HTMLElement);
    if (root) {
      // The resolver, through the root the registry holds: the pointer is
      // over a zone exactly when the element under its coordinates is the
      // zone or sits inside one.
      const el = root.elementFromPoint(event.clientX, event.clientY);
      return el instanceof HTMLElement && el.closest('[data-kivara-hover-zone]') !== null;
    }
  }
  // OPEN roots (and plain page events) need nothing — the raw path already
  // carries the inner nodes, and this scan is exactly what it was before.
  for (const node of path) {
    if (node instanceof HTMLElement && node.dataset?.kivaraHoverZone === 'true') {
      return true;
    }
  }
  return false;
}

/**
 * Same registry as `ShadowHost.mount`, for tests that mount a real closed root
 * themselves and need the handle this module returns. The mount path is the
 * only writer in production; a closed root registered here is exactly the one
 * the page cannot reach.
 */
export function __registerShadowRootForTests(host: HTMLElement, root: ShadowRoot): void {
  shadowRoots.set(host, root);
}

/** Our two hosts, in the order they mount. */
const OUR_HOST_IDS = [VIDEO_HOST_ID, HOST_ID] as const;

/**
 * Does a Kivara surface hold the FOCUS right now?
 *
 * `activeElement` is per-root inside a shadow tree, so the answer is not in
 * `document.activeElement`: each of our roots answers for itself. Focus inside
 * a `[data-kivara-hover-zone]` or inside a card counts — a keyboard user
 * reading a card is as much "in a lookup" as a hand resting on the word.
 *
 * `active` is the seam the unit tests drive (happy-dom does not track the
 * active element inside a shadow root); production passes nothing.
 */
export function focusInsideKivaraZone(active?: Element | null): boolean {
  for (const id of OUR_HOST_IDS) {
    const root = getShadowRoot(document.getElementById(id));
    if (!root) continue;
    const focused = active ?? (root.activeElement as Element | null) ?? null;
    if (!(focused instanceof Element)) continue;
    if (focused.closest('[data-kivara-hover-zone="true"]')) return true;
    if (focused.closest('[role="dialog"]')) return true;
  }
  return false;
}

function applyPageGuards(): void {
  if (pageGuardsApplied) return;
  pageGuardsApplied = true;
  try {
    if (!document.querySelector('meta[name="darkreader-lock"]')) {
      const meta = document.createElement('meta');
      meta.name = 'darkreader-lock';
      document.head?.appendChild(meta);
    }
    // Strip any leftover global stylesheet from older builds. Defensive —
    // we don't expect to ever inject into the head, but a stray HMR run
    // during development can leave one behind and it would defeat the
    // shadow boundary.
    document
      .querySelectorAll<HTMLElement>('style[data-kivara-lingo], link[data-kivara-lingo]')
      .forEach((el) => el.remove());
  } catch {
    /* head may not be ready yet on document_start; the next mount picks
     * it up anyway. */
  }
}

export class ShadowHost {
  static mount(container: HTMLElement, options: { isOverlay?: boolean } = {}) {
    applyPageGuards();

    const hostElement = document.createElement('div');
    hostElement.id = options.isOverlay ? VIDEO_HOST_ID : HOST_ID;

    // Tell Dark Reader (and similar) to leave our host alone.
    hostElement.setAttribute('data-darkreader-ignore', 'true');

    // `all: initial` resets inheritable properties picked up from the host
    // page (color, font-family, text-shadow, letter-spacing, etc.) so our
    // baseline inside the shadow tree is ours, not theirs. It MUST be the
    // FIRST assignment: `all` is a shorthand that ALSO resets the
    // non-inherited layout properties set below (position, width, height,
    // z-index, pointer-events, contain), and a later assignment leaves the
    // host static and click-through — the overlay then never positions over
    // the video, which is exactly the failure the closed-root hover guard
    // surfaced in manual testing.
    hostElement.style.all = 'initial';

    // Position the host so it overlays the page without intercepting clicks
    // outside our actual interactive surfaces. Only the React tree opts back
    // into pointer-events.
    hostElement.style.position = options.isOverlay ? 'absolute' : 'fixed';
    hostElement.style.top = '0';
    hostElement.style.left = '0';
    hostElement.style.width = '100%';
    hostElement.style.height = options.isOverlay ? '100%' : '0';
    hostElement.style.zIndex = '2147483647'; // Max int32 z-index
    hostElement.style.pointerEvents = 'none';
    hostElement.style.contain = 'layout style';
    // The video host IS the player's box, so the captions can size themselves
    // against it (`cqw`) the way the native ones do — the prototype clamps the
    // plate font at a 960 px reference width. Layout containment is already on
    // (the shorthand above), so this only adds the inline-size axis the query
    // needs; the host is width:100%, its size was never content-driven.
    if (options.isOverlay) hostElement.style.containerType = 'inline-size';

    container.appendChild(hostElement);

    // CLOSED, not open: `attachShadow({mode:'open'})` exposes `host.shadowRoot`
    // to any script on the page, and the panel rendered inside that root holds
    // the user's API-key inputs and their settings. A page could read those
    // values straight out of the DOM (or wire a global listener and type into
    // the fields) — the API keys were never secret from the extension's own
    // point of view, but they were never meant to be readable from YouTube's
    // either. `getShadowRoot` above is how our code reaches a root the page
    // cannot.
    const shadowRoot = hostElement.attachShadow({ mode: 'closed' });
    shadowRoots.set(hostElement, shadowRoot);

    // Inter has to be added to `document.fonts` from the content world: a
    // @font-face declared in this stylesheet would not resolve inside the
    // closed root. Fire and forget — the system stack is the fallback.
    void ensureKivaraInter();

    // ── Layer 1: baseline stylesheet ─────────────────────────────────────
    // Pinned typography + Tailwind v4 token overrides + every --tw-* seed.
    // Lives BEFORE the main stylesheet so user-authored utilities can still
    // override individual tokens (e.g. .text-3xl uses --text-3xl, which we
    // set to 30px here but a `text-[2.5rem]` arbitrary class still wins).
    const baselineStyle = document.createElement('style');
    baselineStyle.setAttribute('data-kivara-lingo', 'baseline');
    baselineStyle.textContent = BASELINE_CSS;
    shadowRoot.appendChild(baselineStyle);

    // ── Layer 2: app stylesheet ──────────────────────────────────────────
    // Concatenated globals + theme + Tailwind utilities + sonner's own CSS
    // (sonner injects it into document.head at runtime, which can't reach
    // a Shadow Root, so we ship it inside the boundary).
    const styleEl = document.createElement('style');
    styleEl.setAttribute('data-kivara-lingo', 'app');
    styleEl.textContent = `${globalsCss}\n${themeCss}\n${tailwindCss}\n${sonnerCss}`;
    shadowRoot.appendChild(styleEl);

    const reactRoot = document.createElement('div');
    reactRoot.id = options.isOverlay ? VIDEO_REACT_ROOT_ID : REACT_ROOT_ID;
    if (!options.isOverlay) {
      // Allow clicks on panels/popovers; the host element itself stays
      // pointer-events: none so we don't capture clicks outside our React
      // tree (subtitle clicks in the player, YouTube controls, etc.).
      reactRoot.style.pointerEvents = 'auto';
    } else {
      reactRoot.style.position = 'absolute';
      reactRoot.style.inset = '0';
      reactRoot.style.pointerEvents = 'none';
      reactRoot.style.display = 'flex';
      reactRoot.style.flexDirection = 'column';
    }
    shadowRoot.appendChild(reactRoot);

    // ── Layer 3: portal container ─────────────────────────────────────────
    // The node React portals (InfoHint tooltip, toasts, dialogs) mount into,
    // handed to `PortalContainerProvider` by the mount call site. It MUST
    // live inside the shadow root: a portal to `document.body` leaves the
    // closed boundary entirely — the page's CSS and Dark Reader repaint it,
    // and native fullscreen renders only the fullscreen element's subtree, so
    // body-level content disappears. As a child of the shadow root it
    // re-parents WITH the host when fullscreen-overlay-core moves it into
    // (and back out of) the fullscreen element — a shadow tree travels with
    // its host element, so portalled UI stays visible in fullscreen.
    // Appended AFTER the react root: siblings paint in DOM order, so
    // portalled content stacks above the in-place tree at equal z-index.
    const portalContainer = document.createElement('div');
    portalContainer.id = options.isOverlay ? VIDEO_PORTAL_ROOT_ID : PORTAL_ROOT_ID;
    if (!options.isOverlay) {
      // Portalled dialogs and popovers must receive clicks (the host itself
      // stays pointer-events: none); the InfoHint tooltip opts out itself.
      portalContainer.style.pointerEvents = 'auto';
    } else {
      // Mirror the overlay react root: the portalled wrapper decides what
      // receives pointer events, exactly as it does inside the react root.
      portalContainer.style.position = 'absolute';
      portalContainer.style.inset = '0';
      portalContainer.style.pointerEvents = 'none';
    }
    shadowRoot.appendChild(portalContainer);

    // E2E-ONLY: expose the closed root so the Playwright suite can locate a
    // control's CENTER and click it with the mouse — a real gesture on the
    // real button. Locators cannot pierce `mode: 'closed'`, and driving the
    // same controls through keyboard shortcuts would not prove the button is
    // wired. A production bundle compiles this out; dist-artifacts forbids
    // the marker in `dist/`.
    if (__E2E__) {
      const registry = (window as unknown as {
        __kivaraRoots?: Record<string, { root: ShadowRoot; rect: () => DOMRect }>;
      });
      registry.__kivaraRoots = registry.__kivaraRoots ?? {};
      registry.__kivaraRoots[hostElement.id] = {
        root: shadowRoot,
        rect: () => hostElement.getBoundingClientRect(),
      };
    }

    return { hostElement, shadowRoot, reactRoot, portalContainer };
  }

  /**
   * Inline slot INSIDE the platform's native control row. No fixed/absolute
   * positioning, no capsule background: an inline-flex item of the site's
   * bar. Only the listed events stop at the host (bubble phase, AFTER React
   * handled them in the closed root) so a click on Bucle/Transcripción never
   * pauses or fullscreens the player. Pointer-motion events pass through —
   * Netflix's auto-hide timer must see activity over its bar.
   */
  static mountInlineSlot(anchor: { parent: HTMLElement; before: Node | null }) {
    applyPageGuards();
    const hostElement = document.createElement('div');
    hostElement.id = BAR_SLOT_ID;
    hostElement.setAttribute('data-darkreader-ignore', 'true');
    hostElement.style.all = 'initial';
    hostElement.style.display = 'inline-flex';
    hostElement.style.alignItems = 'center';
    hostElement.style.height = '100%';
    hostElement.style.flexShrink = '0';
    hostElement.style.pointerEvents = 'auto';
    const ref = anchor.before && anchor.before !== hostElement && anchor.before.parentNode === anchor.parent
      ? anchor.before
      : null;
    anchor.parent.insertBefore(hostElement, ref);

    const shadowRoot = hostElement.attachShadow({ mode: 'closed' });
    shadowRoots.set(hostElement, shadowRoot);
    const style = document.createElement('style');
    style.setAttribute('data-kivara-lingo', 'inline-slot');
    style.textContent = `${BASELINE_CSS}
${globalsCss}
${themeCss}
${tailwindCss}`;
    shadowRoot.appendChild(style);
    const reactRoot = document.createElement('div');
    reactRoot.id = 'kivara-lingo-bar-react-root';
    shadowRoot.appendChild(reactRoot);

    for (const type of ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup']) {
      hostElement.addEventListener(type, (event) => event.stopPropagation());
    }
    // Only Space/Enter would otherwise activate the site's focused native
    // control (pause/fullscreen). Player shortcuts — F, M, K, arrows, Escape —
    // must keep bubbling to the document.
    hostElement.addEventListener('keydown', (event) => {
      if (event.key === ' ' || event.key === 'Enter') event.stopPropagation();
    });

    if (__E2E__) {
      const registry = window as unknown as {
        __kivaraRoots?: Record<string, { root: ShadowRoot; rect: () => DOMRect }>;
      };
      registry.__kivaraRoots = registry.__kivaraRoots ?? {};
      registry.__kivaraRoots[hostElement.id] = {
        root: shadowRoot,
        rect: () => hostElement.getBoundingClientRect(),
      };
    }

    return {
      hostElement,
      shadowRoot,
      reactRoot,
      destroy: () => {
        hostElement.remove();
        shadowRoots.delete(hostElement);
        if (__E2E__) {
          const registry = window as unknown as { __kivaraRoots?: Record<string, unknown> };
          delete registry.__kivaraRoots?.[hostElement.id];
        }
      },
    };
  }
}

/* ─── Baseline CSS ──────────────────────────────────────────────────────────
 *
 * Kept as a module-level string constant so tooling (TypeScript, linters)
 * stays out of the way and the build doesn't have to re-emit it on every
 * mount call. */
const BASELINE_CSS = `
  :host {
    /* ── Box model + layout primitives ────────────────────────────────── */
    display: block;
    box-sizing: border-box;
    /* New stacking context so the host page's z-index ladder never bleeds
     * through us, and a containment context so YouTube layout thrashes
     * don't cause our subtree to re-flow. */
    isolation: isolate;
    contain: layout style;
    color-scheme: light dark;
    /* Disable Windows High Contrast Mode forced repaint on our colours;
     * we ship our own dark/light themes already. */
    forced-color-adjust: none;
    /* Prevent stray host-page text-shadow / decorations from leaking in. */
    text-shadow: none;
    text-decoration: none;
    text-transform: none;

    /* ── Typography reset ─────────────────────────────────────────────── */
    font-size: 16px;
    line-height: 1.5;
    letter-spacing: normal;
    /* Single source of truth for the font stack. Components that have to
     * pin font-family inline (popovers, subtitles, tooltips that portal
     * out of the React tree) should reference --kvl-font-sans so any
     * future tweak only happens here. */
    --kvl-font-sans: 'Kivara Inter', ui-sans-serif, system-ui, -apple-system,
      BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial,
      "Noto Sans", sans-serif, "Apple Color Emoji", "Segoe UI Emoji",
      "Segoe UI Symbol";
    font-family: var(--kvl-font-sans);
    -webkit-font-smoothing: antialiased;
    -moz-osx-font-smoothing: grayscale;

    /* ── Tailwind v4 size tokens pinned to absolute px ────────────────── */
    /* Without this, host pages that set html { font-size: 10px } (YouTube
     * does this) would shrink every rem-based utility by ≈ 62%. The
     * tokens below match Tailwind v4 defaults at 1rem = 16px. */
    --text-xs:    12px;
    --text-sm:    14px;
    --text-base:  16px;
    --text-lg:    18px;
    --text-xl:    20px;
    --text-2xl:   24px;
    --text-3xl:   30px;
    --text-4xl:   36px;
    --text-5xl:   48px;

    --spacing:    4px;          /* gap / p / m base unit */

    --radius-sm:  2px;
    --radius-md:  6px;
    --radius-lg:  8px;
    --radius-xl:  12px;
    --radius-2xl: 16px;
    --radius-3xl: 24px;

    /* ── Tailwind v4 @property --tw-* seeds ──────────────────────────── */
    /* Tailwind v4 registers per-utility defaults via @property at the
     * DOCUMENT level. Inside a Shadow Root those registrations are not
     * always honoured, so utilities like translate-*, shadow-*, ring-*,
     * space-y-*, divide-y-*, gradient-*, animate-* can silently fall back
     * to "unset" — breaking cards, drop-shadows, divider gaps, sliding
     * indicators, etc.
     *
     * IMPORTANT: only seed properties that Tailwind declares with an
     * explicit \`initial-value\`. Properties without one (--tw-shadow-color,
     * --tw-ring-color, --tw-blur, --tw-leading, --tw-rotate-x, etc.) MUST
     * remain unset — otherwise compiled rules like
     *   box-shadow: ... var(--tw-shadow-color, rgb(0 0 0 / 0.1)) ...
     * never reach the fallback and resolve to currentColor, painting a
     * spurious WHITE HALO around cards and buttons in dark mode. */

    /* transforms (with initial-value) */
    --tw-translate-x: 0;
    --tw-translate-y: 0;
    --tw-translate-z: 0;
    --tw-scale-x: 1;
    --tw-scale-y: 1;
    --tw-scale-z: 1;

    /* layout helpers (with initial-value) */
    --tw-space-y-reverse: 0;
    --tw-space-x-reverse: 0;
    --tw-divide-y-reverse: 0;
    --tw-border-style: solid;

    /* shadows + rings (with initial-value) — colour vars stay UNSET */
    --tw-shadow: 0 0 #0000;
    --tw-shadow-alpha: 100%;
    --tw-inset-shadow: 0 0 #0000;
    --tw-inset-shadow-alpha: 100%;
    --tw-ring-shadow: 0 0 #0000;
    --tw-inset-ring-shadow: 0 0 #0000;
    --tw-ring-offset-width: 0px;
    --tw-ring-offset-color: #fff;
    --tw-ring-offset-shadow: 0 0 #0000;
    --tw-outline-style: solid;

    /* drop-shadow alpha (only this filter property has initial-value) */
    --tw-drop-shadow-alpha: 100%;

    /* gradients (with initial-value) */
    --tw-gradient-from: #0000;
    --tw-gradient-via: #0000;
    --tw-gradient-to: #0000;
    --tw-gradient-from-position: 0%;
    --tw-gradient-via-position: 50%;
    --tw-gradient-to-position: 100%;

    /* content (with initial-value) */
    --tw-content: "";

    /* tw-animate-css enter/exit (with initial-value) — used by sonner
     * toasts, dialogs, popovers */
    --tw-animation-delay: 0s;
    --tw-animation-direction: normal;
    --tw-animation-fill-mode: none;
    --tw-animation-iteration-count: 1;
    --tw-enter-blur: 0;
    --tw-enter-opacity: 1;
    --tw-enter-rotate: 0;
    --tw-enter-scale: 1;
    --tw-enter-translate-x: 0;
    --tw-enter-translate-y: 0;
    --tw-exit-blur: 0;
    --tw-exit-opacity: 1;
    --tw-exit-rotate: 0;
    --tw-exit-scale: 1;
    --tw-exit-translate-x: 0;
    --tw-exit-translate-y: 0;

    /* Properties WITHOUT initial-value are intentionally NOT seeded —
     * they live their normal life via Tailwind's per-utility cascade and
     * use \`var(name, fallback)\` for sensible defaults. Seeding them to
     * an empty string would break that fallback and paint white halos. */
  }

  /* Border-box for everything inside the shadow tree. Matches Tailwind
   * Preflight, but applied here so the host page's reset (or its absence)
   * doesn't change our intent. */
  :host *,
  :host *::before,
  :host *::after {
    box-sizing: border-box;
  }

  /* The font stack, re-applied BELOW the host.
   *
   * The inline 'all: initial' set by ShadowHost.mount is an inline
   * declaration, so it beats the non-important font-family declared on
   * ':host' above — and it resets the host's own font-family to the UA
   * default, which is a SERIF face. Every descendant that inherits it renders
   * in Times: measured on Netflix with PlayerTopBar and
   * LanguageMismatchNotice, the two surfaces that carry no font utility of
   * their own. The React roots AREN'T '.kvl-ui', and form controls never
   * inherit font-family from their parent (the UA stylesheet gives them
   * their own 'font' shorthand), so both halves have to be named here: the
   * roots that inherit, and the controls that don't. */
  :host > div,
  .kvl-ui,
  button,
  input,
  select,
  textarea {
    font-family: var(--kvl-font-sans);
  }

  /* Thin, unobtrusive scrollbar for the word-popover body when a long
   * (VIP + image + etymology) card has to scroll. Matches the dark glass
   * aesthetic of the popover so it never looks like the host page's
   * native scrollbar. */
  .kvl-popover-scroll {
    scrollbar-width: thin;
    scrollbar-color: rgba(113, 113, 122, 0.5) transparent;
    overscroll-behavior: contain;
  }
  .kvl-popover-scroll::-webkit-scrollbar {
    width: 6px;
  }
  .kvl-popover-scroll::-webkit-scrollbar-track {
    background: transparent;
  }
  .kvl-popover-scroll::-webkit-scrollbar-thumb {
    background-color: rgba(113, 113, 122, 0.5);
    border-radius: 3px;
  }
  .kvl-popover-scroll::-webkit-scrollbar-thumb:hover {
    background-color: rgba(161, 161, 170, 0.7);
  }
`;
