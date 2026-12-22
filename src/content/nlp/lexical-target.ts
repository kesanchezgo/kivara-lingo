import type { LexicalTarget, TokenSpan } from '../../shared/types';
import type { Token } from './tokenize';

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function occurrences(sentence: string, surface: string): TokenSpan[] {
  if (!sentence || !surface) return [];
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(surface)}(?![\\p{L}\\p{N}])`, 'giu');
  const out: TokenSpan[] = [];
  for (const m of sentence.matchAll(re)) {
    const start = m.index ?? 0;
    out.push({ start, end: start + m[0].length });
  }
  return out;
}

/** 1-based índice de la aparición de `surface` que empieza en `startOffset`. */
export function occurrenceIndexAt(sentence: string, surface: string, startOffset: number): number | null {
  const occ = occurrences(sentence, surface);
  const idx = occ.findIndex((o) => o.start === startOffset && o.end === startOffset + surface.length);
  return idx >= 0 ? idx + 1 : null;
}

export function makeLexicalTarget(input: {
  sentence: string;
  surface: string;
  lookupKey: string;
  lemma: string;
  lexicalUnit: string;
  start: number;
  end: number;
  spans?: TokenSpan[];
  occurrenceIndex?: number;
  polarity?: 'affirmative' | 'negative' | 'unknown';
  expansion?: string;
  pos?: string;
}): LexicalTarget | null {
  const { sentence, surface, lookupKey, lemma, lexicalUnit, start, end } = input;
  if (!sentence || !surface) return null;
  if (!Number.isInteger(start) || !Number.isInteger(end)) return null;
  if (start < 0 || end <= start || end > sentence.length) return null;
  if (sentence.slice(start, end) !== surface) return null;
  const computedOccurrence = occurrenceIndexAt(sentence, surface, start);
  if (computedOccurrence === null) return null;
  if (input.occurrenceIndex !== undefined && input.occurrenceIndex !== computedOccurrence) return null;
  const spans = input.spans?.map((s) => ({ ...s }));
  if (spans) {
    for (const s of spans) {
      if (!Number.isInteger(s.start) || !Number.isInteger(s.end) || s.start < 0 || s.end <= s.start || s.end > sentence.length) {
        return null;
      }
    }
    if (spans.length > 0 && (spans[0]!.start !== start || spans[0]!.end !== end)) return null;
  }
  return {
    surface,
    lemma,
    lookupKey,
    lexicalUnit,
    startOffset: start,
    endOffset: end,
    occurrenceIndex: computedOccurrence,
    ...(spans ? { spans } : {}),
    sentence,
    ...(input.polarity ? { polarity: input.polarity } : {}),
    ...(input.expansion ? { expansion: input.expansion } : {}),
    ...(input.pos ? { pos: input.pos } : {}),
  };
}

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

export function validateTarget(
  target: LexicalTarget,
  sentence: string,
): { valid: boolean; reason?: string; occurrenceIndex?: number | null } {
  if (target.sentence !== undefined && target.sentence !== sentence) {
    return { valid: false, reason: 'target-sentence-mismatch' };
  }
  if (!Number.isInteger(target.startOffset) || !Number.isInteger(target.endOffset)) {
    return { valid: false, reason: 'target-offsets-not-integers' };
  }
  if (target.startOffset < 0 || target.endOffset <= target.startOffset || target.endOffset > sentence.length) {
    return { valid: false, reason: 'target-offsets-out-of-bounds' };
  }
  if (sentence.slice(target.startOffset, target.endOffset) !== target.surface) {
    return { valid: false, reason: 'target-surface-mismatch' };
  }
  const occurrenceIndex = occurrenceIndexAt(sentence, target.surface, target.startOffset);
  if (occurrenceIndex === null) return { valid: false, reason: 'target-occurrence-not-found', occurrenceIndex };
  if (target.occurrenceIndex !== undefined && target.occurrenceIndex !== occurrenceIndex) {
    return { valid: false, reason: 'target-occurrence-mismatch', occurrenceIndex };
  }
  if (target.spans) {
    for (const s of target.spans) {
      if (!Number.isInteger(s.start) || !Number.isInteger(s.end) || s.start < 0 || s.end <= s.start || s.end > sentence.length) {
        return { valid: false, reason: 'target-span-out-of-bounds', occurrenceIndex };
      }
    }
    if (target.spans.length > 0 && (target.spans[0]!.start !== target.startOffset || target.spans[0]!.end !== target.endOffset)) {
      return { valid: false, reason: 'target-primary-span-mismatch', occurrenceIndex };
    }
  }
  return { valid: true, occurrenceIndex };
}

/**
 * Re-mapea offsets cuando la oración se reconstruye (p. ej. de un plate con
 * varias líneas a la línea concreta que se guarda). Usa el índice de
 * ocurrencia para no caer silenciosamente en la primera aparición.
 */
export function remapTargetToSentence(
  target: LexicalTarget,
  fromSentence: string,
  toSentence: string,
): LexicalTarget | null {
  const occ = occurrenceIndexAt(fromSentence, target.surface, target.startOffset);
  if (occ === null) return null;
  const destOcc = occurrences(toSentence, target.surface);
  const dest = destOcc[occ - 1];
  if (!dest) return null;
  const newStart = dest.start;
  const newEnd = dest.end;
  if (toSentence.slice(newStart, newEnd) !== target.surface) return null;
  let spans: TokenSpan[] | undefined;
  if (target.spans && target.spans.length > 1) {
    const mapped: TokenSpan[] = [{ start: newStart, end: newEnd }];
    let cursor = newEnd;
    for (let k = 1; k < target.spans.length; k += 1) {
      const piece = fromSentence.slice(target.spans[k]!.start, target.spans[k]!.end);
      if (!piece) return null;
      const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(piece)}(?![\\p{L}\\p{N}])`, 'gu');
      re.lastIndex = cursor;
      const m = re.exec(toSentence);
      if (!m || m.index === undefined) return null;
      mapped.push({ start: m.index, end: m.index + m[0].length });
      cursor = m.index + m[0].length;
    }
    spans = mapped;
  } else if (target.spans && target.spans.length === 1) {
    spans = [{ start: newStart, end: newEnd }];
  }
  return {
    ...target,
    startOffset: newStart,
    endOffset: newEnd,
    ...(spans ? { spans } : {}),
    occurrenceIndex: occ,
    sentence: toSentence,
  };
}

