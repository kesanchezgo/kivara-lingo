/**
 * Netflix household notice — hidden client-side.
 *
 * Netflix serves the "This device isn't part of the Netflix Household" screen
 * as a full-screen modal rendered by the page itself
 * (`nf-modal interstitial-full-screen`), both over /browse and over the
 * player. Measured against the live account before writing this: with the
 * modal out of the DOM the `<video>` keeps playing, so the gate is a visual
 * layer, not a playback lock.
 *
 * The marker is the CTA's `data-uia` hook, which Netflix keeps stable across
 * locales — the Spanish page renders "Ver temporalmente" with the same
 * `EBI_MOBILE_WATCH_TEMPORARILY`. Everything here is scoped to that gate:
 * other full-screen modals (billing, profile transfer) are left untouched.
 *
 * Why `display:none!important` and not node removal: Netflix's React owns
 * these nodes. Pulling them out from outside its tree risks a `removeChild`
 * crash on the next unmount; hiding them leaves the tree intact. The observer
 * catches the gate because it is mounted AFTER the profile-selection response,
 * not at parse time.
 */
import { useKivaraStore } from '../shared/use-kivara-store';

const HOUSEHOLD_CTA_SELECTOR = '[data-uia$="WATCH_TEMPORARILY"]';
export const HOUSEHOLD_HIDDEN_ATTR = 'data-kivara-household-hidden';

const MODAL_SELECTOR = '.nf-modal.interstitial-full-screen';
const BACKDROP = '[data-uia="nf-modal-background"]';

export function isNetflixHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  return host === 'netflix.com' || host.endsWith('.netflix.com');
}

/**
 * The nodes that make up one gate: the dialog that contains the CTA and the
 * dimming backdrop Netflix renders as a SIBLING full-screen modal. Falls back
 * to the inner ClCS wrapper if Netflix changes the outer class.
 */
function householdGateNodes(cta: Element): Element[] {
  const dialog =
    cta.closest(MODAL_SELECTOR) ??
    cta.closest('[data-uia="clcsModal"]') ??
    cta.closest('[role="dialog"]');
  if (!dialog) return [];

  const nodes = new Set<Element>([dialog]);
  const parent = dialog.parentElement;
  if (parent) {
    for (const sibling of Array.from(parent.children)) {
      if (sibling === dialog) continue;
      if (!sibling.matches(MODAL_SELECTOR) || !sibling.querySelector(BACKDROP)) continue;
      // The gate's backdrop is a BARE full-screen container: only the dimming
      // layer inside. A sibling modal with a dialog or buttons of its own is
      // some other Netflix overlay — not ours to hide.
      if (sibling.querySelector('[role="dialog"], [data-uia="clcsModal"], button')) continue;
      nodes.add(sibling);
    }
  }
  return [...nodes];
}

interface NetflixUnlock {
  /** Apply one setting state. Idempotent. */
  setEnabled(on: boolean): void;
  isEnabled(): boolean;
  /** One synchronous pass over the current DOM; returns gates found. */
  sweep(): number;
  dispose(): void;
}

export function createNetflixUnlock(doc: Document): NetflixUnlock {
  let enabled = false;
  let observer: MutationObserver | null = null;

  const hideGate = (nodes: readonly Element[]): void => {
    for (const node of nodes) {
      node.setAttribute(HOUSEHOLD_HIDDEN_ATTR, '');
      (node as HTMLElement).style.setProperty('display', 'none', 'important');
    }
  };

  const sweep = (): number => {
    let gates = 0;
    for (const cta of Array.from(doc.querySelectorAll(HOUSEHOLD_CTA_SELECTOR))) {
      const nodes = householdGateNodes(cta);
      if (!nodes.length) continue;
      gates += 1;
      hideGate(nodes);
    }
    return gates;
  };

  const onMutations = (mutations: MutationRecord[]): void => {
    for (const mutation of mutations) {
      for (const node of Array.from(mutation.addedNodes)) {
        if (node.nodeType !== 1) continue;
        const el = node as Element;
        if (el.matches(HOUSEHOLD_CTA_SELECTOR) || el.querySelector(HOUSEHOLD_CTA_SELECTOR)) {
          sweep();
          return;
        }
      }
    }
  };

  return {
    setEnabled(on: boolean) {
      if (on === enabled) return;
      enabled = on;
      if (on) {
        // The gate may already be on screen when the user turns this on.
        sweep();
        observer = new MutationObserver(onMutations);
        observer.observe(doc.documentElement, { childList: true, subtree: true });
        return;
      }
      observer?.disconnect();
      observer = null;
      for (const node of Array.from(doc.querySelectorAll(`[${HOUSEHOLD_HIDDEN_ATTR}]`))) {
        node.removeAttribute(HOUSEHOLD_HIDDEN_ATTR);
        (node as HTMLElement).style.removeProperty('display');
      }
    },
    isEnabled: () => enabled,
    sweep,
    dispose() {
      this.setEnabled(false);
    },
  };
}

interface NetflixUnlockEnv {
  /** Test seam; defaults to the page document. */
  doc?: Document;
  /** Test seam; defaults to the page hostname. */
  hostname?: string;
}

/**
 * Wire the setting to the page. Called once from the content entry point;
 * options outside Netflix and off-site frames get a no-op. The store listener
 * makes the panel's switch apply to the open tab in the same tick, and a
 * rehydrate from another window lands on the same comparison.
 */
export function installNetflixUnlock(env: NetflixUnlockEnv = {}): () => void {
  const doc = env.doc ?? (typeof document === 'undefined' ? undefined : document);
  const hostname = env.hostname ?? (typeof location === 'undefined' ? '' : location.hostname);
  if (!doc || !isNetflixHost(hostname)) return () => undefined;

  const unlock = createNetflixUnlock(doc);
  const wanted = (): boolean => useKivaraStore.getState().netflix?.unlockHousehold === true;

  unlock.setEnabled(wanted());
  const stop = useKivaraStore.subscribe((state, previous) => {
    if ((state.netflix?.unlockHousehold === true) === (previous.netflix?.unlockHousehold === true)) return;
    unlock.setEnabled(wanted());
  });

  return () => {
    stop();
    unlock.dispose();
  };
}
