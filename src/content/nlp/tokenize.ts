import { noteRanges } from '../../shared/study/subtitleText';
import { getDictionary } from './dictionary';
import { IRREGULAR_LEMMAS, isLikelyProperNoun, lemmaCandidates } from './lemma';
import { mweLemmaCandidates } from './mwe-lemma';
import type { TokenSpan } from '../../shared/types';
import { contractionInfo, tokenPolarity, type LexicalPolarity } from './contractions';
import { sentencePosHint } from '../../shared/pos-hint';
import { hasYomitanHeadword } from './yomitan-headwords';

/**
 * The full token taxonomy after the Tier 2 audit.
 *
 *  - mwe              : multi-word expression in the dictionary (idiom or phrasal).
 *  - known            : single word in the dictionary (incl. via lemma fallback).
 *  - proper-noun-known: capitalized word that IS in the dictionary (e.g.
 *                       "America", "Microsoft"). Rendered with a distinct
 *                       affordance so it doesn't compete with regular vocab.
 *  - unknown          : single word NOT in the dictionary and NOT a proper noun.
 *                       Still rendered interactively — hover triggers a remote
 *                       translation lookup. Save is allowed.
 *  - ignored          : auto-classified as a proper noun NOT in the dictionary
 *                       (or user opted to hide). Rendered as plain text with no
 *                       affordance.
 *  - mastered         : the user has marked this token as fully learnt.
 *                       Rendered with opacity so it stops competing for visual
 *                       attention. Hover still works (compact popover).
 *  - punct            : whitespace / punctuation. Non-interactive.
 *
 * The three flag-style states from the spec (`isSaved`, `isHovered`,
 * `expanded`) are transverse and live on the Token object, not on `kind`.
 */
export type TokenKind =
  | 'mwe'
  | 'known'
  | 'proper-noun-known'
  | 'unknown'
  | 'ignored'
  | 'mastered'
  | 'number'
  | 'punct';

/**
 * Optional sub-classification for MWE tokens. Surfaced in the popover so the
 * UI can tint phrasal verbs differently from idioms.
 */
export type TokenMweKind = 'idiom' | 'phrasal';

export interface Token {
  text: string;
  /** Lowercased canonical key. For MWE = the phrase. */
  key: string;
  kind: TokenKind;
  /** R4A: offsets exactos (UTF-16 JS) sobre la oración tokenizada. */
  start?: number;
  end?: number;
  /** R4A: rangos discontinuos (verbo + partícula) para phrasal separable. */
  spans?: TokenSpan[];
  /** Clave curada de diccionario/resolución cuando difiere de `key` (contracciones). */
  lookupKey?: string;
  /** Unidad léxica contextual (contracción canónica, frase, palabra). */
  lexicalUnit?: string;
  /** Polaridad de la unidad objetivo (don't → negative; do → affirmative). */
  polarity?: LexicalPolarity;
  /** Expansión inequívoca de una contracción; ausente si es ambigua. */
  expansion?: string;
  /** True cuando la contracción es ambigua ('s, 'd, ain't). */
  ambiguous?: boolean;
  /** When kind === 'mwe', whether it's an idiom or a phrasal verb. */
  mweKind?: TokenMweKind;
  /**
   * When the dictionary hit came from the lemmatizer (e.g. user hovered
   * "running" but we matched "run"), this records the resolved lemma so the
   * popover header can show "running → run".
   */
  lemma?: string;
  /**
   * A cue's own non-speech piece: a description for the deaf ([door slams],
   * (laughs), *sigh*), a speaker tag (JOHN:) or music (♪ … ♪). It is SHOWN —
   * dimmed — but it is not vocabulary: no status mark, no card, no keyboard
   * stop, out of coverage, out of selections. Set together with kind 'punct'
   * so every consumer that already skips punctuation skips it too.
   */
  note?: true;
}

/**
 * Greedy tokenizer.
 *
 * Behaviour:
 *   1. Scan word groups longest-first up to MAX_MWE_LEN looking for an MWE
 *      hit in the dictionary. If found and not in `expanded`, emit as 'mwe'.
 *   2. For single-word fallbacks, look up the literal lowercased token first.
 *   3. If that misses, try lemma candidates from `lemmaCandidates()`. The
 *      first dictionary hit wins; record the resolved lemma on the token.
 *   4. If still no hit, decide between 'unknown' and 'ignored' using
 *      `isLikelyProperNoun()` (capitalized mid-sentence + not in dict).
 *
 * `expanded` lets the user manually break apart an MWE; tokens inside an
 * expanded MWE are emitted as their individual single-word tokens instead.
 */
const MAX_MWE_LEN = 8;

