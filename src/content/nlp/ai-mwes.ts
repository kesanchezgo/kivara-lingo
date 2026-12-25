/**
 * R4B — merge validated AI MWEs into the tokenizer's token stream.
 *
 * The static bundle knows many idioms/phrasal verbs; the lookahead block can
 * surface scene-specific ones it does not. AI entries win when both exist and
 * add new tokens when the bundle stays silent. Offsets/spans come from the
 * validated block, already checked against the original cue text.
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

function contiguousSpan(text: string, surface: string): [number, number] | null {
  const trimmed = surface.trim();
  if (!trimmed) return null;
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  const match = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu').exec(text);
  if (!match) return null;
  return [match.index, match.index + match[0].length];
}

function normalizedSpans(
  sentence: string,
  mwe: SubtitleAiMwe,
): { contiguous: [number, number] | null; spans: [number, number][] | null } {
  const raw = (mwe.spans ?? [])
    .filter((s): s is [number, number] => Array.isArray(s) && s.length === 2)
    .slice()
    .sort((a, b) => a[0] - b[0]);
  if (raw.length > 0) {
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
  return { contiguous: found, spans: null };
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
    const mweKind = mwe.category === 'phrasal_verb' ? 'phrasal' : 'idiom';

    if (contiguous) {
      const [start, end] = contiguous;
      const surface = sentence.slice(start, end);
      const overlapStart = out.findIndex((tok) => tok.start != null && tok.end != null && tok.start < end && tok.end > start);
      if (overlapStart === -1) continue;
      const overlapIdx: number[] = [];
      out.forEach((tok, i) => {
        if (tok.start != null && tok.end != null && tok.start < end && tok.end > start) overlapIdx.push(i);
      });
      const token: Token = {
        text: surface,
        key,
        kind: 'mwe',
        start,
        end,
        lookupKey: key,
        lexicalUnit: key,
        polarity: 'affirmative',
        mweKind,
        lemma: key !== normalize(surface) ? key : undefined,
      };
      const first = overlapIdx[0]!;
      const last = overlapIdx[overlapIdx.length - 1]!;
      out = [...out.slice(0, first), token, ...out.slice(last + 1)];
      continue;
    }

    if (spans && spans.length > 1) {
      const [firstStart] = spans[0]!;
      const hostIdx = out.findIndex((tok) =>
        tok.kind !== 'punct' && tok.start != null && tok.end != null
        && tok.start <= firstStart && tok.end > firstStart,
      );
      if (hostIdx === -1) continue;
      const host = out[hostIdx]!;
      out[hostIdx] = {
        ...host,
        kind: 'mwe',
        key,
        lookupKey: key,
        lexicalUnit: key,
        mweKind,
        spans: spans.map(([start, end]) => ({ start, end })),
        lemma: key,
      };
    }
  }
  return out;
}
