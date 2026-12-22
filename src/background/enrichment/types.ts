/**
 * Shared types for the Standard + VIP enrichment chain.
 *
 * Every source is a self-contained module that exposes a single
 * `enrich(token, ctx)` function. Sources fail independently — a
 * Cambridge timeout never breaks Reverso. The orchestrator collects
 * every partial result and merges them into the final
 * `EnrichmentResult` returned to the popover / Anki flow.
 *
 * Design choices, all on purpose:
 *
 *  1. Every source has an `id` matching its `VipSettings` flag, so the
 *     orchestrator can early-exit when the user disabled it.
 *  2. The fetcher is injected — sources run inside the service worker
 *     and use `fetchWithTimeout` to honour `vip.perSourceTimeoutMs`.
 *  3. Partial results carry attribution (`source`) so the UI can render
 *     "Cambridge", "Longman" badges next to definitions.
 */

import type { ContextDecision, DictionaryEntry, LexicalTarget, NativeHintKind, VipEnrichment } from '../../shared/types';

export interface EnrichmentContext {
  /** Source language (BCP-47 primary subtag — `en`, `es`, …). */
  sourceLang: string;
  /** Native (target) language. */
  targetLang: string;
  /** Optional sentence the token appears in. Used by sources that
   *  benefit from disambiguating polysemous words (Reverso, AI). */
  sentence?: string;
  /** Optional native-language subtitle running in parallel (altCue): the
   *  human translation of this scene. Used by the merge layer to pick the
   *  sense whose gloss actually appears in the native line. */
  nativeHint?: string;
  /** Provenance of nativeHint. Only `native-track` is independent evidence. */
  nativeHintKind?: NativeHintKind;
  /** R4A: identidad exacta de la ocurrencia seleccionada (offsets sobre `sentence`). */
  target?: LexicalTarget;
  /** R4A Bloque 5: decisión contextual compartida del hover. */
  decision?: ContextDecision;
  /** Per-source timeout in ms (passed to fetchWithTimeout). */
  timeoutMs: number;
  /**
   * Optional AbortSignal so the orchestrator can cancel the whole
   * fan-out (e.g. user moved the cursor to a different word before
   * any wave finished).
   */
  signal?: AbortSignal;
  /**
   * BYOK image-source credentials. The image sources (Unsplash, Pixabay) read
   * them from the context; before this they were smuggled in with an
   * `(ctx as any)` cast, which is exactly the kind of hole that hides a rename.
   */
  unsplashAccessKey?: string;
  pixabayApiKey?: string;
}

/**
 * Partial enrichment result produced by a single source. The fields
 * are intentionally narrow: we only carry the data this source can
 * realistically provide so the merger doesn't have to second-guess.
 */
export interface ImageCandidate {
  /** Direct URL of the candidate image. */
  url: string;
  /** Provider title or caption, when available. */
  title?: string;
  /** Provider tags or structured depiction labels. */
  tags?: string[];
  /** Original page containing licensing and attribution details. */
  sourcePageUrl?: string;
  width?: number;
  height?: number;
}

export interface SenseRelationGroup {
  /** Provider guideword or short sense label. */
  guide?: string;
  /** Definition or explanatory text anchoring this relation group. */
  definition?: string;
  /** Example sentence representative of this sense. */
  example?: string;
  /** Part of speech when the provider exposes it. */
  partOfSpeech?: string;
  synonyms?: string[];
  antonyms?: string[];
  /** Sense-bound collocations (ozdic publishes collocation blocks per
   * sense with a gloss; they ride the same contextual gate as
   * synonyms/antonyms so the card only shows the current sense's
   * chunks). */
  collocations?: string[];
}

export interface FrequencyEvidence {
  /** Named scale; values from different scales must not be averaged. */
  scale: 'rank' | 'longman-spoken' | 'longman-written' | 'zipf' | string;
  value: number | string;
  corpus?: string;
}

