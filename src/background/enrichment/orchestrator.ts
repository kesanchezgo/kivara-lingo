/**
 * Enrichment orchestrator.
 *
 * Fans out the request to every enabled source in parallel, waits on
 * each one with its own per-source timeout, and merges the partial
 * results into a single `EnrichmentResult`.
 *
 * Design:
 *
 *  1. Each source is independent. A failure in source A never blocks
 *     sources B/C — we use `Promise.allSettled` so the merger sees
 *     partial results regardless.
 *  2. Sources are toggled by `VipSettings`. The orchestrator skips
 *     disabled sources entirely (no network call, no allocation).
 *  3. The merger preferentially picks higher-quality data when
 *     duplicates exist — Cambridge IPA wins over Free Dictionary,
 *     Forvo audio wins over Google TTS fallback, etc.
 *  4. Results are cached in IndexedDB by `(sourceLang, targetLang,
 *     token)`. Cache TTL is per-source (most VIP sources change
 *     rarely so we default to 14 days).
 */

import type {
  VipSettings,
  EnrichSourceHealth,
  EnrichSourceHealthMap,
  LexicalTarget,
  NativeHintKind,
  ContextDecision,
} from '../../shared/types';
import type {
  EnrichmentContext,
  EnrichmentResult,
  EnrichmentSource,
  SourcePartial,
} from './types';
import { gateSources } from './permissions-gate';
import { t } from '../../shared/i18n/sw';
import { classifyEnrichError } from '../../shared/enrich-health';

import { freeDictionarySource } from './sources/free-dictionary';
import { datamuseSource } from './sources/datamuse';
import { wiktionarySource } from './sources/wiktionary';
import { wiktionaryHtmlSource } from './sources/wiktionary-html';
import { wiktionaryApiSource } from './sources/wiktionary-api';
import { wiktApiSource } from './sources/wiktapi';
import { britannicaDictionarySource } from './sources/britannica-dictionary';
import { wordHippoSource } from './sources/wordhippo';
import { theIdiomsSource } from './sources/the-idioms';
import { mobyThesaurusSource } from './sources/moby-thesaurus';
import { thesaurusComSource } from './sources/thesaurus-com';
import { bundledSource } from './sources/bundled';
import { yomitanPacksSource } from './sources/yomitan-packs';
import { mergeFields } from './merge';
import { cambridgeSource } from './sources/cambridge';
import { oxfordLearnersSource } from './sources/oxford-learners';
import { longmanSource } from './sources/longman';
import { dictionaryComSource } from './sources/dictionary-com';
import { merriamWebsterSource } from './sources/merriam-webster';
import { merriamWebsterThesaurusSource } from './sources/mw-thesaurus';
import { ozdicSource } from './sources/ozdic';
import { ponsSource } from './sources/pons';
import { bablaSource } from './sources/babla';
import { dictCcSource } from './sources/dictcc';
import { reversoSource } from './sources/reverso-context';
import { lingueeSource } from './sources/linguee';
import { promtContextSource } from './sources/promt-context';
import { wordReferenceSource } from './sources/wordreference';
import { spanishDictSource } from './sources/spanishdict';
import { tatoebaSource } from './sources/tatoeba';
import { forvoSource } from './sources/forvo';
import { linguaLibreSource } from './sources/lingua-libre';
import { googleTtsSource } from './sources/google-tts';
import { unsplashSource } from './sources/unsplash';
import { pixabaySource } from './sources/pixabay';
import { bingImagesSource } from './sources/bing-images';
import { openverseSource } from './sources/openverse';
import { wikimediaCommonsSource } from './sources/wikimedia-commons';
import { duckduckgoImagesSource } from './sources/duckduckgo-images';
import { youglishSource } from './sources/youglish';
import { etymonlineSource } from './sources/etymonline';
import { wordnetSource } from './sources/wordnet';
import { sourceGate } from './source-tiers';
import { normalizeTtlDays } from '../../shared/cache-ttl';
import {
  clearMemEnrichmentCache,
  readEnrichmentCache,
  writeEnrichmentCache,
} from './cache';
import type { EnrichmentBucket } from './needed-buckets';

// Re-exported so cache-admin.ts and the SW keep importing the cache surface
// from the orchestrator: a split must not ripple through every call site.
export { clearMemEnrichmentCache };
// The merger lives in merge.ts now; this re-export keeps the orchestrator's
// surface stable for whoever reached it through here before the split.

export { clearEnrichmentCache } from './cache';
import { translateText } from '../translate';

/**
 * Standard tier: always queried regardless of the VIP master switch.
 * Sources here are public/free APIs, open datasets, or public fallbacks;
 * editorial dictionary scraping belongs in VIP. Each source can still be
 * `VipSettings` flag — we just consult the toggle so the user can
 * silence one without flipping the master.
 *
 * Reclassified 2026-05-23 from VIP → Standard:
 *   - etymonline (etymology, public website with no commercial dict)
 *   - bingImages, openverse, wikimediaCommons, duckduckgoImages
 *     (image search APIs, no token)
 *   - tatoeba (CC-BY parallel sentences API)
 *   - linguaLibre (Wikimedia file-search API for native pronunciations)
 *   - youglish (URL-only, no fetch)
 *   - googleTtsFallback (synthetic TTS fallback)
 *
 * VIP tier (the remaining 11) keeps the scrapes of commercial
 * dictionaries (Cambridge / Oxford / Longman / Dictionary.com / Merriam-Webster
 * / Reverso / Linguee / WordReference / SpanishDict / Forvo / Ozdic) +
 * BYOK image APIs (Unsplash, Pixabay).
 */
// STANDARD_SOURCE_KEYS is derived below, after VIP_SOURCES: tier membership lives in source-tiers.ts.

function getStandardSources(vip: VipSettings): EnrichmentSource[] {
  const out: EnrichmentSource[] = [];
  for (const [flag, source] of Object.entries(VIP_SOURCES)) {
    if (!source) continue;
    const k = flag as keyof VipSettings;
    if (vip[k] === true) out.push(source);
  }
  return out.filter((source) => sourceGate(source.id) === 'standard');
}

