/// <reference types="chrome" />

/**
 * Phased word resolution for the hover popover.
 *
 * Emits results in priority order so the popover paints the essential
 * fields (translation / definition / IPA) almost immediately and fills
 * in the slower extras (synonyms / antonyms / collocations / examples /
 * etymology / VIP) as they arrive, without blocking on the slowest
 * source.
 *
 * Phases (each calls `emit` as soon as it's ready):
 *   1. local       — bundled + Yomitan dictionary hit (sync-ish, + IPA augment)
 *   2. translation — remote translator, only when local had no real one
 *   3. enrichment  — the fully-merged multi-source entry
 *   4. ai          — optional AI enrichment
 *   5. done        — terminal
 *
 * The same function backs BOTH the streaming port transport (real
 * progressive UX) and the legacy one-shot `RESOLVE_WORD` message (it
 * just collects every emit into a waves[] array). This keeps a single
 * source of truth for the resolution logic so quality never diverges
 * between the two paths.
 */

import type {
  DictionaryEntry,
  ResolveWordStreamMsg,
  NativeHintKind,
  LexicalTarget,
  ContextDecision,
} from '../shared/types';
import type { SubtitleAiHint } from '../shared/subtitle-ai';
import { aiConfigured } from '../shared/ai-configured';
import { translateText } from './translate';
import { enrichWithAi, getAiSettings, getResolvedNativeLang } from './ai-enrich';
import { getVipSettings, loadTranslateTargetLang } from './vip-settings';
import { runEnrichment } from './enrichment/orchestrator';
import { POPOVER_BUCKETS } from './enrichment/needed-buckets';
import { getMissingPhonetic } from './phonetic-augment';
import { lookupDictionary } from '../content/nlp/dictionary';
import { lookupYomitanTerm } from '../content/nlp/yomitan';
import {
  BUNDLE_PACK_ID,
  MISS_PACK_ID,
  REMOTE_PACK_ID,
  recordLookupHit,
  recordMiss,
} from '../shared/telemetry';

/**
 * Pack-aware gloss precedence (bloque 3): the enrichment chain's
 * context-ranked gloss wins whenever it produced a real lexical gloss —
 * the chain's pool already includes the Yomitan pack's translations
 * (`yomitanPacksSource`), scored against THIS sentence, so a pack gloss
 * that fits the context still surfaces. The pack's own translation is the
 * immediate fallback when the chain stayed silent. Without a pack this is
 * exactly the historical chain-first contract.
 */
export function pickPackAwareGloss(args: {
  localTranslation: string;
  isYomitanPack: boolean;
  chainTranslation: string;
}): string {
  const chain = args.chainTranslation.trim();
  if (chain && chain !== '—') return args.chainTranslation;
  return args.localTranslation;
}

export interface ResolveWordParams {
  token: string;
  sentence: string;
  sourceLang: string;
  includeAi: boolean;
  /** Enrichment profile: 'popover' (default) skips image sources,
   * 'card' runs the full save-time fan-out. Propagated from the port
   * request so the popover's lazy image fetch and the audit corpus can
   * exercise the card path. */
  purpose?: 'popover' | 'card';
  /** Native-language subtitle running in parallel (altCue): the human
   * translation of this scene, used to disambiguate polysemous senses. */
  nativeHint?: string;
  /** Provenance of nativeHint; only `native-track` is independent evidence. */
  nativeHintKind?: NativeHintKind;
  /** R4A: identidad exacta de la ocurrencia seleccionada. */
  target?: LexicalTarget;
  /** R4A: decisión contextual compartida del hover (Bloque 5). */
  decision?: ContextDecision;
  /** R4B: validated hint from the subtitle AI lookahead block (0 ms path). */
  aiHint?: SubtitleAiHint;
}

type Emit = (msg: ResolveWordStreamMsg) => void;