export interface SourcePartial {
  /** Definition strings produced by this source. */
  definitions?: string[];
  /** Definitions carrying a part-of-speech tag, when the source knows it
   * (WordNet synsets). Lets the merger's POS gate reject a noun gloss for
   * an adverb usage without token-specific rules. Same text as
   * `definitions`; this is the tagged view, not an additional set. */
  definitionsPos?: Array<{ text: string; pos?: 'noun' | 'verb' | 'adjective' | 'adverb' }>;
  /** Bilingual translations (target language). */
  translations?: string[];
  /** Source-language sentence-level examples. */
  examples?: Array<{ text: string; translation?: string }>;
  /** Lemma-level synonyms in the source language. */
  synonyms?: string[];
  /** Lemma-level antonyms in the source language. */
  antonyms?: string[];
  /** Sense-bound relations. Preferred over flat relation lists. */
  relationGroups?: SenseRelationGroup[];
  /** Multi-word collocations (e.g. "make decision", "big deal"). */
  collocations?: string[];
  /** Phonetic transcription in IPA. */
  phonetic?: string;
  /** Audio URLs for the headword. */
  audio?: Array<{ url: string; accent?: string }>;
  /** Legacy single hero candidate. Prefer `imageCandidates` in new sources. */
  imageUrl?: string;
  /** Ranked image candidates with enough metadata for semantic filtering. */
  imageCandidates?: ImageCandidate[];
  /** Etymology paragraph. */
  etymology?: string;
  /** Mnemonic (AI-only). */
  mnemonic?: string;
  /** YouGlish-style real-world video pronunciations. */
  videoLinks?: Array<{ url: string }>;
  /** Legacy exact corpus rank. Do not use for frequency bands or Zipf values. */
  frequencyRank?: number;
  /** Typed evidence that preserves the source scale. */
  frequencyEvidence?: FrequencyEvidence[];
}

/**
 * Returned by the orchestrator. Combines the local dictionary entry
 * with every successful partial. Sources that failed silently leave
 * `null`/empty fields untouched — the popover degrades gracefully.
 */
export interface EnrichmentTimings {
  /** Wall-clock epoch ms when runEnrichment started. */
  startedAt: number;
  /** Permission/host gate + active source list build. */
  gateMs: number;
  /** Parallel source fan-out (slowest source). */
  fanoutMs: number;
  /** Merge/ranking of all source partials. */
  mergeMs: number;
  /** Example-translation backfill (blocking today). */
  exampleBackfillMs: number;
  /** Total until the result is returned. */
  totalMs: number;
  /** Per-source wall time (source id → ms), for bottleneck attribution. */
  perSourceMs: Record<string, number>;
  /** True when the result came from the persisted enrichment cache. */
  cached?: boolean;
}

export type FieldResolutionStatus = 'available' | 'missing' | 'rejected' | 'pending';

/** R4A Bloque 6 — estado explícito por campo: un campo `rejected` por
 * incompatibilidad NO puede recuperarse mediante un fallback local. */
export interface EnrichmentFieldStates {
  monolingual: FieldResolutionStatus;
  translation: FieldResolutionStatus;
  bilingual: FieldResolutionStatus;
  examples: FieldResolutionStatus;
  synonyms: FieldResolutionStatus;
  antonyms: FieldResolutionStatus;
  collocations: FieldResolutionStatus;
  rejectedExamples?: string[];
  rejectedSynonyms?: string[];
  rejectedAntonyms?: string[];
  rejectedCollocations?: string[];
  rejectedTranslations?: string[];
}

export interface EnrichmentResult {
  /** Local dictionary entry — always populated by the local layer. */
  entry: DictionaryEntry | null;
  /** Per-source breakdown for attribution & telemetry. */
  vip: VipEnrichment;
  /** Sources that responded successfully (used for badge render). */
  successfulSources: string[];
  /** Sources that errored — surfaced in the popover footer for the
   *  user so they can flip them off if the noise is unbearable. */
  failedSources: Array<{ source: string; error: string }>;
  /**
   * Sources that were NOT CALLED because their network access has not been
   * granted (`optional_host_permissions`). Never returned as "failed": there
   * is a CTA for this in the UI, and pretending it is an error hides the only
   * actionable thing the user can do.
   */
  needsAccess?: Array<{ source: string; group: string }>;
  /** R4A Bloque 6 — estados available/missing/rejected/pending por campo. */
  fieldStates?: EnrichmentFieldStates;
  /** Ronda 3 — stage timings for the performance audit (not cached). */
  timings?: EnrichmentTimings;
}

/**
 * Source contract. Every module under `enrichment/sources/` must default-
 * export an object matching this interface.
 */
export interface EnrichmentSource {
  /** Stable identifier — also the key in `VipSettings`. */
  id: string;
  /** Human-readable label rendered as a badge in the popover. */
  label: string;
  /**
   * The actual enrichment call. Must NEVER throw — return `{}` on any
   * failure so the orchestrator's fan-out stays resilient.
   */
  enrich(token: string, ctx: EnrichmentContext): Promise<SourcePartial>;
}
