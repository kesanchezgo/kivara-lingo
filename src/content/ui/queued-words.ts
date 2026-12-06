/**
 * The words already waiting in the send queue, as ONE shared hook.
 *
 * «Is this word queued?» is asked by the subtitle overlay (to suppress the
 * duplicate a `Ctrl+Shift+S` would enqueue while Anki is down), by the episode
 * word list (the amber clock), by the transcript rail (the row pill and the
 * `+` suppression) and by the Vocabulary tab (a count). Computing it inline in
 * each place tripled the same mapping in the content-script bundle — the §8
 * budget has ~4 KB of room — so the mapping lives here once.
 *
 * Only PENDING rows count (`isPending`: sending / queued / failed) and only for
 * the active profile language: a card queued for another language must not mark
 * an English word as queued.
 */
import { useMemo } from 'react';
import { isPending, useRecentCards } from '../../app/components/tabs/recent-cards-store';
import { normalizeStatusKey } from '../../shared/study/wordStatus';
import { lookupDictionary } from '../nlp/dictionary';
import { profileLangOf } from './study';

/** Normalized status keys of pending non-phrase cards for `lang`. */
export function useQueuedWordKeys(lang?: string): ReadonlySet<string> {
  const recentCards = useRecentCards();
  return useMemo(() => {
    const set = new Set<string>();
    const profileLang = profileLangOf(lang || 'en');
    for (const card of recentCards) {
      if (!isPending(card) || card.phraseLevel || profileLangOf(card.lang) !== profileLang) continue;
      if (card.identityKey) set.add(normalizeStatusKey(card.identityKey));
      const lemma = lookupDictionary(card.word, profileLang)?.lemmaOf ?? card.word;
      if (lemma) set.add(normalizeStatusKey(lemma));
      if (card.word) set.add(normalizeStatusKey(card.word));
    }
    return set;
  }, [recentCards, lang]);
}
