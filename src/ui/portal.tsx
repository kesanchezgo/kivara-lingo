/**
 * Portal container context (docs/REDESIGN-V2.md §3 H1).
 *
 * The content script's shadow root is CLOSED, so a portal (toast, InfoHint,
 * VocabCheck dialog) cannot mount into `document.body`: the Radix
 * DismissableLayer / FocusScope listen on the document and see only the host,
 * which breaks focus handling and dismissal. Portals inside the content script
 * must therefore mount into a node INSIDE that root — the shadow host supplies
 * it as `container`. Extension pages (Options, popup, onboarding) supply
 * `document.body`.
 */
import { createContext, useContext, type ReactNode } from 'react';

/** `null` means "no provider / no override" → the default applies. */
const PortalContainerContext = createContext<HTMLElement | null>(null);

export function PortalContainerProvider({
  container,
  children,
}: {
  container: HTMLElement | null;
  children: ReactNode;
}) {
  return <PortalContainerContext.Provider value={container}>{children}</PortalContainerContext.Provider>;
}

/**
 * The node portals should mount into. Defaults to `document.body` when no
 * provider (or a null container) is present.
 */
export function usePortalContainer(): HTMLElement {
  const container = useContext(PortalContainerContext);
  return container ?? document.body;
}


/**
 * The nearest ancestor that makes `position: fixed` relative to itself
 * (transform / perspective / filter / will-change / layout containment).
 *
 * `document.body` has none, so a fixed portal there uses viewport coordinates.
 * The content script's shadow host uses `contain: layout style`, so portals
 * inside it must subtract the host's viewport offset; a transformed floating
 * panel is its own containing block. Shared by Select, InfoHint and the
 * vocabulary dialog so all three agree on where viewport pixels start.
 */
export function fixedContainingBlock(node: HTMLElement): HTMLElement | null {
  let el: HTMLElement | null = node;
  while (el && el !== document.documentElement) {
    const cs = window.getComputedStyle(el);
    const contain = (cs.contain ?? '').split(/\s+/);
    const willChange = cs.willChange ?? '';
    const notNone = (value: string | undefined) => Boolean(value) && value !== 'none';
    if (
      notNone(cs.transform)
      || notNone(cs.perspective)
      || notNone(cs.filter)
      || willChange.includes('transform')
      || willChange.includes('perspective')
      || willChange.includes('filter')
      || contain.includes('layout')
      || contain.includes('paint')
      || contain.includes('strict')
      || contain.includes('content')
    ) {
      return el;
    }
    const root = el.getRootNode();
    el = el.parentElement ?? (root instanceof ShadowRoot ? (root.host as HTMLElement) : null);
  }
  return null;
}
