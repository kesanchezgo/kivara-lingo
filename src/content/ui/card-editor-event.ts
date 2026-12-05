/**
 * "Adjust" from a saved-card toast → the Cards tab → that card's inline
 * editor. The toast lives in the overlay, the tab is local state in
 * SidePanel and the editor is local state in RecentCards, so a window event
 * plus a one-slot request is the seam: the event reaches mounted consumers,
 * and the slot covers the case where the panel (and RecentCards) mount AFTER
 * the click — the click happened while the panel was closed.
 */
export const OPEN_CARD_EDITOR_EVENT = 'kivara-open-card-editor';

interface CardEditorRequest {
  cardId: string;
  seq: number;
}

let request: CardEditorRequest | null = null;
let seq = 0;

export function openCardEditor(cardId: string): void {
  request = { cardId, seq: ++seq };
  window.dispatchEvent(new CustomEvent(OPEN_CARD_EDITOR_EVENT, { detail: { cardId } }));
}

/** The latest unhandled request (RecentCards reads it on mount). */
export function currentCardEditorRequest(): CardEditorRequest | null {
  return request;
}

/** Mark the request handled without clearing a newer one. */
export function clearCardEditorRequest(handled: CardEditorRequest): void {
  if (request?.seq === handled.seq) request = null;
}