function hasRealTranslation(entry: DictionaryEntry | null | undefined): boolean {
  const t = (entry?.translation ?? '').trim();
  return t !== '' && t !== '—';
}

function aiPhraseKind(category: string | undefined): { phraseKind?: 'phrasal' | 'idiom' } {
  if (category === 'phrasal_verb') return { phraseKind: 'phrasal' };
  if (category === 'idiom' || category === 'slang' || category === 'figurative') {
    return { phraseKind: 'idiom' };
  }
  return {};
}

/**
 * Run the phased resolution, calling `emit` for each phase. Resolves
 * once the terminal `done` phase has been emitted. Never throws — every
 * failure is funnelled into an `error` phase so the popover degrades
 * gracefully.
 */
export interface LocalResolution {
  entry: DictionaryEntry | null;
  packId: string | null;
  packTitle: string | null;
}

/**
 * LOCAL-ONLY resolution (Yomitan packs, then the bundled dictionary, plus the
 * cheap IPA augment). No remote translation, no enrichment chain, no AI — the
 * light path the save-time gloss uses, so tags never wait on the network.
 */
export async function resolveLocalEntry(
  token: string,
  sourceLang: string,
  /** The gloss path skips the IPA augment: it needs the meaning only. */
  options: { augmentIpa?: boolean } = {},
): Promise<LocalResolution> {
  let local: DictionaryEntry | null = null;
  let resolvedPackId: string | null = null;
  let packTitle: string | null = null;
  if (!token) return { entry: null, packId: null, packTitle: null };
  try {
    const hit = await lookupYomitanTerm(token, sourceLang);
    if (hit) {
      local = hit.entry;
      packTitle = hit.pack.title;
      resolvedPackId = hit.pack.id;
    }
  } catch (err) {
    console.warn('[Kivara Lingo] yomitan lookup failed', err);
  }

  if (!local) {
    const bundleHit = lookupDictionary(token, sourceLang);
    if (bundleHit) {
      local = bundleHit;
      resolvedPackId = BUNDLE_PACK_ID;
    }
  } else {
    const bundleHit = lookupDictionary(token, sourceLang);
    if (bundleHit) {
      const merged: DictionaryEntry = { ...local };
      if (!merged.level && bundleHit.level) merged.level = bundleHit.level;
      if (!merged.phonetic && bundleHit.phonetic) merged.phonetic = bundleHit.phonetic;
      if ((!merged.examples || merged.examples.length === 0) && bundleHit.examples) {
        merged.examples = bundleHit.examples;
      }
      // A phonetic-only Yomitan pack supplies IPA but no meaning: fill the
      // missing lexical fields from the bundled dictionary instead of
      // surfacing a placeholder '—' as the primary translation.
      if ((!merged.translation || merged.translation === '—') && bundleHit.translation) {
        merged.translation = bundleHit.translation;
      }
      if (!merged.bilingual && bundleHit.bilingual) merged.bilingual = bundleHit.bilingual;
      if (!merged.monolingual && bundleHit.monolingual) merged.monolingual = bundleHit.monolingual;
      local = merged;
    }
  }

  if (options.augmentIpa !== false && local && !local.phonetic) {
    try {
      const augmented = await getMissingPhonetic(token, sourceLang);
      if (augmented) local = { ...local, phonetic: augmented };
    } catch {
      /* best-effort */
    }
  }
  return { entry: local, packId: resolvedPackId, packTitle };
}

