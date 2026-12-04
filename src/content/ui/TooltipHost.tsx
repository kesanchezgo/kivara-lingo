// language: TSX, file: src/content/ui/TooltipHost.tsx, runtime: Chrome MV3 content script, target: Kivara's CLOSED shadow roots
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * Delegated tooltip system for every Kivara surface — the content-script port
 * of `.mock/src/app/components/TooltipHost.tsx`.
 *
 * Replaces every native `title="..."` with the same surface InfoHint renders:
 *  - no wrapper nodes (nothing breaks flex/grid or `:scope > child` rules);
 *  - theme inheritance: `[data-chrome]` / `.kvl-cinema-pill` / `[data-tok-idx]`
 *    stay obsidian, panels follow `.dark` / `.light`;
 *  - shortcuts (`Alt+R`, `Ctrl+Shift+S`, `Reproducir (P)`, `a · b`) render as
 *    <kbd>, `\n` opens a second line;
 *  - `.truncate` / `.line-clamp-*` targets whose text already fits are
 *    suppressed, `.kvl-hint` triggers keep their own InfoHint;
 *  - a dialog/popover/menu/toast that is already open suppresses or displaces
 *    the tip instead of covering it.
 *
 * WHY ONE INSTANCE OVER TWO ROOTS (instead of mounting two TooltipHosts)
 * ----------------------------------------------------------------------
 * The content script lives in TWO closed shadow roots (shadow-host.ts): the
 * panel host and the video overlay host. Two independent instances cannot
 * work here, because inside a CLOSED root an event listened for at the
 * document level is retargeted to the host element — `event.target` is the
 * host, so `target.closest('[data-kvl-tip]')` finds nothing and neither
 * `document.elementFromPoint` nor `document.querySelectorAll` can see the
 * control being hovered. Every listener and every query MUST run against the
 * root itself. Given that, two instances would duplicate the global viewport
 * listeners and the `Element.prototype.removeAttribute` patch, and two
 * `active` states could paint two tooltips when the pointer crosses from the
 * panel into the player.
 *
 * So this host takes `roots`: each entry is resolved to the ShadowRoot that
 * owns it (an entry may be the ShadowRoot or any element inside it — e.g. the
 * per-root portal container), and the host installs one listener set + one
 * MutationObserver per root. A single `active` tip records the root AND the
 * portal container it belongs to, and `createPortal` renders it into that
 * container — a child of the SAME root as its trigger, so the shadow
 * stylesheet applies and the tooltip travels with the host (including
 * fullscreen re-parenting). The tooltip is never portalled to
 * `document.body`, and the page's own `<body>` is never observed.
 *
 * Shadow-root adaptations vs. the mock:
 *  - document-level pointer/focus listeners → per-root listeners (retargeting);
 *  - `document.elementFromPoint` → `shadowRoot.elementFromPoint` (occlusion);
 *  - `document.querySelectorAll(POPOVER_SELECTOR)` → per-root queries;
 *  - `document.fullscreenElement` portal switching → unnecessary, the host
 *    element carries the shadow tree into fullscreen;
 *  - a fixed tooltip inside a shadow host is positioned against the host
 *    (`contain: layout` makes it the containing block), so the viewport
 *    coordinates are translated by the host's rect before rendering.
 */

const COLD_DELAY_MS = 240;
const WARM_DELAY_MS = 45;
const WARM_WINDOW_MS = 360;
const GAP = 7;
const VIEWPORT_PAD = 8;
const MAX_WIDTH = 248;
const Z_INDEX = 2147483647;

const POPOVER_SELECTOR =
  '[role="dialog"], .kvl-obsidian-popover, [data-radix-popper-content-wrapper], [data-sonner-toast]';

const COMBO_SEGMENT_RE =
  /^(?:(?:Ctrl|Alt|Shift|Meta|Cmd|Opt)\s*\+\s*(?:rueda|scroll|\S+))(?:\s*\/\s*(?:Ctrl|Alt|Shift|Meta|Cmd|Opt)\s*\+\s*\S+)*$/i;
