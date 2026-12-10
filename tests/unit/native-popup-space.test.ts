/**
 * A popup only counts while it OCCUPIES SPACE.
 *
 * This is the difference between «the tray yields to Netflix's drawer» and «the
 * tray is dead». `nativePopupOpen` used to count a node for EXISTING: any
 * leftover (a closed menu shell, the autoplay-blocked layer) latched the flag
 * on for the rest of the episode and the whole bar went to
 * `pointer-events: none` — play, seek, the menus and the tabs stopped
 * answering. Measured on the real page: `rowPointer: "none"` with the bar
 * reported visible.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { nativePopupOpen, NATIVE_POPUP_SELECTORS } from '../../src/content/ui/cleanup-css';

/** The browser's verdict, stubbed: happy-dom answers with a box for everything
 *  (it has no layout), so both states are stated explicitly here. */
function occupiesSpace(el: Element): void {
  Object.defineProperty(el, 'getClientRects', { configurable: true, value: () => [{ width: 10, height: 10 }] });
}
function occupiesNothing(el: Element): void {
  Object.defineProperty(el, 'getClientRects', { configurable: true, value: () => [] });
}

beforeEach(() => { document.body.innerHTML = ''; });

describe('nativePopupOpen · ocupar sitio, no existir', () => {
  it('counts the site popup when it is really on screen', () => {
    const menu = document.createElement('div');
    menu.setAttribute('data-uia', NATIVE_POPUP_SELECTORS[0].match(/"([^"]+)"/)?.[1] ?? '');
    document.body.append(menu);
    occupiesSpace(menu);
    expect(nativePopupOpen(document.body)).toBe(true);
  });

  it('ignores the same popup when it is present but hidden', () => {
    const menu = document.createElement('div');
    menu.setAttribute('data-uia', NATIVE_POPUP_SELECTORS[0].match(/"([^"]+)"/)?.[1] ?? '');
    // No box: `display: none`, a zero-size shell, a node left behind — which is
    // exactly the state that used to latch the tray dead (Chromium gives such a
    // node no client rects; happy-dom needs to be told).
    occupiesNothing(menu);
    document.body.append(menu);
    expect(nativePopupOpen(document.body)).toBe(false);
  });

  it('ignores a page-level dialog outside the player scope', () => {
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.append(dialog);
    occupiesSpace(dialog);
    // The scope is the player root: a page dialog is not the player's popup.
    const player = document.createElement('div');
    document.body.append(player);
    expect(nativePopupOpen(player)).toBe(false);
  });

  it('ignores a dialog of OUR OWN that happens to be inside the scope', () => {
    const host = document.createElement('div');
    host.id = 'kivara-lingo-video-host';
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('data-kvl-track-popover', '');
    host.append(dialog);
    document.body.append(host);
    occupiesSpace(dialog);
    expect(nativePopupOpen(host)).toBe(false);
  });
});