export async function resolveWordStreaming(
  params: ResolveWordParams,
  emit: Emit,
): Promise<void> {
  const sourceLang = params.sourceLang || 'en';
  const token = (params.token ?? '').trim();
  const sentence = params.sentence ?? '';
  // Sources the enrichment chain skipped for lack of optional host access.
  // Collected on the way and reported on the terminal phase, so both the port
  // stream and the legacy one-shot response can offer the grant CTA.
  let needsAccess: Array<{ source: string; group: string }> = [];

  if (!token) {
    emit({ phase: 'local', entry: null });
    emit({ phase: 'done' });
    return;
  }

  /* ── Phase 1: local dictionary (Yomitan packs → bundled) ──────────── */
  const localResolution = await resolveLocalEntry(token, sourceLang);
  let local = localResolution.entry;
  // R4B: a validated lookahead hint overrides the dictionary's static sense
  // immediately (0 network) while keeping local IPA / frequency / examples.
  const aiHint = params.aiHint;
  if (aiHint?.gloss) {
    const base = local ?? { token, type: token.includes(' ') ? 'phrase' : 'word', translation: aiHint.gloss };
    local = {
      ...base,
      translation: aiHint.gloss,
      bilingual: aiHint.gloss,
      ...(aiHint.senseNote ? { monolingual: aiHint.senseNote, senseNote: aiHint.senseNote } : {}),
      ...(aiHint.category ? { aiCategory: aiHint.category } : {}),
      ...aiPhraseKind(aiHint.category),
      ...(aiHint.lemma && aiHint.lemma !== token ? { lemmaOf: aiHint.lemma } : {}),
      source: 'ai-lookahead',
    };
  }
  const resolvedPackId = localResolution.packId;
  const yomitanPackTitle = localResolution.packTitle;

  // Emit the local entry immediately — this paints the header + (for known
  // words) the translation/definition/IPA essential fold.
  emit({ phase: 'local', entry: local });
  // Synthetic provider attribution when a Yomitan pack covered the word.
  if (local && yomitanPackTitle && hasRealTranslation(local)) {
    emit({
      phase: 'translation',
      entry: local,
      provider: `pack:${yomitanPackTitle}`,
      cached: false,
    });
  }

  /* ── Phases 2-4 run CONCURRENTLY ──────────────────────────────────
   * Translation, multi-source enrichment and (optional) AI are mutually
   * independent — none consumes another's output — so we launch them
   * together and merge + emit each result the moment it lands, instead
   * of summing their latencies. Total wall-clock becomes max(t2,t3,t4)
   * rather than t2+t3+t4. Quality is unchanged: the same sources run
   * with the same merge precedence; only the *ordering* of the awaits
   * changes.
   *
   * Shared state: `local` is the running merged entry. JS is
   * single-threaded, so each `.then` callback runs atomically between
   * await points — there's no true data race. Each phase only writes
   * its own disjoint fields (translation→translation/bilingual,
   * enrichment→synonyms/antonyms/etc., AI→vip.mnemonic/etymology) and
   * never downgrades a value another phase set.
   */
  const needsRemoteTranslation = !hasRealTranslation(local) && !yomitanPackTitle;
  let remoteServed = false;

  // Phase 2 — remote translator.
  const translationTask = (async () => {
    if (!needsRemoteTranslation) return;
    try {
      const remote = await translateText({ text: token, sourceLang });
      if (remote.ok && remote.translatedText) {
        remoteServed = true;
        if (local) {
          local = {
            ...local,
            translation: hasRealTranslation(local) ? local.translation : remote.translatedText,
            bilingual:
              local.bilingual && local.bilingual !== '—'
                ? local.bilingual
                : remote.translatedText,
          };
        } else {
          local = {
            token,
            type: token.includes(' ') ? 'phrase' : 'word',
            translation: remote.translatedText,
            bilingual: remote.translatedText,
          };
        }
        emit({
          phase: 'translation',
          entry: local,
          provider: remote.provider ?? 'offline',
          cached: remote.cached ?? false,
        });
      } else if (!remote.ok) {
        emit({ phase: 'error', scope: 'remote', message: remote.error ?? 'translate failed' });
      }
    } catch (err) {
      emit({
        phase: 'error',
        scope: 'remote',
        message: err instanceof Error ? err.message : 'translate threw',
      });
    }
  })();

  // Phase 3 — multi-source enrichment (the slower extras).
  const enrichmentTask = (async () => {
    try {
      const vipSettings = await getVipSettings();
      const targetLang = (await loadTranslateTargetLang()) || sourceLang;
      const result = await runEnrichment(token, {
        sourceLang,
        targetLang,
        sentence,
        nativeHint: params.nativeHint,
        nativeHintKind: params.nativeHintKind,
        target: params.target,
        decision: params.decision,
        vip: vipSettings,
        purpose: params.purpose ?? 'popover',
        neededBuckets: POPOVER_BUCKETS,
      });
      if (result.needsAccess?.length) needsAccess = result.needsAccess;
      if (result.entry) {
        // Translation precedence, contextual first:
        //   1. a Yomitan pack the user installed (their chosen authority);
        //   2. the enrichment chain's context-ranked gloss — the chain's pool
        //      includes the bundled gloss with a trust bonus, so without a
        //      contextual signal the bundle still wins INSIDE the ranking;
        //      preferring the chain fixes "She runs the company" publishing
        //      the bundle's sense-default `correr` instead of `dirigir`;
        //   3. any real translation already resolved (local/remote) as a
        //      fallback when the chain stayed silent;
        //   4. the chain's value as last resort.
        // This never downgrades a translation the (possibly concurrent)
        // translation phase already set — the chain only wins when it
        // produced a ranked gloss at all.
        const isYomitanPack = !!(resolvedPackId && resolvedPackId !== BUNDLE_PACK_ID);
        // R4A Bloque 6: un campo `rejected` por incompatibilidad NUNCA recupera
        // el valor local; uno `missing` (sin datos) sí puede usar un fallback
        // compatible documentado. El resultado del chain (sentido contextual)
        // tampoco se sobrescribe con un vip local rancio.
        const states = result.fieldStates;
        const isClosed = (state?: string) => state === 'rejected' || state === 'pending';
        const meaningClosed = !aiHint && (isClosed(states?.translation) || isClosed(states?.bilingual));
        const bestTranslation = meaningClosed ? '' : pickPackAwareGloss({
          localTranslation: local!.translation,
          isYomitanPack,
          chainTranslation: result.entry.translation,
        });
        const chainBilingual = (result.entry.bilingual ?? '').trim();
        const chainBilingualReal = chainBilingual !== '' && chainBilingual !== '—';
        // Same contextual contract as translation: the chain's bilingual list
        // is context-ranked (its pool includes the bundled gloss), so it wins
        // over the bundle's sense-default list unless a Yomitan pack authored
        // the local one.
        const bestBilingual = meaningClosed ? '' : pickPackAwareGloss({
          localTranslation: local!.bilingual ?? local!.translation,
          isYomitanPack,
          chainTranslation: chainBilingualReal ? result.entry.bilingual ?? '' : '',
        });
        const localSyn = isClosed(states?.synonyms) ? undefined : local?.synonyms;
        const localAnt = isClosed(states?.antonyms) ? undefined : local?.antonyms;
        const localColl = isClosed(states?.collocations) ? undefined : local?.collocations;
        const localExamples = isClosed(states?.examples) ? undefined : local?.examples;
        const localDefinition = isClosed(states?.monolingual) ? undefined : local?.monolingual;
        const merged: DictionaryEntry = {
          ...(local ?? result.entry),
          translation: aiHint?.gloss ? aiHint.gloss : bestTranslation,
          bilingual: aiHint?.gloss ? aiHint.gloss : bestBilingual,
          ...(aiHint?.category ? { aiCategory: aiHint.category } : {}),
          ...aiPhraseKind(aiHint?.category),
          synonyms: states?.synonyms === 'available'
            ? (result.entry.synonyms ?? localSyn)
            : (result.entry.synonyms ?? localSyn),
          antonyms: result.entry.antonyms ?? localAnt,
          collocations: result.entry.collocations ?? localColl,
          audio: result.entry.audio ?? local?.audio,
          // Merge vip blocks: the contextual chain wins over a stale local
          // vip; a concurrent AI phase's fields survive via the local merge.
          vip: { ...(local?.vip ?? {}), ...(result.entry.vip ?? {}) },
          phonetic: local?.phonetic ?? result.entry.phonetic,
          // Contextual sense selection: when the enrichment chain ranked a
          // definition that matches the sentence better than the offline
          // bundle's default sense, that definition wins. The bundle gloss
          // for "run" is always the motion sense — for "She runs the
          // company" the WordNet manage/operate sense must surface.
          monolingual: aiHint?.senseNote
            ? aiHint.senseNote
            : (isClosed(states?.monolingual)
              ? undefined
              : (result.entry.monolingual ?? localDefinition)),
          ...(aiHint?.senseNote ? { senseNote: aiHint.senseNote } : {}),
          // Same contract as translation: the chain's examples are ranked
          // against the sentence (pickExamples), so when it produced any,
          // they replace the bundle's sense-default example list — otherwise
          // "She runs the company" keeps showing "She ran home."
          examples: isClosed(states?.examples)
            ? []
            : (result.entry.examples?.length ? result.entry.examples : (localExamples ?? [])),
        };
        local = merged;
        emit({ phase: 'enrichment', entry: merged });
      }
    } catch (err) {
      console.warn('[Kivara Lingo] enrichment chain threw', err);
      emit({
        phase: 'error',
        scope: 'enrichment',
        message: err instanceof Error ? err.message : 'enrichment threw',
      });
    }
  })();

  // Phase 4 — AI enrichment (optional).
  const aiTask = (async () => {
    if (!params.includeAi || aiHint?.gloss) return;
    // Everything is inside the try: the SOFT mentions are inside it, and the
    // two `await`s that USED to sit above it (`getAiSettings`,
    // `getResolvedNativeLang`) could reject without anyone hearing — the outer
    // `Promise.allSettled` swallows the rejection, and the popover therefore
    // never receives the `error` phase that says the AI pass did not happen.
    try {
      const settings = await getAiSettings();
      if (!aiConfigured(settings) || !settings.enrichOnHover) return;
      const nativeLang = await getResolvedNativeLang(settings);
      const ai = await enrichWithAi({ token, sentence, sourceLang, nativeLang });
      if (ai.ok) {
        if (local) {
          const newVip = { ...(local.vip ?? {}) };
          if (ai.data.mnemonic && !newVip.mnemonic) newVip.mnemonic = ai.data.mnemonic;
          if (ai.data.etymology && !newVip.etymology) newVip.etymology = ai.data.etymology;
          local = { ...local, vip: newVip };
          emit({ phase: 'enrichment', entry: local });
        }
        emit({ phase: 'ai', data: ai.data });
      } else {
        emit({ phase: 'error', scope: 'ai', message: ai.error });
      }
    } catch (err) {
      emit({
        phase: 'error',
        scope: 'ai',
        message: err instanceof Error ? err.message : 'AI threw',
      });
    }
  })();

  // Wait for all three independent phases to settle.
  await Promise.allSettled([translationTask, enrichmentTask, aiTask]);

  // Telemetry — exactly one bucket per resolve, after we know the outcome.
  // The rejection is CAUGHT: the awaits were floating inside a `void`-ed
  // IIFE before, so a failing `recordLookupHit` became an unhandled rejection
  // that Vitest later reported against whichever test happened to be running.
  void (async () => {
    try {
      if (resolvedPackId) await recordLookupHit(resolvedPackId);
      else if (remoteServed) await recordLookupHit(REMOTE_PACK_ID);
      else await recordMiss(MISS_PACK_ID);
    } catch (err) {
      console.warn('[Kivara Lingo] lookup telemetry failed', err);
    }
  })();

  emit({ phase: 'done', ...(needsAccess.length ? { needsAccess } : {}) });
}
