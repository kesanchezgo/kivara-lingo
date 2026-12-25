/**
 * R4B — merge validated AI MWEs into the tokenizer's token stream.
 *
 * The static bundle knows many idioms/phrasal verbs; the lookahead block can
 * surface scene-specific ones it does not. AI entries win when both exist and
 * add new tokens when the bundle stays silent. Offsets/spans come from the
 * validated block, already checked against the original cue text; if the
 * rendered sentence differs (e.g. normalized whitespace) spans are validated
 * again and recalculated from the surface instead of being trusted blindly.
 */
import type { SubtitleAiMwe } from '../../shared/subtitle-ai';
import type { Token } from './tokenize';

function normalize(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function contiguousSpan(text: string, surface: string): [number, number] | null {
  const trimmed = surface.trim();
  if (!trimmed) return null;
  const escaped = escapeRegex(trimmed).replace(/\s+/g, '\\s+');
  const match = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu').exec(text);
  if (!match) return null;
  return [match.index, match.index + match[0].length];
}

/** Recalculate a 2-word phrasal verb with up to 3 intermediate words. */
function discontinuousTwoWordSpans(
  text: string,
  surface: string,
): [number, number][] | null {
  const words = surface.trim().split(/\s+/).filter(Boolean);
  if (words.length !== 2) return null;
  const first = escapeRegex(words[0]!);
  const second = escapeRegex(words[1]!);
  const re = new RegExp(
    `(?<![\\p{L}\\p{N}])(${first})(?![\\p{L}\\p{N}])([^.!?]{0,80}?)(?<![\\p{L}\\p{N}])(${second})(?![\\p{L}\\p{N}])`,
    'iu',
  );
  const match = re.exec(text);
  if (!match) return null;
  const between = match[2] ?? '';
  const intermediate = between.match(/[\p{L}\p{N}][\p{L}\p{N}'-]*/gu) ?? [];
  if (intermediate.length > 3) return null;
  const start1 = match.index;
  const end1 = start1 + match[1]!.length;
  const start2 = end1 + between.length;
  const end2 = start2 + match[3]!.length;
  return [[start1, end1], [start2, end2]];
}

function validatedRawSpans(
  sentence: string,
  mwe: SubtitleAiMwe,
): [number, number][] | null {
  const raw = (mwe.spans ?? [])
    .filter((s): s is [number, number] => Array.isArray(s) && s.length === 2)
    .slice()
    .sort((a, b) => a[0] - b[0]);
  if (raw.length === 0) return null;
  let prevEnd = 0;
  for (const [start, end] of raw) {
    if (
      !Number.isInteger(start)
      || !Number.isInteger(end)
      || start < 0
      || end <= start
      || end > sentence.length
      || start < prevEnd
    ) {
      return null;
    }
    prevEnd = end;
  }
  const joined = raw.map(([start, end]) => sentence.slice(start, end)).join(' ');
  if (normalize(joined) !== normalize(mwe.surface)) return null;
  return raw;
}

function normalizedSpans(
  sentence: string,
  mwe: SubtitleAiMwe,
): { contiguous: [number, number] | null; spans: [number, number][] | null } {
  const raw = validatedRawSpans(sentence, mwe);
  if (raw) {
    // Adjacent spans separated only by whitespace form one contiguous range.
    let contiguous = true;
    for (let i = 1; i < raw.length; i += 1) {
      if (sentence.slice(raw[i - 1]![1], raw[i]![0]).trim() !== '') {
        contiguous = false;
        break;
      }
    }
    if (contiguous) {
      return { contiguous: [raw[0]![0], raw[raw.length - 1]![1]], spans: null };
    }
    return { contiguous: null, spans: raw };
  }
  const found = contiguousSpan(sentence, mwe.surface);
  if (found) return { contiguous: found, spans: null };
  return { contiguous: null, spans: discontinuousTwoWordSpans(sentence, mwe.surface) };
}

function mweKindFor(category: SubtitleAiMwe['category']): Token['mweKind'] | undefined {
  if (category === 'phrasal_verb') return 'phrasal';
  if (category === 'idiom' || category === 'slang' || category === 'figurative') return 'idiom';
  return undefined;
}

export function mergeAiMwesIntoTokens(
  tokens: Token[],
  sentence: string,
  mwes: readonly SubtitleAiMwe[],
): Token[] {
  if (!mwes.length || !tokens.length) return tokens;
  let out = tokens.slice();
  // Longer expressions first so a phrase claims its words before a nested one.
  const ordered = mwes.slice().sort((a, b) => b.surface.length - a.surface.length);

  for (const mwe of ordered) {
    const { contiguous, spans } = normalizedSpans(sentence, mwe);
    const key = (mwe.lemma || mwe.surface).trim().toLowerCase();
    const mweKind = mweKindFor(mwe.category);

    if (contiguous) {
      const [start, end] = contiguous;
      const overlapIdx: number[] = [];
      out.forEach((tok, i) => {
        if (tok.start != null && tok.end != null && tok.start < end && tok.end > start) overlapIdx.push(i);
      });
      if (overlapIdx.length === 0) continue;
      const first = overlapIdx[0]!;
      const last = overlapIdx[overlapIdx.length - 1]!;
      const firstTok = out[first]!;
      const lastTok = out[last]!;
      // Only replace when the token range aligns with the expression: a
      // partial overlap must never delete or truncate subtitle text. The
      // tokenizer can also leave orphan inner pieces beside an existing
      // exact-range MWE token; those are contained and safe to collapse.
      const hasExactRangeToken = overlapIdx.some((i) =>
        out[i]!.start === start && out[i]!.end === end,
      );
      if (hasExactRangeToken) {
        const anyOutside = overlapIdx.some((i) => {
          const tok = out[i]!;
          return (tok.start ?? 0) < start || (tok.end ?? 0) > end;
        });
        if (anyOutside) continue;
      } else if (firstTok.start !== start || lastTok.end !== end) {
        continue;
      }
      const truncatesMwe = overlapIdx.some((i) => {
        const tok = out[i]!;
        return tok.kind === 'mwe' && (tok.start !== start || tok.end !== end);
      });
      if (truncatesMwe) continue;
      const surface = sentence.slice(start, end);
      const token: Token = {
        text: surface,
        key,
        kind: 'mwe',
        start,
        end,
        lookupKey: key,
        lexicalUnit: key,
        polarity: 'affirmative',
        ...(mweKind ? { mweKind } : {}),
        ...(key !== normalize(surface) ? { lemma: key } : {}),
      };
      out = [...out.slice(0, first), token, ...out.slice(last + 1)];
      continue;
    }

    if (spans && spans.length > 1) {
      const [firstStart, firstEnd] = spans[0]!;
      let hostIdx = out.findIndex((tok) =>
        tok.kind !== 'punct' && tok.start === firstStart && tok.end === firstEnd,
      );
      if (hostIdx === -1) {
        hostIdx = out.findIndex((tok) =>
          tok.kind !== 'punct' && tok.start != null && tok.end != null
          && tok.start <= firstStart && tok.end > firstStart,
        );
      }
      if (hostIdx === -1) continue;
      const host = out[hostIdx]!;
      if (host.kind === 'mwe' && (host.start !== firstStart || host.end !== firstEnd)) {
        continue;
      }
      // Only the verb host becomes the MWE; intermediate words keep their
      // tokens and text untouched, and the span list marks the particle too.
      out[hostIdx] = {
        ...host,
        kind: 'mwe',
        key,
        lookupKey: key,
        lexicalUnit: key,
        ...(mweKind ? { mweKind } : {}),
        spans: spans.map(([start, end]) => ({ start, end })),
        lemma: key,
      };
    }
  }
  return out;
}
