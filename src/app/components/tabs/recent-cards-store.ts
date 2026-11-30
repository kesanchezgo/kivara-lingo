/**
 * The READ side of the card registry.
 *
 * Split out of `RecentCards.tsx` on purpose: that component also SENDS
 * commands, so it imports `webext-bridge/content-script` — whose persistent
 * port connects with an EMPTY endpoint name. The library's background listener
 * only reads `incomingPort.sender.tab.id` for that nameless case, and a popup
 * has no tab: importing the component into the popup is what crashed the worker
 * (PR #179, "Error in event handler ... reading 'id'").
 *
 * A surface that only needs to KNOW how many cards are queued (the popup
 * badge) must therefore not reach that transport. This module keeps that half
 * honest — it touches `chrome.storage` and nothing else — and
 * `tests/unit/popup-import-graph.test.ts` walks the popup's imports to keep it
 * that way.
 *
 * The service worker stays the single writer of the key: this only reads it.
 */
import { useEffect, useState } from 'react';
import { RECENT_CARDS_KEY, isPending, type RecentCard } from '../../../shared/cards';

export { RECENT_CARDS_KEY, isPending };

/** A card with the optional context count some builds attach to the registry
 * entry. The engine does not write it today; the row supports it when present. */
function readCards(value: unknown): RecentCard[] {
  if (!Array.isArray(value)) return [];
  return value.filter((row): row is RecentCard => {
    if (!row || typeof row !== 'object') return false;
    const r = row as Partial<RecentCard>;
    return (
      typeof r.id === 'string'
      && typeof r.word === 'string'
      && typeof r.status === 'string'
    );
  });
}

/** Subscribe to the SW-published registry. */
export function useRecentCards(): RecentCard[] {
  const [cards, setCards] = useState<RecentCard[]>([]);
  useEffect(() => {
    let alive = true;
    try {
      chrome.storage.local.get(RECENT_CARDS_KEY, (res) => {
        if (!alive) return;
        setCards(readCards(res?.[RECENT_CARDS_KEY]));
      });
    } catch {
      // No chrome.storage (tests without a stub): stay empty.
    }
    const listener = (
      changes: Record<string, { newValue?: unknown }>,
      area: string,
    ) => {
      if (area !== 'local' || !(RECENT_CARDS_KEY in changes)) return;
      setCards(readCards(changes[RECENT_CARDS_KEY]?.newValue));
    };
    try {
      chrome.storage.onChanged.addListener(listener);
    } catch {
      // ignore
    }
    return () => {
      alive = false;
      try {
        chrome.storage.onChanged.removeListener(listener);
      } catch {
        // ignore
      }
    };
  }, []);
  return cards;
}