/**
 * VIP-tier sources, keyed by their `VipSettings` flag. The orchestrator runs
 * only the ones whose flag is `true`. Which permission group each source needs
 * lives in `permissions-gate.ts` next to the gate that applies it.
 */
const VIP_SOURCES: Record<keyof VipSettings, EnrichmentSource | null> = {
  enabled: null,
  perSourceTimeoutMs: null,
  cacheTtlDays: null,
  unsplashAccessKey: null,
  pixabayApiKey: null,

  // Standard tier — runs regardless of `enabled`, but each source is
  // still individually togglable from the UI.
  freeDictionary: freeDictionarySource,
  datamuse: datamuseSource,
  wiktionary: wiktionarySource,
  wiktionaryHtml: wiktionaryHtmlSource,
  wiktionaryApi: wiktionaryApiSource,
  wiktApi: wiktApiSource,
  mobyThesaurus: mobyThesaurusSource,
  thesaurusCom: thesaurusComSource,
  wordHippo: wordHippoSource,
  theIdioms: theIdiomsSource,
  bundled: bundledSource,
  yomitanPacks: yomitanPacksSource,

  britannicaDictionary: britannicaDictionarySource,
  cambridge: cambridgeSource,
  oxfordLearners: oxfordLearnersSource,
  longman: longmanSource,
  // Legacy `collins` toggle now serves Dictionary.com: Collins pages are
  // Cloudflare-gated from MV3 workers, Dictionary.com ships comparable
  // editorial definitions/IPA/audio. The key name is kept so existing
  // user preferences migrate without unexpectedly re-enabling anything.
  collins: dictionaryComSource,
  merriamWebster: merriamWebsterSource,
  merriamWebsterThesaurus: merriamWebsterThesaurusSource,
  // `oxfordCollocations` is a local-pack slot, not a network source:
  // the real OCD data arrives via the `ozdic` mirror above. Null keeps
  // the settings key (and its default-on) without running a phantom source.
  oxfordCollocations: null, // pack-based, handled separately
  ozdic: ozdicSource,
  pons: ponsSource,
  babla: bablaSource,
  dictCc: dictCcSource,
  reverso: reversoSource,
  linguee: lingueeSource,
  promtContext: promtContextSource,
  wordReference: wordReferenceSource,
  spanishDict: spanishDictSource,
  tatoeba: tatoebaSource,
  cambridgeAudio: null, // audio extracted by `cambridgeSource`
  oxfordAudio: null, // audio extracted by `oxfordLearnersSource`
  forvo: forvoSource,
  linguaLibre: linguaLibreSource,
  googleTtsFallback: googleTtsSource,
  unsplash: unsplashSource,
  pixabay: pixabaySource,
  bingImages: bingImagesSource,
  openverse: openverseSource,
  wikimediaCommons: wikimediaCommonsSource,
  duckduckgoImages: duckduckgoImagesSource,
  youglish: youglishSource,
  etymonline: etymonlineSource,
  wordnet: wordnetSource,
};

/**
 * Every source the fan-out CAN run, as its id set — the drift tripwire's
 * ground truth. The tier map in source-tiers.ts grades these one by one, and
 * a source added here without an entry there silently merges with the
 * unknown default (standard/vip: loses the race, stays behind the master).
 * The tier test asserts SOURCE_TIERS covers this set, so a new source fails
 * at add-time instead of at merge-time.
 */
export const ALL_SOURCE_IDS: string[] = Object.values(VIP_SOURCES)
  .filter((s): s is EnrichmentSource => s !== null)
  .map((s) => s.id);

/**
 * Which flags run with the VIP master switch OFF. Derived from VIP_SOURCES +
 * the GATE axis of source-tiers.ts — not the tier axis: 74a5a10 derived it
 * from the tier and shipped Forvo/Unsplash/Pixabay/Promt running with the
 * master off. The set matches the previous hand-kept literal exactly (the
 * source-tiers test pins it), so this is still not a behavior change — it is
 * the same list, kept against drift by construction instead of by hand.
 *
 * Eager, not lazy: it sits after the source table it reads.
 */
const STANDARD_SOURCE_KEYS: Set<keyof VipSettings> = new Set(
  (Object.entries(VIP_SOURCES) as Array<[keyof VipSettings, EnrichmentSource | null]>)
    .filter(([, source]) => source !== null && sourceGate(source.id) === 'standard')
    .map(([flag]) => flag),
);

interface RunOptions {
  /** Source language (BCP-47 primary). */
  sourceLang: string;
  /** Native (target) language. */
  targetLang: string;
  /** Optional sentence the token appears in. */
  sentence?: string;
  /** Optional native-language subtitle running in parallel (altCue). */
  nativeHint?: string;
  /** Provenance of nativeHint; only `native-track` is independent evidence. */
  nativeHintKind?: NativeHintKind;
  /** R4A: identidad exacta de la ocurrencia seleccionada. */
  target?: LexicalTarget;
  /** R4A Bloque 5: decisión contextual compartida del hover. */
  decision?: ContextDecision;
  /** VIP settings to honor. */
  vip: VipSettings;
  /** AbortSignal so the caller can cancel. */
  signal?: AbortSignal;
  /** When `true`, skip cache lookup (force refresh). */
  bypassCache?: boolean;
  /** Ronda 3 — offline/local benchmarks: skip the network example-MT
   *  backfill so a bundled-only run never touches the network. */
  skipExampleBackfill?: boolean;
  /**
   * What the enrichment is for:
   *  - 'popover' (default): the on-hover card. Skips the image sources
   *    (the slowest, ~2-4.5 s each, and least essential when hovering) and
   *    uses a tighter per-source timeout so the card resolves fast. The
   *    image is fetched lazily / at save-time instead.
   *  - 'card': building an Anki note. Runs every enabled source including
   *    images, with the full per-source timeout, because the user has
   *    committed to the card and wants the richest possible result.
   */
  purpose?: 'popover' | 'card';
  /**
   * R4B: buckets the caller really needs (model field mapping / popover
   * profile). Undefined = legacy all-enabled fan-out.
   */
  neededBuckets?: Iterable<EnrichmentBucket>;
  /** R4B: a real video frame is already available; no web-image search. */
  hasFrame?: boolean;
}

