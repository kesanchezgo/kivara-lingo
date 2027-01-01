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
  'a', 'an', 'the', 'of', 'to', 'in', 'on', 'at', 'for', 'with', 'from',
  'by', 'as', 'and', 'or', 'but', 'so', 'if', 'while', 'when', 'where',
  'which', 'who', 'whom', 'whose', 'why', 'how',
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

/**
 * -ly words split by REAL category (the previous single list let the
 * verb rescue fire for nouns/adjectives: "a big family" → verb).
 *  - LY_VERBS: only these may ever classify as 'verb' from the rescues
 *    below — and never right after a determiner ("a quick reply" is a noun).
 *  - LY_NOUNS: always nouns in those positions; never verbs/adjectives.
 *  - LY_ADJECTIVES: only 'adjective' (predicative/attributive) or undefined.
 *  - early/only: handled specially (early = adj attributive / adv post-verbal;
 *    only = never a verb).
 */
// Pure verbs in -ly: never nouns ("students apply", "friends rely").
// Ambivalent verb/noun pairs (fly, reply, supply) sit in BOTH sets below
// via LY_AMBIVALENT — resolved by determiner adjacency, not by list alone.
const LY_PURE_VERBS = new Set(['apply', 'multiply', 'rely', 'comply', 'imply']);
const LY_AMBIVALENT = new Set(['fly', 'reply', 'supply', 'ally', 'bully', 'rally']);
const LY_VERBS = new Set([...LY_PURE_VERBS, ...LY_AMBIVALENT]);
const LY_NOUNS = new Set([
  'family', 'ally', 'bully', 'belly', 'jelly', 'rally', 'assembly',
  'italy', 'july', 'valley', 'trolley', 'lily',
]);
const LY_ADJECTIVES = new Set([
  'holy', 'ugly', 'lonely', 'friendly', 'lovely', 'silly', 'likely',
  'unlikely', 'deadly', 'lively', 'costly', 'bodily', 'elderly',
]);
const LY_FALSE_FRIENDS = new Set<string>([
  ...LY_VERBS, ...LY_NOUNS, ...LY_ADJECTIVES, 'early', 'only',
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

// Common irregular heads of phrasal verbs: every form the tokenizer's
// lemmatizer accepts as the head verb. The sentence carries the inflected
// form ("broke down", "brought up"), while the phrasal token carries the
// citation form ("break down", "bring up").
const PHRASAL_HEAD_FORMS: Record<string, string[]> = {
  break: ['break', 'breaks', 'broke', 'broken', 'breaking'],
  bring: ['bring', 'brings', 'brought', 'bringing'],
  come: ['come', 'comes', 'came', 'coming'],
  give: ['give', 'gives', 'gave', 'given', 'giving'],
  go: ['go', 'goes', 'went', 'gone', 'going'],
  make: ['make', 'makes', 'made', 'making'],
  run: ['run', 'runs', 'ran', 'running'],
  take: ['take', 'takes', 'took', 'taken', 'taking'],
  get: ['get', 'gets', 'got', 'gotten', 'getting'],
  put: ['put', 'puts', 'putting'],
  look: ['look', 'looks', 'looked', 'looking'],
  pick: ['pick', 'picks', 'picked', 'picking'],
  turn: ['turn', 'turns', 'turned', 'turning'],
  shut: ['shut', 'shuts', 'shutting'],
  call: ['call', 'calls', 'called', 'calling'],
  switch: ['switch', 'switches', 'switched', 'switching'],
  show: ['show', 'shows', 'showed', 'shown', 'showing'],
  keep: ['keep', 'keeps', 'kept', 'keeping'],
  hang: ['hang', 'hangs', 'hung', 'hanging'],
  drop: ['drop', 'drops', 'dropped', 'dropping'],
  check: ['check', 'checks', 'checked', 'checking'],
  carry: ['carry', 'carries', 'carried', 'carrying'],
  figure: ['figure', 'figures', 'figured', 'figuring'],
  pass: ['pass', 'passes', 'passed', 'passing'],
};

// Irregular past / participle forms per base verb, so the sentence's
// inflected form ("ran", "went", "bought") matches the citation token the
// hover carries ("run", "go", "buy").
const IRREGULAR_VERB_FORMS: Record<string, string[]> = {
  be: ['am', 'is', 'are', 'was', 'were', 'been', 'being'],
  become: ['became', 'become'],
  begin: ['began', 'begun'],
  break: ['broke', 'broken'],
  bring: ['brought'],
  build: ['built'],
  buy: ['bought'],
  catch: ['caught'],
  choose: ['chose', 'chosen'],
  come: ['came'],
  do: ['did', 'done', 'does'],
  draw: ['drew', 'drawn'],
  drink: ['drank', 'drunk'],
  drive: ['drove', 'driven'],
  eat: ['ate', 'eaten'],
  fall: ['fell', 'fallen'],
  feel: ['felt'],
  fight: ['fought'],
  find: ['found'],
  fly: ['flew', 'flown'],
  forget: ['forgot', 'forgotten'],
  get: ['got', 'gotten'],
  give: ['gave', 'given'],
  go: ['went', 'gone', 'goes'],
  grow: ['grew', 'grown'],
  have: ['had', 'has'],
  hear: ['heard'],
  hide: ['hid', 'hidden'],
  hold: ['held'],
  keep: ['kept'],
  know: ['knew', 'known'],
  lay: ['laid'],
  lead: ['led'],
  leave: ['left'],
  lend: ['lent'],
  let: ['let'],
  lie: ['lay', 'lain'],
  lose: ['lost'],
  make: ['made'],
  mean: ['meant'],
  meet: ['met'],
  pay: ['paid'],
  put: ['put'],
  read: ['read'],
  ride: ['rode', 'ridden'],
  ring: ['rang', 'rung'],
  rise: ['rose', 'risen'],
  run: ['ran'],
  say: ['said'],
  see: ['saw', 'seen'],
  sell: ['sold'],
  send: ['sent'],
  set: ['set'],
  shake: ['shook', 'shaken'],
  shine: ['shone'],
  shoot: ['shot'],
  show: ['showed', 'shown'],
  shut: ['shut'],
  sing: ['sang', 'sung'],
  sink: ['sank', 'sunk'],
  sit: ['sat'],
  sleep: ['slept'],
  speak: ['spoke', 'spoken'],
  spend: ['spent'],
  stand: ['stood'],
  steal: ['stole', 'stolen'],
  stick: ['stuck'],
  strike: ['struck'],
  swim: ['swam', 'swum'],
  take: ['took', 'taken'],
  teach: ['taught'],
  tear: ['tore', 'torn'],
  tell: ['told'],
  think: ['thought'],
  throw: ['threw', 'thrown'],
  understand: ['understood'],
  wake: ['woke', 'woken'],
  wear: ['wore', 'worn'],
  win: ['won'],
  write: ['wrote', 'written'],
};

const POS_REGEX_CACHE = new Map<string, RegExp>();
/** Compile-once cache for the dynamic token regexes (sentencePosHint builds
 * dozens per call; the same token repeats across subtitle lines). */
function rx(source: string, flags = ''): RegExp {
  const key = flags ? `${flags}\u0000${source}` : source;
  const hit = POS_REGEX_CACHE.get(key);
  if (hit) return hit;
  const re = RegExp(source, flags);
  if (POS_REGEX_CACHE.size > 8192) POS_REGEX_CACHE.clear();
  POS_REGEX_CACHE.set(key, re);
  return re;
}

/** Infer the likely part of speech of the headword from the sentence.
 * General POS patterns — NOT token-specific rules. A subject pronoun or
 * auxiliary directly before the token marks a verb; a determiner/adjective
 * before it or "+s" agreement marks a noun. Returns undefined when the
 * sentence carries no usable signal or the token is a function word. */
export function maskOtherOccurrences(
  sentence: string,
  surface: string,
  startOffset: number,
  endOffset: number,
): string {
  if (!surface) return sentence;
  const re = rx(
    `(?<![\\p{L}\\p{N}])${surface.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`,
    'giu',
  );
  return sentence.replace(re, (m, offset: number) => (
    offset < endOffset && offset + m.length > startOffset ? m : '_'.repeat(m.length)
  ));
}

export function sentencePosHint(
  token: string,
  sentence?: string,
  target?: { surface?: string; startOffset: number; endOffset: number; spans?: Array<{ start: number; end: number }> },
): 'verb' | 'noun' | 'adjective' | 'adverb' | undefined {
  if (!sentence) return undefined;
  const bare = token.trim().toLowerCase();
  if (POS_GATE_EXEMPT.has(bare)) return undefined;
  const t = bare.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // R4A: con identidad de ocurrencia, las demás apariciones de la misma
  // superficie se enmascaran para que su contexto no contamine el POS.
  const sourceSentence = target?.surface
    ? maskOtherOccurrences(sentence, target.surface, target.startOffset, target.endOffset)
    : sentence;
  // La superficie objetivo se normaliza a la clave/lema para las reglas POS
  // (I.D. → id, talkin' → talk, runs → run, turned → turn off): así las
  // reglas ven la forma canónica sin alterar el resto de la oración.
  // Una elisión oral -in' conserva su superficie: es la señal de verbo que
  // las reglas POS ya reconocen ("He was talkin' about it." → verb).
  const keepOralElision = Boolean(target?.surface && /in['’]$/i.test(target.surface));
  const posSentence = target?.surface && !keepOralElision
    ? `${sourceSentence.slice(0, target.startOffset)}${bare}${sourceSentence.slice(target.endOffset)}`
    : sourceSentence;
  const s = posSentence.toLowerCase();
  // R4A Bloque 3: un phrasal separable con spans discontinuos es verbal
  // ("turns me off" con target spans [turns, off]), aunque la oración no
  // repita la forma contigua canónica y "really" lo parezca adjetivo.
  if (target?.spans && target.spans.length > 1 && /\s/.test(bare)) return 'verb';
  // Adverb ONLY with real positional signal ("he quickly finished",
  // "finished quickly") — never by -ly shape alone. Frequent -ly words
  // that are nouns, verbs or adjectives (family/fly/reply…, lonely/friendly…)
  // are closed-listed out: they fall through to the general rules below
  // (determiner→noun, subject→verb, copula→adjective).
  if (/ly$/.test(bare) && !LY_FALSE_FRIENDS.has(bare)) {
    if (rx(`\\b(?:i|you|we|they|he|she|it)\\s+${t}\\s+\\w+`).test(s)) return 'adverb';
    if (rx(`\\b\\w+(?:s|ed|ing)?\\s+${t}\\b`).test(s)) return 'adverb';
    // No adverbial position: leave it to the general rules (undefined when
    // they stay silent) instead of guessing by suffix.
  }
  if (bare === 'early') {
    // Attributive ("an early train") → adjective; post-verbal ("wake up
    // early") → adverb; predicative after a copula that clarifies ("felt
    // early" is odd English — keep adjective only for clear copula+adj
    // frames like "was early"). Never verb.
    if (rx(`\\b(?:is|are|was|were|be|been|being|am)\\s+${t}\\b`).test(s)) return 'adjective';
    if (rx(`\\b(?:a|an|the|this|that)\\s+${t}\\s+\\w+`).test(s)) return 'adjective';
    if (rx(`\\b\\w+(?:s|ed|ing)?\\s+${t}\\b`).test(s)) return 'adverb';
  }
  if (bare === 'only') {
    // Focus particle: never a verb. Post-verbal focus reads adverbial only
    // with a following verb ("only wanted"); otherwise undefined.
    if (rx(`\\b${t}\\s+\\w+(?:ed|ing|s)\\b`).test(s)) return 'adverb';
  }
  // Infinitive/auxiliary + verb FIRST ("asked me to reply", "please reply",
  // "will apply"): only verbal categories reach here, and pure verbs are
  // never nouns — this check precedes every nominal rule below.
  if (LY_VERBS.has(bare)) {
    if (rx(`\\bto\\s+${t}\\b`).test(s)) return 'verb';
    if (rx(`\\b(?:will|would|can|could|shall|should|must|may|might|please)\\s+(?:\\w+\\s+)?${t}\\b`).test(s)) return 'verb';
    if (LY_PURE_VERBS.has(bare)) {
      // Pure verbs: a content-word subject right before ("friends rely",
      // "students apply") is a verb — never the nominal rules below.
      const before = rx(`\\b([a-z]+)\\s+${t}\\b`).exec(s)?.[1] ?? '';
      const FUNC = new Set(['a', 'an', 'the', 'this', 'that', 'these', 'those', 'my', 'your', 'his', 'her', 'their', 'our', 'its', 'is', 'are', 'was', 'were', 'be', 'to', 'of', 'for', 'in', 'on', 'at', 'with']);
      if (before && !FUNC.has(before)) return 'verb';
    }
  }
  if (LY_NOUNS.has(bare) || LY_AMBIVALENT.has(bare)) {
    // Nominal adjacency ONLY: determiner/possessive + optional singular
    // modifier + token ("a quick reply", "the water supply"). A plural
    // subject noun in between ("the birds fly", "my planes fly") breaks
    // adjacency by construction — no cross-word skipping.
    const DET = '(?:a|an|the|this|that|these|those|my|your|his|her|their|our|its)';
    // Adjacent determiner (+ optional SINGULAR modifier) + token → noun.
    // A plural noun in between is the SUBJECT, not a modifier ("the birds
    // fly", "my planes fly"): the token after it is its verb, handled by
    // the ambivalent rescue below — never a noun by distance.
    const nominalMatch = rx(`\\b${DET}\\s+(?:([a-z]+)\\s+)?${t}\\b`).exec(s);
    if (nominalMatch && !(nominalMatch[1] && /s$/.test(nominalMatch[1]))) return 'noun';
    if (rx(`\\b[a-z]+\\s+${t}\\s+\\w+`).test(s) && LY_NOUNS.has(bare)) return 'noun';
    if (rx(`\\b(?:visited|visit|in|to|next|from)\\s+${t}\\b`).test(s)) return 'noun';
  }
  if (LY_AMBIVALENT.has(bare)) {
    // Ambivalent verb reading without an infinitive marker: content-word
    // subject immediately before ("birds fly south") — never after a
    // determiner (handled as noun above).
    const before = rx(`\\b([a-z]+)\\s+${t}\\b`).exec(s)?.[1] ?? '';
    const FUNC = new Set(['a', 'an', 'the', 'this', 'that', 'these', 'those', 'my', 'your', 'his', 'her', 'their', 'our', 'its', 'is', 'are', 'was', 'were', 'be', 'to', 'of', 'for', 'in', 'on', 'at', 'with']);
    if (before && !FUNC.has(before)) return 'verb';
  }
  if (LY_ADJECTIVES.has(bare) || bare === 'early') {
    // Attributive adjective ("a friendly dog", "such friendly people"):
    // determiner/intensifier + token + following content word. Nouns of
    // LY_NOUNS never reach here.
    if (!LY_NOUNS.has(bare)
      && rx(`\\b(?:a|an|the|this|that|my|your|his|her|their|our|such|really|very|so)\\s+(?:\\w+\\s+)?${t}\\s+\\w+`).test(s)) return 'adjective';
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
  const COPULA = 'is|are|was|were|be|been|being|am|ain\'t|isn\'t|aren\'t|wasn\'t|weren\'t|feels?|felt|seems?|seemed|looks?|looked|becomes?|became|stays?|stayed|remains?|remained|so|very|quite|too|really|rather';
  // Predicative adjective — but not for known nouns ("time is money" is a
  // nominal equation, not a description) nor passive participles.
  if (!PASSIVE_PARTICIPLES.has(bare)
    && !LY_NOUNS.has(bare)
    && !COMMON_NOUN_AFTER_COPULA.has(bare)
    && !/ing$/.test(bare)
    && !rx(`\\b${t}\\s+(?:back|away|now|here|there|after|before)\\b`).test(s)
    && rx(`\\b(?:${COPULA})\\s+${t}\\b`).test(s)) return 'adjective';
  const doubled = t.length >= 2 && /[bcdfgklmnprstvz]$/.test(t) ? `${t}${t.slice(-1)}` : '';
  const inflected = [
    t, `${t}s`, `${t}es`, `${t}ed`, `${t}d`, `${t}ing`,
    t.replace(/e$/, 'ing'), t.replace(/y$/, 'ied'),
    // doubled consonant ("run" → "running") and silent-e drop ("close" → "closing")
    doubled ? `${doubled}ing` : '', doubled ? `${doubled}ed` : '',
    t.replace(/e$/, 'ed'),
    ...(IRREGULAR_VERB_FORMS[t] ?? []),
  ].filter((form, index, all) => form && all.indexOf(form) === index);
  const stems = inflected.join('|');
  // Verb: auxiliary or subject pronoun directly before any inflected form.
  if (rx(`\\b(?:to|do|does|did|will|would|can|could|should|must|may|might|wants? to|going to|try(?:ing)? to|tries to|am|is|are|was|were|been|being|has|have|had|don't|doesn't|didn't|won't|can't|couldn't|shouldn't)\\s+(?:${stems})\\b`).test(s)) return 'verb';
  if (rx(`\\b(?:i|you|we|they|he|she|it|who|that)\\s+(?:${stems})\\b`).test(s)) return 'verb';
  // Pronoun + one non-determiner word + inflected token ("They kept looking",
  // "She really likes"). A determiner in between starts a noun phrase.
  if (rx(`\\b(?:i|you|we|they|he|she|it)\\s+(?!(?:a|an|the|this|that|these|those|my|your|his|her|their|our|its)\\b)\\w+\\s+(?:${stems})\\b`).test(s)) return 'verb';
  // Transitive frame: token + determiner/possessive + noun ("match your dress").
  if (rx(`\\b${t}(?:s|es|ed|d)?\\s+(?:a|an|the|my|your|his|her|our|their|this)\\s+\\w+`).test(s)) return 'verb';
  const determinerBefore = rx(`\\b(?:a|an|the|this|that|these|those|my|your|his|her|their|our|its)\\s+${t}\\b`).test(s);
  // Direction adverb after a motion verb ("turn right at the corner") is not
  // a phrasal verb even though the next word is a preposition.
  const afterMotionVerb = rx(`\\b(?:turn|turns|turned|go|goes|went|walk|walks|walked|look|looks|looked|come|comes|came|keep|keeps|kept|move|moves|moved|head|heads|headed)\\s+${t}\\b`).test(s);
  // Direction adverb: "turn right at the corner", "go left".
  if (afterMotionVerb && (bare === 'right' || bare === 'left' || bare === 'straight')) return 'adverb';
  // Immediacy adverb: "be right back", "right away", "right now".
  if (bare === 'right' && rx(`\\b${t}\\s+(?:back|away|now|here|there|after|before)\\b`).test(s)) return 'adverb';
  // R4A Bloque 9: "the right to remain silent" es el sustantivo derecho;
  // "the right answer"/"the right side" sí es adjetivo.
  if (bare === 'right' && rx(`\\b(?:the|a|an|this|that|my|your|his|her|their|our)\\s+right\\s+(?:to|of)\\b`).test(s)) return 'noun';
  // "the right answer", "the right side" — right modifies a noun
  // (adjetivo), no es el sustantivo de la regla nominal final.
  if (bare === 'right'
    && rx(`\\b(?:a|an|the|this|that|these|those|my|your|his|her|their|our|its)\\s+right\\s+[a-z]+`).test(s)) return 'adjective';
  if (!determinerBefore && !afterMotionVerb && rx(`\\b${t}(?:s|es|ed|d|ing)?\\s+(?:over|about|with|for|to|at)\\b`).test(s)) return 'verb';
  if (rx(`\\b${t.replace(/e$/, '')}(?:ing|ed)\\b`).test(s)) return 'verb';
  // Oral elision of the gerund: subtitles spell it `-in'` ("What are you
  // talkin' about?", "runnin' late", "comin' home"). The clipped form is
  // unambiguous evidence of a verb — the token IS the verb's citation form,
  // so this decides the POS instead of falling through to the noun rules.
  // Undoubled (`talkin'`), doubled (`runnin'`) and silent-e (`comin'`)
  // stems are all covered.
  const elided = [
    `${t}in`,
    `${t}${t.slice(-1)}in`,
    `${t.replace(/e$/, '')}in`,
  ].filter((form, index, all) => form && all.indexOf(form) === index);
  if (rx(`\\b(?:${elided.join('|')})['’](?!\\w)`).test(s)) return 'verb';
  // Imperative at the head of the sentence: subtitles are full of them
  // ("Wait 'til tomorrow.", "Turn it off, please.", "Ring me tonight."). A
  // leading token directly followed by an object pronoun or a temporal /
  // deictic particle cannot be the head of a noun phrase, so it is the verb.
  // Separable phrasal tokens match on their FIRST word ("turn it off").
  const head = t.split(/\s+/)[0]!;
  const isPhrasal = t.includes(' ');
  if (rx(`^\\s*${head}\\s+(?:it|me|him|her|us|them|that|this|these|those|'til|til|till|until|please|here|there|now)\\b`).test(s)) return 'verb';
  // Imperative + determiner ("Close the door", "Catch the ball").
  if (rx(`^\\s*${head}\\s+(?:a|an|the|my|your|his|her|our|their|this|that|these|those)\\s+\\w+`).test(s)) return 'verb';
  if (rx(`\\bplease\\s+${head}\\b`).test(s)) return 'verb';
  // Phrasal token: the HEAD verb decides the frame ("turn it off", "turns me
  // off", "Turn off the main road").
  if (isPhrasal) {
    // Irregular head forms ("broke down", "brought up", "gave in", "made up",
    // "came up") and regular ones all count as the head verb present.
    const forms = PHRASAL_HEAD_FORMS[head] ?? [head, `${head}s`, `${head}es`, `${head}ed`, `${head}d`, `${head}ing`];
    const formsRe = forms.map((form) => form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    if (rx(`\\b(?:${formsRe})\\b`).test(s)
      && !rx(`\\b(?:a|an|the|this|that|my|your|his|her|their|our|its)\\s+${head}\\b`).test(s)) return 'verb';
  }
  // R4A Bloque 9: verbo flexionado sin determinante delante seguido de
  // complemento/adverbio temporal ("runs every morning", "runs a company").
  // El determinante delante ("the watches in the shop") lo excluye.
  const determinerBeforeNow = rx(`\\b(?:a|an|the|this|that|these|those|my|your|his|her|their|our|its)\\s+${t}\\b`).test(s);
  if (!determinerBeforeNow
    && rx(`\\b(?:${stems})\\s+(?:a|an|the|every|each|daily|often|always|usually|sometimes|never|hardly|his|her|their|my|your|this|that|these|those|birds?|company|morning|evening|day|home|away|fast|quickly|miles?|kilomet(?:er|re)s?|one|two|three|four|five|six|seven|eight|nine|ten|at)\\b`).test(s)) return 'verb';
  // Noun: determiner/adjective before the token, "of/for/a token",
  // plural agreement.
  if (rx(`\\b(?:a|an|the|this|that|these|those|my|your|his|her|their|our|its|last|next|every|some|any|no|pure|rare|public|strong|broad|full|moral|great|little|big|small)\\s+(?:${t}|${t}s|${t}es)\\b`).test(s)) return 'noun';
  // Determiner + singular modifier + token ("a gold ring", "the river bank").
  // A plural modifier is a subject noun ("the birds fly"), not a modifier.
  if (rx(`\\b(?:a|an|the|this|that|these|those|my|your|his|her|their|our|its)\\s+(?![a-z]+s\\b)\\w+\\s+${t}\\b`).test(s)) return 'noun';
  if (rx(`\\b(?:of|for)\\s+(?:${t}|${t}s|${t}es)\\b`).test(s)) return 'noun';
  // Quantifier determiners ("more time", "most people", "less money",
  // "much time"): the token they quantify is a noun.
  if (rx(`\\b(?:more|most|less|much|many|some|any)\\s+(?:${t}|${t}s|${t}es)\\b`).test(s)) return 'noun';
  if (rx(`\\b${t}s\\b`).test(s) && !rx(`\\b(?:i|you|we|they|he|she|it)\\s+${t}s\\b`).test(s)) return 'noun';
  // Noun with an adjectival premodifier the base determiner list misses
  // ("high interest", "heavy rain"): a comparative/quality adjective right
  // before the bare token, followed by a preposition or clause end.
  if (rx(`\\b(?:high|low|great|heavy|deep|strong|weak|hot|cold|good|bad|new|old|free|full|real|broken|expensive|cheap|vintage|luxury|digital|quartz|analog|analogue)\\s+${t}\\b`).test(s)) return 'noun';
  return undefined;
}
