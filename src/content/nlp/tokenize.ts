import { noteRanges } from '../../shared/study/subtitleText';
import { getDictionary } from './dictionary';
import { isLikelyProperNoun, lemmaCandidates } from './lemma';
import { mweLemmaCandidates } from './mwe-lemma';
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
const MAX_MWE_LEN = 5;

/**
 * Lowercase surfaces that must NOT consult their ALL-CAPS acronym entry:
 * "er" is a hesitation interjection in subtitles, not the emergency room.
 * ALL-CAPS surfaces still resolve ("ER", "ID"). "id"/"atm"/"ok" stay
 * consultable in lowercase — they are words in their own right in speech.
 */
const AMBIGUOUS_LOWERCASE_ACRONYMS = new Set(['er']);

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
  // Token regex. Compound words with internal hyphens (well-known, mother-in-law,
  // self-aware) are kept as a single token so the dictionary lookup has a
  // chance to hit. Apostrophe-internal words (don't, John's, won't — ASCII
  // and typographic U+2019) are also single tokens. Unicode-aware via
  // `\p{L}`/`\p{N}`/`\p{M}` so accented words tokenize whole — including
  // decomposed forms (e + U+0301 combining acute) and Indic/Thai scripts
  // where vowels are combining marks — instead of splitting at the accent.
  // Pure punctuation runs and whitespace runs are emitted as their own tokens.
  const WORD = "[\\p{L}\\p{N}\\p{M}'\u2019]+(?:-[\\p{L}\\p{N}\\p{M}'\u2019]+)*";
  // Dotted acronyms (U.S., I.D., F.B.I., a.m., p.m.) are ONE token; the
  // lookup key normalizes by dropping the dots ("I.D." → "id").
  const DOTTED = "(?:\\p{L}\\.){2,}";
  const raw = sentence.match(new RegExp(`${DOTTED}|${WORD}|[^\\p{L}\\p{N}\\p{M}\\s-]+|-+|\\s+`, 'gu')) ?? [];

  // Notes (descriptions, speaker tags, music) are marked over the CUE's own
  // offsets, so a raw piece belongs to one when it sits entirely inside a
  // range. The regex above splits them (`[door slams]` → `[`, `door`, …),
  // which is also what makes them several rendered pieces. A word that has a
  // note BEFORE it is tagged `blocked`: an expression never reaches across one,
  // so a cue like «JOHN: give it up» does not read «JOHN give» as a phrase.
  const ranges = noteRanges(sentence);
  const noteIdx = new Set<number>();
  const words: { text: string; idx: number; blocked?: true }[] = [];
  let at = 0;
  let afterNote = false;
  raw.forEach((t, idx) => {
    const start = at;
    at += t.length;
    if (ranges.length && ranges.some((r) => start >= r.start && at <= r.end)) {
      noteIdx.add(idx);
      afterNote = true;
    } else if (/[\p{L}\p{N}\p{M}'\u2019]/u.test(t)) {
      words.push(afterNote ? { text: t, idx, blocked: true } : { text: t, idx });
      afterNote = false;
    }
  });

  const dict = getDictionary(lang);

  const wordKey = new Map<number, Token>();
  let i = 0;
  while (i < words.length) {
    let matched = false;
    // 1. Try MWE matches (longest first).
    for (let len = Math.min(MAX_MWE_LEN, words.length - i); len >= 2; len--) {
      const group = words.slice(i, i + len);
      if (group.slice(1).some((w) => w.blocked)) continue;
      const phrase = group.map((w) => w.text).join(' ').toLowerCase();
      // Probe the literal phrase first, then lemmatized candidates so an
      // inflected MWE in speech ("big girls", "kicked the bucket",
      // "looking up") still resolves to its dictionary citation form.
      let entry = dict[phrase];
      let matchedKey = phrase;
      if (!(entry?.type === 'phrase')) {
        const candidates = mweLemmaCandidates(phrase);
        for (let c = 1; c < candidates.length; c += 1) {
          const hit = dict[candidates[c]];
          if (hit?.type === 'phrase') {
            entry = hit;
            matchedKey = candidates[c];
            break;
          }
        }
      }
      if (entry?.type === 'phrase' && !expanded.has(phrase) && !expanded.has(matchedKey)) {
        const text = words.slice(i, i + len).map((w) => w.text).join(' ');
        let kind: TokenKind = 'mwe';
        if (ignored.has(matchedKey) || ignored.has(phrase)) kind = 'ignored';
        else if (mastered.has(matchedKey) || mastered.has(phrase)) kind = 'mastered';
        wordKey.set(words[i].idx, {
          text,
          key: matchedKey,
          kind,
          mweKind: entry.phraseKind ?? 'idiom',
          // Record the inflected→citation mapping so the popover can show
          // "big girls → big girl" the same way it does for single words.
          lemma: matchedKey !== phrase ? matchedKey : undefined,
        });
        for (let k = 1; k < len; k++) {
          wordKey.set(words[i + k].idx, { text: '', key: '', kind: 'mwe' });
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
    const w = words[i];
    const surface = w.text;
    const hasDots = surface.includes('.');
    // Dotted surfaces with their OWN entry ("a.m.", "p.m.") keep the dotted
    // key — `lookupDictionary(tok.key)` must reach the clock sense, not the
    // verb "am". Others without a dotted entry ("I.D.", "U.S.") fall to the
    // undotted key ("id", "us"→country below).
    const dottedKey = hasDots ? surface.toLowerCase() : null;
    const hasDottedEntry = dottedKey != null && !!dict[dottedKey];
    const literal = hasDottedEntry ? dottedKey! : surface.toLowerCase().replace(/\./g, '');
    let resolvedKey = literal;
    let resolvedLemma: string | undefined;
    let isKnown = !!dict[literal];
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
      for (let c = 1; c < candidates.length; c++) {
        if (dict[candidates[c]]) {
          isKnown = true;
          resolvedKey = candidates[c];
          resolvedLemma = candidates[c];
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

    // 3. Decide final kind.
    let kind: TokenKind;
    // Pure numbers are never learnable vocabulary ("2024", "100", "5").
    const isPureNumber = /^[\p{N}]+(?:[.,][\p{N}]+)?$/u.test(w.text.trim());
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

    wordKey.set(w.idx, {
      text: w.text,
      key: resolvedKey,
      kind,
      lemma: resolvedLemma,
    });
    i++;
  }

  const tokens: Token[] = [];
  raw.forEach((t, idx) => {
    if (noteIdx.has(idx)) tokens.push({ text: t, key: `_n${idx}`, kind: 'punct', note: true });
    else if (/^\s+$/u.test(t)) tokens.push({ text: t, key: `_sp${idx}`, kind: 'punct' });
    else if (/^[^\p{L}\p{N}\p{M}\s]+$/u.test(t)) tokens.push({ text: t, key: `_p${idx}`, kind: 'punct' });
    else {
      const tok = wordKey.get(idx);
      if (tok && tok.text) tokens.push(tok);
    }
  });
  return tokens;
}