/**
 * Lowercase surfaces that must NOT consult their ALL-CAPS acronym entry:
 * "er" is a hesitation interjection in subtitles, not the emergency room.
 * ALL-CAPS surfaces still resolve ("ER", "ID"). "id"/"atm"/"ok" stay
 * consultable in lowercase — they are words in their own right in speech.
 */
const AMBIGUOUS_LOWERCASE_ACRONYMS = new Set(['er']);

/**
 * Closed list of oral apheresis written with a leading apostrophe in
 * subtitles. Only these keep the leading apostrophe as part of ONE word
 * token; any other leading/trailing apostrophe is dialogue quoting and is
 * split into its own punctuation token ('hello' → ' + hello + ').
 */
const APHERESIS: Record<string, string> = {
  "'til": 'until',
  "'cause": 'because',
  "'em": 'them',
  "'bout": 'about',
  "'round": 'around',
};

/** Separable-phrasal window tokens (bloque 4 §2). */
const PHRASAL_PRONOUN_OBJECTS = new Set([
  'it', 'him', 'her', 'them', 'me', 'us', 'you', 'this', 'that',
  'myself', 'yourself', 'himself', 'herself', 'ourselves', 'themselves',
]);
const PHRASAL_DETERMINERS = new Set([
  'the', 'a', 'an', 'my', 'your', 'his', 'her', 'its', 'our', 'their',
  'this', 'that', 'these', 'those',
]);
const PHRASAL_PARTICLES = new Set([
  'up', 'down', 'off', 'on', 'out', 'in', 'away', 'back', 'over',
  'through', 'apart', 'aside',
]);

const PHRASAL_TRAILING_ADVERBS = new Set([
  'now', 'please', 'quickly', 'immediately', 'later', 'today', 'tomorrow',
  'soon', 'already', 'too', 'again', 'first', 'carefully', 'properly',
  'completely', 'right', 'away', 'together', 'back',
]);
const PHRASAL_PREPOSITIONS = new Set([
  'at', 'in', 'on', 'to', 'for', 'with', 'before', 'after', 'until', 'by',
  'from', 'about', 'of', 'into', 'over', 'under', 'near', 'during',
]);
const PHRASAL_CONJUNCTIONS = new Set(['because', 'when', 'if', 'while', 'and', 'but', 'so', 'though', 'although', 'that']);
const MWE_PREV_DETERMINERS = new Set([
  'the', 'a', 'an', 'this', 'that', 'these', 'those', 'my', 'your', 'his',
  'her', 'its', 'our', 'their', 'some', 'any', 'no',
]);

// R4A.1 Bloque G: un stub keys-only "verbo + preposición" de Wiktionary
// ("run at", "look in", ...) no debe tragarse un complemento temporal
// ("runs at dawn", "run in the morning"): la preposición introduce un
// adjunto de tiempo, no la unidad verbal. Regla gramatical general.
const TEMPORAL_PREPOSITIONS = new Set(['at', 'on', 'in', 'by', 'during', 'until', 'since', 'before', 'after']);
const TEMPORAL_DETERMINERS = new Set(['the', 'a', 'an', 'this', 'that', 'next', 'last', 'every', 'each', 'some']);
const TEMPORAL_TIME_WORDS = new Set([
  'dawn', 'dusk', 'night', 'nighttime', 'noon', 'midnight', 'daytime', 'morning', 'afternoon',
  'evening', 'sunrise', 'sunset', 'weekend', 'weekends', 'weekday', 'weekdays', 'today',
  'tomorrow', 'yesterday', 'tonight', 'spring', 'summer', 'autumn', 'fall', 'winter',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august',
  'september', 'october', 'november', 'december',
]);

const TEMPORAL_CLOCK_RE = /^\d{1,2}(?::\d{2})?$/;

function startsTemporalAdverbial(
  words: Array<{ text: string }>,
  nextIndex: number,
): boolean {
  let j = nextIndex;
  while (j < words.length && TEMPORAL_DETERMINERS.has(words[j]!.text.toLowerCase())) j += 1;
  if (j >= words.length) return false;
  const next = words[j]!.text.toLowerCase();
  if (TEMPORAL_TIME_WORDS.has(next)) return true;
  if (TEMPORAL_CLOCK_RE.test(next)) return true;
  return false;
}

