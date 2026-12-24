import type { LexicalTarget, TokenSpan } from '../../shared/types';
import { lemmaCandidates } from './lemma';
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

function spanTextMatchesPiece(text: string, piece: string): boolean {
  const t = text.trim().toLowerCase();
  const p = piece.trim().toLowerCase();
  if (!t || !p) return false;
  if (t === p) return true;
  if (t.startsWith(p) && t.length - p.length <= 4) return true;
  if (t.length >= 3 && p.startsWith(t) && p.length - t.length <= 4) return true;
  return lemmaCandidates(text).some((candidate) => candidate.toLowerCase() === p);
}

/**
 * R4A.1 Bloque E4: spans discontinuos must be ordered, non-overlapping and
 * correspond to the real pieces of lookupKey/lexicalUnit ("turn off" cannot
 * be Turn + it, Turn + off + it or Turn + off + off).
 */
export function validateTargetSpans(
  sentence: string,
  spans: readonly TokenSpan[] | undefined,
  startOffset: number,
  endOffset: number,
  lookupKey: string,
  lexicalUnit: string,
): boolean {
  if (spans === undefined) return true;
  if (!Array.isArray(spans) || spans.length === 0) return false;
  let prevEnd = -1;
  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i]!;
    if (!Number.isInteger(span.start) || !Number.isInteger(span.end)) return false;
    if (span.start < 0 || span.end <= span.start || span.end > sentence.length) return false;
    if (span.start < prevEnd) return false; // overlapping / unordered / duplicate
    if (i === 0 && (span.start !== startOffset || span.end !== endOffset)) return false;
    prevEnd = span.end;
  }
  const spacedUnit = /\s/.test(lexicalUnit.trim()) ? lexicalUnit : (/\s/.test(lookupKey.trim()) ? lookupKey : null);
  if (!spacedUnit) return spans.length === 1;
  const pieces = spacedUnit.trim().split(/\s+/);
  if (spans.length !== pieces.length) return false;
  return spans.every((span, index) => spanTextMatchesPiece(
    sentence.slice(span.start, span.end),
    pieces[index]!,
  ));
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
  if (spans && !validateTargetSpans(sentence, spans, start, end, lookupKey, lexicalUnit)) return null;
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
    let prevEnd = -1;
    for (let i = 0; i < target.spans.length; i += 1) {
      const s = target.spans[i]!;
      if (!Number.isInteger(s.start) || !Number.isInteger(s.end) || s.start < 0 || s.end <= s.start || s.end > sentence.length) {
        return { valid: false, reason: 'target-span-out-of-bounds', occurrenceIndex };
      }
      if (s.start < prevEnd) return { valid: false, reason: 'target-spans-overlap-or-unordered', occurrenceIndex };
      if (i === 0 && (s.start !== target.startOffset || s.end !== target.endOffset)) {
        return { valid: false, reason: 'target-primary-span-mismatch', occurrenceIndex };
      }
      prevEnd = s.end;
    }
    if (!validateTargetSpans(sentence, target.spans, target.startOffset, target.endOffset, target.lookupKey, target.lexicalUnit)) {
      return { valid: false, reason: 'target-spans-do-not-match-lexical-unit', occurrenceIndex };
    }
  }
  return { valid: true, occurrenceIndex };
}

/**
 * R4A.1 Bloque E3: re-map offsets when the sentence is reconstructed.
 *
 * Occ-index alone is not enough for composite plates (the 2nd occurrence of
 * the plate may be the 1st of its member line, or vice-versa). The destination
 * is anchored by the exact surface substring + local context around the
 * original offset; if more than one destination occurrence has the same
 * context score the remap is genuinely ambiguous and returns null (never a
 * silent first-occurrence fallback).
 */