const PAREN_KEY_RE = /^(.+?)\s+\(([A-Z0-9])\)$/;
const BARE_KEY_RE = /^\(([A-Z0-9])\)$/;

/** A root to manage: a ShadowRoot, or any element INSIDE one. */
export type TooltipRoot = HTMLElement | ShadowRoot;

export interface TooltipHostProps {
  /**
   * Roots covered by this host. An element entry is resolved to the
   * ShadowRoot that contains it; the element itself is the portal target.
   * `document.body` / `<html>` entries are ignored on purpose — the host page
   * is never observed.
   */
  roots: ReadonlyArray<TooltipRoot | null | undefined>;
}

interface ManagedScope {
  /** Event target + MutationObserver scope + query root. */
  scope: TooltipRoot;
  /** Where the tooltip is portalled. Always inside `scope`. */
  container: TooltipRoot;
  /** Shadow host (containing block for the fixed tooltip), null in light DOM. */
  hostEl: HTMLElement | null;
}

interface ActiveTip {
  el: HTMLElement;
  text: string;
  warm: boolean;
  managed: ManagedScope;
}

interface TipPos {
  left: number;
  top: number;
  side: 'top' | 'bottom';
  isDark: boolean;
}

/* ── Root resolution ───────────────────────────────────────────────────── */

const rootIds = new WeakMap<object, number>();
let nextRootId = 1;

function rootIdOf(root: TooltipRoot): number {
  const known = rootIds.get(root);
  if (known !== undefined) return known;
  const id = nextRootId++;
  rootIds.set(root, id);
  return id;
}

function shadowRootOf(node: Node): ShadowRoot | null {
  if (typeof ShadowRoot !== 'undefined' && node instanceof ShadowRoot) return node;
  // Cross-realm fallback: a DocumentFragment that exposes `host` IS a
  // ShadowRoot even when the constructor identity differs.
  if (node.nodeType === 11 && (node as ShadowRoot).host instanceof Node) {
    return node as ShadowRoot;
  }
  return null;
}

/** `<body>` / `<html>` are the host page, never a Kivara surface. */
function isPageRoot(node: Node): boolean {
  return node === document.body || node === document.documentElement;
}

function resolveScopes(
  roots: ReadonlyArray<TooltipRoot | null | undefined>,
): ManagedScope[] {
  const out: ManagedScope[] = [];
  const seen = new Set<TooltipRoot>();
  for (const item of roots) {
    if (!item) continue;
    let scope: TooltipRoot = item;
    let hostEl: HTMLElement | null = null;
    const asShadow = shadowRootOf(item);
    if (asShadow) {
      scope = asShadow;
      hostEl = asShadow.host instanceof HTMLElement ? asShadow.host : null;
    } else if (item instanceof HTMLElement) {
      const owner = shadowRootOf(item.getRootNode());
      if (owner) {
        // Listen where the events travel and the controls live, not on the
        // one container node we happen to be handed.
        scope = owner;
        hostEl = owner.host instanceof HTMLElement ? owner.host : null;
      }
    }
    if (isPageRoot(scope)) continue;
    if (seen.has(scope)) continue;
    seen.add(scope);
    out.push({ scope, container: item, hostEl });
  }
  return out;
}

/* ── Tip content rules ─────────────────────────────────────────────────── */

function isDarkSurfaceFor(el: HTMLElement): boolean {
  if (el.closest('[data-chrome], .kvl-cinema-pill, [data-tok-idx]')) return true;
  const themed = el.closest('.dark, .light');
  if (themed) return themed.classList.contains('dark');
  // `closest` stops at the shadow boundary: the host carries the class the
  // content script syncs from the store (App.tsx), so ask it directly.
  const root = shadowRootOf(el.getRootNode());
  if (root) return root.host instanceof HTMLElement && root.host.classList.contains('dark');
  return document.documentElement.classList.contains('dark');
}

function normalizeCompare(value: string): string {
  return value.replace(/\s+/g, ' ').trim().replace(/^["“«]|["”»]$/g, '').trim();
}

function isFocusVisible(el: HTMLElement): boolean {
  try {
    return el.matches(':focus-visible');
  } catch {
    return false;
  }
}

