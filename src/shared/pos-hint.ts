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

/**
 * Frequent -ly words that are NOT adverbs: nouns (family, ally, bully…),
 * verbs (fly, reply, supply, apply…) and adjectives (lonely, friendly,
 * lovely, ugly, silly, likely, holy, deadly, early, only…). The -ly suffix
 * alone must never classify them; positional rules decide instead.
 */
/**
 * Common nouns that frequently follow a copula as predicate nominals
 * ("time is money", "this is home", "it was war") — never predicative
 * adjectives. Closed list of the most frequent subtitle cases.
 */
const COMMON_NOUN_AFTER_COPULA = new Set([
  'money', 'time', 'home', 'war', 'life', 'work', 'love', 'death', 'luck',
  'truth', 'fact', 'news', 'help', 'trouble', 'fun', 'art', 'nature',
]);

/** The -ly false friends that are NOUNS (never attributive adjectives). */
const LY_NOUNS = new Set([
  'family', 'ally', 'bully', 'belly', 'jelly', 'rally', 'assembly',
  'italy', 'july',
]);

const LY_FALSE_FRIENDS = new Set([
  'family', 'fly', 'reply', 'supply', 'apply', 'ally', 'bully', 'belly',
  'jelly', 'rally', 'italy', 'july', 'holy', 'ugly', 'lonely', 'friendly',
  'lovely', 'silly', 'likely', 'deadly', 'early', 'only', 'lively',
  'costly', 'bodily', 'elderly', 'assembly', 'valley', 'trolley',
]);

/**
 * Irregular past participles that look like bare adjectives after a copula
 * ("the door was shut", "it was cut") but are passive verbs. Guarded out of
 * the predicative-adjective rule so they classify as verbs.
 */
const PASSIVE_PARTICIPLES = new Set([
  'shut', 'cut', 'gone', 'taken', 'made', 'known', 'seen', 'done', 'given',
  'written', 'broken', 'chosen', 'built', 'sent', 'paid', 'held', 'left',
  'found', 'lost', 'kept', 'brought', 'thought', 'told', 'sold', 'won',
  'read', 'put', 'set', 'hit', 'let', 'run', 'come', 'born', 'dead',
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
  // Adverb ONLY with real positional signal ("he quickly finished",
  // "finished quickly") — never by -ly shape alone. Frequent -ly words
  // that are nouns, verbs or adjectives (family/fly/reply…, lonely/friendly…)
  // are closed-listed out: they fall through to the general rules below
  // (determiner→noun, subject→verb, copula→adjective).
  if (/ly$/.test(bare) && !LY_FALSE_FRIENDS.has(bare)) {
    if (new RegExp(`\\b(?:i|you|we|they|he|she|it)\\s+${t}\\s+\\w+`).test(s)) return 'adverb';
    if (new RegExp(`\\b\\w+(?:s|ed|ing)?\\s+${t}\\b`).test(s)) return 'adverb';
    // No adverbial position: leave it to the general rules (undefined when
    // they stay silent) instead of guessing by suffix.
  }
  if (LY_FALSE_FRIENDS.has(bare)) {
    // Closed-list rescues by position (the general rules below stay primary
    // for everything else):
    //  · imperative "please reply soon" → verb
    //  · common-noun subject immediately before ("birds fly south") → verb
    //  · determiner + token + following word ("a friendly dog") → adjective
    if (new RegExp(`\\bplease\\s+${t}\\b`).test(s)) return 'verb';
    // Common-noun subject right before the token ("birds fly south") — but
    // NOT after a determiner/possessive/copula (those are noun/adjective
    // positions handled below): the preceding word must be a bare content
    // word that is not itself a function word.
    if (new RegExp(`\\b([a-z]+)\\s+${t}\\b`).test(s)) {
      const before = new RegExp(`\\b([a-z]+)\\s+${t}\\b`).exec(s)?.[1] ?? '';
      const FUNC = new Set(['a', 'an', 'the', 'this', 'that', 'these', 'those', 'my', 'your', 'his', 'her', 'their', 'our', 'its', 'is', 'are', 'was', 'were', 'be', 'felt', 'feels', 'seems', 'looks', 'becomes', 'stays', 'remains', 'so', 'very', 'quite', 'to', 'of', 'for', 'in', 'on', 'at', 'with']);
      if (!FUNC.has(before)) return 'verb';
    }
    // Attributive adjective, but never for the closed-list nouns
    // ("my family lives" — family is the noun, lives is its verb).
    if (!LY_NOUNS.has(bare)
      && new RegExp(`\\b(?:a|an|the|this|that|my|your|his|her|their|our)\\s+${t}\\s+\\w+`).test(s)) return 'adjective';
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
  // NOTE: no more|most|less here — they precede nouns ("more time",
  // "most people"), and the noun rules below handle those correctly.
  const COPULA = 'is|are|was|were|be|been|being|am|feels?|felt|seems?|seemed|looks?|looked|becomes?|became|stays?|stayed|remains?|remained|so|very|quite|too|really|rather';
  // Predicative adjective — but not for known nouns ("time is money" is a
  // nominal equation, not a description) nor passive participles.
  if (!PASSIVE_PARTICIPLES.has(bare)
    && !LY_NOUNS.has(bare)
    && !COMMON_NOUN_AFTER_COPULA.has(bare)
    && new RegExp(`\\b(?:${COPULA})\\s+${t}\\b`).test(s)) return 'adjective';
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
  // Quantifier determiners ("more time", "most people", "less money",
  // "much time"): the token they quantify is a noun.
  if (new RegExp(`\\b(?:more|most|less|much|many|some|any)\\s+(?:${t}|${t}s|${t}es)\\b`).test(s)) return 'noun';
  if (new RegExp(`\\b${t}s\\b`).test(s) && !new RegExp(`\\b(?:i|you|we|they|he|she|it)\\s+${t}s\\b`).test(s)) return 'noun';
  // Noun with an adjectival premodifier the base determiner list misses
  // ("high interest", "heavy rain"): a comparative/quality adjective right
  // before the bare token, followed by a preposition or clause end.
  if (new RegExp(`\\b(?:high|low|great|heavy|deep|strong|weak|hot|cold|good|bad|new|old|free|full|real)\\s+${t}\\b`).test(s)) return 'noun';
  return undefined;
}
