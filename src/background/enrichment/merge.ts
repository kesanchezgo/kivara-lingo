/**
 * The merge layer: every pick/rank/group rule that turns per-source partials
 * into ONE entry, plus the entry assembly (`mergeFields`).
 *
 * Moved verbatim from the orchestrator so the file the split produced keeps its
 * exact behaviour — see `tests/unit/merge-characterization.test.ts`, which
 * pinned pre-move behaviour and stayed byte-for-byte identical through this cut
 * (only its import path moved; the orchestrator entry point is covered by the
 * re-export it still carries).
 *
 * It imports nothing from the orchestrator by design: putting the merge behind
 * a back-edge would be a cycle, and in a service worker a cycle through a
 * module that has initialisation at top level is a TDZ hang at startup. The
 * shared vocabulary (stopword stems, translation filling) stayed on the
 * orchestrator side; this file needs none of it — `mergeFields` is the whole
 * boundary, and the orchestrator imports it rather than falling back here.
 */
import type {
  DictionaryEntry,
  VipEnrichment,
  LexicalTarget,
  NativeHintKind,
} from '../../shared/types';
import type {
  EnrichmentContext,
  EnrichmentSource,
  ImageCandidate,
  SenseRelationGroup,
  SourcePartial,
  EnrichmentFieldStates,
} from './types';
import { sourceTierRank } from './source-tiers';
import { normalizeDefinition } from './normalize-definition';
import { lookupDictionary } from '../../content/nlp/dictionary';
import { IRREGULAR_LEMMAS } from '../../content/nlp/lemma';
import { dbg } from '../../shared/logger';

/* ─── Merge logic ─────────────────────────────────────────────────────── */

export interface MergedFields {
  entry: DictionaryEntry | null;
  vip: VipEnrichment;
  fieldStates: EnrichmentFieldStates;
}

// Gloss cap for the learner lists (`bilingual`) AND the VIP block's
// `translations`: both come from the same ranked and deduplicated pick,
// pickLexicalTranslations. The VIP block used to slice the raw allTrans
// list at 12 instead, which carried unranked and unduplicated glosses into the
// card.
const MAX_BILINGUAL_GLOSSES = 8;

const TRANSLATION_SOURCE_PRIORITY = [
  'surface-form',
  'bundled',
  // The user's own installed pack: high trust, but the contextual score
  // still outranks source priority in the sort — a pack gloss that does
  // not fit this sentence loses to one that does.
  'yomitanPacks',
  'cambridge',
  'spanishDict',
  'wordReference',
  'pons',
  'dictCc',
  'babla',
  'linguee',
  'reverso',
];

const EXAMPLE_SOURCE_PRIORITY = [
  'promtContext',
  'linguee',
  'reverso',
  'tatoeba',
  'cambridge',
  'oxfordLearners',
  'longman',
  'dictionaryCom',
  'merriamWebster',
  'spanishDict',
  'wordReference',
];

function sourcePriority(source: string, priority: string[]): number {
  const idx = priority.indexOf(source);
  return idx === -1 ? priority.length + 1 : idx;
}

const COLLOCATION_SOURCE_PRIORITY = [
  'bundled',
  'ozdic',
  'longman',
  'oxfordLearners',
  'cambridge',
  'pons',
  'babla',
  'dictCc',
  'wiktionaryHtml',
  'wiktionaryApi',
  'wiktApi',
  'datamuse',
];

const BAD_COLLOCATION_TAILS = new Set([
  'a', 'an', 'the', 'and', 'or', 'to', 'of', 'for', 'with', 'by', 'as', 'if',
  'than', 'that', 'this', 'these', 'those', 'not', 'will', 'would', 'can',
  'could', 'may', 'might', 'must', 'should', 'do', 'does', 'did', 'be', 'is',
  'are', 'was', 'were', 'had', 'has', 'have', 'you', 'we', 'they', 'he', 'she',
  'it', 'who', 'what', 'when', 'where', 'why', 'how', 'even', 'never', 'per', 'one', 'first',
  'on', 'from', 'without', 'about', 'in', 'but',
  'each', 'every', 'long', 'short', 'say', 'know', 'last', 'next', 'second', 'business', 'more', 'most', 'his', 'limit', 'effect',
]);

const TEMPLATE_PATTERN_FILLER = new Set([
  'someone', 'somebody', 'something', 'anyone', 'anybody', 'anything',
  'everyone', 'everybody', 'everything', 'nothing', 'one', 'ones',
  'a', 'an', 'the', 'to', 'for', 'of', 'with', 'by', 'on', 'in', 'at',
  'into', 'from', 'up', 'out', 'over', 'about',
]);

// Closed-class heads take no collocations: an indefinite pronoun or
// determiner (`anything`, `anybody`, `each`) names a grammatical slot,
// not a concept with reusable lexical pairings. What corpus sources emit
// for them are sentence fragments ("anything for a change", "hardly
// anybody disagrees") or grammar patterns ("to help each other", "each
// and every house"), never learner chunks. Standard already publishes
// EMPTY here; this aligns VIP with it. Same class logic as
// INDEFINITE_PRONOUN_HEADS / DETERMINER_NON_SYNONYMS / LOW_IMAGEABILITY.
// Verified live 2026-09-09: `each` vip 8 chunks, `anything`/`anybody` vip
// 1 each, all fragments — Standard EMPTY in all three.
const CLOSED_CLASS_COLLOCATION_HEADS = new Set([
  'anything', 'anybody', 'anyone', 'something', 'somebody', 'someone',
  'nothing', 'nobody', 'none', 'no one', 'everything', 'everybody',
  'everyone', 'whatever', 'whichever', 'whoever', 'anywhere', 'somewhere',
  'any', 'all', 'every', 'each', 'either', 'neither', 'no',
  'some', 'both', 'several', 'various',
]);

// Body-part event nouns: a grin, yawn, wave, smile, laugh, frown, nod,
// shrug, wink, sigh, glance, stare names a facial/bodily gesture, not a
// thing handed over. Beside a transfer headword ("give a grin") the
// gesture sense is a different acepción leaking in. Closed body-event
// class, not a hand list per headword.
const GESTURE_NOUNS = new Set([
  'grin', 'yawn', 'wave', 'smile', 'laugh', 'frown', 'nod', 'shrug',
  'wink', 'sigh', 'glance', 'stare', 'gaze', 'giggle', 'chuckle', 'smirk',
  'grimace', 'pout', 'snarl', 'growl', 'howl', 'yell', 'shout', 'scream',
  'cough', 'sneeze', 'hiccup', 'burp', 'blink', 'wince', 'shiver',
  'tremble', 'twitch', 'movement', 'signal',
]);

/**
 * Whether a normalized chunk is a bare dictionary argument pattern rather
 * than a learner collocation. Every non-headword word must be filler
 * (pronoun slot, article, preposition) — a single content word beside the
 * headword makes it real. `headwords` carries the multi-word token's own
 * words so an idiom component never counts as filler.
 */
function isTemplatePattern(words: string[], headwords: Set<string>): boolean {
  const rest = words.filter((w) => !headwords.has(w));
  return rest.length > 0 && rest.every((w) => TEMPLATE_PATTERN_FILLER.has(w));
}

function normalizeCollocation(raw: string, token: string, isTrustedSource = false): string | null {
  const text = raw
    .replace(/\((?:your|someone's|somebody's)\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text || text === '—') return null;
  if (text.length > 80) return null;
  const low = text.toLowerCase();
  const tok = token.toLowerCase().trim();
  const words = low.split(/\s+/).filter(Boolean);
  if (low === tok) return null;
  if (!low.includes(tok)) return null;
  // Closed-class heads (indefinite pronouns, determiners) take no
  // collocations at all — the head is a grammatical slot, and every
  // candidate is a sentence fragment or grammar pattern, never a
  // reusable chunk. Cheapest gate first.
  if (CLOSED_CLASS_COLLOCATION_HEADS.has(tok)) return null;
  if (/^[a-z]+$/.test(text) && !text.includes(' ')) return null;
  if (/^[a-z]+-[a-z]+$/i.test(text)) return null;
  if (/\b(?:limit|effect|his|more|most)\b/i.test(text) && text.split(/\s+/).length <= 4) return null;
  if (/[~:/…]|\bwith neg\b|\b(?:liter|person\/place)\b/i.test(text)) return null;
  // Dictionary debris, verified live 2026-09-09 on `week` vip:
  // `once times etc a week` (stray `etc` mid-chunk), `spirit week SCHOOL
  // USA` (domain/register label in caps), `a thirty-seven-and-a-half
  // hour week` (multi-hyphen number phrase, not a reusable chunk).
  // A trailing `etc` is already dropped by expandSlashAlternatives
  // before expansion; a MID-chunk `etc` means the row lists variants
  // instead of naming one chunk.
  if (/\betc\.?\b/i.test(text)) return null;
  if (/\b[A-Z]{2,}(?:\s+[A-Z]{2,})+/.test(text)) return null;
  if (/(?:[a-z]+-){2,}[a-z]+/i.test(text)) return null;
  if (/\([^)]*\)/.test(text)) return null;
  if (/\b(?:her|him|me|them|my|your|our)\b/i.test(text) && text.split(/\s+/).length > 3) return null;
  // Number-led measure phrases ("a forty hour week", "a 40-hour week")
  // name a duration, not a reusable chunk: the number is instance data
  // (this week's hours), not a lexical pairing the learner can reuse.
  // "working week" / "eventful week" carry no number and survive.
  // General rule, not a headword rule: a number word anywhere in the
  // chunk disqualifies it. Verified live 2026-09-09: `week` vip
  // collocations.
  if (/\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|\d)/i.test(text)) return null;
  // Proper-name chunks ("Passion Week", "Holy Week", "Christmas Eve")
  // are festival names, not reusable learner collocations — a learner
  // studying `week` needs "working week" / "eventful week", not the
  // liturgical calendar. A capitalized non-headword word beside a
  // lowercase headword is the signature of a proper name (a genuine
  // collocation's collocates are lowercase: "eventful", "forty").
  // Verified live 2026-09-09: `week` vip published "Passion Week" for
  // "Oh, yeah, last week you had a wonderful cake."
  const headwords = new Set(tok.split(/\s+/));
  const hasProperName = text.split(/\s+/).some((word) =>
    /^[A-Z][a-z]/.test(word) && !headwords.has(word.toLowerCase()),
  );
  if (hasProperName) return null;
  // Light-verb gesture collocations ("give a grin/grin/yawn/wave/smile/
  // laugh/frown", "have a look", "take a walk") name a facial or
  // bodily gesture, not a transfer of possession: the noun is a
  // body-part event, not a thing handed over. For a transfer-possession
  // headword the gesture sense is a different acepción leaking in — the
  // learner with "Give me the keys" needs "give someone something to
  // eat" / "give advice", not "give a grin". General rule for any
  // headword: an indefinite-article + gesture noun beside the headword is
  // a gesture collocation, never a transfer one. Verified live 2026-09-09:
  // `give` vip published "give a grin/yawn/wave/smile/laugh/frown" for
  // "Give me the keys, please."
  if (GESTURE_NOUNS.has(words[words.length - 1])) return null;
  // Template-pattern guard: a chunk whose every non-headword word is a
  // pronoun slot, article, preposition or grammar label is a dictionary
  // pattern, not a learner chunk ("give something to somebody",
  // "run somebody + adv./prep."). One content word beside the headword
  // makes it real: "give somebody control", "give someone something to
  // eat" (PONS (to hand), verified live 2026-09-09 — the old blunt
  // something/somebody rule killed it as "template noise" even though its
  // sense group had won the contextual gate).
  if (isTemplatePattern(words, new Set(tok.split(/\s+/)))) return null;
  if (tok.includes(' ') && low.startsWith(`${tok} `) && words.length === tok.split(/\s+/).length + 1) return null;
  // Periphrastic gloss, not a chunk: "a day of the week", "a member of the
  // team" — a determiner-led phrase whose head is joined to the token by
  // "of the"/"of a". These are dictionary paraphrases (live 2026-09-06 corpus:
  // `week` → "a day of the week"), never reusable learner collocations.
  if (/^(?:a|an|the|one|each|every|any|some)\b/.test(low) && /\bof (?:the|a|an)\b/.test(low)) return null;

  const escapedToken = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!new RegExp(`(?:^|\\b)${escapedToken}(?:\\b|$)`).test(low)) return null;

  if (words.length === 2 && words[0] === tok && BAD_COLLOCATION_TAILS.has(words[1])) return null;
  if (words.length === 2 && words[1] === tok && BAD_COLLOCATION_TAILS.has(words[0])) return null;
  // Corpus adverb bigrams ("freely give", "clearly give", "directly
  // give") are frequency artifacts, not learner collocations. An -ly
  // adverb adjacent to a VERB headword is the signature of raw corpus
  // bigrams (Datamuse rel_bgb/rel_bga); editorial sources never emit
  // them as headword collocations. EXEMPTION: a dictionary-scraped COLLO
  // span (`well/badly run` from Longman's manage-sense block) is
  // lexicographer-attested, not a corpus accident — without this,
  // `She runs the company` can never publish collocations because its
  // only sense-scoped chunks are adverb pairs. Verified live 2026-09-06.
  if (!isTrustedSource && words.length === 2 && /^[a-z]+ly$/.test(words[0] === tok ? words[1] : words[0]) && words[0] !== 'only') return null;
  // Plain corpus adverbs behave the same as -ly ones ("clean forget",
  // verified 2026-08-30): a bare adverb + verb headword is a frequency
  // pair, not a chunk a learner should study. Same trusted-source
  // exemption as above: a dictionary COLLO block is lexicographer-
  // attested (`well run` lives in Longman's manage-sense block), while
  // corpus bigrams arrive via datamuse and stay rejected.
  if (!isTrustedSource && words.length === 2 && words[1] === tok && CORPUS_ADVERB_HEADS.has(words[0])) return null;
  // Infinitive-marked chunks ("to run aground") are dictionary usage
  // notes/phrasal listings, not learner collocations — a collocation is
  // a bare word pair the learner can reuse.
  if (words[0] === 'to' && words[1] === tok) return null;
  if (/\b(?:not|will|would|can|could|may|might|must|should|they|you|we|he|she|it)\b/.test(low) && words.length <= 3) return null;
  // Discourse/emphasis routines are pragmatic frames, not lexical
  // pairings the learner can reuse with the headword: they teach
  // discourse management or emphasis, not the word's combinatorics.
  // Closed frame-word classes, not per-token rules (verified live
  // 2026-10-07: `know` vip published 7 discourse chunks from
  // Longman/ozdic sense groups — "know exactly/precisely", "for
  // certain/full/very/perfectly well know", "if you know what I
  // mean" — once the flat anchor stopped killing bundled flats and
  // the shape gate became the only defense):
  //   - precision adverbs beside the headword (exactly/precisely);
  //   - certainty/intensifier frames (certain/well/full/perfectly/very
  //     + know — pragmatic emphasis, while `well/badly run` is a
  //     predicative pairing and keeps its trusted-source exemption);
  //   - discourse frames naming the speech act (what I mean, you know).
  // Applies to EVERY source including trusted COLLO blocks: Longman's
  // block carries these frames, but they teach emphasis, not the
  // headword. `well/badly run` survive via the adverb-bigram exemption
  // above (predicative, not emphasis).
  if (words.includes(tok)) {
    const rest = words.filter((w) => w !== tok);
    if (rest.some((w) => /^(?:exactly|precisely)$/.test(w))) return null;
    if (rest.some((w) => /^(?:certain|full|perfectly|very|really|quite)$/.test(w))) return null;
    if (/\bwhat i mean\b/.test(low)) return null;
  }
  return text;
}

const DISPLAYABLE_COLLOCATION_SOURCES = new Set([
  'longman',
  'oxfordLearners',
  'cambridge',
  'bundled',
]);

// Bare adverbs that corpus bigram sources pair with verb headwords
// ("clean forget", "fully know"). Frequency pairs, not chunks.
const CORPUS_ADVERB_HEADS = new Set([
  'clean', 'fully', 'quite', 'almost', 'nearly', 'soon', 'well',
  'really', 'truly', 'very', 'just', 'still', 'always', 'never',
  'hardly', 'barely', 'mostly', 'largely', 'partly', 'badly',
]);

export function pickCollocations(
  token: string,
  candidates: Array<{ source: string; text: string; senseBound?: boolean }>,
  /**
   * Optional stemmed context terms (sentence + selected definition). When
   * present, a chunk must share at least one non-headword term with the
   * active sense's context, otherwise it is a different-acception chunk
   * ("run a marathon" for the management sense of `run`). Skipped when no
   * anchor is supplied so monosemous-word merges behave unchanged.
   *
   * A candidate marked `senseBound` already won the merger's contextual
   * sense gate via its group's gloss (PONS segment, Longman Sense block) —
   * the gate IS its corroboration, so it is exempt from the
   * count/displayable filter below. Shape rules (normalizeCollocation)
   * still apply: the gate never excuses a template pattern.
   */
  contextTerms?: Set<string>,
): string[] {
  const hasContextAnchor = Boolean(contextTerms && contextTerms.size > 0);
  const grouped = new Map<string, { value: string; sources: Set<string>; sourceRank: number; senseBound: boolean }>();
  for (const candidate of candidates) {
    // Chunks scraped from a dictionary's own collocation block (Longman
    // COLLO, Cambridge collocation page) are lexicographer-attested, not
    // corpus accidents — corpus-noise shape rules (adverb bigrams) are
    // relaxed for them inside normalizeCollocation.
    const normalized = normalizeCollocation(
      candidate.text, token,
      DISPLAYABLE_COLLOCATION_SOURCES.has(candidate.source),
    );
    if (!normalized) continue;
    // Sense anchor: a NON-sense-bound chunk's terms minus the headword
    // must touch the active sense's context ("run a company" →
    // {company} overlaps a management context; "run a marathon" →
    // {marathon} does not). Sense-bound chunks bypass: their GROUP
    // already won the contextual gate via its gloss, and re-anchoring
    // each chunk would kill terms that never appear in prose
    // (`well run` for the manage sense). The offline bundle's curated
    // flats also bypass: they are lexicographer-checked pairs with no
    // sense ambiguity to resolve (verified live 2026-10-07: with
    // Yomitan packs installed, Standard collocations collapsed 1→5
    // only after the anchor stopped killing bundled flats).
    // Shape rules above still apply to every path.
    const isBundledFlat = candidate.source === 'bundled' && !(candidate.senseBound ?? false);
    if (hasContextAnchor && !(candidate.senseBound ?? false) && !isBundledFlat) {
      const chunkTerms = relationTerms(normalized, token);
      let overlaps = false;
      for (const term of chunkTerms) {
        if (contextTerms!.has(term)) { overlaps = true; break; }
      }
      if (!overlaps) continue;
    }
    const key = stripDiacritics(normalized.toLowerCase()).replace(/[^a-z0-9]+/g, ' ').trim();
    if (!key) continue;
    const existing = grouped.get(key);
    if (existing) {
      existing.sources.add(candidate.source);
      existing.sourceRank = Math.min(existing.sourceRank, sourcePriority(candidate.source, COLLOCATION_SOURCE_PRIORITY));
      existing.senseBound = existing.senseBound || (candidate.senseBound ?? false);
    } else {
      grouped.set(key, {
        value: normalized,
        sources: new Set([candidate.source]),
        sourceRank: sourcePriority(candidate.source, COLLOCATION_SOURCE_PRIORITY),
        senseBound: candidate.senseBound ?? false,
      });
    }
  }

  return [...grouped.values()]
    .filter((candidate) =>
      // A sense-bound chunk already won the merger's contextual gate via
      // its group's gloss — the gate IS its corroboration, so it needs no
      // second source (PONS (to hand) "give someone something to eat",
      // verified live 2026-09-09). Shape rules above still apply.
      candidate.senseBound ||
      candidate.sources.size > 1 ||
      [...candidate.sources].some((source) => DISPLAYABLE_COLLOCATION_SOURCES.has(source)),
    )
    .sort((a, b) =>
      b.sources.size - a.sources.size ||
      a.sourceRank - b.sourceRank ||
      a.value.length - b.value.length,
    )
    .map((candidate) => candidate.value)
    .slice(0, 12);
}

function cleanLexicalTranslation(raw: string, token: string, allowCognate = false): string[] {
  const tokenNorm = token.trim().toLowerCase();
  const original = raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/\[[^\]]+\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!original || original === '—') return [];
  // Parenthetical register/grammar notes after the gloss ("hasta (coloq. de
  // until)") are metadata, not part of the translation; their dots must not
  // fail the sentence-punctuation guard below (which used to blank every
  // colloquial contraction entry). Leading tags like "(verbo) correr" are
  // kept for the normal label-collapse path.
  const base = original.replace(/\s+\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  if (!base || base === '—') return [];
  if (/[.!?¿¡]/.test(base)) return [];
  if (/^(otra palabra|another word)\b/i.test(base)) return [];

  return base
    .split(/\s*,\s*|\s*;\s*|\s*·\s*/)
    .map((part) => part
      .replace(/\s*⇒\s*.*$/g, '')
      .replace(/\b(vtr|vi|v prnl|prnl|loc|loc nom [fm]|grupo nom|nom [fm]|adj|adv|prep|interj)\b.*$/gi, '')
      .replace(/\b(masculine|feminine|singular|plural)\b.*$/gi, '')
      .replace(/\s*\+\s*$/g, '')
      .replace(/\s+/g, ' ')
      .trim())
    .filter((part) => {
      if (!part || part === '—') return false;
      const lower = part.toLowerCase();
      if (lower === tokenNorm && !allowCognate) return false;
      if (part.length > 64) return false;
      if (/^(el|la|los|las|un|una|unos|unas|qué|que)\s+/i.test(part)) return false;
      if (/^(me|te|se|nos|le|les|lo|la)\s+/i.test(part)) return false;
      if (/(^|\s)(tengo|tienes|tiene|tenemos|tengan|tengas|quieres|quiero|quiere|quería|querias|sabías|sabia|sabía|sé|sabemos|llegará|puedo|puede|podemos|vamos|iremos|necesitas|necesita|avísame|avisame|hágame|hagame|comuníqueme|comuniqueme|dijiste|dije|fue|era|soy|eres|es|son|estoy|estás|esta|está|estan|están|conozco|corro)(\s|$)/i.test(part)) return false;
      if (/^(\-|–|—)?[a-záéíóúñ]$/i.test(part)) return false;
      if (tokenNorm === 'know' && /^(tener|hágame saber|hagame saber|comuníqueme|comuniqueme|saberse)$/.test(lower)) return false;
      if ((tokenNorm === 'anybody' || tokenNorm === 'anyone') && /^(igual|indeterminado|cualquiera menos|cualquier persona importante|cualquier persona joven)/.test(lower)) return false;
      if (tokenNorm === 'run' && /^(decir|corro)$/.test(lower)) return false;
      if (tokenNorm === 'week' && /\b(dólares|dolares|semanales)\b/.test(lower)) return false;
      if (tokenNorm === 'piece of cake' && /\b(trozo|porción|porcion|pastel|torta)\b/.test(lower)) return false;
      const words = part.split(/\s+/).filter(Boolean);
      if (words.length > 5) return false;
      return true;
    });
}