function shouldSuppressTip(el: HTMLElement, tip: string): boolean {
  const cleanTip = tip.trim();
  if (!cleanTip) return true;
  if (el.closest('.kvl-hint')) return true;
  if (el.closest('[inert]')) return true;
  if (el.getClientRects().length === 0) return true;
  // Do not cover a popover/menu that is already deployed over the trigger.
  if (
    el.getAttribute('aria-expanded') === 'true' &&
    (el.hasAttribute('aria-haspopup') || el.hasAttribute('data-tok-idx') || el.hasAttribute('aria-controls'))
  ) {
    return true;
  }
  const visibleText = normalizeCompare(el.textContent ?? '');
  const normTip = normalizeCompare(cleanTip);
  if (visibleText && visibleText === normTip) {
    const className = typeof el.className === 'string' ? el.className : '';
    const isTruncatable =
      el.classList.contains('truncate') || /\bline-clamp-\d+\b/.test(className);
    if (isTruncatable) {
      const overflowing =
        el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
      return !overflowing;
    }
    const cs = window.getComputedStyle(el);
    if (cs.textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth + 1) {
      return false;
    }
    return true;
  }
  return false;
}

function rectsOverlap(
  a: { left: number; top: number; right: number; bottom: number },
  b: DOMRect,
  pad = 6,
): boolean {
  return !(
    a.right + pad <= b.left ||
    a.left - pad >= b.right ||
    a.bottom + pad <= b.top ||
    a.top - pad >= b.bottom
  );
}

/** `elementFromPoint` for a root: a ShadowRoot answers only if asked directly. */
function hitTest(scope: TooltipRoot, x: number, y: number): Element | null {
  const candidate = scope as unknown as {
    elementFromPoint?: (px: number, py: number) => Element | null;
  };
  try {
    if (typeof candidate.elementFromPoint === 'function') {
      return candidate.elementFromPoint(x, y);
    }
    if (scope instanceof HTMLElement) {
      return scope.ownerDocument.elementFromPoint(x, y);
    }
  } catch {
    // Detached root during teardown — no occlusion decision to make.
  }
  return null;
}

/* ── Rendering ─────────────────────────────────────────────────────────── */

function TipKbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex items-center h-[18px] px-1.5 rounded-[5px] text-[10.5px] font-semibold leading-none text-zinc-600 dark:text-zinc-200 bg-black/[0.055] dark:bg-white/[0.09] ring-1 ring-inset ring-black/[0.09] dark:ring-white/[0.13] whitespace-nowrap shrink-0">
      {children}
    </kbd>
  );
}

function renderTipLine(line: string, secondary: boolean): ReactNode {
  const trimmed = line.trim();

  const parenMatch = PAREN_KEY_RE.exec(trimmed);
  if (parenMatch) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <span>{parenMatch[1]}</span>
        <TipKbd>{parenMatch[2]}</TipKbd>
      </span>
    );
  }
  // A line that is ONLY the key, e.g. "(P)".
  const bareMatch = BARE_KEY_RE.exec(trimmed);
  if (bareMatch) return <TipKbd>{bareMatch[1]}</TipKbd>;

  // A whole line that is one combo ("Ctrl+Shift+S"): no prose to mix with,
  // so the mock's early return left it as plain text. Render the key.
  if (COMBO_SEGMENT_RE.test(trimmed)) return <TipKbd>{trimmed}</TipKbd>;

  const parts = trimmed.split(' · ');
  if (parts.length <= 1 || !parts.some((part) => COMBO_SEGMENT_RE.test(part.trim()))) {
    return trimmed;
  }

  const nodes: ReactNode[] = [];
  let proseBuf: string[] = [];
  const flushProse = (keyPrefix: string) => {
    if (!proseBuf.length) return;
    nodes.push(<span key={keyPrefix}>{proseBuf.join(' · ')}</span>);
    proseBuf = [];
  };

  parts.forEach((rawPart, idx) => {
    const part = rawPart.trim();
    if (COMBO_SEGMENT_RE.test(part)) {
      flushProse(`p-${idx}`);
      const subCombos = part.split(/\s*\/\s*/);
      if (subCombos.length > 1) {
        nodes.push(
          <span key={`k-${idx}`} className="inline-flex items-center gap-1 shrink-0">
            {subCombos.map((sub, subIdx) => (
              <Fragment key={sub}>
                {subIdx > 0 && (
                  <span className={secondary ? 'opacity-60' : 'text-zinc-400 dark:text-zinc-500'}>/</span>
                )}
                <TipKbd>{sub}</TipKbd>
              </Fragment>
            ))}
          </span>,
        );
      } else {
        nodes.push(<TipKbd key={`k-${idx}`}>{part}</TipKbd>);
      }
    } else {
      proseBuf.push(part);
    }
  });
  flushProse('p-end');

  return <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1">{nodes}</span>;
}

