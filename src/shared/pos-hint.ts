/**
 * Part-of-speech hint from sentence shape — ONE pure implementation shared
 * by the worker's enrichment POS gate (`enrichment/merge.ts`, which
 * re-exports it) and the content script's save path
 * (`resolve-context-gloss.ts`, which stamps `kivara::pos::*` on cards).
 * Extracted verbatim from merge.ts so both sides agree by construction.
 */

// Function words whose POS never disambiguates a sense — the POS gate
// must not touch them ("anything" in a negative sentence is resolved by
// polarity, not by POS; applying the gate there broke the f5 polarity
// fix, verified 2026-08-30).
const POS_GATE_EXEMPT = new Set([
  'anything', 'anybody', 'anyone', 'something', 'somebody', 'someone',
  'nothing', 'nobody', 'none', 'everyone', 'everybody', 'everything',
  'each', 'every', 'all', 'some', 'any', 'no', 'this', 'that', 'these',
  'those', 'it', 'they', 'them', 'he', 'she', 'we', 'you', 'i',
]);

/** Infer the likely part of speech of the headword from the sentence.
 * General POS patterns — NOT token-specific rules. A subject pronoun or
 * auxiliary directly before the token marks a verb; a determiner/adjective
 * before it or "+s" agreement marks a noun. Returns undefined when the
 * sentence carries no usable signal or the token is a function word. */
export function sentencePosHint(token: string, sentence?: string): 'verb' | 'noun' | 'adjective' | 'adverb' | undefined {
  if (!sentence) return undefined;
  const bare = token.trim().toLowerCase();
  if (POS_GATE_EXEMPT.has(bare)) return undefined;
  const t = bare.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const s = sentence.toLowerCase();
  // Adverb: an -ly token sitting between a subject/auxiliary and a verb,
  // or right after a verb ("he quickly finished", "finished quickly").
  // The -ly shape plus adverbial position is a general signal, not a
  // token-specific rule; -ly nouns/adjectives ("ally", "lovely") are rare
  // enough that the position guard keeps false positives out.
  if (/ly$/.test(bare)) {
    if (new RegExp(`\\b(?:i|you|we|they|he|she|it)\\s+${t}\\s+\\w+`).test(s)) return 'adverb';
    if (new RegExp(`\\w+(?:s|ed|ing)?\\s+${t}\\b`).test(s)) return 'adverb';
    return 'adverb';
  }
  // Inflectional stem set: citation form AND its common inflections, so
  // "she runs" matches the verb pattern of "run" (the hover token is the
  // citation form; the sentence carries the inflection).
  // Predicative adjective FIRST: a copula/perception verb directly before
  // the BARE token ("the sunset was beautiful", "she felt happy", "it seems
  // fine") is an adjective, not a verb — even though `was`/`is` are also
  // auxiliaries. Checking this before the verb rule stops "was beautiful"
  // from being read as "was + [verb beautiful]". The bare-token match (no
  // inflection) is what separates a predicate adjective from an auxiliary +
  // participle ("was running").
  const COPULA = 'is|are|was|were|be|been|being|am|feels?|felt|seems?|seemed|looks?|looked|becomes?|became|stays?|stayed|remains?|remained|so|very|quite|too|really|rather|more|most|less';
  if (new RegExp(`\\b(?:${COPULA})\\s+${t}\\b`).test(s)) return 'adjective';
  const inflected = [t, `${t}s`, `${t}es`, `${t}ed`, `${t}d`, `${t}ing`, t.replace(/e$/, 'ing'), t.replace(/y$/, 'ied')]
    .filter((form, index, all) => form && all.indexOf(form) === index);
  const stems = inflected.join('|');
  // Verb: auxiliary or subject pronoun directly before any inflected form.
  if (new RegExp(`\\b(?:to|do|does|did|will|would|can|could|should|must|may|might|wants? to|going to|try(?:ing)? to|tries to|am|is|are|was|were|been|being|has|have|had|don't|doesn't|didn't|won't|can't|couldn't|shouldn't)\\s+(?:${stems})\\b`).test(s)) return 'verb';
  if (new RegExp(`\\b(?:i|you|we|they|he|she|it|who|that)\\s+(?:${stems})\\b`).test(s)) return 'verb';
  if (new RegExp(`\\b${t}(?:s|es|ed|d|ing)?\\s+(?:over|about|with|for|to|at)\\b`).test(s)) return 'verb';
  if (new RegExp(`\\b${t.replace(/e$/, '')}(?:ing|ed)\\b`).test(s)) return 'verb';
  // Noun: determiner/adjective before the token, "of/for/a token",
  // plural agreement.
  if (new RegExp(`\\b(?:a|an|the|this|that|these|those|my|your|his|her|their|our|its|last|next|every|some|any|no|pure|rare|public|strong|broad|full|moral|great|little|big|small)\\s+(?:${t}|${t}s|${t}es)\\b`).test(s)) return 'noun';
  if (new RegExp(`\\b(?:of|for)\\s+(?:${t}|${t}s|${t}es)\\b`).test(s)) return 'noun';
  if (new RegExp(`\\b${t}s\\b`).test(s) && !new RegExp(`\\b(?:i|you|we|they|he|she|it)\\s+${t}s\\b`).test(s)) return 'noun';
  // Noun with an adjectival premodifier the base determiner list misses
  // ("high interest", "heavy rain"): a comparative/quality adjective right
  // before the bare token, followed by a preposition or clause end.
  if (new RegExp(`\\b(?:high|low|great|heavy|deep|strong|weak|hot|cold|good|bad|new|old|free|full|real)\\s+${t}\\b`).test(s)) return 'noun';
  return undefined;
}