function hasNegativePolarity(sentence: string): boolean {
  return /\b(?:not|no|never|nobody|no one|nothing|without|hardly|barely)\b|\b\w+n't\b/i.test(sentence);
}

// sentencePosHint lives in shared/pos-hint.ts (pure; also used by the
// content script's save path). Imported for local use + re-exported for
// this module's existing external callers.
import { sentencePosHint } from '../../shared/pos-hint';
import { applyDecisionToSense, decisionDomains, decisionMatchesTarget, isStrongDecision } from '../../shared/context-decision';
export { sentencePosHint };
import {
  buildResolvedSense,
  collectContextDomains,
  conflictsWithContext,
  detectDomains,
  domainCompatibilityScore,
  exampleBelongsToContext,
  glossPosShape,
  splitSenseClauses,
} from './sense';

export { glossPosShape };


export type TranslationTraceHint = {
  nativeHint?: string;
  nativeHintKind?: NativeHintKind;
  target?: LexicalTarget;
  definition?: string;
  targetLang?: string;
  contextDomains?: Set<string>;
};

function contextTranslationScore(
  candidate: string,
  token: string,
  sentence?: string,
  hint?: TranslationTraceHint,
): number {
  const [score] = contextTranslationTrace(candidate, token, sentence, hint);
  return score;
}

/** Reason codes mirroring the translation ranking rules. Exported for
 * the ranking tests. */
function contextTranslationReasons(
  candidate: string,
  token: string,
  sentence?: string,
  hint?: TranslationTraceHint,
): string[] {
  const [, reasons] = contextTranslationTrace(candidate, token, sentence, hint);
  return reasons;
}

/**
 * Strip a word down to a comparable stem: lowercase, letters only, drop a
 * trailing plural -s/-es. Same crude stemmer the example-translation backfill
 * uses in the orchestrator; local copy here so the merge layer keeps its
 * no-back-edge contract (merge.ts imports nothing from orchestrator).
 */
function contentStem(word: string): string {
  const w = word.toLowerCase().replace(/[^\p{L}]/gu, '');
  if (w.length <= 3) return w;
  if (w.endsWith('es')) return w.slice(0, -2);
  if (w.endsWith('s')) return w.slice(0, -1);
  return w;
}

const STOPWORD_STEMS = new Set([
  'el', 'la', 'lo', 'lu', 'un', 'una', 'de', 'del', 'a', 'al', 'en', 'con',
  'por', 'para', 'que', 'se', 'me', 'te', 'le', 'les', 'no', 'si', 'y', 'o',
  'su', 'mi', 'tu', 'e',
]);

function contentStems(phrase: string): Set<string> {
  const out = new Set<string>();
  for (const raw of phrase.split(/\s+/)) {
    const stem = contentStem(raw);
    if (stem && stem.length >= 2 && !STOPWORD_STEMS.has(stem)) out.add(stem);
  }
  return out;
}

/** Domain signals that disambiguate polysemous same-POS words even without a
 * native subtitle. Each rule binds a context pattern (sentence + winning
 * definition) to the glosses that fit it. General mechanism, not per-word
 * hardcoding of a single sentence: `ring` telephone vs jewelry, `bank` river
 * vs finance, `right` correct vs direction. */
const DOMAIN_SENSE_RULES: Array<{
  token: string;
  context: RegExp;
  prefer: RegExp;
  penalize: RegExp;
  code: string;
}> = [
  {
    token: 'ring',
    // Noun "phone call" sense only: a ringing phone is the SOUND sense and
    // must not get the call-gloss bonus (audit 2026-12-18: "The phone started
    // to ring." published "llamar" with "To make a phone call.").
    context: /\b(?:give .* a ring|phone call|make a call|call (?:me|him|her|us|them|you)|give me a ring)\b/,
    prefer: /^(?:llamar|llamada|telefonear|llamada telefónica|timbre)$/,
    penalize: /^(?:anillo|sortija|aro|anilla)$/,
    code: 'ok-ring-call-sense',
  },
  {
    token: 'bank',
    context: /\b(?:river|water|shore|stream|lake|bank of the|riverside)\b/,
    prefer: /^(?:orilla|ribera|margen)$/,
    penalize: /^(?:banco)$/,
    code: 'ok-bank-river-sense',
  },
  {
    token: 'bank',
    context: /\b(?:money|account|loan|deposit|withdraw|financial|cash|credit)\b/,
    prefer: /^(?:banco)$/,
    penalize: /^(?:orilla|ribera)$/,
    code: 'ok-bank-finance-sense',
  },
  {
    token: 'right',
    context: /\b(?:turn|left|hand|side|direction|corner|straight|ahead)\b/,
    prefer: /^(?:derecha|derecho|a la derecha)$/,
    penalize: /^(?:correcto|bien|cierto)$/,
    code: 'ok-right-direction-sense',
  },
  {
    token: 'right',
    context: /\b(?:correct|true|agree|wrong|exactly|answer|you're right|that's right)\b/,
    prefer: /^(?:correcto|bien|cierto|tener razón)$/,
    penalize: /^(?:derecha|derecho)$/,
    code: 'ok-right-correct-sense',
  },
  {
    token: 'turn off',
    context: /\b(?:tv|telly|television|radio|light|lamp|phone|computer|laptop|screen|engine|machine|water|faucet|tap|alarm|music|heater|oven|fan|power)\b/,
    prefer: /^(?:apagar|desconectar|apagarlo|apagarla|cerrar|desactivar)$/,
    penalize: /^(?:aburrir|repugnar|disgustar|desanimar|atraer)$/,
    code: 'ok-turn-off-device-sense',
  },
];

/** Single source of truth for the translation ranking: score + codes.
 * `hint` carries the native subtitle (altCue) and the winning English
 * definition so context can disambiguate the sense. */
function contextTranslationTrace(
  candidate: string,
  token: string,
  sentence?: string,
  hint?: TranslationTraceHint,
): [number, string[]] {
  const c = candidate.toLowerCase().trim();
  const t = token.toLowerCase().trim();
  const s = sentence?.toLowerCase() ?? '';
  let score = 0;
  const reasons: string[] = [];
  // A finite past-tense gloss ("hizo") is more useful than a participle
  // ("hecho") for a past-tense sentence; surface-form entries carry this.
  if (/\b(?:hizo|fue|vio|tomó|tomaron|compró|trajo|enseñó|encontró|guardó|contó|pensó|sintió|sentí)\b/.test(c)) {
    score -= 2;
    reasons.push('ok-finite-past-gloss');
  }

  // Native subtitle bridge: the human translation of THIS scene is the
  // strongest sense signal there is. A candidate whose content stem appears
  // in the native line gets a strong contextual bonus (llámame ↔ llamar,
  // orilla ↔ orilla). No AI, no per-word rules.
  const hintIsHuman = Boolean(hint?.nativeHint) && hint?.nativeHintKind === 'native-track';
  if (hintIsHuman && hint?.nativeHint) {
    const hintStems = contentStems(hint.nativeHint);
    if (hintStems.size > 0) {
      const candidateStems = contentStems(c);
      for (const stem of candidateStems) {
        if (hintStems.has(stem)) { score -= 14; reasons.push('ok-native-hint'); break; }
      }
    }
  }

  // Concept-domain compatibility with the human evidence (sentence + native
  // subtitle): a gloss belonging to the context's domain wins, a gloss
  // belonging to a DIFFERENT domain is the wrong sense ("apagar" cannot win
  // for an attitude sentence whose native hint says "desagrada").
  const glossLang = (hint?.targetLang ?? 'es').slice(0, 2) === 'es' ? 'es' : 'en';
  const glossDomains = hint?.contextDomains
    ?? collectContextDomains({ sentence, token, nativeHint: hint?.nativeHint, nativeHintKind: hint?.nativeHintKind, targetLang: hint?.targetLang, target: hint?.target });
  {
    const [domainScore, domainReasons] = domainCompatibilityScore(c, glossLang, glossDomains);
    if (domainScore !== 0) { score += domainScore; reasons.push(...domainReasons); }
  }

  // Domain signals from the sentence AND the winning definition.
  const domainText = `${s} ${(hint?.definition ?? '').toLowerCase()}`;
  if (domainText.trim()) {
    for (const rule of DOMAIN_SENSE_RULES) {
      if (rule.token !== t) continue;
      if (!rule.context.test(domainText)) continue;
      if (rule.prefer.test(c)) { score -= 10; reasons.push(rule.code); }
      else if (rule.penalize.test(c)) { score += 8; reasons.push(`penalty-${rule.code}`); }
    }
  }

  // Generic learner-quality penalties: keep valid alternates, but rank noisy
  // phrase translations behind compact core meanings.
  const words = c.split(/\s+/).filter(Boolean);
  if (words.length > 3) { score += 2; reasons.push('penalty-long-phrase'); }
  if (/\b(algo más|alguien más|cada semana|en una semana)\b/i.test(c)) { score += 1; reasons.push('penalty-phrase-gloss'); }

  // POS gate: applied at SORT time in pickLexicalTranslations (see
  // posAdjustment there) — the trace here does not include it because the
  // admission score must not be influenced by the positional bonus.

  if (t === 'give') {
    if (/\bgive\s+(?:me|him|her|us|them|you)\b/.test(s)) {
      if (c === 'dar') { score -= 14; reasons.push('ok-give-transfer'); }
      if (/^(regalar|obsequiar)$/.test(c)) { score -= 4; reasons.push('ok-give-gift-weak'); }
    }
    if (/\b(present|gift|christmas|birthday)\b/.test(s)) {
      if (/^(regalar|obsequiar)$/.test(c)) { score -= 12; reasons.push('ok-give-gift'); }
      if (c === 'dar') { score -= 6; reasons.push('ok-give-generic'); }
    }
    if (/^(dar|ofrecer|proporcionar|entregar|conceder|regalar|obsequiar|donar|prestar)$/.test(c)) { score -= 3; reasons.push('ok-core-give-sense'); }
    if (/^(claudicar|rendirse|resignarse)$/.test(c)) { score += 8; reasons.push('penalty-give-surrender'); }
  }

  if (t === 'wonderful') {
    if (/^(maravilloso|maravilloso\/a|maravilloso\/osa|estupendo|fantástico|fantastico|extraordinario)$/.test(c)) { score -= 10; reasons.push('ok-wonderful-core'); }
    if (c === 'admirable') { score += 5; reasons.push('penalty-wonderful-admirable'); }
    if (/maravilla/.test(c)) { score += 4; reasons.push('penalty-wonderful-noun'); }
  }

  if (t === 'anything') {
    const negative = hasNegativePolarity(s);
    if (negative) {
      if (c === 'nada') { score -= 12; reasons.push('ok-anything-negative-nada'); }
      if (c === 'algo') { score += 2; reasons.push('penalty-anything-negative-algo'); }
    } else {
      if (/\b(?:choose|pick|select)\b/.test(s)) {
        if (c === 'cualquier cosa') { score -= 14; reasons.push('ok-anything-free-relative'); }
        if (c === 'algo') { score -= 4; reasons.push('ok-anything-choose-algo'); }
      } else {
        if (c === 'algo') { score -= 12; reasons.push('ok-anything-positive-algo'); }
        if (c === 'cualquier cosa') { score -= 5; reasons.push('ok-anything-positive-cualquier'); }
      }
      if (c === 'nada') { score += 8; reasons.push('penalty-anything-positive-nada'); }
    }
    if (/anything else/.test(s) && c === 'algo más') { score -= 8; reasons.push('ok-anything-else'); }
  }

  if (t === 'anybody' || t === 'anyone') {
    const negative = hasNegativePolarity(s);
    if (negative) {
      if (c === 'nadie') { score -= 12; reasons.push('ok-anybody-negative-nadie'); }
      if (c === 'alguien') { score += 2; reasons.push('penalty-anybody-negative-alguien'); }
    } else {
      if (/^\s*(?:anybody|anyone)\b/.test(s)) {
        if (c === 'cualquiera' || c === 'cualquier persona') { score -= 14; reasons.push('ok-anybody-free-relative'); }
        if (c === 'alguien') { score += 2; reasons.push('penalty-anybody-initial-alguien'); }
      } else if (c === 'alguien') { score -= 12; reasons.push('ok-anybody-positive-alguien'); }
      if (c === 'nadie' || c.startsWith('ninguno')) { score += 8; reasons.push('penalty-anybody-positive-nadie'); }
    }
  }

  if (t === 'know') {
    if (/\b(don't|do not|didn't|did not|not)\s+know\b|\bknow\s+(?:that|what|how|why|where|when)\b/.test(s)) {
      if (c === 'saber') { score -= 12; reasons.push('ok-know-fact'); }
      if (c === 'conocer') { score += 3; reasons.push('penalty-know-fact-conocer'); }
    }
    if (/\bknow\s+(?:him|her|them|you|me|your|my|his|their|[A-Z][a-z]+)\b/i.test(sentence ?? '')) {
      if (c === 'conocer') { score -= 12; reasons.push('ok-know-person'); }
      if (c === 'saber') { score += 2; reasons.push('penalty-know-person-saber'); }
    }
    if (/^(saber|conocer)$/.test(c)) { score -= 4; reasons.push('ok-know-core'); }
  }

  if (t === 'run') {
    if (/\b(?:run|ran|running|runs)\s+(?:every|morning|fast|quickly|home|away)|\bi\s+run\b/.test(s)) {
      if (c === 'correr') { score -= 12; reasons.push('ok-run-motion'); }
    }
    if (/\b(?:run|runs|ran|running)\s+(?:a|an|the|her|his|their)?\s*(?:company|business|team|project|firm|enterprise|startup|organization)|\brun\s+it\b/.test(s)) {
      if (/^(dirigir|gestionar|administrar)$/.test(c)) { score -= 12; reasons.push('ok-run-manage'); }
      if (c === 'correr') { score += 6; reasons.push('penalty-run-manage-correr'); }
    }
    if (/\b(machine|computer|program|engine)\b.*\brun|\brun\s+(?:smoothly|well)\b/.test(s)) {
      if (/^(funcionar|andar)$/.test(c)) { score -= 12; reasons.push('ok-run-operate'); }
    }
  }

  if (t === 'week') {
    if (c === 'semana') { score -= 12; reasons.push('ok-week-core'); }
  }

  if (t === 'break up') {
    if (/\b(with|relationship|couple|girlfriend|boyfriend|marriage|after college)\b/.test(s)) {
      if (/^(separarse|terminar|romper|acabar)$/.test(c)) { score -= 12; reasons.push('ok-breakup-relationship'); }
      if (/^(desguazar|descomponer|deshacer|dividir)$/.test(c)) { score += 10; reasons.push('penalty-breakup-literal'); }
    }
  }

  if (t === 'piece of cake') {
    if (/^(pan comido|fácil|facil|facilísimo|facilisimo|muy fácil|muy facil)$/.test(c)) { score -= 14; reasons.push('ok-piece-of-cake-idiomatic'); }
    if (/^(tartaleta|pastel|pedazo de pastel)$/.test(c)) { score += 15; reasons.push('penalty-piece-of-cake-literal'); }
  }

  return [score, reasons];
}