export function remapTargetToSentence(
  target: LexicalTarget,
  fromSentence: string,
  toSentence: string,
): LexicalTarget | null {
  if (fromSentence === toSentence) {
    if (!validateTarget(target, fromSentence).valid) return null;
    return {
      ...target,
      ...(target.spans ? { spans: target.spans.map((s) => ({ ...s })) } : {}),
      sentence: toSentence,
    };
  }
  if (!validateTarget(target, fromSentence).valid) return null;
  // Destination occurrences: exact substring, word-boundary checked (no
  // case-insensitive first-match shortcut).
  const destOcc: TokenSpan[] = [];
  let from = 0;
  while (from <= toSentence.length - target.surface.length) {
    const at = toSentence.indexOf(target.surface, from);
    if (at < 0) break;
    const before = at === 0 ? '' : toSentence[at - 1]!;
    const after = toSentence[at + target.surface.length] ?? '';
    const boundaryBefore = !/[\p{L}\p{N}]/u.test(before);
    const boundaryAfter = !/[\p{L}\p{N}]/u.test(after);
    if (boundaryBefore && boundaryAfter) destOcc.push({ start: at, end: at + target.surface.length });
    from = at + 1;
  }
  if (destOcc.length === 0) return null;
  if (destOcc.length > 1) {
    // Context score: words immediately around the original offset vs each
    // destination candidate (fixed window, boundary tolerant).
    const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
    const leftWindow = norm(fromSentence.slice(Math.max(0, target.startOffset - 40), target.startOffset));
    const rightWindow = norm(fromSentence.slice(target.endOffset, Math.min(fromSentence.length, target.endOffset + 40)));
    const contextScore = (candidate: TokenSpan): number => {
      const cLeft = norm(toSentence.slice(Math.max(0, candidate.start - 40), candidate.start));
      const cRight = norm(toSentence.slice(candidate.end, Math.min(toSentence.length, candidate.end + 40)));
      let score = 0;
      // Compare suffix of left window and prefix of right window word by word.
      const lWords = leftWindow.split(' ').filter(Boolean);
      const clWords = cLeft.split(' ').filter(Boolean);
      for (let k = 1; k <= Math.min(lWords.length, clWords.length); k += 1) {
        if (lWords[lWords.length - k] === clWords[clWords.length - k]) score += 1;
        else break;
      }
      const rWords = rightWindow.split(' ').filter(Boolean);
      const crWords = cRight.split(' ').filter(Boolean);
      for (let k = 0; k < Math.min(rWords.length, crWords.length); k += 1) {
        if (rWords[k] === crWords[k]) score += 1;
        else break;
      }
      return score;
    };
    const scored = destOcc.map((span) => ({ span, score: contextScore(span) }));
    scored.sort((a, b) => b.score - a.score);
    if (scored[0]!.score === 0 || (scored[1] && scored[1].score === scored[0]!.score)) return null;
    destOcc.length = 0;
    destOcc.push(scored[0]!.span);
  }
  const chosen = destOcc[0]!;
  const newStart = chosen.start;
  const newEnd = chosen.end;
  if (toSentence.slice(newStart, newEnd) !== target.surface) return null;
  let spans: TokenSpan[] | undefined;
  if (target.spans && target.spans.length > 1) {
    const mapped: TokenSpan[] = [{ start: newStart, end: newEnd }];
    let cursor = newEnd;
    for (let k = 1; k < target.spans.length; k += 1) {
      const piece = fromSentence.slice(target.spans[k]!.start, target.spans[k]!.end);
      if (!piece) return null;
      // Exact substring search after the previous piece; choose the first
      // boundary-safe occurrence.
      let search = cursor;
      let foundAt = -1;
      while (search <= toSentence.length - piece.length) {
        const at = toSentence.indexOf(piece, search);
        if (at < 0) break;
        const before = at === 0 ? '' : toSentence[at - 1]!;
        const after = toSentence[at + piece.length] ?? '';
        if (!/[\p{L}\p{N}]/u.test(before) && !/[\p{L}\p{N}]/u.test(after)) {
          foundAt = at;
          break;
        }
        search = at + 1;
      }
      if (foundAt < 0) return null;
      mapped.push({ start: foundAt, end: foundAt + piece.length });
      cursor = foundAt + piece.length;
    }
    spans = mapped;
  } else if (target.spans && target.spans.length === 1) {
    spans = [{ start: newStart, end: newEnd }];
  }
  return makeLexicalTarget({
    sentence: toSentence,
    surface: target.surface,
    lookupKey: target.lookupKey,
    lemma: target.lemma,
    lexicalUnit: target.lexicalUnit,
    start: newStart,
    end: newEnd,
    ...(spans ? { spans } : {}),
    ...(target.polarity ? { polarity: target.polarity } : {}),
    ...(target.expansion ? { expansion: target.expansion } : {}),
    ...(target.pos ? { pos: target.pos } : {}),
  });
}

