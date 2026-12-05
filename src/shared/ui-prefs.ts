/**
 * Two per-device interface preferences, moved out of `localStorage`.
 *
 * `localStorage` is the wrong store for a CONTENT SCRIPT: it writes to the
 * streaming site's origin (`youtube.com`, `netflix.com`…), so the value is not
 * the extension's, is not shared with the Options page, does not travel across
 * platforms and leaves a Kivara-named key on a third-party origin. These two
 * used to live there.
 *
 * `chrome.storage.local` is the extension's own area, shared by every surface
 * (panel, Options) and every tab of this device through `onChanged`. Outside an
 * extension — unit tests, a plain page — `createChromeLocalStore` degrades to
 * an in-memory value instead of throwing.
 */
import { createChromeLocalStore } from './chrome-local-store';

/** Cards tab: the docked Anki preview expanded. */
export const cardsPreviewOpenStore = createChromeLocalStore<boolean>('kvl:cards.previewOpen', false);

/** Subtitle overlay: the one-time hover hint has been shown. */
export const hoverHintSeenStore = createChromeLocalStore<boolean>('kvl:hoverHintSeen', false);