/* ── Host ──────────────────────────────────────────────────────────────── */

/* One removeAttribute patch for every mounted host. Two hosts can be alive at
 * once (panel + overlay in different roots); each contributes its own tracked
 * WeakSet, the patch consults all of them, and the original is restored only
 * when the LAST host releases it. A per-instance restore would leave the other
 * host's patch on the prototype or strip it while still in use. */
const patchTrackedTips = new Set<WeakSet<HTMLElement>>();
let realRemoveAttribute: typeof Element.prototype.removeAttribute | null = null;

function patchedRemoveAttribute(this: Element, qualifiedName: string): void {
  realRemoveAttribute!.call(this, qualifiedName);
  if (qualifiedName.toLowerCase() !== 'title') return;
  if (!(this instanceof HTMLElement)) return;
  for (const tracked of patchTrackedTips) {
    if (tracked.delete(this)) {
      realRemoveAttribute!.call(this, 'data-kvl-tip');
      break;
    }
  }
}

/** Ref-counted acquire; returns the matching release. */
export function acquireRemoveAttributePatch(tracked: WeakSet<HTMLElement>): () => void {
  if (patchTrackedTips.size === 0) {
    realRemoveAttribute = Element.prototype.removeAttribute;
    Element.prototype.removeAttribute = patchedRemoveAttribute;
  }
  patchTrackedTips.add(tracked);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    patchTrackedTips.delete(tracked);
    if (patchTrackedTips.size === 0 && realRemoveAttribute) {
      Element.prototype.removeAttribute = realRemoveAttribute;
      realRemoveAttribute = null;
    }
  };
}

/** The ORIGINAL removeAttribute — never the patch, which would recurse. */
function directRemoveAttribute(el: Element, name: string): void {
  (realRemoveAttribute ?? Element.prototype.removeAttribute).call(el, name);
}