// Token regex. Compound words with internal hyphens (well-known, mother-in-law,
// self-aware) are kept as a single token so the dictionary lookup has a
// chance to hit. Apostrophe-internal words (don't, John's, won't — ASCII
// and typographic U+2019) are also single tokens. Unicode-aware via
// `\p{L}`/`\p{N}`/`\p{M}` so accented words tokenize whole — including
// decomposed forms (e + U+0301 combining acute) and Indic/Thai scripts
// where vowels are combining marks — instead of splitting at the accent.
// Pure punctuation runs and whitespace runs are emitted as their own tokens.
const WORD_PATTERN = "[\\p{L}\\p{N}\\p{M}'\u2019]+(?:-[\\p{L}\\p{N}\\p{M}'\u2019]+)*";
// Dotted acronyms (U.S., I.D., F.B.I., a.m., p.m.) are ONE token; the
// lookup key normalizes by dropping the dots ("I.D." → "id").
const DOTTED_PATTERN = "(?:\\p{L}\\.){2,}";
const TOKEN_RE = new RegExp(`${DOTTED_PATTERN}|${WORD_PATTERN}|[^\\p{L}\\p{N}\\p{M}\\s-]+|-+|\\s+`, 'gu');
const QUOTE_WORD_RE = /^['\u2019]([\p{L}]+)(['\u2019])?$/u;
const ORAL_IN_WORD_RE = /^[\p{L}]{3,}in$/u;
const ORAL_ELISION_RE = /^[\p{L}]{3,}in['\u2019]$/u;
const WORD_CHAR_RE = /[\p{L}\p{N}\p{M}'\u2019]/u;
const SPACES_RE = /^\s+$/u;
const DETERMINER_FRAME_RE = /(?:^|[^\p{L}\p{N}])(?:a|an|the|this|that|these|those|my|your|his|her|their|our|its|some|any|no)\s+((?:[\p{L}'’-]+\s+){0,2})$/iu;
const NON_MODIFIER_WORDS = new Set([
  'and', 'or', 'but', 'so', 'because', 'while', 'when', 'if', 'that', 'to',
  'of', 'in', 'on', 'at', 'for', 'with', 'from', 'by', 'as', 'than', 'then',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had',
  'do', 'does', 'did', 'will', 'would', 'can', 'could', 'should', 'may',
  'might', 'must', 'not', 'never', 'no', 'a', 'an', 'the', 'this', 'that',
]);
const NUMERIC_RE = /^[\p{N}]+(?:[.,][\p{N}]+)?$/u;
const PUNCT_ONLY_RE = /^[^\p{L}\p{N}\p{M}\s]+$/u;
const LETTERS_ONLY_RE = /^[\p{L}]+$/u;
const ENDS_S_RE = /s$/;
const HAS_VOWEL_RE = /[aeiou]/;
const TYPO_APOSTROPHES_RE = /\u2019/g;
const PARTICLE_CLAUSE_END_RE = /^\s*[,.;:!?…—–-]/;
const AUX_BEFORE = new Set([
  'i', 'you', 'we', 'they', 'he', 'she', 'it', 'who', 'that', 'to', 'do', 'does', 'did',
  'will', 'would', 'can', 'could', 'should', 'must', 'may', 'might', 'have', 'has', 'had',
  'is', 'are', 'was', 'were', 'been', 'being', "don't", "doesn't", "didn't", "won't",
  "can't", "couldn't", "shouldn't",
]);
const OBJ_AFTER = new Set([
  'it', 'me', 'him', 'her', 'us', 'them', 'that', 'this', 'the', 'a', 'an', 'to', 'about',
  'over', 'with', 'for', 'at', 'in', 'on', 'off', 'out', 'up', 'down',
]);

export function tokenizeSentence(
  sentence: string,
  expanded: Set<string> = new Set(),
  lang = 'en',
  /**
   * Optional set of tokens (lower-cased keys or MWE phrases) the user has
   * marked as `ignored` — the tokenizer applies this as a final override so
   * proper nouns / blacklisted words stop highlighting without modifying the
   * dictionary.
   */
  ignored: Set<string> = new Set(),
  /**
   * Optional set of tokens (lower-cased keys or MWE phrases) the user has
   * marked as `mastered` — same idea as ignored but kept interactive with a
   * dimmed appearance.
   */
  mastered: Set<string> = new Set(),
): Token[] {
  TOKEN_RE.lastIndex = 0;
  const raw = sentence.match(TOKEN_RE) ?? [];
  // Split dialogue quoting from real words: a piece like `'hello'` or
  // `'hello` becomes punctuation + word (+ punctuation). Only the closed
  // apheresis list ('til, 'cause, 'em, 'bout, 'round) keeps the leading
  // apostrophe inside the word token. Splitting preserves the total length,
  // so the note ranges (computed over the sentence) still line up.
  const pieces: string[] = [];
  for (const piece of raw) {
    const m = QUOTE_WORD_RE.exec(piece);
    if (m) {
      // `'em` / `’em` (apostrophe BEFORE) is apheresis; `talkin'` / `nothin'`
      // (apostrophe AFTER) is an oral -in' elision. Both are closed-list
      // forms: the token keeps its apostrophe so the key matches the curated
      // entry instead of splitting into punctuation + stem.
      const lower = `'${m[1].toLowerCase()}`;
      const isApheresis = !m[2] && Object.prototype.hasOwnProperty.call(APHERESIS, lower);
      const isOralElision = Boolean(m[2]) && ORAL_IN_WORD_RE.test(m[1]);
      if (!isApheresis && !isOralElision) {
        pieces.push(piece[0], m[1]);
        if (m[2]) pieces.push(m[2]);
        continue;
      }
    }
    pieces.push(piece);
  }
  const pieceStarts: number[] = [];
  let pieceCursor = 0;
  for (const piece of pieces) {
    pieceStarts.push(pieceCursor);
    pieceCursor += piece.length;
  }

  // Notes (descriptions, speaker tags, music) are marked over the CUE's own
  // offsets, so a raw piece belongs to one when it sits entirely inside a
  // range. The regex above splits them (`[door slams]` → `[`, `door`, …),
  // which is also what makes them several rendered pieces. A word that has a
  // note BEFORE it is tagged `blocked`: an expression never reaches across one,
  // so a cue like «JOHN: give it up» does not read «JOHN give» as a phrase.
  const ranges = noteRanges(sentence);
  const noteIdx = new Set<number>();
  const words: { text: string; idx: number; start: number; end: number; blocked?: true }[] = [];
  let afterNote = false;
  pieces.forEach((t, idx) => {
    const start = pieceStarts[idx]!;
    const end = start + t.length;
    if (ranges.length && ranges.some((r) => start >= r.start && end <= r.end)) {
      noteIdx.add(idx);
      afterNote = true;
    } else if (WORD_CHAR_RE.test(t)) {
      words.push(afterNote ? { text: t, idx, start, end, blocked: true } : { text: t, idx, start, end });
      afterNote = false;
    }
  });

  const dict = getDictionary(lang);
  // Adjacency between consecutive spoken words (only whitespace between them):
  // computed once per sentence instead of re-scanning raw pieces for every MWE.
  const adjacent = new Array<boolean>(Math.max(0, words.length - 1));
  for (let k = 0; k < words.length - 1; k += 1) {
    let ok = true;
    for (let p = words[k]!.idx + 1; p < words[k + 1]!.idx; p += 1) {
      if (!SPACES_RE.test(pieces[p]!)) { ok = false; break; }
    }
    adjacent[k] = ok;
  }
  const hasDeterminerFrameAt = (start: number): boolean => {
    const before = sentence.slice(0, start);
    const m = DETERMINER_FRAME_RE.exec(before);
    if (!m) return false;
    const mods = m[1]!.trim().split(/\s+/).filter(Boolean).map((w) => w.toLowerCase());
    // R4A: "a company and runs" no es marco nominal de `runs`: una
    // conjunción/preposición/auxiliar entre determinante y token lo rompe.
    return mods.every((w) => !NON_MODIFIER_WORDS.has(w));
  };
  /** Verbal frame around `literal`: aux before or object after (whitespace-only). */
  const hasVerbalFrame = (literal: string): boolean => {
    for (let k = 0; k < words.length - 1; k += 1) {
      if (!adjacent[k]) continue;
      const current = words[k]!.text.toLowerCase();
      const next = words[k + 1]!.text.toLowerCase();
      if (AUX_BEFORE.has(current) && next === literal) return true;
      if (current === literal && OBJ_AFTER.has(next)) return true;
    }
    return false;
  };

  const wordKey = new Map<number, Token>();
  let i = 0;
  while (i < words.length) {
    let matched = false;
    const headWord = words[i]!;
    const headText = headWord.text;
    const headContraction = contractionInfo(headText);
    // 1. Try MWE matches (longest first). An oral -in' elision or a
    // contraction as the head word is never folded into an MWE: "talkin'
    // about" must resolve `talkin'` → talk and "Let's go" is not "let go".
    if (!headContraction && !ORAL_ELISION_RE.test(headText)) {
      // Build the contiguous phrase prefixes once; a blocked word or a
      // punctuation gap invalidates every longer phrase starting here.
      const maxLen = Math.min(MAX_MWE_LEN, words.length - i);
      const phrases: string[] = new Array(maxLen + 1);
      const firstCands = lemmaCandidates(headText);
      let phrase = headText.toLowerCase();
      let validMax = 1;
      for (let len = 2; len <= maxLen; len += 1) {
        const nextWord = words[i + len - 1]!;
        if (nextWord.blocked || !adjacent[i + len - 2]) break;
        phrase += ` ${nextWord.text.toLowerCase()}`;
        phrases[len] = phrase;
        validMax = len;
      }
      for (let len = validMax; len >= 2; len -= 1) {
        const phraseText = phrases[len]!;
        // Probe the literal phrase first, then lemmatized candidates so an
        // inflected MWE in speech ("big girls", "kicked the bucket",
        // "looking up") still resolves to its dictionary citation form.
        let entry = dict[phraseText];
        let matchedKey = phraseText;
        if (entry?.type !== 'phrase') {
          const lastCands = lemmaCandidates(words[i + len - 1]!.text);
          // With both heads already in citation form, mweLemmaCandidates would
          // only return the literal phrase, which already missed above.
          if (firstCands.length === 1 && lastCands.length === 1) continue;
          const candidates = mweLemmaCandidates(phraseText);
          for (let c = 1; c < candidates.length; c += 1) {
            const hit = dict[candidates[c]!];
            if (hit?.type === 'phrase') {
              entry = hit;
              matchedKey = candidates[c]!;
              break;
            }
          }
        }
        if (entry?.type !== 'phrase') continue;
        if (entry.phraseKind === 'phrasal') {
          // R4A: un phrasal que empieza tras un determinante/posesivo
          // ("the book on the shelf", "a saw in the workshop") es un
          // sustantivo + preposición, no una MWE verbal.
          const prevWord = words[i - 1];
          if (prevWord && MWE_PREV_DETERMINERS.has(prevWord.text.toLowerCase())) continue;
          // R4A: verb + pronombre + partícula ("give it up") es separable con
          // spans discontinuos, no una MWE contigua que se trague el pronombre.
          if (len >= 3) {
            let pronounMiddle = false;
            for (let k = 1; k < len - 1; k += 1) {
              if (PHRASAL_PRONOUN_OBJECTS.has(words[i + k]!.text.toLowerCase())) {
                pronounMiddle = true;
                break;
              }
            }
            if (pronounMiddle && PHRASAL_PARTICLES.has(words[i + len - 1]!.text.toLowerCase())) continue;
          }
        }
        if (
          len === 2
          && (entry.translation === '\u2014' || !entry.translation)
          && !entry.monolingual
          && TEMPORAL_PREPOSITIONS.has(words[i + 1]!.text.toLowerCase())
          && startsTemporalAdverbial(words, i + len)
        ) continue;
        if (expanded.has(phraseText) || expanded.has(matchedKey)) continue;
        const group = words.slice(i, i + len);
        const start = group[0]!.start;
        const end = group[group.length - 1]!.end;
        const text = sentence.slice(start, end);
        let kind: TokenKind = 'mwe';
        if (ignored.has(matchedKey) || ignored.has(phraseText)) kind = 'ignored';
        else if (mastered.has(matchedKey) || mastered.has(phraseText)) kind = 'mastered';
        wordKey.set(words[i]!.idx, {
          text,
          key: matchedKey,
          kind,
          start,
          end,
          lookupKey: matchedKey,
          lexicalUnit: matchedKey,
          polarity: 'affirmative',
          mweKind: entry.phraseKind ?? 'idiom',
          // Record the inflected→citation mapping so the popover can show
          // "big girls → big girl" the same way it does for single words.
          lemma: matchedKey !== phraseText ? matchedKey : undefined,
        });
        for (let k = 1; k < len; k++) {
          wordKey.set(words[i + k]!.idx, { text: '', key: '', kind: 'mwe', start: group[k]!.start, end: group[k]!.end });
        }
        i += len;
        matched = true;
        break;
      }
    }
    if (matched) continue;

    // 2. Single-word fallback: literal → lemma candidates → installed Yomitan
    //    packs (so words outside the bundled `en.json` but covered by an
    //    EN→ES / EN→EN pack still classify as `known`).
    const w = words[i]!;
    const surface = w.text;
    const lowerSurface = surface.toLowerCase();
    const contraction = headContraction;
    const hasDots = surface.includes('.');
    // Dotted surfaces with their OWN entry ("a.m.", "p.m.") keep the dotted
    // key — `lookupDictionary(tok.key)` must reach the clock sense, not the
    // verb "am". Others without a dotted entry ("I.D.", "U.S.") fall to the
    // undotted key ("id", "us"→country below).
    const dottedKey = hasDots ? lowerSurface : null;
    const hasDottedEntry = dottedKey != null && !!dict[dottedKey];
    const literal = hasDottedEntry ? dottedKey! : lowerSurface.replace(/\./g, '');
    let resolvedKey = literal;
    let resolvedLemma: string | undefined;
    let isKnown = !!dict[literal] || Boolean(contraction && dict[contraction.lookupKey]);
    // Inflected surfaces that ALSO exist as an unrelated dictionary headword
    // (`runs` = carreras, `saw` = sierra, `thought` = líder, `took` = se ha
    // vuelto, `looks` = apariencia, `went` = fui) used to win as `known` with
    // the wrong sense. When the surface is a regular/irregular inflection of
    // a known verb and the sentence reads it verbally, the LEMMA entry is the
    // one the hover must resolve to (Fase 6, golden corpus: lemmatization).
    // Inflected surfaces that ALSO have an unrelated headword entry
    // (`runs` = carreras, `saw` = sierra, `thought` = líder, `called` = …)
    // resolve to the verb's lemma unless the sentence clearly uses the noun
    // ("a thought", "my looks", "the saw").
    if (isKnown && IRREGULAR_LEMMAS[literal]) {
      const lemma = IRREGULAR_LEMMAS[literal]!;
      if (dict[lemma] && lemma !== literal) {
        // English determiner frame LOCAL a esta aparición (no a cualquier
        // repetición de la palabra en la oración): "I saw a saw..." → la
        // primera es verbo (see) y la segunda, tras "a", sustantivo (saw).
        const nounFrame = hasDeterminerFrameAt(w.start);
        if (!nounFrame) {
          resolvedKey = lemma;
          resolvedLemma = lemma;
        }
      }
    }
    if (isKnown && !IRREGULAR_LEMMAS[literal] && Boolean(dict[literal])) {
      // Only prefer the lemma when the literal is NOT the base form of its own
      // lemma chain (i.e. a real inflection) and a lemma candidate exists.
      const cands = lemmaCandidates(w.text);
      for (let c = 1; c < cands.length; c += 1) {
        const cand = cands[c]!;
        if (cand === literal) break;
        if (!dict[cand]) continue;
        // A regular plural noun ("shoes", "keys") is not a verb inflection:
        // keep the literal when the token is not in a verbal frame.
        if (ENDS_S_RE.test(literal) && !IRREGULAR_LEMMAS[literal] && !HAS_VOWEL_RE.test(literal)) break;
        const verbal = hasVerbalFrame(literal)
          // R4A: POS con la ocurrencia exacta (otras apariciones enmascaradas)
          || sentencePosHint(cand, sentence, {
            surface: w.text, startOffset: w.start, endOffset: w.end,
          }) === 'verb';
        if (!verbal) break;
        isKnown = true;
        resolvedKey = cand;
        resolvedLemma = cand;
        break;
      }
    }
    // Oral apheresis ('til, 'cause, 'em, 'bout, 'round): the bundle carries
    // the contraction entry for its gloss, but the token's KEY is the real
    // lemma so popovers, dedup and status keys unify with the full form.
    const apheresisLemma = APHERESIS[literal] ?? APHERESIS[literal.replace(TYPO_APOSTROPHES_RE, "'")];
    if (apheresisLemma) {
      // The closed apheresis list is known even when its curated entry is not
      // in the bundle (`'em` under the typographic apostrophe): the key is
      // the real lemma so popover, dedup and status keys unify.
      isKnown = true;
      resolvedKey = apheresisLemma;
      resolvedLemma = apheresisLemma;
    }
    if (!hasDots && (literal === 'am' || literal === 'pm')) {
      // "am" → be (verb); bare "pm" has no verbal reading — leave unknown
      // only if no entry; the clock sense requires the dotted surface.
      if (literal === 'am' && dict.be) {
        isKnown = true;
        resolvedKey = 'be';
        resolvedLemma = 'be';
      }
    }
    // "us" pronoun vs country: only dotted/ALL-CAPS surfaces are the country.
    const isUsCountry = hasDots || (surface.length >= 2 && surface === surface.toUpperCase());
    if (literal === 'us' && isUsCountry && dict.usa) {
      isKnown = true;
      resolvedKey = 'usa';
    }

    if (!isKnown) {
      // Try lemma candidates against the bundled dict. lemmaCandidates()
      // always includes the literal first; skip index 0 since we already
      // tested it.
      const candidates = lemmaCandidates(w.text);
      const agentFrame = literal.endsWith('er') && hasDeterminerFrameAt(w.start);
      for (let c = 1; c < candidates.length; c++) {
        const cand = candidates[c]!;
        // R4A: "the striker/driver/..." es un sustantivo de agente, no un
        // comparativo derivado del verbo; no degradar por sufijo -er cuando
        // hay marco de determinante ("The striker scored twice.").
        if (agentFrame && (cand === literal.slice(0, -2) || cand === `${literal.slice(0, -2)}e`)) continue;
        if (dict[cand]) {
          isKnown = true;
          resolvedKey = cand;
          resolvedLemma = cand;
          break;
        }
      }
      // Yomitan headword fallback. Only `en` is supported by the
      // lemmatizer right now, so for other source languages we just
      // probe the literal. We try the literal first (cheap) then the
      // lemma candidates (also cheap — Set.has is O(1)).
      if (!isKnown && hasYomitanHeadword(literal)) {
        isKnown = true;
        resolvedKey = literal;
      } else if (!isKnown) {
        const candidates = lemmaCandidates(w.text);
        for (let c = 1; c < candidates.length; c++) {
          if (hasYomitanHeadword(candidates[c])) {
            isKnown = true;
            resolvedKey = candidates[c];
            resolvedLemma = candidates[c];
            break;
          }
        }
      }
    }

    // 2b. Separable phrasal verb (bloque 4 §2): verb + [pronoun object] OR
    // [det + simple noun] + particle, with only whitespace between words and
    // `lemma(V) + ' ' + P` present in the dictionary as a phrasal. The verb
    // token links to the phrasal; the intermediate words stay their own
    // tokens (never swallowed) so indices and selection keep working.
    // A note BEFORE the verb ("[APPLAUSE] Turn it off") does not break the
    // expression: `wordsAdjacent` rejects a note BETWEEN the words, which is
    // the only case that must never assemble a phrase across a note.
    // R4A: spans discontinuos verbo + partícula; una preposición con su propio
    // complemento nominal ("put the book on the shelf", "found a coin in my
    // pocket") NO se enlaza como phrasal separable.
    let phrasalSpans: TokenSpan[] | undefined;
    {
      type PhrasalLink = { key: string; particle: { start: number; end: number } };
      const particleAllowedAfter = (particleIdx: number, pronounWindow: boolean): boolean => {
        const after = words[particleIdx + 1];
        if (!after) return true;
        // R4A Bloque 3: la coma/punto que cierra la cláusula tras la partícula
        // ("Throw it away, it is broken.") no es un complemento nominal; el
        // phrasal separable se enlaza igualmente.
        const particleWord = words[particleIdx]!;
        if (PARTICLE_CLAUSE_END_RE.test(sentence.slice(particleWord.end))) return true;
        const aw = after.text.toLowerCase();
        if (PHRASAL_TRAILING_ADVERBS.has(aw)) return true;
        if (pronounWindow && (PHRASAL_PREPOSITIONS.has(aw) || PHRASAL_CONJUNCTIONS.has(aw))) return true;
        return false;
      };
      const tryLink = (particleIdx: number, pronounWindow: boolean): PhrasalLink | null => {
        const particle = words[particleIdx];
        if (!particle || particle.blocked) return null;
        if (!adjacent[i]) return null;
        for (let k = i + 1; k < particleIdx; k += 1) {
          if (!adjacent[k]) return null;
        }
        const p = particle.text.toLowerCase();
        if (!PHRASAL_PARTICLES.has(p)) return null;
        if (!particleAllowedAfter(particleIdx, pronounWindow)) return null;
        const verbCandidates = lemmaCandidates(surface);
        for (const candidate of verbCandidates) {
          const phrase = `${candidate} ${p}`;
          const hit = dict[phrase];
          if (hit?.type === 'phrase' && hit.phraseKind === 'phrasal' && !expanded.has(phrase)) {
            return { key: phrase, particle };
          }
        }
        return null;
      };
      // Window 1: verb + pronoun object + particle ("turn it off").
      let phrasalLink: PhrasalLink | null = null;
      let pronounWindow = false;
      const next = words[i + 1];
      if (next && !next.blocked && PHRASAL_PRONOUN_OBJECTS.has(next.text.toLowerCase())) {
        pronounWindow = true;
        phrasalLink = tryLink(i + 2, true);
      }
      // Window 2: verb + det + simple noun + particle ("turn the light off").
      if (!phrasalLink) {
        const det = words[i + 1];
        const noun = words[i + 2];
        if (
          det && noun && !det.blocked && !noun.blocked
          && PHRASAL_DETERMINERS.has(det.text.toLowerCase())
          && LETTERS_ONLY_RE.test(noun.text)
        ) {
          phrasalLink = tryLink(i + 3, false);
        }
      }
      if (phrasalLink) {
        isKnown = true;
        resolvedKey = phrasalLink.key;
        resolvedLemma = phrasalLink.key;
        phrasalSpans = [
          { start: w.start, end: w.end },
          { start: phrasalLink.particle.start, end: phrasalLink.particle.end },
        ];
        void pronounWindow;
      }
    }

    // R4A: contracciones curadas. La clave de resolución (`lookupKey`) es la
    // contracción (don't/can't/'em/let's...) y la polaridad se conserva; las
    // ambiguas ('s/'d/ain't) no imponen una expansión única.
    if (contraction) {
      if (dict[contraction.lookupKey]) isKnown = true;
      // Las formas con apóstrofe tipográfico no encuentran la entrada ASCII:
      // su key canónica debe ser la lookupKey curada (salvo apheresis, que
      // conserva su key de lema por compatibilidad: 'em→them, 'til→until).
      const apheresis = APHERESIS[literal] ?? APHERESIS[literal.replace(TYPO_APOSTROPHES_RE, "'")];
      if (!apheresis && !dict[literal] && dict[contraction.lookupKey]) {
        resolvedKey = contraction.lookupKey;
      }
      if (contraction.lemma && contraction.lemma !== resolvedLemma) {
        // Para contracciones negativas conservamos la raíz verbal (do, can,
        // could...) como lema morfológico, pero la resolución usa lookupKey.
        if (resolvedLemma === undefined || resolvedLemma === resolvedKey || !dict[resolvedLemma]) {
          resolvedLemma = contraction.lemma;
        }
      }
    }

    // 3. Decide final kind.
    let kind: TokenKind;
    // Pure numbers are never learnable vocabulary ("2024", "100", "5").
    const isPureNumber = NUMERIC_RE.test(w.text.trim());
    // Short acronyms that collide with interjections/common words ("er" the
    // hesitation vs ER the emergency room): only an ALL-CAPS surface
    // consults the acronym entry — sentence-initial "Er" is the interjection.
    const isLowercaseAmbiguousAcronym =
      !(w.text.length >= 2 && w.text === w.text.toUpperCase())
      && AMBIGUOUS_LOWERCASE_ACRONYMS.has(literal);
    if (isPureNumber) {
      // A number is part of the line's text (selection, box map, phrase
      // saves) but never vocabulary: its own kind, no status, no card.
      kind = 'number';
    } else if (isLowercaseAmbiguousAcronym) {
      // 'ignored' renders as plain text: no popover, no lookup, no save —
      // the acronym entry is never consulted for this surface.
      kind = 'ignored';
    } else if (ignored.has(resolvedKey) || ignored.has(literal)) {
      kind = 'ignored';
    } else if (mastered.has(resolvedKey) || mastered.has(literal)) {
      kind = 'mastered';
    } else if (isKnown) {
      // Distinguish a capitalized known token (proper noun the dict recognises,
      // e.g. "America", "Microsoft") from a regular vocabulary hit. This lets
      // the renderer pick a subtler affordance so culturally-loaded words
      // don't compete with verbs/nouns the learner is trying to study.
      const cuePos: 'start' | 'middle' | 'end' =
        i === 0 ? 'start' : i === words.length - 1 ? 'end' : 'middle';
      kind = isLikelyProperNoun(w.text, cuePos) ? 'proper-noun-known' : 'known';
    } else {
      const cuePos: 'start' | 'middle' | 'end' =
        i === 0 ? 'start' : i === words.length - 1 ? 'end' : 'middle';
      // Proper-noun heuristic — only applies when the dictionary doesn't have
      // the word (otherwise dictionary wins). Mid-sentence capitalized words
      // (Nicola, Pedro) get silently demoted to 'ignored' to cut visual noise.
      kind = isLikelyProperNoun(w.text, cuePos) ? 'ignored' : 'unknown';
    }

    const phrasalEntry = resolvedKey.includes(' ')
      ? dict[resolvedKey]
      : undefined;
    wordKey.set(w.idx, {
      text: w.text,
      key: resolvedKey,
      kind,
      lemma: contraction?.lemma ?? resolvedLemma,
      start: w.start,
      end: w.end,
      ...(phrasalSpans ? { spans: phrasalSpans } : {}),
      lookupKey: contraction?.lookupKey ?? resolvedKey,
      lexicalUnit: contraction?.lexicalUnit ?? resolvedKey,
      ...(contraction ? {
        polarity: contraction.polarity,
        ...(contraction.expansion ? { expansion: contraction.expansion } : {}),
        ...(contraction.ambiguous ? { ambiguous: true } : {}),
      } : { polarity: tokenPolarity(w.text, contraction) }),
      ...(phrasalEntry?.type === 'phrase' && phrasalEntry.phraseKind === 'phrasal'
        ? { mweKind: 'phrasal' as const }
        : {}),
    });
    i++;
  }

  const tokens: Token[] = [];
  pieces.forEach((t, idx) => {
    const start = pieceStarts[idx]!;
    const end = start + t.length;
    if (noteIdx.has(idx)) tokens.push({ text: t, key: `_n${idx}`, kind: 'punct', note: true, start, end });
    else if (SPACES_RE.test(t)) tokens.push({ text: t, key: `_sp${idx}`, kind: 'punct', start, end });
    else if (PUNCT_ONLY_RE.test(t)) tokens.push({ text: t, key: `_p${idx}`, kind: 'punct', start, end });
    else {
      const tok = wordKey.get(idx);
      if (tok && tok.text) tokens.push(tok);
    }
  });
  return tokens;
}
