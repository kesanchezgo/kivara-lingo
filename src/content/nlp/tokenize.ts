import { noteRanges } from '../../shared/study/subtitleText';
import { getDictionary } from './dictionary';
import { IRREGULAR_LEMMAS, isLikelyProperNoun, lemmaCandidates } from './lemma';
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
  // Split dialogue quoting from real words: a piece like `'hello'` or
  // `'hello` becomes punctuation + word (+ punctuation). Only the closed
  // apheresis list ('til, 'cause, 'em, 'bout, 'round) keeps the leading
  // apostrophe inside the word token. Splitting preserves the total length,
  // so the note ranges (computed over the sentence) still line up.
  const pieces: string[] = [];
  for (const piece of raw) {
    const m = /^['\u2019]([\p{L}]+)(['\u2019])?$/u.exec(piece);
    if (m) {
      // `'em` / `’em` (apostrophe BEFORE) is apheresis; `talkin'` / `nothin'`
      // (apostrophe AFTER) is an oral -in' elision. Both are closed-list
      // forms: the token keeps its apostrophe so the key matches the curated
      // entry instead of splitting into punctuation + stem.
      const lower = `'${m[1].toLowerCase()}`;
      const isApheresis = !m[2] && Object.prototype.hasOwnProperty.call(APHERESIS, lower);
      const isOralElision = Boolean(m[2]) && /^[\p{L}]{3,}in$/u.test(m[1]);
      if (!isApheresis && !isOralElision) {
        pieces.push(piece[0], m[1]);
        if (m[2]) pieces.push(m[2]);
        continue;
      }
    }
    pieces.push(piece);
  }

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
  pieces.forEach((t, idx) => {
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
  /** True when only whitespace sits between two raw piece indices. */
  const wordsAdjacent = (a: number, b: number): boolean => {
    for (let k = a + 1; k < b; k += 1) {
      if (!/^\s+$/u.test(pieces[k])) return false;
    }
    return true;
  };

  const wordKey = new Map<number, Token>();
  let i = 0;
  while (i < words.length) {
    let matched = false;
    // 1. Try MWE matches (longest first).
    for (let len = Math.min(MAX_MWE_LEN, words.length - i); len >= 2; len--) {
      const group = words.slice(i, i + len);
      if (group.slice(1).some((w) => w.blocked)) continue;
      // An oral -in' elision as the head word is never folded into an MWE:
      // "talkin' about" must resolve `talkin'` → talk (the elided surface is
      // not a reliable citation form for phrase matching).
      if (/^[\p{L}]{3,}in['\u2019]$/u.test(group[0].text)) continue;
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
        // English determiner frame (grammar pattern, not UI copy).
        const detFrame = '\\b(?:a|an|the|this|that|these|those|my|your|his|her|their|our|its|some|any|no)\\s+';
        const nounFrame = new RegExp(detFrame + literal + '\\b').test(sentence.toLowerCase());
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
        if (/s$/.test(literal) && !IRREGULAR_LEMMAS[literal] && !/[aeiou]/.test(literal)) break;
        const verbal = new RegExp(
          `\\b(?:i|you|we|they|he|she|it|who|that|to|do|does|did|will|would|can|could|should|must|may|might|have|has|had|is|are|was|were|been|being|don't|doesn't|didn't|won't|can't|couldn't|shouldn't)\\s+${literal}\\b`,
        ).test(sentence.toLowerCase())
          || new RegExp(
            `\\b${literal}\\s+(?:it|me|him|her|us|them|that|this|the|a|an|to|about|over|with|for|at|in|on|off|out|up|down)\\b`,
          ).test(sentence.toLowerCase());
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
    const apheresisLemma = APHERESIS[literal] ?? APHERESIS[literal.replace(/[’]/g, "'")];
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

    // 2b. Separable phrasal verb (bloque 4 §2): verb + [pronoun object] OR
    // [det + simple noun] + particle, with only whitespace between words and
    // `lemma(V) + ' ' + P` present in the dictionary as a phrasal. The verb
    // token links to the phrasal; the intermediate words stay their own
    // tokens (never swallowed) so indices and selection keep working.
    // A note BEFORE the verb ("[APPLAUSE] Turn it off") does not break the
    // expression: `wordsAdjacent` rejects a note BETWEEN the words, which is
    // the only case that must never assemble a phrase across a note.
    {
      const tryLink = (particleIdx: number): string | null => {
        const particle = words[particleIdx];
        if (!particle || particle.blocked) return null;
        if (!wordsAdjacent(w.idx, words[i + 1].idx)) return null;
        for (let k = i + 1; k < particleIdx; k += 1) {
          if (!wordsAdjacent(words[k].idx, words[k + 1].idx)) return null;
        }
        const p = particle.text.toLowerCase();
        if (!PHRASAL_PARTICLES.has(p)) return null;
        const verbCandidates = lemmaCandidates(surface);
        for (const candidate of verbCandidates) {
          const phrase = `${candidate} ${p}`;
          const hit = dict[phrase];
          if (hit?.type === 'phrase' && hit.phraseKind === 'phrasal' && !expanded.has(phrase)) {
            return phrase;
          }
        }
        return null;
      };
      // Window 1: verb + pronoun object + particle ("turn it off").
      let phrasalKey: string | null = null;
      const next = words[i + 1];
      if (next && !next.blocked && PHRASAL_PRONOUN_OBJECTS.has(next.text.toLowerCase())) {
        phrasalKey = tryLink(i + 2);
      }
      // Window 2: verb + det + simple noun + particle ("turn the light off").
      if (!phrasalKey) {
        const det = words[i + 1];
        const noun = words[i + 2];
        if (
          det && noun && !det.blocked && !noun.blocked
          && PHRASAL_DETERMINERS.has(det.text.toLowerCase())
          && /^[\p{L}]+$/u.test(noun.text)
        ) {
          phrasalKey = tryLink(i + 3);
        }
      }
      if (phrasalKey) {
        isKnown = true;
        resolvedKey = phrasalKey;
        resolvedLemma = phrasalKey;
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

    const phrasalEntry = resolvedKey.includes(' ')
      ? dict[resolvedKey]
      : undefined;
    wordKey.set(w.idx, {
      text: w.text,
      key: resolvedKey,
      kind,
      lemma: resolvedLemma,
      ...(phrasalEntry?.type === 'phrase' && phrasalEntry.phraseKind === 'phrasal'
        ? { mweKind: 'phrasal' as const }
        : {}),
    });
    i++;
  }

  const tokens: Token[] = [];
  pieces.forEach((t, idx) => {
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
