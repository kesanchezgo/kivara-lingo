import type { LexicalTarget } from '../../shared/types';
import type { Token } from './tokenize';
import { makeLexicalTarget } from '../../shared/lexical-target';

export {
  occurrenceIndexAt,
  validateTargetSpans,
  makeLexicalTarget,
  validateTarget,
  remapTargetToSentence,
} from '../../shared/lexical-target';

export function targetFromToken(token: Token, sentence: string): LexicalTarget | null {
  if (typeof token.start !== 'number' || typeof token.end !== 'number') return null;
  if (!token.text) return null;
  const spans = token.spans?.length ? token.spans : undefined;
  return makeLexicalTarget({
    sentence,
    surface: token.text,
    lookupKey: token.lookupKey ?? token.key,
    lemma: token.lemma ?? token.lookupKey ?? token.key,
    lexicalUnit: token.lexicalUnit ?? token.lookupKey ?? token.key,
    start: token.start,
    end: token.end,
    ...(spans ? { spans } : {}),
    ...(token.polarity ? { polarity: token.polarity } : {}),
    ...(token.expansion ? { expansion: token.expansion } : {}),
    pos: undefined,
  });
}