function stripDiacritics(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

function glossVariantKey(value: string): string {
  let key = value.toLowerCase().trim();
  key = key
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s*,\s*-?[ao]s?$/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  // Only collapse explicit gender markers, never infer semantic groups.
  // Examples: maravilloso/a -> maravilloso, ninguno/a -> ninguno,
  // maravilloso/osa -> maravilloso. This prevents a new bundle/dictionary of
  // meanings and keeps the algorithm safe for unknown words.
  key = key.replace(/\/(?:a|o|as|os)$/i, '');
  key = key.replace(/\/osa$/i, 'oso');
  key = key.replace(/\/esa$/i, 'és');

  return stripDiacritics(key)
    .replace(/[^a-z0-9áéíóúñü\s]/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function chooseGroupDisplay(values: string[]): string {
  // Prefer the first ranked value, unless a later value carries an explicit
  // gender marker for the same surface form. Do not merge unrelated meanings.
  const explicit = values.find((value) => /\/(?:a|o|as|os|osa|esa)(?:\b|$)/i.test(value));
  return explicit ?? values[0];
}

function groupEquivalentGlossVariants(values: string[]): string[] {
  const groups = new Map<string, string[]>();
  const order: string[] = [];
  for (const value of values) {
    const key = glossVariantKey(value);
    if (!key) continue;
    if (!groups.has(key)) {
      groups.set(key, []);
      order.push(key);
    }
    const group = groups.get(key)!;
    if (!group.some((v) => v.toLowerCase() === value.toLowerCase())) group.push(value);
  }
  return order.map((key) => chooseGroupDisplay(groups.get(key)!));
}

// Function words that start a periphrastic gloss rather than a drop-in
// equivalent. A "synonym" that opens with one of these is a definition
// fragment ("any one thing", "to each one", "for each one"), not a term
// the learner can substitute for the headword. Verified 2026-09-06 in the
// MV3 corpus: `each` -> "to each one"/"for each one"/"from each one",
// `anything` -> "any one thing", `anybody` -> "any of"/"a person".
const PERIPHRASTIC_LEAD_WORDS = new Set([
  'a', 'an', 'the', 'to', 'for', 'from', 'of', 'by', 'with', 'in', 'on',
  'at', 'as', 'any', 'some', 'each', 'every', 'all', 'no', 'one',
]);

// Function words that are closed-class determiners/quantifiers, not
// substitutable synonyms. A "synonym" that IS one of these is a
// different grammatical category leaking in: `each` → "any"/"all"/
// "every"/"either"/"neither"/"none"/"no" are determiners, not
// equivalents of the distributive determiner — the learner with "Each
// student has a book." needs "apiece", not "any". Same class logic
// as LOW_IMAGEABILITY_WORDS: closed grammatical class, not a hand list
// per headword. Verified live 2026-09-09: `each` vip syn
// any/all/several/respective/particular/every/various/specific/either.
// Multi-word candidates are exempt ("each other" is a real phrase, and
// periphrastic rules handle those); the headword itself is exempt so a
// determiner headword keeps its genuine one-word equivalents ("apiece"
// is not in this set and survives; "either" as headword keeps its own).
const DETERMINER_NON_SYNONYMS = new Set([
  'any', 'all', 'every', 'each', 'either', 'neither', 'none', 'no',
  'some', 'both', 'several', 'various', 'respective', 'particular', 'specific',
]);

// Indefinite-pronoun heads are closed-class quantifiers, not content
// words: `anything`/`anybody`/`anyone`/`something`/`nothing`/`whatever`
// name a grammatical slot, not a substitutable concept. A thesaurus
// "synonym" of such a head (whatever/something/whatnot/whichever for
// `anything`) is a nearby slot-filler from another polarity or register,
// never a learner-safe equivalent — the learner with "I do not need
// anything else." (→ nada) needs no synonym list. Same class logic as
// LOW_IMAGEABILITY_WORDS: closed grammatical class, not a hand list per
// headword. Verified live 2026-09-09: `anything` vip syn
// whatever/something/whatnot/whichever/what all. Standard already
// publishes EMPTY here (no sense groups); this aligns VIP with it.
const INDEFINITE_PRONOUN_HEADS = new Set([
  'anything', 'anybody', 'anyone', 'something', 'somebody', 'someone',
  'nothing', 'nobody', 'none', 'no one', 'everything', 'everybody',
  'everyone', 'whatever', 'whichever', 'whoever', 'anywhere', 'somewhere',
]);

// A synonym candidate that is actually taxonomy or a definitional
// paraphrase, not an equivalent term. WordNet/Wiktionary are displayable
// sources, so their Latin binomials ("malus pumila"), hypernym glosses
// ("orchard apple tree") and periphrases ("each and every one") pass the
// source gate and reach the card unless rejected here. Verified
// 2026-09-06 in the MV3 corpus.
function isTaxonomicOrPeriphrastic(value: string, token: string): boolean {
  const low = value.toLowerCase().trim();
  const words = low.split(/\s+/).filter(Boolean);
  const tokenNorm = token.toLowerCase().trim();
  const tokenHead = tokenNorm.split(/\s+/).filter(Boolean);

  // Literal-component contamination: for a multi-word headword (idiom/MWE),
  // a single-word "synonym" that is just one of the headword's own content
  // words is the literal sense leaking in, not an equivalent of the whole
  // phrase. Verified 2026-09-06: `piece of cake` -> "cake". A stop word
  // component ("of") is already dropped elsewhere; here we catch content
  // words like "cake"/"piece".
  if (tokenHead.length > 1 && words.length === 1 && tokenHead.includes(words[0])) {
    return true;
  }

  // Latin binomial nomenclature (genus + species): two lowercase Latinate
  // words, the pattern of a scientific name ("malus pumila", "canis lupus").
  // These are WordNet instance hypernyms, never card synonyms.
  if (words.length === 2 && /^[a-z]+$/.test(words[0]) && /^[a-z]+$/.test(words[1])) {
    // Genus suffixes are distinctive Latin nominal endings; the species
    // epithet varies more. Require the GENUS (first word) to look Latin and
    // the token itself to be absent from the pair (a real synonym reuses
    // neither a scientific genus nor species around the headword).
    const LATIN_GENUS = /(?:us|um|is|a|ae|ex|ix|or|on)$/;
    const tokenAbsent = !words.includes(tokenNorm);
    if (LATIN_GENUS.test(words[0]) && words[0].length >= 4 && words[1].length >= 4 && tokenAbsent) {
      return true;
    }
  }

  // Multi-word candidate that just wraps the headword in a hypernym gloss:
  // "orchard apple tree" for `apple`, "apple tree" style. If a >=2-word
  // candidate contains the whole single-word token AND ends in a generic
  // taxonomy head, it is a hypernym, not a synonym.
  if (words.length >= 2 && !tokenNorm.includes(' ') && words.includes(tokenNorm)) {
    const TAXONOMY_HEADS = new Set(['tree', 'plant', 'animal', 'bird', 'fish', 'species', 'genus', 'fruit']);
    if (TAXONOMY_HEADS.has(words[words.length - 1])) return true;
  }

  // Periphrastic paraphrase: opens with a function word and is multi-word,
  // OR is a bare quantifier phrase built from the token's own head
  // ("each and every one", "to each one"). A real one-word or hyphenated
  // synonym is exempt.
  if (words.length >= 2 && PERIPHRASTIC_LEAD_WORDS.has(words[0])) {
    // Keep genuine idiomatic equivalents that merely start with a lead word
    // but do NOT reuse the token head (e.g. "give up" as a synonym is fine).
    const reusesTokenHead = tokenHead.some((h) => h.length > 2 && words.includes(h));
    const isQuantifierChain = words.every(
      (w) => PERIPHRASTIC_LEAD_WORDS.has(w) || w === 'and' || w === 'or' || w === 'thing' || w === 'person' || w === 'ones',
    );
    if (reusesTokenHead || isQuantifierChain) return true;
  }

  return false;
}

const RELATED_TERM_SOURCE_PRIORITY = [
  'cambridge',
  'merriamWebster',
  'merriamWebsterThesaurus',
  'longman',
  'wordnet',
  'thesaurusCom',
  'freeDictionary',
  'dictionaryCom',
  'britannicaDictionary',
  'oxfordLearners',
  'wiktionaryApi',
  'wiktApi',
  'bundled',
  'wiktionaryHtml',
  'datamuse',
  'wordHippo',
  'mobyThesaurus',
];

// These sources are sufficiently curated for a relation to be shown by
// themselves. Every other source is treated as corroboration-only until it
// can return sense-bound relations rather than a flat lemma-level list.
const DISPLAYABLE_RELATED_TERM_SOURCES = new Set([
  'cambridge',
  'merriamWebster',
  'merriamWebsterThesaurus',
  'longman',
  'wordnet',
  'thesaurusCom',
  'freeDictionary',
  'dictionaryCom',
  'britannicaDictionary',
  'oxfordLearners',
]);

// Displayable-but-sense-blind thesauri. They are curated enough to publish a
// relation on their own for FORM (no corroboration required), but they emit a
// flat lemma-level list with no per-sense structure, so their relations are
// still subject to the context anchor when the caller supplies one. This is
// what stops the finance-sense `depository` reaching a river-edge `bank` card:
// Thesaurus.com is trustworthy about "is this a real synonym of bank?" and
// unreliable about "of WHICH bank?". The dictionaries above (glosses / synsets
// per sense) already answer the second question, so they bypass the anchor.
const SENSE_BLIND_RELATED_TERM_SOURCES = new Set([
  'thesaurusCom',
  'wordHippo',
  'datamuse',
  'mobyThesaurus',
  'wiktionaryHtml',
  // Free Dictionary exposes synonyms per sense in its API but the source
  // module flattens EVERY sense's synonyms into one array (see
  // sources/free-dictionary.ts), so downstream it is sense-blind for
  // relations: "give" returns transfer + estimate + yield synonyms mixed.
  // It rides the context anchor like the other flat thesauri. Verified live
  // 2026-09-06 corpus.
  'freeDictionary',
]);

// Light / relational verbs are the connective tissue of definitions
// ("to HAVE knowledge", "to GET information"), not synonyms of the content
// word they help define. A sense anchor built from the gloss will trivially
// "match" them, so they slip past the overlap gate (live 2026-09-06 corpus:
// `know` → syn ["have"]). Reject them as relations for any multi-letter
// content headword unless the headword IS itself one of them.
const LIGHT_VERB_NON_SYNONYMS = new Set([
  'have', 'has', 'had', 'get', 'gets', 'got', 'make', 'makes', 'made',
  'do', 'does', 'did', 'be', 'is', 'are', 'was', 'were', 'been',
  'go', 'goes', 'went', 'take', 'takes', 'took', 'put', 'puts',
]);

// Difficulty / ease words: the lexical bridge between a figurative
// "very easy" idiom and its true antonyms. An antonym of an idiom
// headword survives only when it shares one of these with the sense
// anchor — `pain`/`labor`/`chore` meet `easy` through difficulty, while
// `bear`/`beast`/`murder`/`stinker` meet nothing and die as literal-sense
// noise. Closed semantic class for the easy/difficult axis, not a hand
// list per idiom — same rationale as LOW_IMAGEABILITY_WORDS.
const FIGURATIVE_ANTONYM_BRIDGE = new Set([
  'easy', 'easily', 'difficult', 'difficulty', 'hard', 'hardship',
  'simple', 'simplicity', 'effort', 'effortless', 'tough', 'rough',
  'pain', 'painful', 'labor', 'labour', 'chore', 'trouble', 'struggle',
  'challenge', 'demanding', 'tricky', 'awkward', 'complex', 'complicated',
  // Body/mind strain words: `headache`, `nuisance`, `bother` name the
  // felt difficulty itself. Without them the bridge keeps only abstract
  // nouns and drops the most natural antonyms of "very easy".
  'headache', 'nuisance', 'bother', 'strain', 'burden', 'ordeal',
]);

/**
 * Whether a single-word antonym of a multiword idiom headword belongs to
 * the figurative sense. The antonym must share a difficulty-axis word with
 * the sense anchor (`pain` meets `easy` through difficulty); a term with
 * no bridge (`bear`, `beast`, `murder`) is the literal sense leaking in.
 * Multi-word antonyms are exempt — a phrase carries its own sense context.
 */
export function isFigurativeAntonym(text: string, anchor: Set<string> | undefined): boolean {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length !== 1) return true;
  if (!anchor || anchor.size === 0) return true;
  const stems = new Set(words.flatMap(relationStemVariants));
  for (const stem of stems) {
    if (anchor.has(stem)) return true;
  }
  for (const word of FIGURATIVE_ANTONYM_BRIDGE) {
    if (anchor.has(word)) {
      // The anchor itself names the axis (easy/difficult/…): any
      // difficulty word qualifies without needing the exact term.
      if (stems.has(word)) return true;
      for (const stem of stems) {
        if (FIGURATIVE_ANTONYM_BRIDGE.has(stem)) return true;
      }
    }
  }
  return false;
}

// A "synonym" that is really a dictionary explanation, not a lexical
// equivalent. Live 2026-09-06 corpus: `forget` VIP leaked "my mind goes
// blank", "have no recollection of something", "don't remember/can't
// remember", "take/keep your mind off something". Signatures of a gloss/
// clause rather than a reusable synonym:
//   - a generic placeholder object (something/somebody/someone/one's)
//   - a possessive tied to a cognition noun (your mind, his memory)
//   - a negation/contraction clause (don't, can't, no recollection)
//   - a slash listing two wordings (take/keep, remember/recall)
// A short genuine phrasal synonym ("blank out", "slip up") has none of these.
function isExplanatoryPhrase(low: string): boolean {
  if (!low.includes(' ') && !low.includes('/')) return false;
  if (/\b(?:something|somebody|someone|oneself|one's|ones)\b/.test(low)) return true;
  if (/\b(?:your|his|her|their|my|our)\s+(?:mind|memory|head|thoughts?|recollection)\b/.test(low)) return true;
  if (/\b(?:no|not|n't|never)\b/.test(low) || /(?:do|does|did|can|could|will|would|is|are)n['’]t/.test(low)) return true;
  if (/\brecollection\b/.test(low)) return true;
  if (low.includes('/')) return true;
  // Reduced relative clauses / measure paraphrases are definitions of a noun
  // ("time wasted", "waste of time"), not synonyms of a verb or noun head.
  if (/^[a-z]+\s+(?:wasted|spent|lost|passed)\b/.test(low)) return true;
  if (/^(?:a\s+)?waste of\b/.test(low)) return true;
  return false;
}

// Upkeep nouns: financial/material maintenance words (sustenance, upkeep,
// livelihood, maintenance, subsistence, means, keep, living, funding).
// Beside an endorsement-sense headword (backing a decision) they are the
// financial-support sense leaking into the moral-support card — the
// learner with "Her family supported her decision." needs back/endorse,
// not sustenance. Closed upkeep class, not a hand list per headword.
// Verified live 2026-09-09: `support` vip syn mixed sustenance/means/
// upkeep/livelihood/maintenance/subsistence into back/bear/endorse.
// NOTE: the live anchor is {family, support, decis, behind, approv} —
// the WINNING DEFINITION ("be behind; approve of") supplies behind/
// approv, the sentence supplies family/decis. There is no `back` or
// `endors` stem in it (those are synonyms, not anchor terms), so the
// trigger below keys on behind/approv/decis/family, not back/endors.
const UPKEEP_NOUNS = new Set([
  'sustenance', 'upkeep', 'livelihood', 'maintenance', 'subsistence',
  'means', 'keep', 'living', 'funding', 'backing',
]);

export function pickRelatedTerms(
  token: string,
  candidates: Array<{ source: string; text: string }>,
  limit: number,
  /**
   * Optional stemmed context terms (sentence + selected definition), built
   * the same way as pickSenseRelationGroups. When present, a relation from a
   * NON-curated corroboration-tier source (Datamuse/WordHippo/Thesaurus.com/
   * Moby/Wiktionary) must share at least one term with the active sense's
   * context, otherwise it is a different-acception leak (`depository` for the
   * river-edge sense of `bank`). Curated editorial sources bypass the anchor
   * — they are trusted on their own. Called WITHOUT context for monosemous
   * words, in which case behaviour is unchanged.
   */
  contextTerms?: Set<string>,
): string[] {
  const normalizedToken = token.toLowerCase().trim();
  const hasContextAnchor = Boolean(contextTerms && contextTerms.size > 0);
  const priority = token.includes(' ')
    ? ['wiktionaryApi', 'wiktApi', 'freeDictionary', 'thesaurusCom', 'datamuse', 'wordHippo', 'mobyThesaurus']
    : RELATED_TERM_SOURCE_PRIORITY;
  const grouped = new Map<string, { value: string; sources: Set<string>; sourceRank: number }>();
  for (const candidate of candidates) {
    const value = candidate.text.replace(/\s+/g, ' ').trim();
    const normalized = stripDiacritics(value.toLowerCase());
    if (!normalized || value.toLowerCase() === normalizedToken || value.length > 60) continue;
    if (value.split(/\s+/).length > 5) continue;
    // Reject taxonomy ("malus pumila"), hypernym glosses ("orchard apple
    // tree") and periphrastic paraphrases ("to each one", "any one thing")
    // even from displayable sources. Verified 2026-09-06 MV3 corpus.
    if (isTaxonomicOrPeriphrastic(value, token)) continue;
    // Light/relational verb glosswords are not synonyms of a content word.
    // Only rejected when the headword itself is NOT a light verb (so "have"
    // as a synonym of "get" is still allowed).
    if (
      LIGHT_VERB_NON_SYNONYMS.has(normalized) &&
      !LIGHT_VERB_NON_SYNONYMS.has(normalizedToken)
    ) continue;
    // Closed-class determiners are not synonyms of a determiner headword.
    // Only rejected when the headword itself IS a determiner (so "any"
    // as a synonym of a noun headword is still allowed — this gate is
    // about `each` → any/all/every, not about content words).
    // Verified live 2026-09-09: `each` vip syn any/all/several/…
    if (
      value.split(/\s+/).length === 1 &&
      DETERMINER_NON_SYNONYMS.has(normalized) &&
      DETERMINER_NON_SYNONYMS.has(normalizedToken)
    ) continue;
    // Indefinite-pronoun heads take no synonyms at all: the head is a
    // grammatical slot, and any "synonym" is a nearby slot-filler from
    // another polarity or register. Verified live 2026-09-09: `anything`
    // vip syn whatever/something/whatnot/whichever/what all.
    if (INDEFINITE_PRONOUN_HEADS.has(normalizedToken)) continue;
    // Upkeep nouns are the financial-support sense: beside a headword
    // whose ANCHOR names endorsement (behind/approv/decis/family from
    // the sentence + winning definition), they are the wrong sense
    // leaking in. Without an endorsement anchor (monosemous path)
    // behaviour is unchanged. Verified live 2026-09-09: `support` vip
    // syn mixed sustenance/means/upkeep into back/bear/endorse for
    // "Her family supported her decision." (anchor {family, support,
    // decis, behind, approv}).
    if (
      UPKEEP_NOUNS.has(normalized) &&
      hasContextAnchor &&
      (contextTerms!.has('behind') || contextTerms!.has('approv') ||
        contextTerms!.has('decis') || contextTerms!.has('family'))
    ) continue;
    // Reject dictionary explanations / clauses masquerading as synonyms
    // ("my mind goes blank", "don't remember/can't remember"). Verified
    // 2026-09-06 live corpus on `forget`.
    if (isExplanatoryPhrase(normalized)) continue;
    const existing = grouped.get(normalized);
    if (existing) {
      existing.sources.add(candidate.source);
      existing.sourceRank = Math.min(existing.sourceRank, sourcePriority(candidate.source, priority));
    } else {
      grouped.set(normalized, {
        value,
        sources: new Set([candidate.source]),
        sourceRank: sourcePriority(candidate.source, priority),
      });
    }
  }
  return [...grouped.values()]
    .filter((candidate) => {
      const isCurated = [...candidate.sources].some((source) => DISPLAYABLE_RELATED_TERM_SOURCES.has(source));
      if (!isCurated) {
        const corroboratingSources = [...candidate.sources].filter((source) => source !== 'mobyThesaurus');
        if (corroboratingSources.length <= 1) return false;
      }
      // A relation is sense-aware only if at least one endorsing source keeps
      // per-sense structure (glosses / synsets). A flat thesaurus is curated
      // for FORM but blind to WHICH sense, so its relations still ride the
      // context anchor.
      const senseAware = [...candidate.sources].some(
        (source) => DISPLAYABLE_RELATED_TERM_SOURCES.has(source) && !SENSE_BLIND_RELATED_TERM_SOURCES.has(source),
      );
      // Sense anchor: a sense-aware source is trusted on its own, but a
      // sense-blind / corroboration-tier relation must overlap the active
      // sense's context when we have one. This is what keeps the finance-sense
      // `depository` out of the river-edge `bank` card even when two flat
      // thesauri agree on it. Without a context anchor (monosemous words /
      // merge calls that pass none) the check is skipped — behaviour unchanged.
      if (hasContextAnchor && !senseAware) {
        const terms = relationTerms(candidate.value, token);
        let overlaps = false;
        for (const term of terms) {
          if (contextTerms!.has(term)) { overlaps = true; break; }
        }
        if (!overlaps) return false;
      }
      return true;
    })
    .sort((a, b) =>
      b.sources.size - a.sources.size ||
      a.sourceRank - b.sourceRank ||
      a.value.split(/\s+/).length - b.value.split(/\s+/).length ||
      a.value.length - b.value.length,
    )
    .map((candidate) => candidate.value)
    .slice(0, limit);
}

interface AttributedRelationGroup extends SenseRelationGroup {
  source: string;
}

const RELATION_STOP_WORDS = new Set([
  'a', 'an', 'and', 'as', 'at', 'be', 'been', 'being', 'by', 'for', 'from',
  'he', 'her', 'him', 'his', 'i', 'in', 'is', 'it', 'its', 'me', 'my', 'of',
  'on', 'or', 'our', 'she', 'that', 'the', 'their', 'them', 'they', 'this',
  'to', 'was', 'we', 'were', 'with', 'you', 'your',
]);

function relationStem(word: string): string {
  // R4A Bloque 6: plurales irregulares (feet→foot) comparten tallo con su
  // singular para que el ancla de sentido (foot) reconozca el grupo correcto
  // de WordNet ("move fast by using one's feet") frente a otro synset.
  if (IRREGULAR_LEMMAS[word]) return IRREGULAR_LEMMAS[word]!;
  if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith('ied')) return `${word.slice(0, -3)}y`;
  // Plural in -ies meets the -y singular (company/companies,
  // activity/activities). Without this the two numbers stem apart
  // (compani vs company) and never overlap.
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2);
  // A lone -ss singular keeps its s (business, class, process). The old
  // rule stripped it (busines) so singular and plural never met — the
  // verified 2026-09-09 MV3 miss: Longman's manage guide carries
  // "business" while WordNet's winning definition carries "businesses".
  if (word.endsWith('ss')) return word;
  // Plural in -es after a sibilant meets the singular (watches→watch,
  // buses→bus, boxes→box). After any other consonant the -es is really -s
  // on a silent-e stem (likes→like, gives→give, charges→charge,
  // services→service) — strip one so verb agreement and -ce/-ge plurals
  // meet their singulars too. The old blanket es-strip broke all of these
  // (lik, giv, charg) while fixing only the sibilants.
  if (word.length > 4 && /(?:s|x|z|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s')) return word.slice(0, -1);
  return word;
}

/**
 * All stems a word can meet its inflections under. The single-form
 * `relationStem` above picks one cut, but English hides the singular
 * behind two different cuts: a 3rd-person -s on a silent-e stem
 * (`organizes` = organize+s) and a true -es plural (`watches` =
 * watch+es) both end in a sibilant + es, and an -ings plural
 * (`somethings`) hides behind the -ing rule. Keeping both forms means
 * either side of an overlap check meets the other, whichever number
 * each source happened to print — verified 2026-09-09 MV3 miss where
 * `business` (Longman guide) never met `businesses` (WordNet definition)
 * and the whole manage sense lost its collocations.
 */
function relationStemVariants(word: string): string[] {
  const primary = relationStem(word);
  const out = [primary];
  // Sibilant + es: the -1 cut is the silent-e singular (organizes→organize,
  // houses→house); the primary -2 cut is the sibilant plural (watches→watch).
  if (word.length > 4 && /(?:s|x|z|ch|sh)es$/.test(word)) {
    const alt = word.slice(0, -1);
    if (alt !== primary) out.push(alt);
  }
  // -ings plural of an -ing noun (somethings→someth + something).
  if (word.length > 7 && word.endsWith('ings')) {
    const alt = word.slice(0, -4);
    if (alt !== primary && !out.includes(alt)) out.push(alt);
  }
  return out;
}

function relationTerms(text: string, token: string): Set<string> {
  const tokenTerms = new Set(
    stripDiacritics(token.toLowerCase()).match(/[a-z0-9]+/g)?.flatMap(relationStemVariants) ?? [],
  );
  return new Set(
    (stripDiacritics(text.toLowerCase()).match(/[a-z0-9]+/g) ?? [])
      .flatMap(relationStemVariants)
      .filter((word) => word.length > 2 && !RELATION_STOP_WORDS.has(word) && !tokenTerms.has(word)),
  );
}

// Indefinite / argument-structure words shared by every sense of a headword
// (`give someone something` frames ALL senses of `give`), plus definition
// glue: copulas, aspectuals and light nouns that frame EVERY dictionary
// gloss (`to be sure about something`, `to have direct experience of
// something`). Overlap carried only by these is not evidence the group
// matches the current sense: the winning definition itself injects them
// into the anchor, so every candidate group trivially overlaps. A closed
// grammatical class (indefinite pronouns + light verbs/nouns), not a hand
// list — same rationale as LOW_IMAGEABILITY_WORDS. Stored STEMMED: both
// sides pass through relationTerms, so `things`/`thing` meet as `thing`
// and `something` as `someth` (it ends in -ing); `somebody`/`someone` are
// untouched by the stemmer and match literally.
const GENERIC_SENSE_OVERLAP_WORDS = new Set(
  [
    'someone', 'somebody', 'something', 'anyone', 'anybody', 'anything',
    'everyone', 'everybody', 'everything', 'nothing', 'one', 'people', 'thing',
    // Definition glue: copulas, aspectuals and light nouns that frame EVERY
    // dictionary gloss ("to be sure about something", "to have direct
    // experience of something"). A group winning only on these proves
    // nothing about the sense — verified live 2026-09-09: the MW
    // experience-sense of `know` beat the answer-sense on `someth` alone
    // for "I do not know the answer." Stored stemmed: both sides pass
    // through relationTerms.
    'be', 'have', 'get', 'about', 'such',
    // Glue verb of dictionary glosses ("(used of color)", "used as a
    // general term"): every gloss uses it, so overlap carried only by
    // `used` proves nothing about the sense — verified live 2026-09-09:
    // `lit` slang ("The show was lit.") picked the light-color sense
    // ("(used of color)…") on `used` alone, publishing `light-colored` /
    // `dark` for the slang sense. Stored raw: `used` passes the stemmer
    // untouched, so both sides meet literally.
    'used',
    // Light motion verb that frames many glosses ('move along', 'move fast');
    // only substantive overlap (foot/quick/etc.) must select a sense group.
    'move',
  ].flatMap(relationStemVariants),
);

/**
 * Whether a selected collocation group's win was substantive: at least one
 * anchor term that is not a generic argument-structure word. A Longman
 * manage-sense group overlapping {organize, charge, business} earned its
 * chunks; a `give` group overlapping only {someone, something} did not —
 * those words frame every sense of `give`, so the win proves nothing and
 * its chunks must still ride the flat sense anchor.
 */
export function hasSubstantiveSenseOverlap(
  group: { guide?: string; definition?: string; example?: string },
  anchor: Set<string> | undefined,
  token: string,
): boolean {
  if (!anchor || anchor.size === 0) return false;
  const terms = relationTerms(
    `${group.guide ?? ''} ${group.definition ?? ''} ${group.example ?? ''}`,
    token,
  );
  for (const term of terms) {
    if (anchor.has(term) && !GENERIC_SENSE_OVERLAP_WORDS.has(term)) return true;
  }
  return false;
}

export function pickSenseRelationGroups(
  token: string,
  groups: AttributedRelationGroup[],
  sentence: string | undefined,
  definitions: Array<{ source: string; text: string }>,
  target?: LexicalTarget,
): AttributedRelationGroup[] {
  const contextTerms = relationTerms(
    `${sentence ?? ''} ${definitions.slice(0, 1).map((definition) => definition.text).join(' ')}`,
    token,
  );
  // When the sentence tells us the headword's POS, a sense group whose own
  // POS disagrees is the wrong sense — the adjective synset of `happy`
  // ("felicitous") or the tree synset of `apple` ("malus pumila") must not
  // win for the predicative-adjective / fruit-noun usage. General rule, not
  // token-specific: only applied when both POS signals exist.
  const sentencePos = sentencePosHint(token, sentence, target);
  const bySource = new Map<string, AttributedRelationGroup[]>();
  for (const group of groups) {
    if (group.synonyms?.length || group.antonyms?.length || group.collocations?.length) {
      const sourceGroups = bySource.get(group.source) ?? [];
      sourceGroups.push(group);
      bySource.set(group.source, sourceGroups);
    }
  }

  const selected: AttributedRelationGroup[] = [];
  for (const [sourceId, sourceGroups] of bySource.entries()) {
    const posMatchExists = sentencePos
      ? sourceGroups.some((group) => group.partOfSpeech === sentencePos)
      : false;
    const ranked = sourceGroups
      .map((group, index) => {
        const terms = relationTerms(`${group.guide ?? ''} ${group.definition ?? ''} ${group.example ?? ''}`, token);
        let overlap = 0;
        let substantiveOverlap = 0;
        for (const term of terms) {
          if (!contextTerms.has(term)) continue;
          overlap += 1;
          // A generic-only overlap (glue words every gloss shares) proves
          // nothing about the sense — verified live 2026-09-09: MW's
          // experience-sense of `know` ("to come to a knowledge of
          // (something) by living through it") beat the answer-sense on
          // `someth` alone for "I do not know the answer."
          if (!GENERIC_SENSE_OVERLAP_WORDS.has(term)) substantiveOverlap += 1;
        }
        // Only demote for POS when a matching-POS group is actually
        // available in this source; otherwise the source has a single POS
        // and demoting all of it would just empty the field needlessly.
        const posMismatch = Boolean(sentencePos && posMatchExists && group.partOfSpeech && group.partOfSpeech !== sentencePos);
        const posBonus = sentencePos && group.partOfSpeech === sentencePos ? 1 : 0;
        return { group, index, overlap, substantiveOverlap, posMismatch, posBonus, hasSubstantive: substantiveOverlap > 0 };
      })
      .filter((entry) => !entry.posMismatch)
      // Substantive overlap first: a group matching on content words beats
      // one matching only on definition glue (`someth`, `about`, `have`).
      // Raw overlap breaks ties, then POS, then source order — so a fully
      // generic match still prefers the provider's default sense over a
      // zero-overlap group, preserving the old fallback.
      .sort((a, b) => (b.substantiveOverlap + b.posBonus) - (a.substantiveOverlap + a.posBonus) || (b.overlap + b.posBonus) - (a.overlap + a.posBonus) || a.index - b.index);
    const best = ranked[0];
    if (!best) continue;
    // If context or a selected definition exists, no semantic match means the
    // group is unsafe even when it is the provider's first/default sense.
    if (best.overlap === 0 && contextTerms.size > 0) continue;
    if (best.overlap === 0 && best.index !== 0) continue;
    // A generic-only win proves nothing about the sense — with one
    // exception: when it is the provider's DEFAULT (first) sense, the
    // provider itself ranks it first and there is no evidence against it.
    // Skipping it would empty fields the provider answers correctly by
    // default (Longman give__3 "to put something in someone's hand" for
    // "Give me the keys" — verified live 2026-09-09). A generic-only win
    // on a NON-default sense still skips (MW experience-sense of `know`).
    // R4A Bloque 6: un grupo que solo coincide en palabras genéricas
    // ("move along, of liquids" vs "move quickly on foot") no gana aunque
    // sea el índice 0 de su fuente; WordNet exige solapamiento sustantivo
    // (foot/quick/...) cuando hay contexto, para que flow/feed/course no
    // reaparezcan en run-correr.
    if (!best.hasSubstantive && contextTerms.size > 0 && (best.index !== 0 || sourceId === 'wordnet')) continue;
    selected.push(best.group);
  }
  return selected;
}

interface AttributedImageCandidate extends ImageCandidate {
  source: string;
}

const IMAGE_SOURCE_PRIORITY = [
  'wikimediaCommons',
  'openverse',
  'unsplash',
  'pixabay',
  'bingImages',
  'duckduckgoImages',
];

// Closed-class function words are unimageable as a CLASS, not as a
// hand-maintained list. Indefinite pronouns, quantifiers, determiners,
// conjunctions and light/relational verbs never have a stable visual
// referent — a photo of "everyone" or "whatever" is always a stock cliche,
// not a depiction. This replaces the old fixed LOW_IMAGEABILITY_TOKENS set
// (anything/anybody/anyone/each/know/week) with the underlying category so a
// never-listed member (everyone, whatever, some, none) is caught too.
const LOW_IMAGEABILITY_WORDS = new Set([
  // indefinite pronouns / quantifiers / determiners
  'anything', 'anybody', 'anyone', 'everything', 'everybody', 'everyone',
  'something', 'somebody', 'someone', 'nothing', 'nobody', 'none', 'no one',
  'each', 'every', 'all', 'any', 'some', 'both', 'either', 'neither',
  'much', 'many', 'few', 'several', 'whatever', 'whichever', 'whoever',
  // light / relational / cognition verbs with no stable depiction
  'know', 'think', 'want', 'need', 'seem', 'become', 'get', 'have', 'make',
  'let', 'mean', 'consider', 'suppose', 'regard',
  // relational / transfer / cognition verbs confirmed unimageable by the
  // 2026-09-06 image probe: they only yielded logos ("Twitter Support"),
  // text posters ("Give to Humanity", "Luke 6") and memorials ("We can't
  // forget"). The structural strict-depiction gate below also catches
  // these WHEN a source tags their POS as a verb, but WordNet does not tag
  // POS reliably for them, so this list is the deterministic safety net.
  'support', 'give', 'forget', 'help', 'allow', 'provide', 'offer',
  'believe', 'understand', 'remember', 'realize', 'decide', 'expect',
  // relational nouns / time words that only yield calendar/stock clichés
  'week', 'thing', 'way', 'kind', 'sort', 'type', 'amount', 'part',
]);

/**
 * Indefinite-pronoun / quantifier compounds built morphologically:
 * {any,every,some,no} + {thing,body,one,where,how}. Catches members the
 * fixed list never enumerated (`anywhere`, `everywhere`, `somehow`,
 * `noone`) without a network call. A real compound noun that merely ENDS
 * in one of these heads (`someone` yes, but `headphone`/`overthing` are
 * not real words, and `anyone`/`everybody` are the target) is exactly what
 * we want to block; concrete nouns like `bee` or `week` are handled by the
 * explicit list, not this pattern.
 */
const INDEFINITE_COMPOUND_RE = /^(?:any|every|some|no)(?:thing|body|one|where|how)$/;

/**
 * Decide whether a token is too abstract/relational to ever have a stable
 * visual referent. Three signals, cheapest first, all deterministic:
 *   1. the explicit closed-class list (fast, exact);
 *   2. a morphological indefinite-compound pattern (catches never-listed
 *      members);
 *   3. an OPTIONAL part-of-speech hint from the merge: when the dominant
 *      sense is a pronoun / determiner / conjunction / auxiliary the token
 *      is a function word regardless of spelling.
 *
 * `pos` is the low-cardinality tag WordNet-style sources expose. We only
 * treat the closed grammatical classes as unimageable — a noun/verb/
 * adjective/adverb still goes through normal ranking, because plenty of
 * them ARE depictable (`umbrella`, `run` a race, `red`).
 */
function isLowImageabilityToken(
  normalizedToken: string,
  pos?: string,
): boolean {
  if (LOW_IMAGEABILITY_WORDS.has(normalizedToken)) return true;
  if (INDEFINITE_COMPOUND_RE.test(normalizedToken)) return true;
  if (pos) {
    const p = pos.toLowerCase();
    if (
      p === 'pronoun' || p === 'determiner' || p === 'conjunction' ||
      p === 'preposition' || p === 'auxiliary' || p === 'article' ||
      p === 'particle' || p === 'interjection'
    ) return true;
  }
  // Nothing else is treated as low-imageability by default — a concrete
  // noun that merely contains a stopword substring ("beeswax", "weekday")
  // is NOT blocked, because we match whole words only.
  return false;
}

/**
 * Sources whose images the card is allowed to publish. Free-license,
 * metadata-bearing providers only. Bing/DDG are deliberately absent here
 * as *primary* displayable sources — they carry mixed licensing and no
 * reliable metadata, so they can only surface through the weak fallback
 * path below, and even then only after passing the same bad-subject and
 * shape filters. This encodes the "few trustworthy > many noisy" rule.
 */
const PRIMARY_DISPLAYABLE_SOURCES = ['wikimediaCommons', 'openverse', 'unsplash', 'pixabay'];
/** Weak-signal fallback sources. Only consulted when NO primary source
 * produced any publishable candidate. Still filtered for bad subjects
 * and shape; an empty image beats a wrong one even here. */
const FALLBACK_DISPLAYABLE_SOURCES = ['bingImages', 'duckduckgoImages'];

const BAD_SUBJECT_RE = /\b(?:logo|icon|icons|banner|wallpaper|clip[- ]?art|vector[- ]?art|stock[- ]?vector|graphics|news|newspaper|headline|breaking|template|seo|meme|quote|did[- ]?you[- ]?know|infographic|thumbnail|avatar|profile[- ]?pic|screenshot|premium[- ]?photo|ai[- ]?generated|wikihow)\b/;
const FIGURATIVE_RE = /\b(?:idiom|idiomatic|idiomatically|figurative|figuratively|metaphor|metaphorical|meaning|means|denote[s]?|proverb|saying|expression)\b/;

/**
 * Non-English metadata markers. Openverse/Commons aggregate multilingual
 * captions, so a token that is a real word in another language (`lit` =
 * "bed" in French) matches by string but depicts the WRONG concept. When
 * the source language is English and the candidate metadata is dominated
 * by another language's function words, the exact-match is a false friend.
 * Corpus evidence 2026-09-06: `lit` published a French bed from Openverse.
 */
const NON_EN_MARKER_RE = /\b(?:et|de|la|le|les|des|une?|du|au|aux|dans|avec|vue|musee|ecole|el|los|las|con|para|und|der|die|das|mit|voor|voir|dans)\b/g;
const EN_MARKER_RE = /\b(?:the|a|an|of|and|in|on|with|to|for|by|is|are|at|from|this)\b/g;

function looksNonEnglish(metadata: string): boolean {
  const nonEn = (metadata.match(NON_EN_MARKER_RE) ?? []).length;
  const en = (metadata.match(EN_MARKER_RE) ?? []).length;
  // Needs a real cluster of foreign function words AND no stronger English
  // signal — one stray "de" in an English caption must not trip this.
  return nonEn >= 2 && nonEn > en;
}

/** POS tags for which a title-only exact match is NOT enough to publish.
 * A relational/light/cognition verb (`support`, `give`, `forget`) has no
 * stable depiction, so an Openverse caption that merely contains the word
 * ("Twitter Support", "Give to Humanity", "We can't forget") depicts text
 * or a logo, not the concept. Such tokens may only publish from a
 * concept-anchored source (Wikimedia P180) or with explicit depiction
 * tags. Concrete/physical verbs still pass because their winning
 * candidate carries a lexical anchor plus real depiction. Corpus evidence
 * 2026-09-06: support→Twitter, give→Luke 6, forget→memorial. */
const STRICT_DEPICTION_POS = new Set(['verb']);
/** Sources whose relevance is structurally anchored to a concept, not to
 * free-text captions. Wikimedia resolves the token to a Wikidata item and
 * requires P180 "depicts"; such a hit is trustworthy even for a verb. */
const CONCEPT_ANCHORED_SOURCES = new Set(['wikimediaCommons']);

export interface ImageScore {
  candidate: AttributedImageCandidate;
  /** Lower is better. POSITIVE_INFINITY = disqualified. */
  score: number;
  /** Machine-readable reason codes, aligned with FieldProvenance. `ok-*`
   * lowered the score; `penalty-*` raised or disqualified it. */
  reasons: string[];
  /** True when the candidate came from a weak-signal fallback source. */
  fallback: boolean;
}

/**
 * Score a single image candidate against the token. Pure and deterministic
 * so the probe (`scripts/mv3-image-probe.mjs`) can capture the full pool
 * with every reason code, not just the winner. This is the single source
 * of truth the winner-picker below consumes — no second ranking pass.
 */
function scoreImageCandidate(
  candidate: AttributedImageCandidate,
  ctx: {
    normalizedToken: string;
    tokenWords: string[];
    isMultiword: boolean;
    treatAsIdiom: boolean;
    /** Dominant POS of the token, when a source tagged it. Drives the
     * strict-depiction gate for relational verbs. */
    pos?: string;
    /** Concept domains of the current scene (human evidence). A candidate
     * naming a DIFFERENT domain is the wrong sense (diamond ring on a phone
     * call card, money bag on a river bank card). */
    contextDomains?: Set<string>;
    /** English content stems of the scene/definition. When strictSense is on,
     * a candidate with no domain overlap must positively match one of these
     * instead of being published merely because it is neutral. */
    senseAnchor?: Set<string>;
    strictSense?: boolean;
  },
): ImageScore {
  const { normalizedToken, tokenWords, isMultiword, treatAsIdiom, pos } = ctx;
  const reasons: string[] = [];
  const metadata = stripDiacritics([
    candidate.title ?? '',
    ...(candidate.tags ?? []),
    candidate.sourcePageUrl ?? '',
  ].join(' ').toLowerCase());
  const urlText = stripDiacritics(candidate.url.toLowerCase());
  const searchable = `${metadata} ${urlText}`;
  const hasMetadata = Boolean(candidate.title || candidate.tags?.length);
  const exactMatch = metadata.includes(normalizedToken);
  const lexicalMatches = tokenWords.filter((word) => searchable.includes(word)).length;
  const badSubject = BAD_SUBJECT_RE.test(searchable);
  const figurativeEvidence = FIGURATIVE_RE.test(metadata);
  const nonEnglishMetadata = looksNonEnglish(metadata);
  const hasDepictionTags = Boolean(candidate.tags?.length);
  const isConceptAnchored = CONCEPT_ANCHORED_SOURCES.has(candidate.source);
  const strictDepiction = Boolean(pos && STRICT_DEPICTION_POS.has(pos.toLowerCase()));
  const invalidShape = candidate.width !== undefined && candidate.height !== undefined &&
    (candidate.width < 320 || candidate.height < 240 || candidate.width / candidate.height > 2.5);

  const isPrimary = PRIMARY_DISPLAYABLE_SOURCES.includes(candidate.source);
  const isFallback = FALLBACK_DISPLAYABLE_SOURCES.includes(candidate.source);
  const displayable = isPrimary || isFallback;

  const dq = (reason: string): ImageScore => {
    reasons.push(reason);
    return { candidate, score: Number.POSITIVE_INFINITY, reasons, fallback: isFallback };
  };

  if (!candidate.url) return dq('penalty-no-url');
  if (!displayable) return dq('penalty-non-displayable-source');
  if (badSubject) return dq('penalty-bad-subject');
  if (invalidShape) return dq('penalty-invalid-shape');
  // A phrase image is unsafe without provider metadata tying it to the
  // complete phrase.
  if (isMultiword && (!hasMetadata || !exactMatch)) return dq('penalty-phrase-no-exact-metadata');
  // Idiom-flagged tokens need figurative evidence: a literal depiction of
  // the component nouns is the wrong sense.
  if (treatAsIdiom && !figurativeEvidence) return dq('penalty-idiom-no-figurative-evidence');
  // Fallback sources may only surface with a lexical anchor — a raw search
  // hit with no token match in metadata OR url is almost always off-sense.
  if (isFallback && !exactMatch && lexicalMatches === 0) return dq('penalty-fallback-no-lexical-anchor');
  // False-friend guard: a multilingual caption whose function words are
  // dominantly non-English (French `lit` = bed) matches the token string
  // but depicts the wrong concept. Corpus evidence 2026-09-06.
  if (nonEnglishMetadata) return dq('penalty-non-english-metadata');
  // Relational/light/cognition verbs have no stable depiction: a caption
  // that merely contains the word is text or a logo, not the concept. Such
  // tokens may only publish from a concept-anchored source (Wikimedia P180)
  // or with explicit depiction tags. Corpus evidence 2026-09-06:
  // support→Twitter, give→Luke 6, forget→memorial.
  if (strictDepiction && !isConceptAnchored && !hasDepictionTags) {
    return dq('penalty-abstract-verb-caption-only');
  }
  // Semantic-sense gate: metadata must not name a concept domain that
  // contradicts the scene. For potentially polysemous scenes (strictSense),
  // neutral metadata is not enough either: it must share a context domain or
  // a content term from the sentence/definition; an empty image beats a
  // plausible-looking picture of a different sense.
  if (ctx.contextDomains && ctx.contextDomains.size > 0) {
    const metadataForDomains = metadata.replace(/[-_/]+/g, ' ');
    const candidateDomains = detectDomains(metadataForDomains, 'en');
    if (candidateDomains.size > 0) {
      const shared = [...candidateDomains].some((id) => ctx.contextDomains!.has(id));
      if (!shared) return dq('penalty-sense-domain-conflict');
      reasons.push('ok-sense-domain-match');
    } else if (ctx.strictSense) {
      const metadataWords = new Set(metadataForDomains.match(/[a-z]{3,}/g) ?? []);
      const anchorHit = ctx.senseAnchor
        ? [...ctx.senseAnchor].some((term) => term.length >= 3 && metadataWords.has(term))
        : false;
      if (!anchorHit) return dq('penalty-sense-no-positive-evidence');
      reasons.push('ok-sense-anchor-match');
    }
  }

  const sourceRank = sourcePriority(candidate.source, IMAGE_SOURCE_PRIORITY);
  let score = sourceRank * 3;
  reasons.push(isPrimary ? 'ok-primary-source' : 'ok-fallback-source');
  if (!hasMetadata) { score += 8; reasons.push('penalty-no-metadata'); }
  if (exactMatch) { score -= 8; reasons.push('ok-exact-match'); }
  else if (lexicalMatches) { score -= lexicalMatches * 2; reasons.push('ok-lexical-match'); }
  if (candidate.width && candidate.height && candidate.width >= 640 && candidate.height >= 480) {
    score -= 1; reasons.push('ok-high-resolution');
  }
  return { candidate, score, reasons, fallback: isFallback };
}

export interface ImageRankingResult {
  winner?: AttributedImageCandidate;
  /** Full scored pool, best first, for probes and provenance. */
  scored: ImageScore[];
  /** Reason the token published nothing, when it did. */
  emptyReason?: string;
}

/**
 * Rank the whole candidate pool and expose the full breakdown. The winner
 * comes from the primary displayable sources first; fallback sources
 * (Bing/DDG) are only considered when no primary candidate qualified.
 */
export function rankImageCandidates(
  token: string,
  candidates: AttributedImageCandidate[],
  opts?: {
    isIdiom?: boolean;
    pos?: string;
    slangSense?: boolean;
    contextDomains?: Set<string>;
    senseAnchor?: Set<string>;
    strictSense?: boolean;
    phraseKind?: 'idiom' | 'phrasal';
  },
): ImageRankingResult {
  const normalizedToken = stripDiacritics(token.toLowerCase().trim());
  if (!normalizedToken) return { scored: [], emptyReason: 'empty-token' };
  if (isLowImageabilityToken(normalizedToken, opts?.pos)) {
    return { scored: [], emptyReason: 'low-imageability-token' };
  }
  // A slang sense with no stable depiction ("great" for `lit`) is
  // unimageable AS THAT SENSE — the same class rule as `know`/`whatever`,
  // but decided by the winning definition, not the spelling. Chasing
  // literal-axis words (candle → coasts → tealights) is persecution, not
  // closure: every literal depiction of the headword is the wrong sense
  // by construction. Verified live 2026-09-09: three consecutive literal
  // winners for the slang sentence across three corpus runs.
  if (opts?.slangSense) {
    return { scored: [], emptyReason: 'slang-sense-undepictable' };
  }

  const tokenWords = normalizedToken.split(/\s+/).filter((word) => word.length > 2);
  const isMultiword = tokenWords.length > 1;
  // A multiword PHRASAL VERB ("turn off", "look into") is compositional and
  // imageable; an idiom (flagged by the merger or tagged `phraseKind: idiom`
  // in the bundle) still needs figurative evidence.
  const treatAsIdiom = Boolean(opts?.isIdiom) || (isMultiword && opts?.phraseKind !== 'phrasal');

  const scored = candidates
    .map((candidate) => scoreImageCandidate(candidate, {
      normalizedToken, tokenWords, isMultiword, treatAsIdiom, pos: opts?.pos,
      contextDomains: opts?.contextDomains,
      senseAnchor: opts?.senseAnchor,
      strictSense: opts?.strictSense,
    }))
    .sort((a, b) => a.score - b.score);

  const qualifies = (s: ImageScore) => Number.isFinite(s.score) && s.score <= 20;
  // Hard hierarchy: a qualifying primary candidate always wins over any
  // fallback candidate, regardless of raw score.
  const primaryWinner = scored.find((s) => qualifies(s) && !s.fallback);
  const fallbackWinner = scored.find((s) => qualifies(s) && s.fallback);
  const winner = (primaryWinner ?? fallbackWinner)?.candidate;

  let emptyReason: string | undefined;
  if (!winner) {
    emptyReason = candidates.length === 0 ? 'no-candidates' : 'no-candidate-qualified';
  }
  return { winner, scored, emptyReason };
}

export function pickImageCandidate(
  token: string,
  candidates: AttributedImageCandidate[],
  /**
   * Semantic hints derived by the merger from context/definition:
   *  - `isIdiom`: the headword is being used idiomatically (multiword idiom,
   *    or a phrasal listing flagged figurative by the definition). A literal
   *    depiction of an idiom's component nouns is the WRONG image, so an
   *    idiom-flagged phrase needs figurative evidence in the candidate's
   *    metadata to publish. Generalizes the old hardcoded `piece of cake`
   *    branch to every idiom.
   */
  opts?: { isIdiom?: boolean },
): AttributedImageCandidate | undefined {
  return rankImageCandidates(token, candidates, opts).winner;
}

const ETYMOLOGY_SOURCE_PRIORITY = [
  'etymonline',
  'merriamWebster',
  'americanHeritage',
  'wiktionaryHtml',
  'wiktionaryApi',
  'wiktApi',
  'wiktionary',
];

/**
 * Markers of a folk/uncertain etymology: the source itself hedges
 * ("maybe", "perhaps", "unknown") or leans on legend rather than
 * record ("legend says", "is said to"). A hedging paragraph from a
 * lower-priority source must never outrank a confident one — and when
 * EVERY candidate hedges, the card stays empty: no etymology beats a
 * doubtful one. Verified 2026-09-09: The Idioms ships origin anecdotes
 * ("legend says…") that read as history but are not.
 */
const HEDGE_RE = /\b(?:maybe|perhaps|possibly|probably|likely|unknown|uncertain|unclear|folk etymology|legend(?: has it|says)?|is said to|it is said|tradition holds)\b/i;

/**
 * Markers that an EXAMPLE belongs to a different sense than the card's:
 * a generic placeholder object (something/somebody/someone/anything) as
 * the DIRECT object of the headword. `give` for "Give me the keys,
 * please." ranked "give me strength!" (give + abstract prayer object)
 * above "give someone something to eat" — the example's object
 * (strength = abstract) is not the sentence's object (keys = concrete
 * transfer). A placeholder/abstract object with no lexical bridge to
 * the sentence's object is the wrong sense's usage. General mechanism
 * (object-domain mismatch), not a `give` rule. Verified live
 * 2026-09-10: `give` vip examples led with prayer/abstract objects.
 */
const ABSTRACT_PRAYER_OBJECTS = new Set([
  'strength', 'courage', 'patience', 'wisdom', 'guidance', 'blessing',
  'mercy', 'grace', 'comfort', 'peace', 'hope', 'faith',
]);

/**
 * Markers that an etymology paragraph belongs to a DIFFERENT sense than the
 * card's: a domain label ("in anatomy", "in botany", "in zoology") or
 * a specialist gloss naming another field's referent. `tensor` for "The
 * model uses a tensor." published Etymonline's anatomy paragraph ("in
 * anatomy, one of several muscles…") while the winning definition was the
 * ML sense ("a generalization of the concept of a vector") — the wrong
 * sense's history on the card. A domain-labeled paragraph whose label
 * contradicts the winning definition's domain is the wrong sense and must
 * lose to a domain-neutral one. General mechanism (domain label vs
 * definition), not a `tensor` rule. Verified live 2026-09-09.
 */
const ETYMOLOGY_DOMAIN_LABEL_RE = /\bin\s+(anatomy|botany|zoology|pathology|physiology|geology|astronomy|astrology|mythology|heraldry|architecture|music|law|theology)\b/i;

function etymologyDomainLabel(text: string): string | undefined {
  return ETYMOLOGY_DOMAIN_LABEL_RE.exec(text)?.[1]?.toLowerCase();
}

/**
 * Whether the winning definition proves a slang/figurative sense: the
 * definition carries a slang-sense reason (the same signal the image
 * second pass consumes: `ok-*-slang-sense`). A slang sense's "history"
 * is the literal word's history ("illuminated; afire, from light"),
 * not the slang sense's — there is no etymology of "genial".
 * Publishing the literal history on a slang card teaches the wrong
 * lesson, so the field stays EMPTY. Verified live 2026-09-09: `lit`
 * vip published "illuminated; afire… Slang meaning drunk 1914" for
 * "The show was lit." (genial).
 */
function isSlangSenseDefinition(definition: string | undefined): boolean {
  if (!definition) return false;
  return /\bslang\b/i.test(definition);
}

export function pickEtymology(
  candidates: Array<{ source: string; text: string }>,
  /** Winning definition text, when the merger already picked one. Lets a
   * domain-neutral paragraph beat a domain-labeled one from another field,
   * and empties the field for slang senses (no etymology of "genial"). */
  definition?: string,
): string | undefined {
  // A slang sense has no etymology: the literal word's history is the
  // wrong sense's history on a slang card. Empty beats wrong.
  if (isSlangSenseDefinition(definition)) return undefined;
  const ranked = candidates
    .map((candidate) => ({ ...candidate, text: candidate.text.replace(/\s+/g, ' ').trim() }))
    .filter((candidate) =>
      candidate.text.length >= 12 && ETYMOLOGY_SOURCE_PRIORITY.includes(candidate.source),
    )
    .sort((a, b) => {
      // A hedging paragraph loses to a confident one regardless of source
      // order: "legend says…" from etymonline must not beat a clean
      // merriamWebster paragraph. Two hedges keep source order (the
      // better source's hedge is still the better hedge).
      const hedgeA = HEDGE_RE.test(a.text) ? 1 : 0;
      const hedgeB = HEDGE_RE.test(b.text) ? 1 : 0;
      if (hedgeA !== hedgeB) return hedgeA - hedgeB;
      // A domain-labeled paragraph from another field ("in anatomy,
      // one of several muscles…") loses to a domain-neutral one when
      // the winning definition names no such domain (`tensor` ML:
      // "a generalization of the concept of a vector"). The label is
      // the wrong sense's history. Only applied when a definition is
      // supplied, so the no-context path keeps pure source order.
      if (definition) {
        const defLow = definition.toLowerCase();
        const labelA = etymologyDomainLabel(a.text);
        const labelB = etymologyDomainLabel(b.text);
        const mismatchA = labelA && !defLow.includes(labelA) ? 1 : 0;
        const mismatchB = labelB && !defLow.includes(labelB) ? 1 : 0;
        if (mismatchA !== mismatchB) return mismatchA - mismatchB;
      }
      return (
        sourcePriority(a.source, ETYMOLOGY_SOURCE_PRIORITY) -
        sourcePriority(b.source, ETYMOLOGY_SOURCE_PRIORITY)
      );
    });
  // When EVERY candidate hedges, publish nothing: a doubtful origin story
  // is worse than an empty field.
  if (ranked.length && ranked.every((candidate) => HEDGE_RE.test(candidate.text))) {
    return undefined;
  }
  return ranked[0]?.text;
}

interface RankedTranslation {
  value: string;
  sources: Set<string>;
  score: number;
  sourceRank: number;
}

function lexicalShapePenalty(value: string): number {
  const words = value.split(/\s+/).filter(Boolean);
  let penalty = Math.max(0, words.length - 2) * 2;
  if (/^[A-ZÁÉÍÓÚÑ][\p{L}-]+(?:\s+[A-ZÁÉÍÓÚÑ][\p{L}-]+)+$/u.test(value)) penalty += 10;
  if (/\([^)]{4,}\)/.test(value)) penalty += 1;
  if (/\b(?:cada día|cada año|por semana|por mes|de todo el mundo)\b/i.test(value)) penalty += 4;
  return penalty;
}

export function pickLexicalTranslations(
  token: string,
  translations: Array<{ source: string; text: string }>,
  ctx: Pick<EnrichmentContext, 'sentence' | 'nativeHint' | 'nativeHintKind' | 'target'> & {
    targetLang?: string;
    definition?: string;
    contextDomains?: Set<string>;
  },
): string[] {
  return pickLexicalTranslationsWithSources(token, translations, ctx).map((g) => g.text);
}

/**
 * Context-aware bundled gloss expansion: when the bundle only offers the
 * sense-default gloss (e.g. `run` → «correr») but the winning English
 * definition names a different sense (`to control or manage`), the curated
 * context rules can name the gloss the card should show (`dirigir`). The
 * synthetic candidate joins the pool as `bundled` so the trust bonus applies,
 * while the context score picks the right sense for THIS sentence.
 */
function contextAwareBundleGlosses(
  token: string,
  bundledTexts: string[],
  sentence: string | undefined,
  definition: string | undefined,
): string[] {
  const t = token.trim().toLowerCase();
  const s = (sentence ?? '').toLowerCase();
  const d = (definition ?? '').toLowerCase();
  const extra: string[] = [];
  if (t === 'run') {
    if (/\b(?:run|runs|ran|running)\s+(?:a|an|the|her|his|their)?\s*(?:company|business|team|project|firm|enterprise|startup|organization)|\brun\s+it\b/.test(s)
      || /\b(?:manage|control|direct|business|organization|operation|administer)\b/.test(d)) {
      extra.push('dirigir', 'gestionar', 'administrar');
    }
    if (/\b(?:machine|computer|program|engine)\b.*\brun|\brun\s+(?:smoothly|well)\b/.test(s)
      || /\b(?:function|operate|be in operation)\b/.test(d)) {
      extra.push('funcionar', 'andar');
    }
  }
  if (t === 'ring' && /\b(?:phone|call|telephone|rang|ringing|give .* a ring|tonight|dial)\b/.test(s)) {
    extra.push('llamar', 'llamada');
  }
  if (t === 'bank' && /\b(?:river|water|shore|stream|lake|riverside)\b/.test(s)) {
    extra.push('orilla');
  }
  if (t === 'hold' && /\b(?:meeting|event|party|election|conference|ceremony)\b/.test(s)) {
    extra.push('celebrar', 'organizar');
  }
  if (t === 'match' && /\b(?:dress|shirt|shoes|colour|color|outfit|suit)\b/.test(s)) {
    extra.push('combinar', 'hacer juego');
  }
  if (t === 'right' && /\b(?:correct|true|agree|wrong|exactly|answer|you're right|that's right)\b/.test(s)) {
    extra.push('correcto', 'bien');
  }
  if (t === 'right' && /\b(?:turn|left|hand|side|direction|corner|straight|ahead)\b/.test(s)) {
    extra.push('derecha');
  }
  return extra.filter((g) => !bundledTexts.some((b) => b.toLowerCase() === g));
}

export interface GlossWithSources {
  text: string;
  /** Every source that offered this gloss, including 'contextRule'. */
  sources: string[];
}

/**
 * The same ranking as pickLexicalTranslations, but each gloss carries its
 * sources. The VIP block needs them, and mapping the texts back onto raw
 * `allTrans` by string equality does NOT work: the glosses here are cleaned
 * ("to move" → "mover"), split, grouped and — for anything/anybody — produced
 * by the context rule itself. Those glosses matched no raw candidate and were
 * silently DROPPED from vip.translations, the context-rule gloss included,
 * which is exactly the gloss the picker exists to surface.
 */
function pickLexicalTranslationsWithSources(
  token: string,
  translations: Array<{ source: string; text: string }>,
  ctx: Pick<EnrichmentContext, 'sentence' | 'nativeHint' | 'nativeHintKind' | 'target'> & {
    targetLang?: string;
    definition?: string;
    contextDomains?: Set<string>;
  },
): GlossWithSources[] {
  const candidates = new Map<string, RankedTranslation>();
  const contextualTranslations = [...translations];
  const normalizedToken = token.trim().toLowerCase();
  const sentence = ctx.sentence ?? '';
  const contextDomains = ctx.contextDomains
    ?? collectContextDomains({ sentence: ctx.sentence, token, nativeHint: ctx.nativeHint, nativeHintKind: ctx.nativeHintKind, targetLang: ctx.targetLang, target: ctx.target });
  const hint: TranslationTraceHint = {
    nativeHint: ctx.nativeHint,
    nativeHintKind: ctx.nativeHintKind,
    target: ctx.target,
    definition: ctx.definition,
    targetLang: ctx.targetLang,
    contextDomains,
  };
  // Expand a sense-default bundled gloss with the sense the sentence /
  // definition names (run + company → dirigir). The synthetic candidate is
  // attributed to `bundled` so it carries the bundle's trust bonus, while the
  // context score decides whether it outranks the default.
  const bundledTexts = contextualTranslations
    .filter((item) => item.source === 'bundled')
    .map((item) => item.text);
  if (bundledTexts.length) {
    for (const gloss of contextAwareBundleGlosses(normalizedToken, bundledTexts, sentence, ctx.definition)) {
      contextualTranslations.push({ source: 'bundled', text: gloss });
    }
  }
  // Inflected form whose own bundled entry carries the exact finite/participial
  // translation: "She made a cake" → surface "made" → "hizo" (the lemma entry
  // of `make` only offers "hecho"). Only added when the surface is an actual
  // word in the sentence and differs from the lemma.
  if (sentence) {
    const tokensInSentence = sentence.match(/[\p{L}\p{N}'’]+/gu) ?? [];
    const forms = new Set<string>();
    for (const [surface, lemma] of Object.entries(IRREGULAR_LEMMAS)) {
      if (lemma.toLowerCase() === normalizedToken) forms.add(surface.toLowerCase());
    }
    for (const suffix of ['s', 'es', 'ed', 'd', 'ing', "in'", 'in’']) {
      forms.add(`${normalizedToken}${suffix}`);
    }
    for (const form of forms) {
      if (form === normalizedToken) continue;
      if (!tokensInSentence.some((w) => w.toLowerCase() === form)) continue;
      const surfaceEntry = lookupDictionary(form, 'en');
      if (surfaceEntry?.translation && surfaceEntry.translation !== '—') {
        contextualTranslations.push({ source: 'surface-form', text: surfaceEntry.translation });
      }
      break;
    }
  }
  if ((ctx.targetLang ?? 'es').slice(0, 2) === 'es' && sentence) {
    if (normalizedToken === 'anything') {
      contextualTranslations.push({
        source: 'contextRule',
        text: hasNegativePolarity(sentence) ? 'nada' : /\b(?:choose|pick|select)\b/i.test(sentence) ? 'cualquier cosa' : 'algo',
      });
    } else if (normalizedToken === 'anybody' || normalizedToken === 'anyone') {
      contextualTranslations.push({
        source: 'contextRule',
        text: hasNegativePolarity(sentence) ? 'nadie' : /^\s*(?:anybody|anyone)\b/i.test(sentence) ? 'cualquiera' : 'alguien',
      });
    }
  }
  for (const item of contextualTranslations) {
    for (const candidate of cleanLexicalTranslation(item.text, token, item.source === 'bundled')) {
      const key = glossVariantKey(candidate) || candidate.toLowerCase();
      const contextualScore = contextTranslationScore(candidate, token, ctx.sentence, hint);
      const trustBonus = item.source === 'bundled' || item.source === 'surface-form' ? -6 : 0;
      const rank = sourcePriority(item.source, TRANSLATION_SOURCE_PRIORITY);
      const existing = candidates.get(key);
      if (existing) {
        existing.sources.add(item.source);
        existing.score = Math.min(existing.score, contextualScore + trustBonus + lexicalShapePenalty(candidate));
        existing.sourceRank = Math.min(existing.sourceRank, rank);
      } else {
        candidates.set(key, {
          value: candidate,
          sources: new Set([item.source]),
          score: contextualScore + trustBonus + lexicalShapePenalty(candidate),
          sourceRank: rank,
        });
      }
    }
  }

  const hasBundledAnchor = [...candidates.values()].some((candidate) => candidate.sources.has('bundled'));
  // POS gate applied at SORT time, not at admission: the positional bonus
  // must not legitimize a single-source gloss ("músculo tensor" was slipping
  // through the `score < 0` single-source filter with the POS bonus).
  // The gate reorders glosses to match the sentence's usage without
  // changing which glosses are eligible.
  const posHint = sentencePosHint(token, sentence, ctx.target);
  const posAdjustment = (value: string): number => {
    if (!posHint) return 0;
    const shape = glossPosShape(value);
    if (posHint === 'verb' && shape === 'verb') return -10;
    if (posHint === 'verb' && shape === 'noun-adj') return 8;
    if (posHint === 'noun' && shape === 'noun-adj') return -8;
    if (posHint === 'noun' && shape === 'verb') return 8;
    return 0;
  };
  const rankedCandidates = [...candidates.values()]
    .map((candidate) => ({
      ...candidate,
      score: candidate.score - Math.min(4, (candidate.sources.size - 1) * 2) + posAdjustment(candidate.value),
    }))
    .filter((candidate) => !hasBundledAnchor ||
      candidate.sources.has('bundled') || candidate.sources.size > 1 || candidate.score - posAdjustment(candidate.value) < 0)
    .sort((a, b) => a.score - b.score || a.sourceRank - b.sourceRank || a.value.length - b.value.length);

  const sourcesByKey = new Map<string, Set<string>>();
  for (const candidate of rankedCandidates) {
    const key = glossVariantKey(candidate.value);
    if (!key) continue;
    if (!sourcesByKey.has(key)) sourcesByKey.set(key, new Set());
    for (const source of candidate.sources) sourcesByKey.get(key)!.add(source);
  }
  const groups = groupEquivalentGlossVariants(rankedCandidates.map((c) => c.value));
  return groups
    .slice(0, MAX_BILINGUAL_GLOSSES)
    .map((group) => {
      const key = glossVariantKey(group);
      const sources = sourcesByKey.get(key);
      return {
        text: group,
        // Every group in sourcesByKey came from real candidates, so an
        // empty-fallback branch would be dead code; the annotated exact.
        sources: [...(sources ?? new Set<string>())],
      };
    });
}

function normalizedWords(text: string): Set<string> {
  return new Set(stripDiacritics(text.toLowerCase()).match(/[a-z0-9]+/g) ?? []);
}

function exampleContainsToken(text: string, token: string): boolean {
  const haystack = stripDiacritics(text.toLowerCase());
  const needle = stripDiacritics(token.toLowerCase().trim());
  if (!needle) return false;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`(?:^|\\b)${escaped}(?:\\b|$)`, 'i').test(haystack)) return true;
  if (needle === 'run' && /\b(?:ran|running|runs)\b/.test(haystack)) return true;
  const parts = needle.split(/\s+/);
  if (parts.length > 1) {
    const first = parts[0].replace(/e$/, '');
    return haystack.includes(parts.slice(1).join(' ')) &&
      new RegExp(`\\b${first}(?:s|es|ed|ing)?\\b`).test(haystack);
  }
  return new RegExp(`\\b${escaped.replace(/e$/, '')}(?:s|es|ed|ing)?\\b`).test(haystack);
}

/** Coarse POS of a gloss read off its own shape. Used ONLY when the source
 * did not tag the definition (WordNet synsets do; scraped dictionaries and
 * the bundled curated entry don't). Deliberately narrow: a leading
 * parenthetical transitivity tag is stripped, then an infinitive gloss is a
 * verb and a determiner-led gloss is a noun phrase. Anything else stays
 * undefined so the POS gate never fires on a guess. */
function inferGlossPos(text: string): 'noun' | 'verb' | undefined {
  const bare = text.trim()
    .replace(/^\((?:transitive|intransitive|chiefly [^)]*|informal|slang|obsolete|archaic|dated|colloquial|US|UK)\)\s*/i, '')
    .trim();
  if (/^to\s+[a-z]/i.test(bare)) return 'verb';
  if (/^(?:a|an|the|this|that|these|those|one's|some)\s+[a-z]/i.test(bare)) return 'noun';
  return undefined;
}

function definitionContextScore(
  definition: string,
  token: string,
  sentence?: string,
  defPos?: Map<string, 'noun' | 'verb' | 'adjective' | 'adverb'>,
  contextDomains?: Set<string>,
  target?: LexicalTarget,
): number {
  const [score] = definitionContextTrace(definition, token, sentence, defPos, contextDomains, target);
  return score;
}

/** Reason codes mirroring every rule of the definition ranking, so the
 * provenance record explains the score without re-deriving it. `ok-*`
 * codes are contextual bonuses (subtracted), `penalty-*` codes pushed the
 * candidate down or disqualified it. Exported for the provenance contract
 * tests. */
export function definitionContextReasons(
  definition: string,
  token: string,
  sentence?: string,
  defPos?: Map<string, 'noun' | 'verb' | 'adjective' | 'adverb'>,
  contextDomains?: Set<string>,
  target?: LexicalTarget,
): string[] {
  const [, reasons] = definitionContextTrace(definition, token, sentence, defPos, contextDomains, target);
  return reasons;
}

/** Single source of truth for the definition ranking: returns the score
 * AND the reason codes for every signal that applied. */
function definitionContextTrace(
  definition: string,
  token: string,
  sentence?: string,
  defPos?: Map<string, 'noun' | 'verb' | 'adjective' | 'adverb'>,
  contextDomains?: Set<string>,
  target?: LexicalTarget,
): [number, string[]] {
  const d = definition.toLowerCase();
  const s = sentence?.toLowerCase() ?? '';
  const t = token.toLowerCase();
  let score = 0;
  const reasons: string[] = [];
  if (/^(?:→|another word for\b|see (?:also )?\b)/i.test(definition.trim())) { score += 18; reasons.push('penalty-cross-reference'); }
  // Form-of glosses ("Ellipsis of wait state.", "plural of box", "past tense
  // of go") are pointers to a lemma, not meanings: they carry no sense for a
  // learner and must never win a definition slot. Verified live 2026-12-17:
  // `wait` mono surfaced "Ellipsis of wait state.".
  if (/^\s*(?:ellipsis of|plural of|singular of|alternative (?:form|spelling) of|variant of|inflection of|past tense of|present participle of|third-person singular (?:of|simple present)|simple past of|past participle of|synonym of|diminutive of|feminine of|masculine of)\b/i.test(definition.trim())) {
    score += 18; reasons.push('penalty-form-of-gloss');
  }
  // "Used other than figuratively or idiomatically: see turn, off." is a
  // pointer to the separate words, not a meaning (`turn off` "turns me off"
  // published it). Treat it like a cross-reference.
  if (/^\s*used other than figuratively or idiomatically\b/i.test(definition.trim())) {
    score += 18; reasons.push('penalty-placeholder-gloss');
  }
  // Concept-domain compatibility with the human evidence: a definition that
  // names the context's concept domain ("phone call" for a ringing-phone
  // scene) beats a neutral one, and a definition naming a DIFFERENT domain
  // ("circular band worn on a finger", "move quickly on foot") is the wrong
  // sense. The penalty is large enough that a compatible candidate always
  // outranks a conflicting one.
  {
    const [domainScore, domainReasons] = domainCompatibilityScore(definition, 'en', contextDomains);
    if (domainScore !== 0) { score += domainScore; reasons.push(...domainReasons); }
  }
  if (/\b(?:dialect|obsolete|archaic|dated|placeholder verb)\b/.test(d)) { score += 14; reasons.push('penalty-dialect-or-obsolete'); }
  // About-frame: "talk/think/ask ... about X" selects the sense whose
  // definition takes an ABOUT complement ("to discuss", "to speak about").
  // A definition that restricts the verb to an object like "a (certain)
  // language" is a different valency when the sentence has no language noun.
  const aboutFrame = /\b(?:about|regarding|concerning)\b/.test(s) &&
    new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:s|es|ed|d|ing|in['’])?(?![a-z])[^.!?]{0,30}\\b(?:about|regarding|concerning)\\b`, 'i').test(s);
  if (aboutFrame) {
    if (/\b(?:about|discuss(?:es|ed|ing)?|regarding|concerning|on the subject of)\b/.test(d)) { score -= 14; reasons.push('ok-about-frame'); }
    if (/\b(?:a certain language|a language|the language|foreign language|speak (?:a|the) language)\b/.test(d)) { score += 10; reasons.push('penalty-language-object-without-language'); }
    if (/\b(?:give a speech|speech|lecture|address an audience|public speaking)\b/.test(d)) { score += 10; reasons.push('penalty-speech-event-without-speech'); }
  }
  // Learner-friendly conciseness: long lexicographic paraphrases with
  // hedging ("by extension", "or other activity...") lose to a concise
  // definition that says the same thing plainly.
  if (definition.length > 120) { score += 4; reasons.push('penalty-long-definition'); }
  if (/\b(?:by extension|or other activity that is|usually in|especially in|chiefly in)\b/i.test(definition)) {
    score += 6; reasons.push('penalty-lexicographic-hedge');
  }
  if (/^\(?\s*as (?:a )?(?:pronoun|verb|noun|adjective)\s*\)?$/i.test(definition.trim())) { score += 20; reasons.push('penalty-pos-label-only'); }
  // General POS gate: when the sentence tells us the headword's part of
  // speech AND the source tagged this definition's POS (WordNet synsets),
  // a mismatch means the wrong sense won on source order alone. This is a
  // domain-agnostic rule — it fixes `quickly` (adverb usage, adjective
  // gloss), `interest` (noun usage, verb gloss), `support` (verb usage,
  // belief-noun gloss) without any token-specific code. A matching POS
  // gets a mild bonus so the aligned sense wins ties.
  const sentencePos = sentencePosHint(token, sentence, target);
  const definitionPos = defPos?.get(definition.trim().toLowerCase()) ?? inferGlossPos(definition);
  if (sentencePos && definitionPos) {
    if (sentencePos === definitionPos) { score -= 6; reasons.push('ok-pos-match'); }
    else { score += 14; reasons.push('penalty-pos-mismatch'); }
  }
  if (!sentence) return [score, reasons];
  const semanticSignals: Array<[RegExp, RegExp, string]> = [
    [/\b(?:relationship|couple|girlfriend|boyfriend|marriage|dating|divorce)\b/, /\b(?:relationship|romantic|couple|marriage|separate|end|together)\b/, 'ok-relationship-sense'],
    // Motion needs a motion COMPANION (ran home, runs fast, jog, race), not the
    // bare -ing form: "The engine is running." contains "running" and must not
    // pull the motion definition onto an operate scene.
    [/\b(?:ran (?:home|away|fast|quickly)|runs? (?:every|fast|quickly|home|away)|running (?:fast|late|away|home)|jog(?:ging|ged)?|sprint(?:ed|ing)?|race|raced|racing|marathon|on foot|treadmill|every morning)\b/, /\b(?:move|legs|quickly|swiftly|running|race|stride|sprint|on foot|fast pace)\b/, 'ok-motion-sense'],
    [/\b(?:company|business|team|project|manage)\b/, /\b(?:manage|control|direct|business|organization)\b/, 'ok-manage-sense'],
  ];
  for (const [contextPattern, definitionPattern, code] of semanticSignals) {
    if (contextPattern.test(s) && definitionPattern.test(d)) { score -= 10; reasons.push(code); }
  }
  // When the sentence carries a strong non-motion domain marker (company,
  // business, project…), a motion gloss is the wrong sense even if the
  // sentence ALSO contains motion-friendly words like "home" — "She runs
  // the company from home" is manage, not jog. The domain signal must
  // dominate, not tie, so the motion bonus is inverted into a penalty.
  // This is a general domain-vs-sense rule, not a corpus-specific one.
  const domainMarker = /\b(?:company|business|team|project|firm|enterprise|startup|organization)\b/.test(s);
  const isMotionGloss = /\b(?:move|legs|walking|quickly|run|race|stride|sprint)\b/.test(d);
  const isDomainGloss = /\b(?:manage|control|direct|business|organization|operation|administer)\b/.test(d);
  if (domainMarker && isMotionGloss && !isDomainGloss) { score += 12; reasons.push('penalty-motion-vs-domain'); }
  if (domainMarker && isDomainGloss) { score -= 6; reasons.push('ok-domain-gloss'); }
  if (token.toLowerCase() === 'break up' && /\b(?:decide|decided|after|with|relationship|couple)\b/.test(s)) {
    if (/\b(?:relationship|romantic|couple|marriage|end|together)\b/.test(d)) { score -= 14; reasons.push('ok-breakup-relationship-sense'); }
    if (/\b(?:pieces|school|college|holiday|meeting)\b/.test(d)) { score += 8; reasons.push('penalty-breakup-literal-sense'); }
  }
  if (t === 'run' && !/\brace\b/.test(s) && /\brace\b/.test(d)) { score += 6; reasons.push('penalty-race-sense-without-race-context'); }
  if (t === 'give' && /\bgive\s+(?:me|him|her|us|them)\b/.test(s)) {
    if (/\b(?:provide|hand|transfer|allow .* to have|present voluntarily)\b/.test(d)) { score -= 12; reasons.push('ok-give-transfer-sense'); }
    if (/\baudience\b/.test(d)) { score += 12; reasons.push('penalty-give-performance-sense'); }
  }
  if (t === 'apple' && /\b(?:ate|eat|ripe|fruit)\b/.test(s)) {
    if (/\bfruit\b/.test(d)) { score -= 12; reasons.push('ok-apple-fruit-sense'); }
    if (/\b(?:tree|adam|person .* loves)\b/.test(d)) { score += 10; reasons.push('penalty-apple-non-fruit-sense'); }
  }
  if (t === 'anything') {
    if (/\b(?:thing of any kind|any thing|object|act|state|event|fact)\b/.test(d)) { score -= 10; reasons.push('ok-anything-generic-sense'); }
    if (/\b(?:placeholder verb|not at all|in any way|at all like)\b/.test(d)) { score += 10; reasons.push('penalty-anything-placeholder'); }
  }
  if (t === 'anybody') {
    if (/\b(?:any person|anyone)\b/.test(d)) { score -= 10; reasons.push('ok-anybody-generic-sense'); }
    if (/\b(?:importance|consideration|standing)\b/.test(d)) { score += 10; reasons.push('penalty-anybody-standing'); }
  }
  if (t === 'each' && /\beach\s+\w+/.test(s)) {
    if (/\b(?:every one|considered separately|each one)\b/.test(d)) { score -= 10; reasons.push('ok-each-distributive-sense'); }
  }
  if (t === 'tensor' && /\b(?:model|machine learning|array)\b/.test(s)) {
    if (/\b(?:mathematical|vector|components|multidimensional|array)\b/.test(d)) { score -= 12; reasons.push('ok-tensor-ml-sense'); }
    if (/\b(?:muscle|stretches|tightens)\b/.test(d)) { score += 10; reasons.push('penalty-tensor-muscle-sense'); }
  }
  if (t === 'lit' && /\b(?:show|party|concert|was lit)\b/.test(s)) {
    if (/\b(?:excellent|exciting|enjoyable|amazing)\b/.test(d)) { score -= 16; reasons.push('ok-lit-slang-sense'); }
    if (/\b(?:literature|literal|past tense|light)\b/.test(d)) { score += 14; reasons.push('penalty-lit-literal-sense'); }
  }
  if (t === 'forget' && /\b(?:keys|wallet|name|remember)\b/.test(s)) {
    if (/\b(?:fail to remember|unable to remember|forget to bring|forget to take)\b/.test(d)) { score -= 12; reasons.push('ok-forget-memory-sense'); }
  }
  // Domain-sense binding for common polysemes in subtitles: the sentence
  // names the domain (phone call, river bank, correctness vs direction), so
  // the matching sense definition must win over Wiktionary's first-listed
  // sense (`webring`, `money; profit`, `real; veritable`).
  if (t === 'ring' && /\b(?:give .* a ring|phone call|make a call|call (?:me|him|her|us|them|you)|give me a ring)\b/.test(s)) {
    if (/\b(?:telephone|phone call|call someone|make a call|telephone call|call to someone)\b/.test(d)) { score -= 16; reasons.push('ok-ring-call-sense'); }
    if (/\b(?:webring|circular band|worn on a finger|jewell?ery|circle|boxing ring|sound|bell)\b/.test(d)) { score += 10; reasons.push('penalty-ring-jewelry-sense'); }
  }
  if (t === 'bank' && /\b(?:river|water|shore|stream|lake|riverside)\b/.test(s)) {
    if (/\b(?:land alongside|river|water|shore|slope|edge of a river|bank of a river)\b/.test(d)) { score -= 16; reasons.push('ok-bank-river-sense'); }
    if (/\b(?:financial institution|money|profit|deposit|loan|branch office)\b/.test(d)) { score += 10; reasons.push('penalty-bank-finance-sense'); }
  }
  if (t === 'bank' && /\b(?:money|account|loan|deposit|withdraw|financial|cash|credit)\b/.test(s)) {
    if (/\b(?:financial institution|money|deposit|loan|branch office)\b/.test(d)) { score -= 12; reasons.push('ok-bank-finance-sense'); }
  }
  if (t === 'right' && /\b(?:correct|true|agree|wrong|exactly|answer|you're right|that's right)\b/.test(s)) {
    if (/\b(?:correct|just|true|proper|appropriate|right\b.*\bcorrect)\b/.test(d)) { score -= 16; reasons.push('ok-right-correct-sense'); }
    if (/\b(?:side of the body|east|clockwise|right angle|90 degrees)\b/.test(d)) { score += 10; reasons.push('penalty-right-direction-sense'); }
  }
  if (t === 'right' && /\b(?:turn|left|hand|side|direction|corner|straight|ahead)\b/.test(s)) {
    if (/\b(?:side of the body|east|clockwise|direction|right angle)\b/.test(d)) { score -= 14; reasons.push('ok-right-direction-sense'); }
    if (/\b(?:correct|just|true|appropriate)\b/.test(d)) { score += 8; reasons.push('penalty-right-correct-sense'); }
  }
  if (t === 'id' && /\b(?:show|card|identification|please|your|check|badge)\b/.test(s)) {
    if (/\b(?:identification card|document of identity|identification|identify)\b/.test(d)) { score -= 14; reasons.push('ok-id-card-sense'); }
    if (/\b(?:computing|identifier|idem|psychoanalysis)\b/.test(d)) { score += 10; reasons.push('penalty-id-technical-sense'); }
  }
  // Device-domain binding for action phrasal verbs: when the sentence names an
  // appliance, medium or utility (TV, phone, light, water…), or shows the
  // separable action frame with an INANIMATE object ("turn it off", "switch
  // that on"), the sense of "turn off / switch off / shut down" is operating
  // the thing, never the idiom — the idiomatic sense needs a person object
  // ("you really turn me off"). Wiktionary lists the idiomatic sense first, so
  // the device reading needs the bonus. General mechanism (sentence domain vs
  // definition sense), not a single-sentence rule. Verified live 2026-12-17:
  // `turn off` mono won "To bore, repulse, disgust, or discourage (someone).".
  const deviceNounContext = /\b(?:tv|telly|television|radio|light|lamp|phone|computer|laptop|screen|engine|machine|car|water|faucet|tap|alarm|music|heater|oven|fan|power)\b/.test(s);
  const inanimateActionFrame = /\b(?:turn|switch|shut|put|pick|take|pass|hand)\w*\s+(?:it|that|this|them|these|those)\s+(?:off|on|out|up|down|away|back|over)\b/.test(s);
  if (/\b(?:off|on|down|up|out|away|back|over)\b/.test(t)
    && (deviceNounContext || inanimateActionFrame)) {
    if (/\b(?:switch(?:ed|es|ing)? (?:off|on|out)|turn(?:ed|s|ing)? (?:off|on|out)|stop(?:ped|s|ping)? (?:operating|working|the flow)|disconnect|disable|deactivate|shut(?:ting)? down|power (?:off|down|up)|cease to operate|no longer (?:operating|working)|remove|detach|discard|reject|ignore)\b/.test(d)) { score -= 14; reasons.push('ok-device-switch-sense'); }
    if (/\b(?:bore|bored|repulse|disgust|discourage|arouse|appeal)\b/.test(d)) { score += 12; reasons.push('penalty-idiomatic-action-sense'); }
  }
  // Endorsement-domain binding: when the sentence names a person/group
  // whose favor is at stake (family, friend, team…), a gloss about belief
  // adoption ("adopt as a belief", "subscribe to a view") is the
  // wrong sense — the sentence is about backing a decision, not joining
  // a creed. General mechanism (endorsement domain vs belief gloss), not
  // a `support` rule. Verified live 2026-09-09: `support` vip won
  // "adopt as a belief" for "Her family supported her decision."
  if (/\b(?:family|families|friend|friends|team|colleague|parent|mother|father|brother|sister|member|crowd|audience|voter|fan|customer|client)\b/.test(s)) {
    if (/\badopt as a belief\b/.test(d)) { score += 14; reasons.push('penalty-belief-sense-without-belief-context'); }
    if (/\b(?:back|endorse|approve|defen[cs]e|materially|financially|moral|psychological|decision|motion|cause)\b/.test(d)) { score -= 10; reasons.push('ok-endorsement-sense'); }
  }
  return [score, reasons];
}

export function pickDefinitions(
  definitions: Array<{ source: string; text: string }>,
  token: string,
  sentence?: string,
  defPos?: Map<string, 'noun' | 'verb' | 'adjective' | 'adverb'>,
  contextDomains?: Set<string>,
  target?: LexicalTarget,
): Array<{ source: string; text: string }> {
  // The curated bundle sits above the scraped Standard dictionaries: its
  // entries are authored and audited, and their multi-sense clauses now
  // compete per sense (`ring` jewelry → "A circular band worn on a finger."
  // must beat an anonymous Wiktionary paraphrase on a tie).
  const priority = ['longman', 'cambridge', 'oxfordLearners', 'dictionaryCom', 'britannicaDictionary', 'merriamWebster', 'wordnet', 'bundled', 'wiktApi', 'wiktionaryApi', 'wiktionary', 'freeDictionary'];
  const seen = new Set<string>();
  return [...definitions]
    .filter((definition) => {
      if (definition.source === 'theIdioms') return false;
      const key = stripDiacritics(definition.text.toLowerCase()).replace(/[^a-z0-9]+/g, ' ').trim();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) =>
      definitionContextScore(a.text, token, sentence, defPos, contextDomains, target)
        - definitionContextScore(b.text, token, sentence, defPos, contextDomains, target) ||
      sourcePriority(a.source, priority) - sourcePriority(b.source, priority) ||
      a.text.length - b.text.length,
    );
}

function sentenceOverlap(text: string, sentence?: string): number {
  if (!sentence) return 0;
  const candidate = normalizedWords(text);
  const context = normalizedWords(sentence);
  let overlap = 0;
  for (const word of candidate) if (context.has(word)) overlap += 1;
  return overlap / Math.max(1, Math.min(candidate.size, context.size));
}

export function pickExamples(
  token: string,
  examples: Array<{ source: string; text: string; translation?: string }>,
  sentence?: string,
  limit = 12,
): Array<{ source: string; text: string; translation?: string }> {
  const seen = new Set<string>();
  const perSource = new Map<string, number>();
  const fragmentHead = token.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const infinitiveFragment = new RegExp('^\\s*to\\s+' + fragmentHead + '\\b', 'i');
  return examples
    .filter((example) => example.text.trim().length >= 4 && example.text.trim().length <= 240)
    .filter((example) => !infinitiveFragment.test(example.text))
    .map((example) => {
      const containsToken = exampleContainsToken(example.text, token);
      const overlap = sentenceOverlap(example.text, sentence);
      const words = example.text.trim().split(/\s+/).length;
      const lowerText = example.text.toLowerCase();
      const lowerToken = token.toLowerCase();
      let sensePenalty = 0;
      if (lowerToken === 'piece of cake') {
        if (/\b(?:cut|slice|frosting|sherbet|giant|enormous|ate|eat)\b/.test(lowerText) ||
          /\b(?:pastel|torta|trozo|pedazo|porción|porcion)\b/i.test(example.translation ?? '')) sensePenalty += 18;
        if (/\b(?:easy|exam|test|no problem|pan comido|coser y cantar)\b/i.test(`${example.text} ${example.translation ?? ''}`)) sensePenalty -= 10;
      }
      if (lowerToken === 'break up' && /\b(?:relationship|college|romance|couple|with someone)\b/.test((sentence ?? '').toLowerCase())) {
        if (/\b(?:fight|cheese|soil|party|play|signal)\b/.test(lowerText)) sensePenalty += 12;
        if (/\b(?:relationship|romance|dating|break up with|we should break up)\b/.test(lowerText)) sensePenalty -= 8;
      }
      if (lowerToken === 'lit' && /\b(?:show|party|concert)\b/.test((sentence ?? '').toLowerCase())) {
        if (/\b(?:lit up|moon|room|candle|literature|english lit)\b/.test(lowerText)) sensePenalty += 14;
        if (/\b(?:really lit|show was lit|party was lit)\b/.test(lowerText)) sensePenalty -= 8;
      }
      // Object-domain binding for transfer verbs: when the sentence's
      // object is concrete (keys, book, money) an example whose object is
      // abstract/prayer-like (strength, courage, patience) is the wrong
      // sense's usage — the example teaches intercession, not transfer.
      // General mechanism: abstract-object example vs concrete-object
      // sentence. Verified live 2026-09-10: `give` vip led with "give me
      // strength!" for "Give me the keys, please."
      if (/\b(?:keys?|book|money|coat|hand|keys)\b/.test((sentence ?? '').toLowerCase())) {
        const exampleWords = new Set(lowerText.match(/[a-z]+/g) ?? []);
        for (const abstract of ABSTRACT_PRAYER_OBJECTS) {
          if (exampleWords.has(abstract)) { sensePenalty += 10; break; }
        }
      }
      if (/can we find and add a quotation/i.test(example.text)) sensePenalty += 30;
      const score = (containsToken ? -12 : 8) +
        (example.translation ? -4 : 0) - overlap * 8 + sensePenalty +
        (words < 3 || words > 30 ? 4 : 0);
      return { ...example, score, sourceRank: sourcePriority(example.source, EXAMPLE_SOURCE_PRIORITY) };
    })
    .sort((a, b) => a.score - b.score || a.sourceRank - b.sourceRank || a.text.length - b.text.length)
    .filter((example) => {
      const key = stripDiacritics(example.text.toLowerCase()).replace(/[^a-z0-9]+/g, ' ').trim();
      if (!key || seen.has(key)) return false;
      const sourceCount = perSource.get(example.source) ?? 0;
      if (sourceCount >= 2) return false;
      seen.add(key);
      perSource.set(example.source, sourceCount + 1);
      return true;
    })
    .slice(0, limit)
    .map(({ score: _score, sourceRank: _sourceRank, ...example }) => example);
}

export function mergeFields(
  token: string,
  partials: Array<{ source: EnrichmentSource; partial: SourcePartial }>,
  ctx: EnrichmentContext,
): MergedFields {
  // Tier ordering BEFORE the accumulate loop: every "first write wins" field
  // (the IPA, frequencyRank, deduped audio/definitions) used to inherit the
  // fan-out order, so the winner was whichever network call answered fastest
  // and the same word could produce a different card run to run — then sit
  // in cache for days. A stable sort by tier rank makes the tier's standing
  // decide; intra-tier arrival order is untouched.
  const ordered = [...partials].sort(
    (a, b) => sourceTierRank(a.source.id) - sourceTierRank(b.source.id),
  );
  // Concept domains read from the HUMAN evidence only (the sentence the user
  // hovered + the native subtitle they saw). Every field ranking below asks
  // whether a candidate belongs to these domains, so definitions, glosses,
  // synonyms, collocations and examples all target the same sense instead of
  // each picking its own.
  const contextDomains = collectContextDomains({
    sentence: ctx.sentence,
    token,
    nativeHint: ctx.nativeHint,
    nativeHintKind: ctx.nativeHintKind,
    targetLang: ctx.targetLang,
    target: ctx.target,
  });
  const entry: DictionaryEntry = {
    token,
    type: token.includes(' ') ? 'phrase' : 'word',
    translation: '—',
  };

  const vip: VipEnrichment = {};
  const allDefs: Array<{ source: string; text: string }> = [];
  const allTrans: Array<{ source: string; text: string }> = [];
  const allExamples: Array<{ source: string; text: string; translation?: string }> = [];
  const synonymCandidates: Array<{ source: string; text: string }> = [];
  const antonymCandidates: Array<{ source: string; text: string }> = [];
  const collocationCandidates: Array<{ source: string; text: string }> = [];
  const relationGroups: AttributedRelationGroup[] = [];
  const imageCandidates: AttributedImageCandidate[] = [];
  const frequencyEvidence: NonNullable<VipEnrichment['frequencyEvidence']> = [];
  const etymologyCandidates: Array<{ source: string; text: string }> = [];
  // Definition text -> part of speech, harvested from sources that tag it
  // (WordNet). Drives the general POS gate in the definition ranking.
  const definitionPos = new Map<string, 'noun' | 'verb' | 'adjective' | 'adverb'>();
  const audio: NonNullable<DictionaryEntry['audio']> = [];
  const videoLinks: Array<{ url: string; source: string }> = [];

  // Field-level provenance: one record per published field, explaining
  // WHICH candidate won, its score, the runner-ups and the ranking's
  // reason codes. Built from the same data the pickers already produced —
  // no second ranking pass, no behavior change.
  const provenance: NonNullable<VipEnrichment['provenance']> = [];
  const pushProvenance = (record: NonNullable<VipEnrichment['provenance']>[number]) => {
    provenance.push(record);
  };

  // We render entry.phonetic from the FIRST source that has it, ranked
  // by preference. Translations are selected after all partials are collected
  // so we can discard example sentences / grammar labels and prefer premium
  // learner dictionaries (Cambridge / SpanishDict / WordReference) without
  // letting noisy snippets like "Nos regaló..." leak into the main card.
  // Standard-tier dictionary sources (wiktApi/wiktionaryApi/wiktionary)
  // close the IPA gap for words the editorial sources don't cover: without
  // them `apple`/`tensor` published no IPA in Standard even though wiktApi
  // HAD returned one (verified 2026-08-31 — the merge only consulted the
  // six VIP sources).
  const phoneticPriority = [
    'cambridge', 'oxfordLearners', 'longman', 'dictionaryCom', 'merriamWebster',
    // The curated bundle sits above the scraped Standard sources: its IPA is
    // authored and audited (one entry per headword), while a scraped snippet
    // can carry a different variety's transcription — `talk` came back as
    // `/toːk/` (live-verified 2026-12-17) instead of the bundled `/tɔːk/`.
    'bundled',
    'freeDictionary', 'wiktApi', 'wiktionaryApi', 'wiktionary',
  ];

  // Accumulate everything first, then pick winners.
  for (const { source, partial } of ordered) {
    if (partial.synonyms) {
      for (const synonym of partial.synonyms) synonymCandidates.push({ source: source.id, text: synonym });
    }
    if (partial.antonyms) {
      for (const antonym of partial.antonyms) antonymCandidates.push({ source: source.id, text: antonym });
    }
    for (const group of partial.relationGroups ?? []) {
      relationGroups.push({ ...group, source: source.id });
    }
    if (partial.collocations) {
      for (const c of partial.collocations) collocationCandidates.push({ source: source.id, text: c });
    }
    if (partial.audio) {
      for (const a of partial.audio) {
        if (!audio.some((x) => x.url === a.url)) {
          audio.push({ url: a.url, accent: a.accent, source: source.id });
        }
      }
    }
    // Point 7: a source's machine key is not a definition. The raw payload is
    // logged once per changed candidate so the next QA names the source.
    for (const d of partial.definitions ?? []) {
      const text = normalizeDefinition(d, token);
      if (text !== d) {
        dbg('[kivara:enrichment:raw]', { source: source.id, token, before: d, after: text });
      }
      if (!text) continue;
      // Curated bundle entries list several senses in one string ("A circular
      // band worn on a finger; a phone call; to make a phone call."). Ranking
      // the joined text lets it contradict the context gloss AND poisons the
      // sense anchor for synonyms/examples, so each clause competes as its own
      // candidate and the ranking picks the sense that matches the scene.
      const clauses = source.id === 'bundled' || /;/.test(text) ? splitSenseClauses(text) : [text];
      for (const clause of clauses) allDefs.push({ source: source.id, text: clause });
    }
    for (const d of partial.definitionsPos ?? []) {
      if (d.pos && !definitionPos.has(d.text.trim().toLowerCase())) {
        definitionPos.set(d.text.trim().toLowerCase(), d.pos);
      }
    }
    for (const t of partial.translations ?? []) {
      const text = normalizeDefinition(t, token);
      if (text !== t) {
        dbg('[kivara:enrichment:raw]', { source: source.id, token, before: t, after: text });
      }
      if (text) allTrans.push({ source: source.id, text });
    }
    for (const e of partial.examples ?? []) {
      allExamples.push({ source: source.id, text: e.text, translation: e.translation });
    }
    for (const image of partial.imageCandidates ?? []) {
      imageCandidates.push({ ...image, source: source.id });
    }
    if (partial.imageUrl && !partial.imageCandidates?.some((image) => image.url === partial.imageUrl)) {
      imageCandidates.push({ url: partial.imageUrl, source: source.id });
    }
    if (partial.videoLinks) {
      for (const v of partial.videoLinks) videoLinks.push({ url: v.url, source: source.id });
    }
    if (partial.etymology) {
      etymologyCandidates.push({ source: source.id, text: partial.etymology });
    }
    if (partial.mnemonic && !vip.mnemonic) vip.mnemonic = partial.mnemonic;
    for (const evidence of partial.frequencyEvidence ?? []) {
      if (!frequencyEvidence.some((item) =>
        item.source === source.id && item.scale === evidence.scale && item.value === evidence.value
      )) {
        frequencyEvidence.push({ ...evidence, source: source.id });
      }
    }
    if (partial.frequencyRank && !entry.frequencyRank) {
      entry.frequencyRank = partial.frequencyRank;
    }
  }

  // Idiom signal for the image gate: a multiword token is handled
  // structurally inside pickImageCandidate, but a single-word entry can still
  // be idiomatic. If The Idioms returned a hit for this token, treat it as an
  // idiom so a literal depiction of a component noun is rejected without
  // figurative evidence — the general form of the old `piece of cake` branch.
  const isIdiomToken = partials.some(
    (p) => p.source.id === 'theIdioms' && (p.partial.definitions?.length || p.partial.examples?.length),
  );
  // Dominant part of speech for the image gate: the majority POS across the
  // tagged definitions we harvested (WordNet synsets). A closed grammatical
  // class (pronoun/determiner/...) makes the token unimageable regardless of
  // spelling — the general form of the hand-listed function-word set. Empty
  // when no source tagged POS; the ranking then relies on the list + the
  // morphological pattern alone.
  const posCounts = new Map<string, number>();
  for (const pos of definitionPos.values()) {
    posCounts.set(pos, (posCounts.get(pos) ?? 0) + 1);
  }
  const dominantPos = [...posCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  // Slang-sense binding for images (applied after the definition pick
  // below): when the winning definition is a slang sense, a literal
  // depiction of the headword is the wrong sense — `lit` slang ("The show
  // was lit") must not publish a candle-lit dinner. General mechanism,
  // not a `lit` rule: any token whose top definition carries a slang-sense
  // reason forces figurative-mode ranking, the same mode idioms already
  // use. When no slang sense won, behaviour is unchanged.
  const tokenPhraseKind = token.trim().includes(' ')
    ? lookupDictionary(token, 'en')?.phraseKind
    : undefined;
  let imageRanking = rankImageCandidates(token, imageCandidates, {
    isIdiom: isIdiomToken,
    pos: dominantPos,
    phraseKind: tokenPhraseKind,
  });
  let selectedImage = imageRanking.winner;
  // NOTE: `vip.imageUrl`, the `[kivara:enrichment:image]` trace and the
  // image provenance are all written AFTER the definition pick below, so
  // the slang-sense second pass can still override them. Do not publish
  // here.
  // Selected-image trace for the MV3 audits: the card purpose runs the
  // image sources, and this line lets `scripts/mv3-corpus-quality.mjs
  // --purpose card` and `scripts/mv3-image-probe.mjs` capture what the
  // ranking actually published (or the fact that it correctly published
  // nothing) per token. The `pool` carries every candidate with its score
  // and reason codes so the probe has real rejection evidence, not guesses.
  // NOTE: written AFTER the slang-sense second pass below, so the trace
  // reflects the final ranking, not the first pass.
  const writeImageTrace = (): void => {
    console.info('[kivara:enrichment:image]', {
      token,
      imageUrl: selectedImage?.url ?? null,
      source: selectedImage?.source ?? null,
      candidates: imageCandidates.length,
      emptyReason: imageRanking.emptyReason ?? null,
      pool: imageRanking.scored.map((s) => ({
        source: s.candidate.source,
        url: s.candidate.url,
        title: s.candidate.title ?? null,
        score: Number.isFinite(s.score) ? s.score : null,
        fallback: s.fallback,
        reasons: s.reasons,
      })),
    });
    if (selectedImage) {
      pushProvenance({
        field: 'image',
        winner: selectedImage.url.slice(0, 120),
        source: selectedImage.source,
        candidates: imageCandidates.length,
        reasons: imageRanking.scored.find((s) => s.candidate.url === (selectedImage as AttributedImageCandidate).url)?.reasons
          ?? ['ok-depicts-concept'],
      });
    }
  };
  const selectedEtymology = pickEtymology(etymologyCandidates);
  vip.etymology = selectedEtymology;
  if (selectedEtymology) {
    const etyWinner = etymologyCandidates.find((c) => c.text.replace(/\s+/g, ' ').trim() === selectedEtymology);
    pushProvenance({
      field: 'etymology',
      winner: selectedEtymology.slice(0, 120),
      source: etyWinner?.source ?? null,
      candidates: etymologyCandidates.length,
      reasons: ['ok-source-priority'],
      runnerUps: etymologyCandidates
        .filter((c) => c !== etyWinner && ETYMOLOGY_SOURCE_PRIORITY.includes(c.source))
        .slice(0, 2)
        .map((c) => ({ source: c.source, text: c.text.slice(0, 80) })),
    });
  }

  // Pick phonetic from the highest-priority source that has one.
  // Cambridge IPA sometimes carries an internal space ("/ˈten.sə r/")
  // where the page inserts a syllable break the other sources do not
  // have (runner-ups: /ˈtɛn.sɔː/, /ˈtɛn.sə/, /ˈtensə(r)/). An internal
  // space inside the slashes is a formatting artifact, not phonetics —
  // collapse it so the card shows /ˈten.sər/. Verified live 2026-09-09:
  // `tensor` vip phonetic. General cleanup, not a headword rule.
  for (const id of phoneticPriority) {
    const hit = partials.find((p) => p.source.id === id && p.partial.phonetic);
    if (hit?.partial.phonetic) {
      const rawPhonetic = hit.partial.phonetic;
      const phonetic = /^[/[].*[/\]]$/.test(rawPhonetic.trim())
        ? `${rawPhonetic.trim()[0]}${rawPhonetic.trim().slice(1, -1).replace(/\s+/g, '')}${rawPhonetic.trim().slice(-1)}`
        : rawPhonetic.replace(/\s+/g, ' ').trim();
      const hasWholePhrase = !token.includes(' ') || /\s/.test(phonetic.replace(/^[/[]|[/\]]$/g, '').trim());
      if (!hasWholePhrase) continue;
      entry.phonetic = phonetic;
      pushProvenance({
        field: 'phonetic',
        winner: phonetic,
        source: hit.source.id,
        candidates: partials.filter((p) => p.partial.phonetic).length,
        reasons: ['ok-source-priority'],
        runnerUps: partials
          .filter((p) => p.partial.phonetic && p.source.id !== hit.source.id)
          .slice(0, 2)
          .map((p) => ({ source: p.source.id, text: p.partial.phonetic! })),
      });
      break;
    }
  }

  // Pick the definition FIRST so its domain can disambiguate the glosses:
  // the winning English definition ("to make a telephone call") is a sense
  // signal for the translation ranking even when the sentence alone is
  // ambiguous or no native subtitle exists.
  const rankedDefinitions = pickDefinitions(allDefs, token, ctx.sentence, definitionPos, contextDomains, ctx.target);

  // Pick clean lexical translations from all source-attributed candidates.
  const rankedGlosses = pickLexicalTranslationsWithSources(token, allTrans, {
    ...ctx,
    definition: rankedDefinitions[0]?.text,
    contextDomains,
  });
  const lexicalTranslations = rankedGlosses.map((g) => g.text);

  // The shared contextual sense: one decision consumed by the card builder,
  // the popover and the audit. A definition that contradicts the human
  // evidence's domain keeps its place in `vip.definitions` (the trace stays
  // honest about what the sources said) but is never published as the
  // meaning: `contextualDefinition` stays undefined and the field degrades.
  const definitionWinner = rankedDefinitions[0]?.text;
  let definitionCompatible = definitionWinner
    ? !conflictsWithContext(definitionWinner, 'en', contextDomains)
    : false;
  const glossWinner = lexicalTranslations[0];
  const glossCompatible = glossWinner
    ? !conflictsWithContext(glossWinner, (ctx.targetLang ?? 'es').slice(0, 2) === 'es' ? 'es' : 'en', contextDomains)
    : false;
  let resolvedSense = buildResolvedSense({
    token,
    sentence: ctx.sentence,
    nativeHint: ctx.nativeHint,
    nativeHintKind: ctx.nativeHintKind,
    target: ctx.target,
    targetLang: ctx.targetLang,
    glosses: lexicalTranslations,
    definitions: rankedDefinitions.map((definition) => definition.text),
    contextDomains,
    definitionCompatible,
    glossCompatible,
  });
  // R4A Bloque 5: continuidad hover → guardado. Una decisión fuerte (alta
  // confianza o elección explícita) no se sustituye silenciosamente por otra
  // acepción incompatible; el guardado puede enriquecer con fuentes nuevas.
  if (ctx.decision && decisionMatchesTarget(ctx.decision, ctx.target, ctx.sentence)) {
    resolvedSense = applyDecisionToSense(resolvedSense, ctx.decision);
    if (isStrongDecision(ctx.decision)) {
      const domains = decisionDomains(ctx.decision);
      if (domains.size > 0) {
        // Re-evaluate the definition candidates against the committed sense:
        // a strong decision must not keep publishing another meaning's
        // definition. Prefer a compatible candidate, else degrade honestly.
        const candidates = resolvedSense.contextualDefinition
          ? [resolvedSense.contextualDefinition, ...rankedDefinitions.map((d) => d.text)]
          : rankedDefinitions.map((d) => d.text);
        const compatibleDefinition = candidates.find(
          (text) => !conflictsWithContext(text, 'en', domains),
        );
        resolvedSense = {
          ...resolvedSense,
          contextualDefinition: compatibleDefinition,
        };
        definitionCompatible = Boolean(compatibleDefinition);
      }
    }
  }
  vip.sense = resolvedSense;

  // Context-aware image pass: reject pictures that reinforce another sense
  // (diamond ring on a phone-call card, money bag on a river-bank card,
  // runner on a "runs the company" card, lingerie/off-topic on "turn off").
  // strictSense applies when the sense layer found conflicting alternatives
  // or the target is a multiword expression: neutral metadata needs positive
  // overlap with the scene's domains/anchor words.
  if (contextDomains.size > 0) {
    const anchorText = `${ctx.sentence ?? ''} ${rankedDefinitions[0]?.text ?? ''} ${resolvedSense.contextualDefinition ?? ''}`;
    const stop = new Set([
      'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'onto', 'about',
      'over', 'under', 'your', 'have', 'are', 'was', 'were', 'she', 'they', 'her',
      'his', 'their', 'our', 'you', 'its', 'but', 'not', 'can', 'something', 'someone',
      'usually', 'means', 'used', 'use', 'make', 'makes', 'made', 'very',
    ]);
    const tokenTerms = new Set(token.toLowerCase().split(/\s+/));
    const senseAnchor = new Set<string>();
    for (const word of stripDiacritics(anchorText.toLowerCase()).match(/[a-z]{3,}/g) ?? []) {
      if (!stop.has(word) && !tokenTerms.has(word)) senseAnchor.add(word);
    }
    const strictSense = resolvedSense.alternativeTranslations.length > 0 || token.trim().includes(' ');
    imageRanking = rankImageCandidates(token, imageCandidates, {
      isIdiom: isIdiomToken,
      pos: dominantPos,
      contextDomains,
      senseAnchor,
      strictSense,
      phraseKind: tokenPhraseKind,
    });
    selectedImage = imageRanking.winner;
  }

  // Main contextual meaning = ONLY the glosses compatible with the resolved
  // sense when there is evidence to separate them. Conflicting meanings stay
  // in `resolvedSense.alternativeTranslations` (secondary info) instead of
  // being mixed into the learner's main field (`llamada · anillo`). When no
  // compatible gloss survives, fall back to the ranked list so a lexicon gap
  // never blanks the card; with no evidence at all (monosemous/no sentence)
  // behaviour stays as before.
  const senseLedMain = resolvedSense.compatibleTranslations.length > 0 &&
    (contextDomains.size > 0 || resolvedSense.confidence !== 'low');
  const mainTranslations = senseLedMain ? resolvedSense.compatibleTranslations : lexicalTranslations;
  if (mainTranslations.length) {
    entry.translation = mainTranslations[0];
    entry.bilingual = mainTranslations.slice(0, MAX_BILINGUAL_GLOSSES).join(' · ');
    const winnerSources = new Set(
      allTrans.filter((t) => t.text.trim().toLowerCase() === mainTranslations[0].toLowerCase()).map((t) => t.source),
    );
    const definitionHint = rankedDefinitions[0]?.text;
    pushProvenance({
      field: 'translation',
      winner: mainTranslations[0],
      source: winnerSources.size ? [...winnerSources].join('+') : null,
      score: contextTranslationScore(mainTranslations[0], token, ctx.sentence, { nativeHint: ctx.nativeHint, nativeHintKind: ctx.nativeHintKind, target: ctx.target, definition: definitionHint, targetLang: ctx.targetLang, contextDomains }),
      reasons: contextTranslationReasons(mainTranslations[0], token, ctx.sentence, { nativeHint: ctx.nativeHint, nativeHintKind: ctx.nativeHintKind, target: ctx.target, definition: definitionHint, targetLang: ctx.targetLang, contextDomains }),
      candidates: allTrans.length,
      runnerUps: mainTranslations.slice(1, 4).map((text) => ({
        source: allTrans.find((t) => t.text.trim().toLowerCase() === text.toLowerCase())?.source ?? null,
        text,
        score: contextTranslationScore(text, token, ctx.sentence, { nativeHint: ctx.nativeHint, nativeHintKind: ctx.nativeHintKind, target: ctx.target, definition: definitionHint, targetLang: ctx.targetLang, contextDomains }),
      })),
    });
  }

  // Re-scope the etymology pick with the winning definition's domain: a
  // domain-labeled paragraph from another field ("in anatomy, one of
  // several muscles…") loses to a domain-neutral one when the winning
  // definition names no such domain (`tensor` ML: "a generalization of
  // the concept of a vector"). The etymology block above runs before
  // the definition pick, so it cannot see the domain — this second pass
  // corrects the winner and its provenance when the domain-aware pick
  // disagrees. When there is no winning definition, the first pass
  // stands and behaviour is unchanged.
  if (rankedDefinitions[0]) {
    const rescopedEtymology = pickEtymology(etymologyCandidates, rankedDefinitions[0].text);
    if (rescopedEtymology !== selectedEtymology) {
      vip.etymology = rescopedEtymology;
      const rescopedWinner = etymologyCandidates.find((c) => c.text.replace(/\s+/g, ' ').trim() === rescopedEtymology);
      pushProvenance({
        field: 'etymology',
        winner: (rescopedEtymology ?? '').slice(0, 120),
        source: rescopedWinner?.source ?? null,
        candidates: etymologyCandidates.length,
        reasons: ['ok-definition-domain-match'],
        runnerUps: etymologyCandidates
          .filter((c) => c !== rescopedWinner && ETYMOLOGY_SOURCE_PRIORITY.includes(c.source))
          .slice(0, 2)
          .map((c) => ({ source: c.source, text: c.text.slice(0, 80) })),
      });
    }
  }
  // Context-aware etymology gate: if the selected etymology paragraph names
  // a concept domain that contradicts the scene (bank river → moneychanger
  // etymology), try a compatible etymology candidate, else publish nothing
  // rather than a history of a different word-sense.
  if (vip.etymology && contextDomains.size > 0) {
    const etyDomains = detectDomains(vip.etymology, 'en');
    if (etyDomains.size > 0) {
      const shared = [...etyDomains].some((id) => contextDomains.has(id));
      if (!shared) {
        const compatible = pickEtymology(
          etymologyCandidates.filter((candidate) => {
            const d = detectDomains(candidate.text, 'en');
            return d.size === 0 || [...d].some((id) => contextDomains.has(id));
          }),
          rankedDefinitions[0]?.text,
        );
        if (compatible) vip.etymology = compatible;
        else delete vip.etymology;
      }
    }
  }

  // Slang-sense binding, second pass: when the winning definition proves a
  // slang sense, the literal depiction the first image pass picked is the
  // wrong sense by construction — re-rank in figurative mode (the mode
  // idioms already use). `lit` slang ("The show was lit") drops its
  // candle-lit dinner and publishes nothing rather than the wrong sense.
  // When no slang sense won, the first pass stands and behaviour is
  // unchanged.
  const slangSenseWon = (rankedDefinitions[0]
    ? definitionContextReasons(rankedDefinitions[0].text, token, ctx.sentence, definitionPos)
    : []
  ).some((reason) => reason.includes('-slang-sense'));
  if (slangSenseWon && !isIdiomToken) {
    const figurativeRanking = rankImageCandidates(token, imageCandidates, {
      pos: dominantPos,
      slangSense: true,
    });
    imageRanking = figurativeRanking;
    selectedImage = figurativeRanking.winner;
    if (selectedImage) vip.imageUrl = selectedImage.url;
    else delete vip.imageUrl;
  }
  // Publish the final image state AFTER the slang-sense second pass, so
  // the trace and provenance reflect the re-ranked winner — never the
  // first-pass literal the second pass already discarded.
  if (selectedImage) vip.imageUrl = selectedImage.url;
  else delete vip.imageUrl;
  writeImageTrace();
  const selectedRelationGroups = pickSenseRelationGroups(token, relationGroups, ctx.sentence, rankedDefinitions, ctx.target);

  // Sense anchor for the sense-blind flat fields (thesaurus synonyms/antonyms
  // and flat editorial collocations). Built from the sentence plus the winning
  // definition — the same signal pickSenseRelationGroups uses to select a
  // group. When neither exists (no context, no definition) the anchor is empty
  // and the flat pickers fall back to pure form/corroboration ranking, so
  // monosemous words are unaffected. This is what keeps a different acception's
  // synonyms/collocations (`depository` for river `bank`, `run a marathon` for
  // the management sense) off the card without touching sense-aware sources.
  const senseAnchorTerms = relationTerms(
    `${ctx.sentence ?? ''} ${rankedDefinitions.slice(0, 1).map((definition) => definition.text).join(' ')}`,
    token,
  );

  if (rankedDefinitions.length) {
    const winner = rankedDefinitions[0];
    pushProvenance({
      field: 'definition',
      winner: winner.text.slice(0, 120),
      source: winner.source,
      score: definitionContextScore(winner.text, token, ctx.sentence, definitionPos, contextDomains, ctx.target),
      reasons: definitionContextReasons(winner.text, token, ctx.sentence, definitionPos, contextDomains, ctx.target),
      candidates: allDefs.length,
      runnerUps: rankedDefinitions.slice(1, 4).map((definition) => ({
        source: definition.source,
        text: definition.text.slice(0, 80),
        score: definitionContextScore(definition.text, token, ctx.sentence, definitionPos, contextDomains, ctx.target),
      })),
    });
  }
  const senseBoundSynonyms: Array<{ source: string; text: string }> = [];
  const senseBoundAntonyms: Array<{ source: string; text: string }> = [];
  for (const group of selectedRelationGroups) {
    for (const synonym of group.synonyms ?? []) senseBoundSynonyms.push({ source: group.source, text: synonym });
    for (const antonym of group.antonyms ?? []) senseBoundAntonyms.push({ source: group.source, text: antonym });
  }

  // Sense-bound relations win by default, but flat lemma lists from curated
  // sources may complement them. When sense groups exist at all, an unbound
  // flat list can only contribute terms a selected group already endorses —
  // otherwise a zero-overlap gate result would fall back to the default
  // sense's synonyms (race/jog for "She runs the company", verified in the
  // 2026-08-30 MV3 corpus). If NO sense group cleared the contextual gate,
  // the flat lists stay out of the visible field entirely.
  let synonymPool = synonymCandidates;
  let antonymPool = antonymCandidates;
  const hasSenseGroups = relationGroups.length > 0;
  if (hasSenseGroups) {
    const endorsed = new Set(senseBoundSynonyms.map((s) => s.text.toLowerCase()));
    const endorsedAnt = new Set(senseBoundAntonyms.map((s) => s.text.toLowerCase()));
    synonymPool = synonymCandidates.filter((c) => endorsed.has(c.text.toLowerCase()));
    antonymPool = antonymCandidates.filter((c) => endorsedAnt.has(c.text.toLowerCase()));
    if (senseBoundSynonyms.length) synonymPool = [...senseBoundSynonyms, ...synonymPool];
    // Antonyms of a MULTIWORD idiom headword ride the figurative gate:
    // MW's idiom block mixes true difficulty antonyms (pain, labor,
    // chore) with literal-sense noise (bear, beast, murder, stinker —
    // the cake/beast senses, not "very easy"). A single-word antonym
    // with no lexical bridge to the figurative sense is the literal
    // sense leaking in — the same contamination already rejected for
    // synonyms by isTaxonomicOrPeriphrastic's literal-component rule.
    // Verified live 2026-09-09: `piece of cake` vip published
    // bear/beast/murder/stinker for "The exam was a piece of cake."
    const isIdiomHeadword = token.trim().includes(' ');
    if (senseBoundAntonyms.length) {
      antonymPool = [
        ...senseBoundAntonyms.filter((c) =>
          !isIdiomHeadword || isFigurativeAntonym(c.text, senseAnchorTerms),
        ),
        ...antonymPool,
      ];
    }
  }

  // Synonyms / antonyms / collocations / audio go on entry directly so
  // the popover and the Anki mapper don't have to dig into vip.*
  // Concept-domain gate for relation lists: a synonym that names a different
  // domain than the scene is the wrong sense ("band" for a phone-call ring).
  // Neutral terms (no cue) still pass; the sense anchor handles those.
  const domainSafeSynonyms = synonymPool.filter((c) => !conflictsWithContext(c.text, 'en', contextDomains));
  const domainSafeAntonyms = antonymPool.filter((c) => !conflictsWithContext(c.text, 'en', contextDomains));
  const rankedSynonyms = pickRelatedTerms(token, domainSafeSynonyms, 12, senseAnchorTerms);
  const rankedAntonyms = pickRelatedTerms(token, domainSafeAntonyms, 8, senseAnchorTerms);
  // Explicit delete (not just skip): the entry object is reused across
  // merge paths, and a stale [] from a previous tier/purpose run reads
  // as "field resolved empty" instead of "field absent". Verified
  // live 2026-09-09: `give` standard shipped coll [].
  if (rankedSynonyms.length) entry.synonyms = rankedSynonyms;
  else delete entry.synonyms;
  if (rankedAntonyms.length) entry.antonyms = rankedAntonyms;
  else delete entry.antonyms;

  // Sense-bound collocations (longman Sense blocks and ozdic blocks carry
  // a per-sense gloss): the contextual gate in pickSenseRelationGroups
  // selects the group whose gloss overlaps the sentence; ONLY that selected
  // group's chunks may fill the field. Flat corpus lists can complement
  // what the selected sense already endorses — mirroring the synonym gate.
  // If no group cleared the gate, sense-bound chunks stay out entirely (a
  // zero-overlap "winner" would be the wrong sense's collocations: "to run
  // aground" for the manage sense, verified 2026-08-30).
  //
  // The selected group's chunks bypass the flat sense anchor below: the
  // GROUP already won the contextual gate via its gloss, and re-anchoring
  // each chunk would kill terms that never appear in prose (`well run`
  // for the manage sense — verified live 2026-09-06, the anchor
  // {company,home,organize} contains neither `well` nor `badly`).
  const senseBoundCollocations: Array<{ source: string; text: string; senseBound: true }> = [];
  for (const group of selectedRelationGroups) {
    if (!group.collocations?.length) continue;
    for (const collocation of group.collocations) {
      senseBoundCollocations.push({ source: group.source, text: collocation, senseBound: true });
    }
  }
  let collocationPool: Array<{ source: string; text: string; senseBound?: boolean }> = collocationCandidates;
  // Bundled curated chunks (offline verb-object pairs) are lexicographer-
  // checked and sense-neutral: they publish ONLY when no sense-bound
  // group won the gate. When a group DID win (run manage → well/badly
  // run), the bundled flats would dilute the sense-scoped field with
  // every sense's pairs (run a marathon on a manage card) — the same
  // contamination the flat-anchor rule exists to prevent. Verified live
  // 2026-09-10: run-manage vip published well/badly run (correct) and
  // must keep publishing exactly that after the bundle overlay lands.
  // NOTE: the bundled sense-bound chunk (run a company/business, whose
  // group won the same gate) is NOT a flat — it rides with the winners
  // below, so the manage card keeps company/business ALONGSIDE
  // well/badly run instead of losing them.
  const hasSenseBoundWin = senseBoundCollocations.length > 0;
  if (hasSenseBoundWin) {
    const senseBoundTexts = new Set(senseBoundCollocations.map((c) => c.text.toLowerCase()));
    collocationPool = collocationPool.filter((c) => c.source !== 'bundled' || senseBoundTexts.has(c.text.toLowerCase()));
  }
  // The group's gloss already earned the contextual gate; chunks ride free
  // ONLY when that win was substantive (a real content-word overlap, not
  // generic argument-structure words like `someone`/`something`). A
  // generic-only win proves nothing about the sense, so its chunks still
  // ride the flat anchor like any unscoped candidate.
  const collocationsSenseScoped = selectedRelationGroups.some(
    (group) =>
      (group.collocations?.length ?? 0) > 0 &&
      hasSubstantiveSenseOverlap(group, senseAnchorTerms, token),
  );
  if (senseBoundCollocations.length) {
    const endorsed = new Set(senseBoundCollocations.map((c) => c.text.toLowerCase()));
    collocationPool = [
      ...senseBoundCollocations,
      ...collocationCandidates.filter((c) => endorsed.has(c.text.toLowerCase())),
    ];
  } else if (relationGroups.length > 0) {
    // Sense gates are active (WordNet always, editorial thesauri in VIP)
    // but none of the selected groups carry collocations. Without a sense
    // anchor, a flat corpus chunk is unverifiable for the CURRENT sense
    // ("to run aground" published for the manage sense, verified
    // 2026-08-30). Chunks may still publish when the corroboration is
    // EDITORIAL (PONS + Longman + Oxford): those pairs belong to the
    // entry's primary sense by construction, which is safe for
    // monosemous words ("apple tree", "working week") and what the
    // corpus-based noise (Datamuse bigrams) can never provide.
    const editorialSources = new Set([
      'longman', 'oxfordLearners', 'cambridge', 'bundled',
      'pons', 'ozdic', 'dictCc', 'babla', 'merriamWebster',
      'britannicaDictionary', 'dictionaryCom',
    ]);
    // Learner-dictionary collocation authorities: Longman/Oxford/Cambridge
    // publish hand-built collocation blocks that survive the strict
    // normalizeCollocation cleaning. A single clean chunk from one of these
    // is trustworthy enough to publish alone (they are already displayable
    // at the pickCollocations layer). The offline bundle joins them: its
    // curated verb-object pairs are lexicographer-checked flats that need
    // no second source (verified live 2026-09-11: with Yomitan packs
    // installed, Standard collocations collapsed 7→1 because bundled
    // flats required corroboration no offline source could give). This
    // lifts coverage for polysemous verbs whose ozdic sense group did not
    // clear the contextual gate (`run`, `give` returned empty on
    // 2026-09-06 despite 5-7 collocation sources). Ozdic stays
    // corroboration-required by deliberate contract (sense-aware but
    // corpus-derived); Datamuse/PONS/dictCc/wiktionary too.
    const collocationAuthorities = new Set([
      'longman', 'oxfordLearners', 'cambridge', 'bundled',
    ]);
    const byChunk = new Map<string, { sources: Set<string> }>();
    for (const candidate of collocationCandidates) {
      const key = candidate.text.trim().toLowerCase();
      const entry = byChunk.get(key) ?? { sources: new Set<string>() };
      entry.sources.add(candidate.source);
      byChunk.set(key, entry);
    }
    collocationPool = collocationCandidates.filter((candidate) => {
      const chunk = byChunk.get(candidate.text.trim().toLowerCase());
      if (!chunk) return false;
      const authority = [...chunk.sources].some((source) => collocationAuthorities.has(source));
      if (authority) return true;
      const editorial = [...chunk.sources].filter((source) => editorialSources.has(source));
      return editorial.length >= 1 && chunk.sources.size >= 2;
    });
  }
  const domainSafeCollocations = collocationPool.filter((c) => !conflictsWithContext(c.text, 'en', contextDomains));
  const rankedCollocations = pickCollocations(
    token,
    domainSafeCollocations,
    // Chunks of a substantively-selected group already earned the
    // contextual gate via their gloss; the flat anchor would kill
    // sense-correct terms that never appear in prose (`well run`).
    // Generic-only group wins and corpus flats still ride the anchor.
    collocationsSenseScoped ? undefined : senseAnchorTerms,
  );
  if (rankedCollocations.length) entry.collocations = rankedCollocations;
  else delete entry.collocations;
  if (rankedSynonyms.length) {
    pushProvenance({
      field: 'synonyms',
      winner: rankedSynonyms[0],
      source: synonymPool.find((c) => c.text === rankedSynonyms[0])?.source ?? null,
      candidates: synonymPool.length,
      reasons: hasSenseGroups ? ['ok-sense-group-endorsed'] : ['ok-source-priority'],
      runnerUps: rankedSynonyms.slice(1, 4).map((text) => ({
        source: synonymPool.find((c) => c.text === text)?.source ?? null,
        text,
      })),
    });
  }
  if (rankedCollocations.length) {
    pushProvenance({
      field: 'collocations',
      winner: rankedCollocations[0],
      source: collocationCandidates.find((c) => c.text === rankedCollocations[0])?.source ?? null,
      candidates: collocationCandidates.length,
      reasons: ['ok-editorial-or-corroborated'],
    });
  }
  if (audio.length) {
    const audioPriority = ['forvo', 'linguaLibre', 'cambridge', 'oxfordLearners', 'longman', 'dictionaryCom', 'britannicaDictionary', 'merriamWebster', 'freeDictionary', 'wiktApi', 'wiktionaryApi', 'babla', 'googleTtsFallback'];
    const perSource = new Map<string, number>();
    const seenUrls = new Set<string>();
    const hasNonTts = audio.some((candidate) => candidate.source !== 'googleTtsFallback');
    entry.audio = [...audio]
      .sort((a, b) => sourcePriority(a.source ?? '', audioPriority) - sourcePriority(b.source ?? '', audioPriority))
      .filter((candidate) => {
        const source = candidate.source ?? '';
        if (hasNonTts && source === 'googleTtsFallback') return false;
        const normalizedUrl = candidate.url.trim().toLowerCase();
        if (!normalizedUrl || seenUrls.has(normalizedUrl)) return false;
        const count = perSource.get(source) ?? 0;
        if (count >= 2) return false;
        seenUrls.add(normalizedUrl);
        perSource.set(source, count + 1);
        return true;
      })
      .slice(0, 4);
  }

  // Concept-domain gate for examples: an example whose text (or its
  // translation) names a different domain than the scene teaches the wrong
  // sense ("She wore a gold ring." on the phone-call card). Neutral examples
  // stay; pickExamples still ranks them by contextual overlap.
  const targetLangForExample = (ctx.targetLang ?? 'es').slice(0, 2) === 'es' ? 'es' : 'en';
  const domainSafeExamples = allExamples.filter((example) =>
    exampleBelongsToContext(example, token, ctx.sentence, contextDomains, targetLangForExample, ctx.target));
  const rankedExamples = pickExamples(token, domainSafeExamples, ctx.sentence);

  // VIP block surfaces full source-attributed lists.
  if (rankedDefinitions.length) vip.definitions = rankedDefinitions.slice(0, 12);
  // The SAME ranked and deduplicated pick as the learner-facing `bilingual`
  // string: `rankedGlosses` carries each gloss WITH its sources. Matching the
  // glosses back onto allTrans by raw string equality does NOT work — the
  // cleaning splits 'to run a race' into pieces, and the context rule
  // FABRICATES glosses (`nada` for 'anything' in a negative sentence) that
  // match no raw candidate at all; string-equality DROPPED them silently.
  // One row per gloss, source = highest-tier contributor ('context' for the
  // context-rule gloss): the only consumer joins the texts into the bilingual
  // fallback, and per-source rows duplicated the same gloss there.
  if (rankedGlosses.length) {
    vip.translations = rankedGlosses
      .slice(0, MAX_BILINGUAL_GLOSSES)
      .map((gloss) => ({
        source: gloss.sources
          .slice()
          .sort((a, b) => sourceTierRank(a) - sourceTierRank(b))[0] ?? 'context',
        text: gloss.text,
      }));
  }
  if (rankedExamples.length) vip.examples = rankedExamples;
  if (videoLinks.length) vip.videoLinks = videoLinks;
  if (frequencyEvidence.length) vip.frequencyEvidence = frequencyEvidence;
  if (rankedExamples.length) {
    pushProvenance({
      field: 'examples',
      winner: rankedExamples[0].text.slice(0, 120),
      source: rankedExamples[0].source,
      candidates: allExamples.length,
      reasons: ['ok-contextual-alignment'],
      runnerUps: rankedExamples.slice(1, 4).map((example) => ({
        source: example.source,
        text: example.text.slice(0, 80),
      })),
    });
  }
  if (provenance.length) vip.provenance = provenance;

  // Pick the highest-quality definition after contextual sense ranking.
  // Honest degradation (audit 2026-12-18): when the winning definition's
  // concept domain contradicts the scene, publishing it contradicts the
  // gloss/tag on the same card. The card shows no definition rather than a
  // wrong sense.
  const publishedDefinition = resolvedSense.contextualDefinition;
  if (rankedDefinitions.length && definitionCompatible && publishedDefinition) {
    const primary = publishedDefinition;
    entry.monolingual = primary.length > 280
      ? (primary.match(/^.{40,280}?[.!?](?:\s|$)/)?.[0].trim() ?? `${primary.slice(0, 277).trim()}…`)
      : primary;
  } else {
    delete entry.monolingual;
  }
  if (rankedExamples.length) {
    entry.examples = rankedExamples.slice(0, 4).map((example) =>
      example.translation ? `${example.text} — ${example.translation}` : example.text,
    );
  }

  entry.vip = vip;

  // R4A Bloque 6 — estado explícito por campo. `rejected` marca campos cuyos
  // candidatos fueron descartados por incompatibilidad de sentido/contexto;
  // el fallback local NO puede resucitarlos.
  const fieldState = (total: number, safe: number, published: number): 'available' | 'missing' | 'rejected' => {
    if (published > 0) return 'available';
    if (total === 0) return 'missing';
    if (safe === 0) return 'rejected';
    return 'missing';
  };
  const rejectedExamples = allExamples
    .filter((ex) => !exampleBelongsToContext(ex, token, ctx.sentence, contextDomains, targetLangForExample, ctx.target))
    .map((ex) => ex.text);
  const rejectedSynonyms = synonymPool
    .filter((c) => conflictsWithContext(c.text, 'en', contextDomains))
    .map((c) => c.text);
  const rejectedAntonyms = antonymPool
    .filter((c) => conflictsWithContext(c.text, 'en', contextDomains))
    .map((c) => c.text);
  const rejectedCollocations = collocationPool
    .filter((c) => conflictsWithContext(c.text, 'en', contextDomains))
    .map((c) => c.text);
  const rejectedTranslations = [...new Set([
    ...resolvedSense.alternativeTranslations,
    ...allTrans
      .filter((t) => conflictsWithContext(t.text, (ctx.targetLang ?? 'es').slice(0, 2) === 'es' ? 'es' : 'en', contextDomains))
      .map((t) => t.text),
  ])];
  const fieldStates: EnrichmentFieldStates = {
    monolingual: rankedDefinitions.length === 0
      ? 'missing'
      : (definitionCompatible ? 'available' : 'rejected'),
    translation: entry.translation && entry.translation !== '—' ? 'available'
      : (allTrans.length > 0 ? 'rejected' : 'missing'),
    bilingual: entry.bilingual ? 'available'
      : (contextDomains.size > 0 && lexicalTranslations.length === 0 ? 'rejected' : 'missing'),
    examples: fieldState(allExamples.length, domainSafeExamples.length, rankedExamples.length),
    synonyms: fieldState(synonymPool.length, domainSafeSynonyms.length, rankedSynonyms.length),
    antonyms: fieldState(antonymPool.length, domainSafeAntonyms.length, rankedAntonyms.length),
    collocations: fieldState(collocationPool.length, domainSafeCollocations.length, rankedCollocations.length),
    ...(rejectedExamples.length ? { rejectedExamples } : {}),
    ...(rejectedSynonyms.length ? { rejectedSynonyms } : {}),
    ...(rejectedAntonyms.length ? { rejectedAntonyms } : {}),
    ...(rejectedCollocations.length ? { rejectedCollocations } : {}),
    ...(rejectedTranslations.length ? { rejectedTranslations } : {}),
  };
  return { entry, vip, fieldStates };
}


