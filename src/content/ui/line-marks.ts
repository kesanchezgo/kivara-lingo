/**
 * Line-level study marks, shared by the transcript and the player timeline.
 *
 * The i+1 rule is ONE rule: a line is a mining opportunity when it carries
 * exactly one distinct NEW lemma, excluding words that already have a card or
 * are waiting in the retry queue. The rail filters by this set and the timeline
 * paints it; computing it twice with different keys is how a conjugated line
 * could be "one new word" in the rail and not in the timeline.
 */
import type { Token } from '../nlp/tokenize';
import { isLearnableToken, markOf, type WordStatus } from './wordMarks';

/** Lowercased lemma key — the key the profile and the pending queue share. */
function lemmaKeyOf(token: Token): string {
  return (token.lemma ?? token.key).toLowerCase();
}

/** Indices of lines with exactly one distinct new lemma (i+1). */
export function oneNewLineIndices(
  tokensByLine: readonly (readonly Token[])[],
  statusOf?: (key: string) => WordStatus,
  excluded?: ReadonlySet<string>,
): Set<number> {
  const out = new Set<number>();
  tokensByLine.forEach((tokens, index) => {
    const lemmas = new Set<string>();
    for (const token of tokens) {
      if (!isLearnableToken(token)) continue;
      if (markOf(token, statusOf).status !== 'new') continue;
      const lemma = lemmaKeyOf(token);
      if (excluded?.has(lemma)) continue;
      lemmas.add(lemma);
      if (lemmas.size > 1) break;
    }
    if (lemmas.size === 1) out.add(index);
  });
  return out;
}

/** The predicate the rail already uses for "this line has a card". */
export function isSavedToken(
  token: Token,
  savedWords: ReadonlySet<string>,
  inAnki?: (key: string) => boolean,
): boolean {
  if (token.kind === 'punct') return false;
  const lemma = (token.lemma ?? token.key).toLowerCase();
  return (
    savedWords.has(token.key)
    || savedWords.has(lemma)
    || (typeof inAnki === 'function' && inAnki(token.lemma ?? token.key))
  );
}
