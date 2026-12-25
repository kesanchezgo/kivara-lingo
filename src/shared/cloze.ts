import type { TokenSpan } from './types';

/**
 * Cloze construction shared by the card builder and the golden benchmark.
 * Pure (no DOM, no storage): markup is ours, every piece of source text is
 * escaped before the wrap is inserted.
 */

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeRegex(word: string): string {
  return word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Locate the FIRST word-bounded occurrence of `token` in `sentence` and return
 * its surface extent. The hover token is the CITATION form while the sentence
 * carries the inflection ("She runs the company.") or the oral elision of the
 * gerund ("What are you talkin' about?"), so wrapping `token.length` characters
 * split the word on the card (`She <b>run</b>s…`, `<b>talk</b>in'…`). The
 * longest suffix that still ENDS the word wins, and a plain substring inside a
 * longer word is not an occurrence at all ("rundown" is not `run`).
 *
 * A multi-word token matches its whole expression first (the head may be
 * inflected: "kicked the bucket" for "kick the bucket"). A separable phrasal
 * verb ("turn it off" for token "turn off") has no contiguous surface: falling
 * back to the verb still masks the word the learner must recall instead of
 * leaving the sentence unhighlighted.
 */
function inflectedSuffix(word: string): string {
  const last = word.slice(-1);
  const forms = [
    's', 'es', 'ed', 'd', 'ing', "in['’]",
    // doubled consonant ("run" → "running", "stop" → "stopped") and silent-e
    // drop ("come" → "coming", "make" → "making").
    `${last}ing`, `${last}ed`,
  ];
  if (last === 'e') forms.push('ing', 'd');
  return `(?:${[...new Set(forms)].join('|')})?`;
}

function findLiteral(sentence: string, text: string): { idx: number; length: number } | null {
  if (!text) return null;
  const match = new RegExp(
    `(?<![\\p{L}\\p{N}])${escapeRegex(text)}(?![\\p{L}\\p{N}])`,
    'iu',
  ).exec(sentence);
  return match ? { idx: match.index, length: match[0].length } : null;
}

function findTokenSurface(
  sentence: string,
  token: string,
  surface?: string,
): { idx: number; length: number } | null {
  if (!sentence || !token.trim()) return null;
  // 1. The caller's exact surface form (inflected or elided: "ran", "talkin'")
  //    is the most precise match.
  if (surface?.trim()) {
    const literal = findLiteral(sentence, surface.trim());
    if (literal) return literal;
  }
  const words = token.trim().split(/\s+/);
  const matchWord = (word: string, allowSuffix: boolean) => new RegExp(
    `(?<![\\p{L}\\p{N}])${escapeRegex(word)}${allowSuffix ? inflectedSuffix(word) : ''}(?![\\p{L}\\p{N}])`,
    'giu',
  ).exec(sentence);
  if (words.length > 1) {
    // 2. Contiguous phrase, head possibly inflected ("kicked the bucket").
    const pattern = words
      .map((word, index) => `${escapeRegex(word)}${index === 0 ? inflectedSuffix(word) : ''}`)
      .join('\\s+');
    const phrase = new RegExp(
      `(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`,
      'giu',
    ).exec(sentence);
    if (phrase) return { idx: phrase.index, length: phrase[0].length };
    // 3. Separable phrasal ("turn it off"): only the VERB is masked — the
    //    intermediate object and the particle stay visible, matching the
    //    tokenizer's separable link (the verb carries the phrasal key) and
    //    keeping the cloze surface identical to the linked token's text.
    const verb = matchWord(words[0]!, true);
    return verb ? { idx: verb.index, length: verb[0].length } : null;
  }
  // 4. Single word, possibly inflected ("running", "talkin'").
  const direct = matchWord(words[0]!, true);
  return direct ? { idx: direct.index, length: direct[0].length } : null;
}

export interface ClozeInput {
  token?: string;
  sentence?: string;
  /** Exact surface form the user hovered ("ran", "talkin'"), when known. */
  surface?: string;
  /**
   * R4A: rangos exactos sobre `sentence` (contrato compartido con preview y
   * nota). Si están presentes se usan TAL CUAL; si son inválidos no se cae a
   * la primera aparición: la oración se devuelve sin resaltar.
   */
  spans?: TokenSpan[];
  /** Caller-provided cloze text (already authored); escaped and returned. */
  cloze?: string;
  /** Real Cloze model → `{{c1::…}}` deletion syntax instead of `<b>`. */
  clozeSyntax?: boolean;
}

/** Rangos legados (primer match) — exportado para que la preview use el mismo
 * contrato en vez de su propio regex de split. */
export function findClozeSpans(input: Pick<ClozeInput, 'token' | 'sentence' | 'surface' | 'spans'>): TokenSpan[] | null {
  const sentence = input.sentence ?? '';
  if (input.spans !== undefined) {
    if (!Array.isArray(input.spans) || input.spans.length === 0) return null;
    const sorted = [...input.spans].sort((a, b) => a.start - b.start);
    let prevEnd = 0;
    for (const s of sorted) {
      if (!Number.isInteger(s.start) || !Number.isInteger(s.end)) return null;
      if (s.start < prevEnd || s.end <= s.start || s.end > sentence.length) return null;
      prevEnd = s.end;
    }
    return sorted;
  }
  const token = input.token ?? '';
  if (!token) return null;
  const found = findTokenSurface(sentence, token, input.surface);
  return found ? [{ start: found.idx, end: found.idx + found.length }] : null;
}

export function buildClozeHtml(input: ClozeInput): string {
  if (input.cloze?.trim()) return escapeHtml(input.cloze);
  const sentence = input.sentence ?? '';
  const token = input.token ?? '';
  if (!input.spans && !token) return escapeHtml(sentence);
  const spans = findClozeSpans(input);
  if (!spans || spans.length === 0) return escapeHtml(sentence);
  const open = input.clozeSyntax ? '{{c1::' : '<b>';
  const close = input.clozeSyntax ? '}}' : '</b>';
  let out = '';
  let cursor = 0;
  for (const span of spans) {
    out += escapeHtml(sentence.slice(cursor, span.start));
    out += open + escapeHtml(sentence.slice(span.start, span.end)) + close;
    cursor = span.end;
  }
  out += escapeHtml(sentence.slice(cursor));
  return out;
}

/**
 * R4B — highlight the target word/MWE inside the escaped sentence field with
 * `<b class="kvl-target">…</b>`. Every piece of source text is escaped before
 * the markup is inserted; spans are validated by `findClozeSpans`.
 */
export function buildTargetHighlightHtml(input: Omit<ClozeInput, 'clozeSyntax' | 'cloze'>): string {
  const sentence = input.sentence ?? '';
  const spans = findClozeSpans(input);
  if (!spans || spans.length === 0) return escapeHtml(sentence);
  let out = '';
  let cursor = 0;
  for (const span of spans) {
    out += escapeHtml(sentence.slice(cursor, span.start));
    out += `<b class="kvl-target">${escapeHtml(sentence.slice(span.start, span.end))}</b>`;
    cursor = span.end;
  }
  out += escapeHtml(sentence.slice(cursor));
  return out;
}