/**
 * Image source keys — these are the slowest in the fan-out (Wikimedia
 * Commons / DuckDuckGo / Bing / Openverse do 1-2 round trips each and
 * routinely take 2-4.5 s). They're excluded from the popover path so the
 * card resolves on the fastest text sources, and run only when building
 * an Anki note (or a lazy image fetch).
 */
const IMAGE_SOURCE_KEYS = new Set<keyof VipSettings>([
  'bingImages',
  'openverse',
  'wikimediaCommons',
  'duckduckgoImages',
  'unsplash',
  'pixabay',
]);

/** Local Layer 0 — no network, runs before any remote source. */
const LOCAL_SOURCE_IDS = new Set(['bundled', 'yomitanPacks', 'wordnet']);
/** The four redundant Wiktionary clients; at most ONE runs per lookup. */
const WIKTIONARY_FAMILY = ['wiktionary', 'wiktApi', 'wiktionaryApi', 'wiktionaryHtml'] as const;
/** Remote fallbacks skipped once Layer 0 already covers bilingual+mono+IPA. */
const CORE_FALLBACK_IDS = new Set<string>([...WIKTIONARY_FAMILY, 'freeDictionary']);
/** Extra lexical sources filtered by the caller's mapped fields. */
const SYNONYM_SOURCE_IDS = new Set([
  'datamuse', 'mobyThesaurus', 'thesaurusCom', 'wordHippo', 'merriamWebsterThesaurus',
]);
/**
 * Heavy HTML scrapers that are redundant when Layer 0 already answered or when
 * the user is not in VIP mode (Standard tier runs without the master switch,
 * so without this filter every hover/save fired all four of them).
 */
const HEAVY_SCRAPER_IDS = new Set(['mobyThesaurus', 'thesaurusCom', 'wordHippo', 'etymonline']);
const AUDIO_ONLY_SOURCE_IDS = new Set(['forvo', 'linguaLibre', 'googleTtsFallback']);

function sourceNeededForBuckets(sourceId: string, needed: Set<EnrichmentBucket> | null): boolean {
  if (!needed) return true;
  if (IMAGE_SOURCE_KEYS.has(sourceId as keyof VipSettings)) return needed.has('image');
  if (sourceId === 'youglish') return needed.has('youglish') || needed.has('video');
  if (sourceId === 'etymonline') return needed.has('etymology');
  if (SYNONYM_SOURCE_IDS.has(sourceId)) {
    return needed.has('synonyms') || needed.has('antonyms') || needed.has('collocations');
  }
  if (sourceId === 'ozdic') return needed.has('collocations');
  if (AUDIO_ONLY_SOURCE_IDS.has(sourceId)) return needed.has('audio');
  if (sourceId === 'tatoeba') return needed.has('examples');
  return true;
}

/** Keep at most one member of the redundant Wiktionary family (deterministic). */
function collapseWiktionaryFamily(sources: EnrichmentSource[]): EnrichmentSource[] {
  let chosen: string | null = null;
  for (const id of WIKTIONARY_FAMILY) {
    if (sources.some((s) => s.id === id)) { chosen = id; break; }
  }
  if (!chosen) return sources;
  return sources.filter((s) => !(WIKTIONARY_FAMILY as readonly string[]).includes(s.id) || s.id === chosen);
}

function localCoverageCovered(partials: SourcePartial[]): boolean {
  const hasBilingual = partials.some((p) => (p.translations ?? []).some((t) => t.trim() && t.trim() !== '—'));
  const hasMonolingual = partials.some((p) => (p.definitions ?? []).some((d) => d.trim()));
  const hasIpa = partials.some((p) => Boolean(p.phonetic?.trim()));
  return hasBilingual && hasMonolingual && hasIpa;
}

/* ─── Cache key (module scope: the identity of an entry is decided once here,
 *  not rebuilt — and now testable — on every lookup) ───────────────────── */
/**
 * Schema version of the cached enrichment payload. It is a PREFIX of every
 * cache key, so it MUST be bumped on ANY behavior change of the merge: a
 * stale payload written by an older build looks structurally valid but holds
 * the old rules' output (rankings, caps, dedup), and would be served until
 * the TTL expired. The version, not time, is what invalidates it.
 */
export const ENRICHMENT_CACHE_VERSION = 10;

function bucketSignature(needed: Set<EnrichmentBucket> | null): string {
  if (!needed) return 'all';
  return [...needed].sort().join(',');
}

/**
 * Which text buckets actually have an active source for this `vip` setting.
 * Image is always excluded from the text-cache key (fetched lazily on demand);
 * etymology only exists when the VIP Etymonline source is really enabled.
 * This makes `POPOVER_BUCKETS` and the default `KivaraLingo` save mapping
 * produce the same key in Standard mode, while a smaller request can still
 * never contaminate a richer one.
 */
function bucketIsActive(bucket: EnrichmentBucket, vip: VipSettings): boolean {
  switch (bucket) {
    case 'image':
      return false;
    case 'etymology':
      return Boolean(vip.enabled && vip.etymonline);
    case 'synonyms':
    case 'antonyms':
    case 'collocations':
      return Boolean(
        vip.datamuse
        || (vip.enabled && (
          vip.mobyThesaurus || vip.thesaurusCom || vip.wordHippo
          || vip.merriamWebsterThesaurus || (bucket === 'collocations' && vip.ozdic)
        )),
      );
    case 'youglish':
    case 'video':
      return Boolean(vip.youglish);
    case 'audio':
      return Boolean(
        vip.forvo || vip.linguaLibre || vip.googleTtsFallback
        || (vip.enabled && (vip.cambridgeAudio || vip.oxfordAudio || vip.cambridge || vip.oxfordLearners)),
      );
    default:
      return true;
  }
}