export function TooltipHost({ roots }: TooltipHostProps) {
  const [active, setActive] = useState<ActiveTip | null>(null);
  const [pos, setPos] = useState<TipPos | null>(null);

  const tipRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | null>(null);
  const hoveredElRef = useRef<HTMLElement | null>(null);
  const activeElRef = useRef<HTMLElement | null>(null);
  const isOpenRef = useRef<boolean>(false);
  const lastShownAtRef = useRef<number>(0);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const activeScopeRef = useRef<TooltipRoot | null>(null);
  // The effect subscribes by identity key; the live array rides the ref, so a
  // caller passing a fresh array each render does not tear the listeners down.
  const rootsRef = useRef(roots);
  rootsRef.current = roots;

  isOpenRef.current = active !== null;
  activeElRef.current = active?.el ?? null;
  activeScopeRef.current = active?.managed.scope ?? null;

  const rootsKey = roots.map((root) => (root ? rootIdOf(root) : 0)).join(',');

  useEffect(() => {
    const scopes = resolveScopes(rootsRef.current);
    if (!scopes.length) return;

    const trackedTips = new WeakSet<HTMLElement>();
    const releasePatch = acquireRemoveAttributePatch(trackedTips);

    const findOpenPopovers = (): HTMLElement[] => {
      const found: HTMLElement[] = [];
      for (const managed of scopes) {
        const list = managed.scope.querySelectorAll<HTMLElement>(POPOVER_SELECTOR);
        for (let i = 0; i < list.length; i++) found.push(list[i]);
      }
      return found;
    };

    const absorbElementTitle = (el: HTMLElement) => {
      if (!el.hasAttribute('title')) return;
      const raw = el.getAttribute('title') ?? '';
      // `directRemoveAttribute`: removing `title` through the patched method
      // would erase the `data-kvl-tip` stored two lines below.
      directRemoveAttribute(el, 'title');
      if (raw.trim()) {
        el.setAttribute('data-kvl-tip', raw);
        trackedTips.add(el);
        if (
          el.matches('button, a, [role="button"], [role="radio"], [role="tab"], [role="switch"]') &&
          !el.hasAttribute('aria-label') &&
          !el.hasAttribute('aria-labelledby') &&
          !(el.textContent ?? '').trim()
        ) {
          el.setAttribute('aria-label', raw.split('\n')[0].trim());
        }
      } else {
        trackedTips.delete(el);
        directRemoveAttribute(el, 'data-kvl-tip');
      }
    };

    const sweepSubtree = (root: ParentNode) => {
      if (root instanceof HTMLElement && root.hasAttribute('title')) {
        absorbElementTitle(root);
      }
      const list = root.querySelectorAll?.('[title]');
      if (!list) return;
      for (let i = 0; i < list.length; i++) {
        const node = list[i];
        if (node instanceof HTMLElement) absorbElementTitle(node);
      }
    };

    // Initial sweep per root (the page's body is never touched).
    for (const managed of scopes) sweepSubtree(managed.scope);

    const clearTimer = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const closeNow = (markWarm = false) => {
      clearTimer();
      hoveredElRef.current = null;
      if (isOpenRef.current && markWarm) {
        lastShownAtRef.current = Date.now();
      }
      isOpenRef.current = false;
      setActive((prev) => {
        if (prev && markWarm) lastShownAtRef.current = Date.now();
        return null;
      });
    };

    const scheduleFor = (
      el: HTMLElement,
      managed: ManagedScope,
      immediate = false,
      warmHint = false,
    ) => {
      clearTimer();
      const raw = el.getAttribute('data-kvl-tip') ?? '';
      if (shouldSuppressTip(el, raw)) {
        if (isOpenRef.current) lastShownAtRef.current = Date.now();
        isOpenRef.current = false;
        setActive((prev) => {
          if (prev) lastShownAtRef.current = Date.now();
          return null;
        });
        return;
      }
      const isWarm =
        immediate ||
        warmHint ||
        isOpenRef.current ||
        (lastShownAtRef.current > 0 && Date.now() - lastShownAtRef.current < WARM_WINDOW_MS);
      if (isOpenRef.current) {
        lastShownAtRef.current = Date.now();
        isOpenRef.current = false;
        setActive(null);
      }
      const delay = immediate ? 0 : isWarm ? WARM_DELAY_MS : COLD_DELAY_MS;
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        if (!el.isConnected || hoveredElRef.current !== el) return;
        // Another overlay or card must not have covered the element under
        // the cursor. The hit test runs against the OWNING root — at
        // document level a closed root answers with its host and every
        // check would fail.
        const pt = lastPointerRef.current;
        if (!immediate && pt) {
          const topHit = hitTest(managed.scope, pt.x, pt.y);
          if (topHit && !el.contains(topHit) && !topHit.contains(el)) return;
          // The owning root answered for itself; a page-level layer can still
          // cover the WHOLE Kivara host (consent wall, site modal). At document
          // level a closed root answers with its host, so anything that is not
          // the host and not inside it is a foreign top layer.
          if (managed.scope instanceof ShadowRoot) {
            const host = managed.scope.host;
            const docHit = host.ownerDocument.elementFromPoint(pt.x, pt.y);
            if (docHit && docHit !== host && !host.contains(docHit)) return;
          }
        }
        const latest = el.getAttribute('data-kvl-tip') ?? '';
        if (shouldSuppressTip(el, latest)) return;
        lastShownAtRef.current = Date.now();
        isOpenRef.current = true;
        setActive({ el, text: latest, warm: isWarm, managed });
      }, delay);
    };

    /** One observer per root: mutations of the page are never delivered here. */
    const observers: MutationObserver[] = [];
    for (const managed of scopes) {
      const domObserver = new MutationObserver((mutations) => {
        let dialogMounted = false;
        for (const m of mutations) {
          if (m.type === 'attributes' && m.target instanceof HTMLElement) {
            // Subtitle tokens toggle aria-expanded on hover. React commits the
            // selection update through them; mutating the plate from this
            // observer broke Shift+click selection (E2E behaviour.spec). They
            // never carry a managed tip.
            if (m.target.closest('.kvl-tok')) continue;
            if (m.target.hasAttribute('title')) {
              absorbElementTitle(m.target);
            }
            if (m.target === activeElRef.current) {
              const latest = m.target.getAttribute('data-kvl-tip') ?? '';
              if (shouldSuppressTip(m.target, latest)) {
                setActive(null);
              } else {
                setActive((prev) =>
                  prev && prev.el === m.target && prev.text !== latest
                    ? { ...prev, text: latest, warm: true }
                    : prev,
                );
              }
            }
          } else if (m.type === 'childList') {
            for (let i = 0; i < m.addedNodes.length; i++) {
              const n = m.addedNodes[i];
              if (n instanceof HTMLElement) {
                sweepSubtree(n);
                if (n.matches?.(POPOVER_SELECTOR) || n.querySelector?.(POPOVER_SELECTOR)) {
                  dialogMounted = true;
                }
              }
            }
          }
        }
        // A popover/menu just opened: a tip anchored outside it must yield.
        if (dialogMounted && activeElRef.current) {
          const current = activeElRef.current;
          const popovers = findOpenPopovers();
          for (let i = 0; i < popovers.length; i++) {
            if (!popovers[i].contains(current) && popovers[i].getClientRects().length > 0) {
              closeNow(false);
              break;
            }
          }
        }
        if (activeElRef.current && !activeElRef.current.isConnected) {
          closeNow(false);
        }
      });

      domObserver.observe(managed.scope, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['title', 'aria-expanded', 'disabled', 'aria-disabled'],
      });
      observers.push(domObserver);
    }

    /* Pointer + focus listeners live ON the root: inside a closed root the
     * document-level target is the host, so a document listener can never
     * resolve the control being hovered. */
    const cleanups: Array<() => void> = [];

    for (const managed of scopes) {
      const onPointerOver = (e: PointerEvent) => {
        if (e.pointerType === 'touch') return;
        lastPointerRef.current = { x: e.clientX, y: e.clientY };
        if (e.buttons !== 0) {
          closeNow(false);
          return;
        }
        const target = e.target instanceof Element ? e.target : null;
        if (!target) return;
        if (activeScopeRef.current && activeScopeRef.current !== managed.scope) {
          // The pointer crossed into another Kivara root: one tip at a time.
          closeNow(true);
        }
        if (target.closest('.kvl-hint, .kvl-tok')) {
          closeNow(false);
          return;
        }
        const tipEl = target.closest<HTMLElement>('[data-kvl-tip]');
        if (tipEl === hoveredElRef.current) return;
        const hadVisible =
          isOpenRef.current ||
          (lastShownAtRef.current > 0 && Date.now() - lastShownAtRef.current < WARM_WINDOW_MS);
        hoveredElRef.current = tipEl;
        if (!tipEl) {
          closeNow(true);
          return;
        }
        if (hadVisible) lastShownAtRef.current = Date.now();
        scheduleFor(tipEl, managed, false, hadVisible);
      };

      const onPointerMove = (e: PointerEvent) => {
        if (e.pointerType === 'touch') return;
        lastPointerRef.current = { x: e.clientX, y: e.clientY };
        if (e.buttons !== 0) {
          closeNow(false);
          return;
        }
        if (hoveredElRef.current && !hoveredElRef.current.isConnected) {
          closeNow(false);
        }
      };

      const onPointerOut = (e: PointerEvent) => {
        const related = e.relatedTarget instanceof Element ? e.relatedTarget : null;
        if (!related) closeNow(false);
      };

      const onPointerDown = () => closeNow(false);

      const onFocusIn = (e: FocusEvent) => {
        const target = e.target instanceof HTMLElement ? e.target : null;
        if (!target || !isFocusVisible(target)) return;
        if (target.closest('.kvl-hint, .kvl-tok')) return;
        const tipEl = target.closest<HTMLElement>('[data-kvl-tip]');
        if (!tipEl) return;
        hoveredElRef.current = tipEl;
        scheduleFor(tipEl, managed, true);
      };

      const onFocusOut = () => closeNow(false);

      // The scope is `HTMLElement | ShadowRoot`, so TypeScript cannot pick the
      // element-specific overloads; the handlers are still typed at the source.
      managed.scope.addEventListener('pointerover', onPointerOver as EventListener, true);
      managed.scope.addEventListener('pointermove', onPointerMove as EventListener, { capture: true, passive: true });
      managed.scope.addEventListener('pointerout', onPointerOut as EventListener, true);
      managed.scope.addEventListener('pointerdown', onPointerDown as EventListener, true);
      managed.scope.addEventListener('focusin', onFocusIn as EventListener, true);
      managed.scope.addEventListener('focusout', onFocusOut as EventListener, true);

      cleanups.push(() => {
        // `removeEventListener` takes the untyped EventListener interface even
        // though the matching `addEventListener` overloads are typed.
        managed.scope.removeEventListener('pointerover', onPointerOver as EventListener, true);
        managed.scope.removeEventListener('pointermove', onPointerMove as EventListener, true);
        managed.scope.removeEventListener('pointerout', onPointerOut as EventListener, true);
        managed.scope.removeEventListener('pointerdown', onPointerDown as EventListener, true);
        managed.scope.removeEventListener('focusin', onFocusIn as EventListener, true);
        managed.scope.removeEventListener('focusout', onFocusOut as EventListener, true);
      });
    }

    // Viewport-level dismissals. These are not page DOM observation: scroll,
    // wheel, resize and blur move the anchor or take the context away.
    const onKeyDown = (e: KeyboardEvent) => {
      // Escape, Tab (focusout is not guaranteed inside one root) and every
      // other key: the tip describes a control the user is done reading.
      if (e.key === 'Escape' || e.key === 'Tab' || !e.key.startsWith('Tab')) {
        closeNow(false);
      }
    };
    const onViewportShift = () => closeNow(false);

    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('wheel', onViewportShift, { capture: true, passive: true });
    window.addEventListener('scroll', onViewportShift, true);
    window.addEventListener('resize', onViewportShift);
    window.addEventListener('blur', onViewportShift);

    return () => {
      clearTimer();
      for (const observer of observers) observer.disconnect();
      for (const cleanup of cleanups) cleanup();
      releasePatch();
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('wheel', onViewportShift, true);
      window.removeEventListener('scroll', onViewportShift, true);
      window.removeEventListener('resize', onViewportShift);
      window.removeEventListener('blur', onViewportShift);
    };
  }, [rootsKey]);

  useLayoutEffect(() => {
    if (!active) {
      setPos(null);
      return;
    }
    const tipEl = tipRef.current;
    if (!tipEl || !active.el.isConnected) {
      setPos(null);
      return;
    }

    const rect = active.el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setPos(null);
      return;
    }
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const tipW = tipEl.offsetWidth || Math.min(MAX_WIDTH, 200);
    const tipH = tipEl.offsetHeight || 28;
    const isDark = isDarkSurfaceFor(active.el);

    const spaceAbove = rect.top - VIEWPORT_PAD;
    const spaceBelow = vh - rect.bottom - VIEWPORT_PAD;
    const nearTopBar = rect.top < 72;

    const centerX = rect.left + rect.width / 2;
    const left = Math.max(
      VIEWPORT_PAD,
      Math.min(vw - VIEWPORT_PAD - tipW, Math.round(centerX - tipW / 2)),
    );

    const calcTop = (side: 'top' | 'bottom') => {
      const raw = side === 'top' ? rect.top - tipH - GAP : rect.bottom + GAP;
      return Math.max(VIEWPORT_PAD, Math.min(vh - VIEWPORT_PAD - tipH, Math.round(raw)));
    };

    let preferred: 'top' | 'bottom';
    if (nearTopBar && spaceBelow >= tipH + GAP) {
      preferred = 'bottom';
    } else if (spaceAbove >= tipH + GAP) {
      preferred = 'top';
    } else if (spaceBelow >= tipH + GAP) {
      preferred = 'bottom';
    } else {
      preferred = spaceAbove >= spaceBelow ? 'top' : 'bottom';
    }
    const fallback: 'top' | 'bottom' = preferred === 'top' ? 'bottom' : 'top';

    // Never cover a dialog/popover that is open outside the trigger.
    const externalRects: DOMRect[] = [];
    const openPopovers = active.managed.scope.querySelectorAll<HTMLElement>(POPOVER_SELECTOR);
    for (let i = 0; i < openPopovers.length; i++) {
      const pop = openPopovers[i];
      if (!pop.contains(active.el) && !active.el.contains(pop)) {
        const popRect = pop.getBoundingClientRect();
        if (popRect.width > 0 && popRect.height > 0) externalRects.push(popRect);
      }
    }

    const collides = (side: 'top' | 'bottom') => {
      const topValue = calcTop(side);
      const box = { left, top: topValue, right: left + tipW, bottom: topValue + tipH };
      return externalRects.some((r) => rectsOverlap(box, r));
    };

    let side = preferred;
    if (externalRects.length > 0 && collides(preferred)) {
      if (!collides(fallback)) {
        side = fallback;
      } else {
        setPos(null);
        setActive(null);
        return;
      }
    }

    const top = calcTop(side);
    // The shadow host has `contain: layout`: it IS the containing block for
    // this fixed tooltip, so viewport coordinates are translated to its box.
    const hostRect = active.managed.hostEl?.getBoundingClientRect() ?? null;
    setPos({
      left: left - (hostRect?.left ?? 0),
      top: top - (hostRect?.top ?? 0),
      side,
      isDark,
    });
  }, [active]);

  if (!active) return null;

  const lines = active.text.split('\n').map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return null;
  const isMultiline = lines.length > 1 || active.text.length > 52;
  const animCls =
    pos && !active.warm
      ? pos.side === 'top'
        ? 'sl-animate-info-tip-up'
        : 'sl-animate-info-tip'
      : '';

  return createPortal(
    <div className={pos?.isDark ? 'dark' : 'light'}>
      <div
        ref={tipRef}
        role="tooltip"
        style={{
          position: 'fixed',
          left: pos ? pos.left : 0,
          top: pos ? pos.top : 0,
          maxWidth: MAX_WIDTH,
          zIndex: Z_INDEX,
          visibility: pos ? 'visible' : 'hidden',
        }}
        className={`kvl-ui pointer-events-none select-none w-max normal-case tracking-normal bg-white dark:bg-[#181822] text-zinc-800 dark:text-zinc-100 ring-1 ring-black/[0.09] dark:ring-white/[0.12] shadow-[0_12px_28px_-6px_rgba(15,23,42,.18),0_2px_6px_-1px_rgba(15,23,42,.08)] dark:shadow-[0_16px_36px_-6px_rgba(0,0,0,.78),0_2px_6px_-1px_rgba(0,0,0,.45)] ${
          isMultiline
            ? 'rounded-xl px-3 py-2 space-y-1 text-[11.5px] leading-[16px]'
            : 'rounded-lg px-2.5 py-1.5 text-[11.5px] leading-4 font-medium'
        } ${animCls}`}
      >
        {lines.map((line, i) => (
          <div
            key={i}
            className={
              i === 0
                ? isMultiline
                  ? 'font-medium text-zinc-800 dark:text-zinc-100'
                  : ''
                : 'text-[11px] leading-4 font-normal text-zinc-500 dark:text-zinc-400'
            }
          >
            {renderTipLine(line, i > 0)}
          </div>
        ))}
      </div>
    </div>,
    active.managed.container,
  );
}