export function makeCacheKey(
  token: string,
  ctx: EnrichmentContext,
  vip: VipSettings,
  _purpose: 'popover' | 'card',
  neededBuckets?: Iterable<EnrichmentBucket> | null,
): string {
  // Tier is part of the key: a word looked up in Standard mode must NOT
  // satisfy a later VIP lookup (the VIP result is a superset). Without
  // this, flipping the VIP switch ON would keep serving the stale
  // Standard-only payload from cache until the TTL expired.
  // R4B: hover and save share ONE text cache identity; images are fetched on
  // demand for card saves that need them (so hover → save is a 0 ms hit).
  const tier = vip.enabled ? 'vip' : 'std';
  const sentence = (ctx.sentence ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  // The native subtitle (altCue) changes the ranking outcome, so it is part
  // of the cache identity: the same word + sentence with a different native
  // line can legitimately pick a different sense.
  const native = (ctx.nativeHint ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  const nativeKind = ctx.nativeHintKind ?? 'unknown';
  // R4A: la identidad de ocurrencia (offsets + spans) forma parte de la clave:
  // dos apariciones de la misma palabra en la misma oración no comparten
  // entrada. Callers legados sin target usan el fallback explícito `legacy`.
  const t = ctx.target;
  const targetKey = t
    ? `${t.startOffset}:${t.endOffset}:${t.occurrenceIndex ?? ''}:${(t.spans ?? []).map((x) => `${x.start}-${x.end}`).join(',')}`
    : 'legacy';
  // R4A.1 Bloque D5: the semantic decision is part of the cache identity.
  // A new decision for the same target/sentence must reconcile, never return
  // the previous sense from cache (both popover and card directions).
  const d = ctx.decision;
  const decisionKey = d
    ? [
        d.senseId ?? '',
        d.mainGloss ?? '',
        (d.compatibleTranslations ?? []).join(','),
        d.confidence ?? '',
        d.userSelected ? 'user' : '',
      ].join(':')
    : 'nodecision';
  const bucketKey = neededBuckets == null
    ? 'all'
    : bucketSignature(new Set([...neededBuckets].filter((bucket) => bucketIsActive(bucket, vip))));
  return `v${ENRICHMENT_CACHE_VERSION}|text|${tier}|${activeSourceSignature(vip)}|${bucketKey}|${ctx.sourceLang}|${ctx.targetLang}|${token.trim().toLowerCase()}|${sentence}|${native}|${nativeKind}|${decisionKey}|${targetKey}`;
}

/**
 * Include the source selection in the cache identity. Previously the key
 * carried only the master tier, so toggling an individual provider still
 * served a result made with the old provider set until the TTL expired.
 * Keep credentials out of the key; only their presence affects which
 * public endpoint can answer.
 */
function activeSourceSignature(vip: VipSettings): string {
  const enabled = Object.entries(VIP_SOURCES)
    .filter(([flag, source]) => {
      if (!source) return false;
      const key = flag as keyof VipSettings;
      return STANDARD_SOURCE_KEYS.has(key)
        ? vip[key] === true
        : vip.enabled && vip[key] === true;
    })
    .map(([flag]) => flag);
  enabled.push(`cambridgeAudio:${vip.cambridgeAudio ? '1' : '0'}`);
  enabled.push(`oxfordAudio:${vip.oxfordAudio ? '1' : '0'}`);
  enabled.push(`timeout:${vip.perSourceTimeoutMs}`);
  enabled.push(`unsplashKey:${vip.unsplashAccessKey ? '1' : '0'}`);
  enabled.push(`pixabayKey:${vip.pixabayApiKey ? '1' : '0'}`);
  return enabled.join(',');
}
/**
 * Last observation per source, kept in the service worker's memory
 * (docs/REDESIGN-V2.md §3 H8). A worker restart clears it — the VIP tab
 * renders an absent entry as "not tested yet", which is the truthful answer
 * after the worker was recycled.
 *
 * `slow` is not an error: the source answered, but it burned through most of
 * the per-source budget, so the user sees "slow" instead of a misleading "ok".
 */
const sourceHealth = new Map<string, EnrichSourceHealth>();
const SLOW_FRACTION = 0.8;
const MAX_ERROR_CHARS = 200;

function recordSourceHealth(
  id: string,
  state: EnrichSourceHealth['state'],
  latencyMs?: number,
  error?: string,
): void {
  sourceHealth.set(id, {
    state,
    latencyMs,
    lastError: error ? error.slice(0, MAX_ERROR_CHARS) : undefined,
    // Classified here so the panel never has to reverse-engineer a provider's
    // phrasing; `classifyEnrichError` is also run panel-side on old snapshots.
    code: state === 'error' ? classifyEnrichError(error) : undefined,
    at: Date.now(),
  });
}

/** Snapshot for `ENRICH_SOURCE_HEALTH`; safe to serialize as-is. */
export function getEnrichmentSourceHealth(): EnrichSourceHealthMap {
  return Object.fromEntries(sourceHealth);
}

/**
 * Re-check ONE source — the VIP tab's per-row "Retry" (prototype parity).
 *
 * Runs the source's real `enrich` against a probe token, so the observation
 * the panel then shows is the SAME KIND the daily path records: same timing,
 * same `recordSourceHealth` call, same classification. A permission gap is
 * reported as an error the classifier reads as the permission family, which
 * is what makes the row's fix line and its "Grant access" action agree.
 *
 * No cache is consulted: the probe exists to measure the source NOW.
 */
export async function probeEnrichmentSource(
  id: string,
  opts: { sourceLang: string; targetLang: string; vip: VipSettings },
): Promise<EnrichSourceHealth | undefined> {
  const source =
    getStandardSources(opts.vip).find((s) => s.id === id)
    ?? Object.values(VIP_SOURCES).find((s) => s?.id === id)
    ?? undefined;
  if (!source) throw new Error(`unknown enrichment source: ${id}`);

  const ctx: EnrichmentContext = {
    sourceLang: opts.sourceLang,
    targetLang: opts.targetLang,
    timeoutMs: opts.vip.perSourceTimeoutMs ?? 4000,
  };
  const gate = await gateSources([source]);
  if (gate.reachable.length === 0) {
    recordSourceHealth(
      source.id,
      'error',
      undefined,
      t('enrich.hostPermissionGate'),
    );
    return sourceHealth.get(source.id);
  }

  const startedAt = Date.now();
  try {
    await source.enrich('time', ctx);
    const latencyMs = Date.now() - startedAt;
    const slowMs = Math.max(250, Math.round(ctx.timeoutMs * SLOW_FRACTION));
    recordSourceHealth(source.id, latencyMs >= slowMs ? 'slow' : 'ok', latencyMs);
  } catch (err) {
    recordSourceHealth(
      source.id,
      'error',
      Date.now() - startedAt,
      err instanceof Error ? err.message : String(err),
    );
  }
  return sourceHealth.get(source.id);
}

/** Forget every observation (tests, and a cache wipe from the VIP tab). */
export function clearEnrichmentSourceHealth(): void {
  sourceHealth.clear();
}

/**
 * E2E-ONLY: replace the health map with canned observations.
 *
 * The parity screenshots need a source IN ERROR without a network: the
 * `__E2E__` door in the service worker is the only caller, and rollup drops
 * both the call and this export from a production bundle (the dist-artifacts
 * test forbids the message name in `dist/` precisely so that stays true).
 */
export function seedEnrichmentSourceHealth(map: EnrichSourceHealthMap): void {
  sourceHealth.clear();
  for (const [id, health] of Object.entries(map)) sourceHealth.set(id, health);
}

/**
 * Run the enrichment chain for `token`. Always returns a result,
 * even when every source failed — fields just stay empty.
 */
export async function runEnrichment(
  token: string,
  opts: RunOptions,
): Promise<EnrichmentResult> {
  const startedAtWall = Date.now();
  const startedAt = performance.now();
  const purpose = opts.purpose ?? 'popover';
  const ctx: EnrichmentContext = {
    sourceLang: opts.sourceLang,
    targetLang: opts.targetLang,
    sentence: opts.sentence,
    nativeHint: opts.nativeHint,
    nativeHintKind: opts.nativeHintKind,
    target: opts.target,
    decision: opts.decision,
    // The popover uses a tighter per-source timeout so one slow scrape
    // can't hold the whole card hostage; the card flow keeps the full
    // budget since the user has committed and wants the richest result.
    timeoutMs:
      purpose === 'popover'
        ? Math.min(opts.vip.perSourceTimeoutMs ?? 4000, 2500)
        : opts.vip.perSourceTimeoutMs ?? 4000,
    signal: opts.signal,
  };

  // Pass BYOK image-source credentials through the ctx — sources read
  // them off the ctx via type cast (see unsplash.ts / pixabay.ts).
  ctx.unsplashAccessKey = opts.vip.unsplashAccessKey;
  ctx.pixabayApiKey = opts.vip.pixabayApiKey;

  const needed: Set<EnrichmentBucket> | null = opts.neededBuckets
    ? new Set(opts.neededBuckets)
    : null;
  const imagesNeeded = purpose === 'card'
    && !opts.hasFrame
    && (needed === null || needed.has('image'));
  // Popover never fetches web images; a card only does when the model asks
  // for them and no real video frame already arrived.
  const skipImages = purpose === 'popover' || !imagesNeeded;
  const ttlDays = normalizeTtlDays(opts.vip.cacheTtlDays);

  const slowMs = Math.max(250, Math.round(ctx.timeoutMs * SLOW_FRACTION));
  const perSourceMs: Record<string, number> = {};

  const runFanout = async (sources: EnrichmentSource[]) => {
    if (sources.length === 0) {
      return {
        sources,
        settled: [] as PromiseSettledResult<{ source: EnrichmentSource; partial: SourcePartial }>[],
      };
    }
    const settled = await Promise.allSettled(
      sources.map(async (s) => {
        const startedAtSrc = Date.now();
        try {
          // Hard per-source budget: some sources make two sequential requests
          // (wiktionaryHtml) or ignore the fetch timeout, doubling the budget
          // to 8 s on a 4 s setting. Abort the source's signal and race a hard
          // timer so one slow provider never stretches the whole card.
          const controller = new AbortController();
          const signal = ctx.signal ? AbortSignal.any([ctx.signal, controller.signal]) : controller.signal;
          const budgetMs = ctx.timeoutMs;
          const abortTimer = setTimeout(() => controller.abort(), budgetMs);
          let hardTimer: ReturnType<typeof setTimeout> | undefined;
          try {
            const partial = await Promise.race([
              s.enrich(token, { ...ctx, signal }),
              new Promise<never>((_resolve, reject) => {
                hardTimer = setTimeout(() => reject(new Error(`source timeout after ${budgetMs}ms`)), budgetMs + 150);
              }),
            ]);
            const latencyMs = Date.now() - startedAtSrc;
            perSourceMs[s.id] = latencyMs;
            recordSourceHealth(s.id, latencyMs >= slowMs ? 'slow' : 'ok', latencyMs);
            // Cambridge and Oxford expose their pronunciation files together
            // with the dictionary payload. Honour the dedicated UI toggles by
            // removing only that field, while retaining their definitions and
            // examples.
            if (
              (s.id === 'cambridge' && !opts.vip.cambridgeAudio) ||
              (s.id === 'oxfordLearners' && !opts.vip.oxfordAudio)
            ) {
              const { audio: _audio, ...withoutAudio } = partial;
              return { source: s, partial: withoutAudio };
            }
            return { source: s, partial };
          } finally {
            // Always clear both timers, including when the source throws or
            // loses the hard-timeout race.
            clearTimeout(abortTimer);
            if (hardTimer) clearTimeout(hardTimer);
          }
        } catch (err) {
          perSourceMs[s.id] = Date.now() - startedAtSrc;
          recordSourceHealth(
            s.id,
            'error',
            Date.now() - startedAtSrc,
            err instanceof Error ? err.message : String(err),
          );
          throw err;
        }
      }),
    );
    return { sources, settled };
  };

  const collect = (
    batch: {
      sources: EnrichmentSource[];
      settled: PromiseSettledResult<{ source: EnrichmentSource; partial: SourcePartial }>[];
    },
    acc: {
      successfulSources: string[];
      failedSources: Array<{ source: string; error: string }>;
      partials: Array<{ source: EnrichmentSource; partial: SourcePartial }>;
    },
  ) => {
    for (let i = 0; i < batch.settled.length; i += 1) {
      const r = batch.settled[i]!;
      const src = batch.sources[i]!;
      if (r.status === 'fulfilled') {
        const p = r.value.partial;
        const fields = Object.entries(p)
          .filter(([, value]) =>
            Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null,
          )
          .map(([field]) => field);
        if (fields.length > 0) {
          acc.successfulSources.push(src.id);
          acc.partials.push({ source: src, partial: p });
        }
      } else {
        const msg = r.reason instanceof Error ? r.reason.message : String(r.reason);
        acc.failedSources.push({ source: src.id, error: msg });
      }
    }
  };

  /** All enabled sources before purpose/bucket filtering. */
  const enabledSources = (): EnrichmentSource[] => {
    const list: EnrichmentSource[] = [...getStandardSources(opts.vip)];
    if (opts.vip.enabled) {
      for (const [flag, source] of Object.entries(VIP_SOURCES)) {
        if (!source) continue;
        const k = flag as keyof VipSettings;
        if (STANDARD_SOURCE_KEYS.has(k)) continue;
        if (opts.vip[k] === true) list.push(source);
      }
    }
    return collapseWiktionaryFamily(list);
  };

  /**
   * Lazy image pass for a card that hit the shared TEXT cache written by a
   * hover (which never fetches images). 0 ms when a real frame exists or the
   * mapping doesn't ask for images.
   */
  const fetchImagesOnDemand = async (
    base: EnrichmentResult,
  ): Promise<{ result: EnrichmentResult; fetched: boolean }> => {
    if (!imagesNeeded || base.vip?.imageUrl) return { result: base, fetched: false };
    let imageSources = enabledSources()
      .filter((s) => IMAGE_SOURCE_KEYS.has(s.id as keyof VipSettings));
    if (needed) imageSources = imageSources.filter((s) => sourceNeededForBuckets(s.id, needed));
    if (imageSources.length === 0) return { result: base, fetched: false };
    const gate = await gateSources(imageSources);
    if (gate.reachable.length === 0) {
      return {
        result: { ...base, needsAccess: [...(base.needsAccess ?? []), ...gate.needsAccess] },
        fetched: false,
      };
    }
    const batch = await runFanout(gate.reachable);
    const acc = {
      successfulSources: [] as string[],
      failedSources: [] as Array<{ source: string; error: string }>,
      partials: [] as Array<{ source: EnrichmentSource; partial: SourcePartial }>,
    };
    collect(batch, acc);
    if (acc.partials.length === 0) return { result: base, fetched: false };
    const mergedImages = mergeFields(token, acc.partials, ctx);
    if (!mergedImages.vip.imageUrl) return { result: base, fetched: false };
    return {
      result: {
        ...base,
        vip: { ...base.vip, imageUrl: mergedImages.vip.imageUrl },
      },
      fetched: true,
    };
  };

  const cacheKey = makeCacheKey(token, ctx, opts.vip, purpose, needed);
  const fullCacheKey = needed ? makeCacheKey(token, ctx, opts.vip, purpose, null) : null;
  if (!opts.bypassCache) {
    // One TTL, shared with the pruner in cache.ts: the reader and the housekeeper
    // answer the same question (how long is a payload current?) and used to answer
    // it with two different literals.
    let cached = await readEnrichmentCache(cacheKey, ttlDays);
    if (!cached && fullCacheKey && fullCacheKey !== cacheKey) {
      // A complete (unbucketed) entry is a superset and may satisfy a subset
      // request; the reverse is never allowed (bucket signature prevents a
      // smaller response from contaminating one that asks for more fields).
      cached = await readEnrichmentCache(fullCacheKey, ttlDays);
    }
    if (cached) {
      const imageStarted = performance.now();
      const { result: withImages, fetched } = await fetchImagesOnDemand(cached);
      if (fetched) {
        const { timings: _timings, ...cacheable } = withImages;
        void writeEnrichmentCache(cacheKey, cacheable, ttlDays).catch(() => {});
      }
      const imageMs = performance.now() - imageStarted;
      return {
        ...withImages,
        timings: {
          startedAt: startedAtWall,
          gateMs: 0,
          fanoutMs: fetched ? Math.round(imageMs) : 0,
          mergeMs: 0,
          exampleBackfillMs: 0,
          totalMs: Math.round(performance.now() - startedAt),
          perSourceMs,
          cached: !fetched,
        },
      };
    }
  }

  // Build the active source list. Standard tier always runs (gated only by
  // per-source toggles, not the VIP master switch).
  let active = enabledSources();
  if (skipImages) {
    active = active.filter((s) => !IMAGE_SOURCE_KEYS.has(s.id as keyof VipSettings));
  }
  if (needed) {
    active = active.filter((s) => sourceNeededForBuckets(s.id, needed));
  }

  // ── Layer 0 (local, <10 ms): packs + bundled + WordNet ───────────────
  const localSources = active.filter((s) => LOCAL_SOURCE_IDS.has(s.id));
  let remoteSources = active.filter((s) => !LOCAL_SOURCE_IDS.has(s.id));

  const successfulSources: string[] = [];
  const failedSources: Array<{ source: string; error: string }> = [];
  const partials: Array<{ source: EnrichmentSource; partial: SourcePartial }> = [];

  const fanoutStarted = performance.now();
  const localBatch = await runFanout(localSources);
  collect(localBatch, { successfulSources, failedSources, partials });

  // Layer 1: only the remote minimum. If Layer 0 already covered bilingual +
  // monolingual + IPA, skip the redundant Wiktionary family and Free
  // Dictionary; keep complementary sources (audio, VIP editorial, …).
  const localPartials = partials.map((p) => p.partial);
  const localCovered = localCoverageCovered(localPartials);
  if (localCovered) {
    remoteSources = remoteSources.filter((s) => !CORE_FALLBACK_IDS.has(s.id));
  }
  if (!opts.vip.enabled) {
    // Non-VIP lookups must not fan out to Moby, Thesaurus.com, WordHippo and
    // Etymonline: Datamuse/local data already cover those needs.
    remoteSources = remoteSources.filter((s) => !HEAVY_SCRAPER_IDS.has(s.id));
  } else if (localCovered) {
    // Layer 0 covers bilingual+mono+IPA, but never etymology: in VIP mode an
    // explicit etymology request keeps Etymonline alive.
    const wantsEtymology = needed == null || needed.has('etymology');
    remoteSources = remoteSources.filter((s) =>
      !HEAVY_SCRAPER_IDS.has(s.id) || (s.id === 'etymonline' && wantsEtymology),
    );
  }

  // OPTIONAL HOST PERMISSIONS — see permissions-gate.ts, which owns the listing
  // (one per lookup, not one per source), the match-pattern comparison and the
  // report the popover turns into its grant CTA.
  const gateStarted = performance.now();
  const gate = await gateSources(remoteSources);
  const permissionBlocked = gate.needsAccess;
  const gateMs = performance.now() - gateStarted;

  const remoteBatch = await runFanout(gate.reachable);
  collect(remoteBatch, { successfulSources, failedSources, partials });
  const fanoutMs = performance.now() - fanoutStarted;

  // Merge.
  const mergeStarted = performance.now();
  const merged = mergeFields(token, partials, ctx);
  const mergeMs = performance.now() - mergeStarted;

  // Backfill native-language translations on examples that came from
  // monolingual sources. Runs before the cache write so the cached payload
  // is already complete; the translator's own IndexedDB cache keeps this
  // from re-hitting provider quotas for a sentence we've seen before.
  const backfillStarted = performance.now();
  if (!opts.skipExampleBackfill) {
    await fillMissingExampleTranslations(
      merged.vip.examples?.slice(0, EXAMPLE_TRANSLATION_LIMIT),
      ctx,
      token,
    );
  }
  const exampleBackfillMs = performance.now() - backfillStarted;
  // Re-render the card's top-4 example lines so the newly filled
  // translations show as `text — translation` (mergeFields built these from
  // the pre-backfill data).
  if (merged.entry && merged.vip.examples && merged.vip.examples.length) {
    merged.entry.examples = merged.vip.examples
      .slice(0, 4)
      .map((example) =>
        example.translation ? `${example.text} — ${example.translation}` : example.text,
      );
  }

  const result: EnrichmentResult = {
    entry: merged.entry,
    vip: merged.vip,
    fieldStates: merged.fieldStates,
    successfulSources,
    failedSources,
    timings: {
      startedAt: startedAtWall,
      gateMs: Math.round(gateMs),
      fanoutMs: Math.round(fanoutMs),
      mergeMs: Math.round(mergeMs),
      exampleBackfillMs: Math.round(exampleBackfillMs),
      totalMs: Math.round(performance.now() - startedAt),
      perSourceMs,
    },
  };
  if (permissionBlocked.length > 0) {
    result.needsAccess = permissionBlocked;
  }

  // Best-effort cache write — never let a write failure surface.
  // The same effective TTL the READ used: the pruner now honors it, so a
  // user's cacheTtlDays: 30 no longer loses rows at the 14-day default.
  const { timings: _timings, ...cacheable } = result;
  void writeEnrichmentCache(cacheKey, cacheable, ttlDays).catch(() => {});
  return result;
}

/* ─── Example translation backfill ────────────────────────────────────── */

/**
 * Sources whose per-example `translation` we trust verbatim. These are
 * editorial/parallel corpora that pair sentences deliberately (professional
 * lexicographers or aligned corpora), so we never second-guess their pairs.
 */
const TRUSTED_TRANSLATION_SOURCES = new Set([
  'promtContext', 'linguee', 'reverso', 'cambridge', 'oxfordLearners',
  'longman', 'dictionaryCom', 'merriamWebster', 'spanishDict', 'wordReference',
  'pons', 'dictCc', 'babla',
]);

/**
 * Sources whose per-example `translation` is community-contributed and can be
 * flat-out wrong (a volunteer mistranslating the sentence). Tatoeba is the
 * canonical case: "I love apples!" once paired with "¡Me encantan las
 * naranjas!". We keep their (excellent) native *sentences* but treat their
 * translation as a hint we may override when it looks suspect.
 */
const REVIEWABLE_TRANSLATION_SOURCES = new Set(['tatoeba']);

/**
 * Strip a Spanish/English word down to a comparable stem: lowercase, drop
 * surrounding punctuation, and collapse a trailing plural `-s`/`-es`. Crude
 * on purpose — it only needs to make "manzana"/"manzanas" and
 * "naranja"/"naranjas" compare equal, not to be a real lemmatizer.
 */
function contentStem(word: string): string {
  const w = word.toLowerCase().replace(/[^\p{L}]/gu, '');
  if (w.length <= 3) return w;
  if (w.endsWith('es')) return w.slice(0, -2);
  if (w.endsWith('s')) return w.slice(0, -1);
  return w;
}

// Function words we ignore when checking whether a translation "mentions" the
// expected gloss — they carry no semantic signal.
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

/**
 * Resolve the expected native gloss for the head token (e.g. apple → manzana)
 * using the same translator the card already trusts. Returns the set of
 * content stems in that gloss, or `null` when unavailable (offline, no dict,
 * provider miss) — in which case the caller must NOT flag anything suspect.
 *
 * We translate the token straight into the TARGET language via `translateText`
 * (cached, provider-chain). `translateToken(token, sourceLang)` is the wrong
 * tool here: it returns a source-language dictionary entry whose `translation`
 * field is not guaranteed to be the target-language gloss (a monolingual EN
 * entry for "apple" carries an English definition, not "manzana").
 */
async function resolveExpectedGlossStems(
  token: string,
  ctx: EnrichmentContext,
): Promise<Set<string> | null> {
  try {
    const res = await translateText({
      text: token,
      sourceLang: ctx.sourceLang,
      targetLang: ctx.targetLang,
    });
    if (!res.ok || !res.translatedText || !res.translatedText.trim()) return null;
    const gloss = res.translatedText.trim();
    // A provider echoing the token back verbatim tells us nothing.
    if (gloss.toLowerCase() === token.trim().toLowerCase()) return null;
    const stems = contentStems(gloss);
    return stems.size ? stems : null;
  } catch {
    return null;
  }
}

/**
 * Decide whether a reviewable source's translation is suspect enough to
 * override. Conservative by design (favours keeping data): flags ONLY when
 *  - we actually know the expected gloss (stems non-null), AND
 *  - the English text really contains the head token, AND
 *  - the translation shares NO content stem with the expected gloss.
 * Any of those failing ⇒ we keep the original translation.
 */
function isSuspectTranslation(
  token: string,
  text: string,
  translation: string,
  glossStems: Set<string> | null,
): boolean {
  if (!glossStems || glossStems.size === 0) return false;
  const tok = token.toLowerCase().trim();
  if (!tok) return false;
  // Only judge sentences that genuinely feature the head word — otherwise the
  // gloss legitimately may not appear.
  if (!text.toLowerCase().includes(tok)) return false;
  const transStems = contentStems(translation);
  if (transStems.size === 0) return false;
  for (const stem of glossStems) {
    if (transStems.has(stem)) return false; // gloss present ⇒ trustworthy
  }
  return true; // token present in EN, but its native gloss is nowhere in ES
}

/**
 * Published examples count: entry.examples renders only the top 4 (and the
 * popover only the top 2). Translating the other ranked examples was pure
 * blocking work on the save path (6-8 s in the 2026-12-20 benchmark).
 */
const EXAMPLE_TRANSLATION_LIMIT = 4;
/** Wall-clock budget the save/hover path may spend waiting for example MT. */
const EXAMPLE_TRANSLATION_BUDGET_MS = 800;

/**
 * Backfill (and, for reviewable sources, repair) `translation` fields on
 * merged examples.
 *
 * Two jobs, one pass:
 *  1. FILL — monolingual dictionaries (Cambridge, Britannica, Wiktionary,
 *     bundled, …) return English-only `text`. We fill the missing native line
 *     via `translateText`.
 *  2. REPAIR — community corpora (tatoeba) ship their own translation, which
 *     is occasionally a volunteer's mistranslation. When such a translation
 *     is suspect (see `isSuspectTranslation`) we override it with our own
 *     provider-chain translation. Editorial/parallel sources
 *     (`TRUSTED_TRANSLATION_SOURCES`) are never second-guessed.
 *
 * Rather than scrape more bilingual sites (fragile) or hand-edit report
 * dumps (a mirror, not the source), we reuse the translator the extension
 * already ships — `translateText` — cached in IndexedDB, debounced, and
 * falling through the user's configured provider chain. The cache means a
 * given sentence is only ever translated once across the whole corpus.
 *
 * Contract:
 *  - Mutates the passed examples in place.
 *  - Never throws: a provider miss (incl. offline mode) leaves the example
 *    untouched, exactly as before.
 *  - Repair is fail-safe: if the expected gloss can't be resolved, NOTHING is
 *    flagged suspect, so we never destroy a good translation on a guess.
 *  - Runs all lookups concurrently; the translator's own debounce + cache
 *    keep quota use sane.
 */
async function fillMissingExampleTranslations(
  examples: Array<{ source: string; text: string; translation?: string }> | undefined,
  ctx: EnrichmentContext,
  token: string,
): Promise<void> {
  if (!examples || examples.length === 0) return;
  // Same source and target language ⇒ nothing to translate.
  if (ctx.sourceLang.slice(0, 2) === ctx.targetLang.slice(0, 2)) return;

  // Whole backfill (including the head-token gloss lookup used to repair
  // reviewable sources) is bounded: it is optional enrichment and must never
  // delay the card by several seconds.
  let budgetTimer: ReturnType<typeof setTimeout> | undefined;
  const task = (async () => {
    // Does any reviewable-source example need judging? Only then do we pay for
    // the head-token gloss lookup.
    const hasReviewable = examples.some(
      (ex) => REVIEWABLE_TRANSLATION_SOURCES.has(ex.source) && ex.translation && ex.text,
    );
    const glossStems = hasReviewable
      ? await resolveExpectedGlossStems(token, ctx)
      : null;

    const pending = examples.filter((ex) => {
      if (!ex.text || ex.text.trim().length === 0) return false;
      if (!ex.translation) return true; // FILL: missing translation
      // REPAIR: reviewable source with a suspect translation.
      if (
        REVIEWABLE_TRANSLATION_SOURCES.has(ex.source) &&
        !TRUSTED_TRANSLATION_SOURCES.has(ex.source) &&
        isSuspectTranslation(token, ex.text, ex.translation, glossStems)
      ) {
        return true;
      }
      return false;
    });
    if (pending.length === 0) return;

    await Promise.all(
      pending.map(async (ex) => {
        try {
          const res = await translateText({
            text: ex.text,
            sourceLang: ctx.sourceLang,
            targetLang: ctx.targetLang,
          });
          if (res.ok && res.translatedText && res.translatedText.trim()) {
            // Guard against a provider echoing the source back verbatim.
            if (res.translatedText.trim().toLowerCase() !== ex.text.trim().toLowerCase()) {
              ex.translation = res.translatedText.trim();
            }
          }
        } catch {
          // Best-effort: leave this example as-is on failure.
        }
      }),
    );
  })();
  await Promise.race([
    task,
    new Promise<void>((resolveBudget) => {
      budgetTimer = setTimeout(resolveBudget, EXAMPLE_TRANSLATION_BUDGET_MS);
    }),
  ]);
  if (budgetTimer) clearTimeout(budgetTimer);
}

