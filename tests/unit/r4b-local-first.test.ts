import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { VipSettings } from '../../src/shared/types';
import type { EnrichmentBucket } from '../../src/background/enrichment/needed-buckets';
import { DEFAULT_VIP } from '../../src/shared/store';

const m = vi.hoisted(() => ({
  bundled: vi.fn(),
  wordnet: vi.fn(),
  yomitanPacks: vi.fn(),
  freeDictionary: vi.fn(),
  wiktionary: vi.fn(),
  wiktionaryHtml: vi.fn(),
  wiktionaryApi: vi.fn(),
  wiktApi: vi.fn(),
  openverse: vi.fn(),
  bingImages: vi.fn(),
  etymonline: vi.fn(),
  youglish: vi.fn(),
  datamuse: vi.fn(),
  mobyThesaurus: vi.fn(),
  thesaurusCom: vi.fn(),
  wordHippo: vi.fn(),
  merriamWebsterThesaurus: vi.fn(),
  ozdic: vi.fn(),
  forvo: vi.fn(),
  tatoeba: vi.fn(),
  cambridge: vi.fn(),
}));

vi.mock('../../src/shared/db', () => ({ getDB: () => ({}) }));
vi.mock('../../src/background/translate', () => ({
  translateText: async () => ({ ok: false, error: 'offline' }),
}));
vi.mock('../../src/background/enrichment/sources/bundled', () => ({
  bundledSource: { id: 'bundled', label: 'Bundled', enrich: m.bundled },
}));
vi.mock('../../src/background/enrichment/sources/wordnet', () => ({
  wordnetSource: { id: 'wordnet', label: 'WordNet', enrich: m.wordnet },
}));
vi.mock('../../src/background/enrichment/sources/yomitan-packs', () => ({
  yomitanPacksSource: { id: 'yomitanPacks', label: 'Yomitan', enrich: m.yomitanPacks },
}));
vi.mock('../../src/background/enrichment/sources/free-dictionary', () => ({
  freeDictionarySource: { id: 'freeDictionary', label: 'Free Dictionary', enrich: m.freeDictionary },
}));
vi.mock('../../src/background/enrichment/sources/wiktionary', () => ({
  wiktionarySource: { id: 'wiktionary', label: 'Wiktionary', enrich: m.wiktionary },
}));
vi.mock('../../src/background/enrichment/sources/wiktionary-html', () => ({
  wiktionaryHtmlSource: { id: 'wiktionaryHtml', label: 'Wiktionary HTML', enrich: m.wiktionaryHtml },
}));
vi.mock('../../src/background/enrichment/sources/wiktionary-api', () => ({
  wiktionaryApiSource: { id: 'wiktionaryApi', label: 'Wiktionary API', enrich: m.wiktionaryApi },
}));
vi.mock('../../src/background/enrichment/sources/wiktapi', () => ({
  wiktApiSource: { id: 'wiktApi', label: 'WiktApi', enrich: m.wiktApi },
}));
vi.mock('../../src/background/enrichment/sources/openverse', () => ({
  openverseSource: { id: 'openverse', label: 'Openverse', enrich: m.openverse },
}));
vi.mock('../../src/background/enrichment/sources/bing-images', () => ({
  bingImagesSource: { id: 'bingImages', label: 'Bing', enrich: m.bingImages },
}));
vi.mock('../../src/background/enrichment/sources/etymonline', () => ({
  etymonlineSource: { id: 'etymonline', label: 'Etymonline', enrich: m.etymonline },
}));
vi.mock('../../src/background/enrichment/sources/youglish', () => ({
  youglishSource: { id: 'youglish', label: 'YouGlish', enrich: m.youglish },
}));
vi.mock('../../src/background/enrichment/sources/datamuse', () => ({
  datamuseSource: { id: 'datamuse', label: 'Datamuse', enrich: m.datamuse },
}));
vi.mock('../../src/background/enrichment/sources/moby-thesaurus', () => ({
  mobyThesaurusSource: { id: 'mobyThesaurus', label: 'Moby', enrich: m.mobyThesaurus },
}));
vi.mock('../../src/background/enrichment/sources/thesaurus-com', () => ({
  thesaurusComSource: { id: 'thesaurusCom', label: 'Thesaurus', enrich: m.thesaurusCom },
}));
vi.mock('../../src/background/enrichment/sources/wordhippo', () => ({
  wordHippoSource: { id: 'wordHippo', label: 'WordHippo', enrich: m.wordHippo },
}));
vi.mock('../../src/background/enrichment/sources/mw-thesaurus', () => ({
  merriamWebsterThesaurusSource: { id: 'merriamWebsterThesaurus', label: 'MW Thesaurus', enrich: m.merriamWebsterThesaurus },
}));
vi.mock('../../src/background/enrichment/sources/ozdic', () => ({
  ozdicSource: { id: 'ozdic', label: 'Ozdic', enrich: m.ozdic },
}));
vi.mock('../../src/background/enrichment/sources/forvo', () => ({
  forvoSource: { id: 'forvo', label: 'Forvo', enrich: m.forvo },
}));
vi.mock('../../src/background/enrichment/sources/tatoeba', () => ({
  tatoebaSource: { id: 'tatoeba', label: 'Tatoeba', enrich: m.tatoeba },
}));
vi.mock('../../src/background/enrichment/sources/cambridge', () => ({
  cambridgeSource: { id: 'cambridge', label: 'Cambridge', enrich: m.cambridge },
}));

const { clearMemEnrichmentCache, ENRICHMENT_CACHE_VERSION, makeCacheKey, runEnrichment } = await import(
  '../../src/background/enrichment/orchestrator'
);

function vipWith(overrides: Partial<VipSettings>): VipSettings {
  const allFalse = Object.fromEntries(
    Object.entries(DEFAULT_VIP).map(([k, v]) => [k, typeof v === 'boolean' ? false : v]),
  ) as VipSettings;
  return {
    ...allFalse,
    perSourceTimeoutMs: 200,
    ...overrides,
  };
}

beforeEach(() => {
  clearMemEnrichmentCache();
  for (const fn of Object.values(m)) fn.mockReset();
  m.bundled.mockResolvedValue({});
  m.wordnet.mockResolvedValue({});
  m.yomitanPacks.mockResolvedValue({});
  m.freeDictionary.mockResolvedValue({ translations: ['casa'] });
  m.wiktionary.mockResolvedValue({ translations: ['vivienda'] });
  m.wiktionaryHtml.mockResolvedValue({});
  m.wiktionaryApi.mockResolvedValue({});
  m.wiktApi.mockResolvedValue({});
  m.cambridge.mockResolvedValue({ definitions: ['a building'] });
  m.openverse.mockResolvedValue({});
});

describe('R4B Local-First enrichment and bucket filtering', () => {
  it('skips redundant Wiktionary/freeDictionary when Layer 0 covers bilingual+mono+IPA, keeping VIP editorial', async () => {
    m.bundled.mockResolvedValue({
      translations: ['casa'],
      definitions: ['a building for people'],
      phonetic: '/haʊs/',
    });
    const vip = vipWith({
      enabled: true,
      bundled: true,
      freeDictionary: true,
      wiktionary: true,
      wiktionaryHtml: true,
      wiktionaryApi: true,
      wiktApi: true,
      cambridge: true,
    });
    const res = await runEnrichment('house', {
      sourceLang: 'en', targetLang: 'es', sentence: 'I live in this house.',
      vip, purpose: 'card', bypassCache: true,
    });
    expect(m.bundled).toHaveBeenCalledTimes(1);
    expect(m.freeDictionary).not.toHaveBeenCalled();
    expect(m.wiktionary).not.toHaveBeenCalled();
    expect(m.wiktionaryHtml).not.toHaveBeenCalled();
    expect(m.wiktionaryApi).not.toHaveBeenCalled();
    expect(m.wiktApi).not.toHaveBeenCalled();
    expect(m.cambridge).toHaveBeenCalledTimes(1);
    expect(res.entry?.translation).toBe('casa');
    expect(res.entry?.phonetic).toBe('/haʊs/');
  });

  it('runs only ONE Wiktionary client when Layer 0 did not cover the core fields', async () => {
    m.bundled.mockResolvedValue({ translations: ['casa'] });
    const vip = vipWith({
      enabled: true,
      bundled: true,
      freeDictionary: true,
      wiktionary: true,
      wiktionaryHtml: true,
      wiktionaryApi: true,
      wiktApi: true,
    });
    await runEnrichment('house', {
      sourceLang: 'en', targetLang: 'es', sentence: 'I live in this house.',
      vip, purpose: 'card', bypassCache: true,
    });
    expect(m.freeDictionary).toHaveBeenCalledTimes(1);
    expect(m.wiktionary).toHaveBeenCalledTimes(1);
    expect(m.wiktionaryHtml).not.toHaveBeenCalled();
    expect(m.wiktionaryApi).not.toHaveBeenCalled();
    expect(m.wiktApi).not.toHaveBeenCalled();
  });

  it('never calls synonym/antonym/collocation/etymology/YouGlish/audio/image sources for a core-only mapping', async () => {
    const vip = vipWith({
      enabled: true,
      freeDictionary: true,
      wiktionary: true,
      wiktionaryHtml: true,
      wiktionaryApi: true,
      wiktApi: true,
      datamuse: true,
      mobyThesaurus: true,
      thesaurusCom: true,
      wordHippo: true,
      merriamWebsterThesaurus: true,
      etymonline: true,
      youglish: true,
      openverse: true,
      bingImages: true,
      forvo: true,
      tatoeba: true,
      ozdic: true,
    });
    await runEnrichment('house', {
      sourceLang: 'en', targetLang: 'es', sentence: 'I live in this house.',
      vip,
      purpose: 'card',
      neededBuckets: new Set(['core']),
      hasFrame: true,
      bypassCache: true,
    });
    expect(m.freeDictionary).toHaveBeenCalledTimes(1);
    for (const fn of [
      m.datamuse, m.mobyThesaurus, m.thesaurusCom, m.wordHippo,
      m.merriamWebsterThesaurus, m.etymonline, m.youglish, m.openverse,
      m.bingImages, m.forvo, m.tatoeba, m.ozdic,
    ]) {
      expect(fn).not.toHaveBeenCalled();
    }
  });

  it('shares the text cache between hover and save and fetches web images only on demand', async () => {
    m.freeDictionary.mockResolvedValue({ translations: ['casa'], definitions: ['a building'] });
    m.openverse.mockResolvedValue({
      imageCandidates: [{ url: 'https://images.example/house.jpg', title: 'A house', tags: ['house'] }],
    });
    const vip = vipWith({ freeDictionary: true, openverse: true });
    const base = { sourceLang: 'en', targetLang: 'es', sentence: 'I live in this house.', vip };
    const ctx = { sourceLang: 'en', targetLang: 'es', timeoutMs: 1000, sentence: base.sentence };
    expect(makeCacheKey('house', ctx, vip, 'popover')).toBe(makeCacheKey('house', ctx, vip, 'card'));

    // Hover: text only, images skipped; result cached under the shared key.
    const hover = await runEnrichment('house', { ...base, purpose: 'popover' });
    expect(hover.entry?.translation).toBe('casa');
    expect(m.freeDictionary).toHaveBeenCalledTimes(1);
    expect(m.openverse).not.toHaveBeenCalled();

    // Save needs image (no frame): text cache hits, ONLY images run lazily.
    const card = await runEnrichment('house', {
      ...base,
      purpose: 'card',
      neededBuckets: new Set(['core', 'image']),
      hasFrame: false,
    });
    expect(m.freeDictionary).toHaveBeenCalledTimes(1);
    expect(m.openverse).toHaveBeenCalledTimes(1);
    expect(card.vip.imageUrl).toBe('https://images.example/house.jpg');
  });

  it('returns the cached card in 0 ms without image calls when a real frame arrived', async () => {
    m.freeDictionary.mockResolvedValue({ translations: ['casa'], definitions: ['a building'] });
    const vip = vipWith({ freeDictionary: true, openverse: true });
    await runEnrichment('house', {
      sourceLang: 'en', targetLang: 'es', sentence: 'I live in this house.', vip, purpose: 'popover',
    });
    const card = await runEnrichment('house', {
      sourceLang: 'en', targetLang: 'es', sentence: 'I live in this house.', vip,
      purpose: 'card',
      neededBuckets: new Set(['core']),
      hasFrame: true,
    });
    expect(card.timings?.cached).toBe(true);
    expect(m.openverse).not.toHaveBeenCalled();
    expect(m.freeDictionary).toHaveBeenCalledTimes(1);
  });

  it('separates text bucket identities, excludes image, and lets a full entry satisfy a subset', async () => {
    expect(ENRICHMENT_CACHE_VERSION).toBe(10);
    m.freeDictionary.mockResolvedValue({ translations: ['casa'], definitions: ['a building'] });
    m.datamuse.mockResolvedValue({ synonyms: ['residence'] });
    m.openverse.mockResolvedValue({
      imageCandidates: [{ url: 'https://images.example/house.jpg', title: 'A house', tags: ['house'] }],
    });
    const vip = vipWith({ freeDictionary: true, openverse: true, datamuse: true });
    const base = { sourceLang: 'en', targetLang: 'es', sentence: 'I live in this house.', vip };
    const ctx = { sourceLang: 'en', targetLang: 'es', timeoutMs: 1000, sentence: base.sentence };
    const minimalKey = makeCacheKey('house', ctx, vip, 'card', new Set(['core']));
    const richerKey = makeCacheKey('house', ctx, vip, 'card', new Set(['core', 'synonyms']));
    expect(minimalKey).not.toBe(richerKey);
    expect(minimalKey).not.toBe(makeCacheKey('house', ctx, vip, 'card', null));
    // Images are lazy, so the text identity ignores the image bucket.
    expect(makeCacheKey('house', ctx, vip, 'card', new Set(['core', 'image']))).toBe(minimalKey);

    // Minimal hover caches only the core response.
    const hover = await runEnrichment('house', {
      ...base, purpose: 'popover', neededBuckets: new Set(['core']),
    });
    expect(hover.entry?.translation).toBe('casa');
    expect(m.freeDictionary).toHaveBeenCalledTimes(1);
    expect(m.openverse).not.toHaveBeenCalled();

    // A richer text request must NOT reuse the minimal entry as complete.
    const richer = await runEnrichment('house', {
      ...base,
      purpose: 'card',
      neededBuckets: new Set(['core', 'synonyms']),
    });
    expect(richer.entry?.translation).toBe('casa');
    expect(m.freeDictionary).toHaveBeenCalledTimes(2);
    expect(m.datamuse).toHaveBeenCalledTimes(1);

    // A complete (all-buckets) entry CAN satisfy a subset request.
    clearMemEnrichmentCache();
    m.freeDictionary.mockClear();
    m.datamuse.mockClear();
    m.openverse.mockClear();
    const full = await runEnrichment('house', { ...base, purpose: 'card' });
    expect(full.vip.imageUrl).toBe('https://images.example/house.jpg');
    expect(m.freeDictionary).toHaveBeenCalledTimes(1);
    expect(m.openverse).toHaveBeenCalledTimes(1);
    const subset = await runEnrichment('house', {
      ...base, purpose: 'popover', neededBuckets: new Set(['core']),
    });
    expect(subset.timings?.cached).toBe(true);
    expect(m.freeDictionary).toHaveBeenCalledTimes(1);
    expect(m.openverse).toHaveBeenCalledTimes(1);
  });

  it('skips heavy scrapers when not in VIP mode or when Layer 0 covers core fields', async () => {
    m.datamuse.mockResolvedValue({ synonyms: ['house'] });
    const heavy = [m.mobyThesaurus, m.thesaurusCom, m.wordHippo, m.etymonline];
    const buckets = new Set<EnrichmentBucket>(['core', 'synonyms', 'antonyms', 'collocations', 'etymology']);
    const standardVip = vipWith({
      enabled: false,
      bundled: true,
      datamuse: true,
      mobyThesaurus: true,
      thesaurusCom: true,
      wordHippo: true,
      etymonline: true,
    });
    await runEnrichment('house', {
      sourceLang: 'en', targetLang: 'es', sentence: 'I live in this house.',
      vip: standardVip, purpose: 'card', neededBuckets: buckets, bypassCache: true,
    });
    for (const fn of heavy) expect(fn).not.toHaveBeenCalled();
    expect(m.datamuse).toHaveBeenCalledTimes(1);

    m.datamuse.mockClear();
    m.bundled.mockResolvedValue({
      translations: ['casa'], definitions: ['a building for people'], phonetic: '/haʊs/',
    });
    m.datamuse.mockResolvedValue({ synonyms: ['house'] });
    m.etymonline.mockResolvedValue({ etymology: 'From Old English hus.' });
    const vipVip = vipWith({
      enabled: true,
      bundled: true,
      datamuse: true,
      mobyThesaurus: true,
      thesaurusCom: true,
      wordHippo: true,
      etymonline: true,
    });
    await runEnrichment('house', {
      sourceLang: 'en', targetLang: 'es', sentence: 'I live in this house.',
      vip: vipVip, purpose: 'card', neededBuckets: buckets, bypassCache: true,
    });
    // VIP + explicit etymology request keeps Etymonline alive despite Layer 0.
    expect(m.etymonline).toHaveBeenCalledTimes(1);
    for (const fn of [m.mobyThesaurus, m.thesaurusCom, m.wordHippo]) expect(fn).not.toHaveBeenCalled();
  });

  it('shares a 0 ms text cache hit between popover buckets and default KivaraLingo save', async () => {
    const { POPOVER_BUCKETS, neededBucketsForMapping } = await import(
      '../../src/background/enrichment/needed-buckets'
    );
    const { normalizeAnkiMapping } = await import('../../src/shared/anki-model');
    m.freeDictionary.mockResolvedValue({ translations: ['casa'], definitions: ['a building'] });
    m.datamuse.mockResolvedValue({ synonyms: [] });
    const vip = vipWith({ freeDictionary: true, datamuse: true });
    const base = { sourceLang: 'en', targetLang: 'es', sentence: 'I live in this house.', vip };
    const hover = await runEnrichment('house', {
      ...base, purpose: 'popover', neededBuckets: POPOVER_BUCKETS,
    });
    expect(hover.entry?.translation).toBe('casa');
    expect(m.freeDictionary).toHaveBeenCalledTimes(1);

    const mapping = normalizeAnkiMapping({
      ankiUrl: '', deckName: '', modelName: 'KivaraLingo', fieldSources: {},
    });
    const saveBuckets = neededBucketsForMapping(mapping, { hasFrame: false, token: 'house', pos: 'noun' });
    const card = await runEnrichment('house', {
      ...base, purpose: 'card', neededBuckets: saveBuckets, hasFrame: false,
    });
    expect(card.timings?.cached).toBe(true);
    expect(m.freeDictionary).toHaveBeenCalledTimes(1);
  });

  it('keeps Etymonline alive for VIP full requests (neededBuckets omitted) with Layer 0 covered', async () => {
    m.bundled.mockResolvedValue({
      translations: ['casa'], definitions: ['a building for people'], phonetic: '/haʊs/',
    });
    m.datamuse.mockResolvedValue({ synonyms: [] });
    m.etymonline.mockResolvedValue({ etymology: 'From Old English hus.' });
    const vipVip = vipWith({
      enabled: true,
      bundled: true,
      datamuse: true,
      mobyThesaurus: true,
      thesaurusCom: true,
      wordHippo: true,
      etymonline: true,
    });
    await runEnrichment('house', {
      sourceLang: 'en', targetLang: 'es', sentence: 'I live in this house.',
      vip: vipVip, purpose: 'card', bypassCache: true,
    });
    expect(m.etymonline).toHaveBeenCalledTimes(1);
    for (const fn of [m.mobyThesaurus, m.thesaurusCom, m.wordHippo]) expect(fn).not.toHaveBeenCalled();
  });

  it('normalizes synonym buckets against VIP gating in bucketIsActive', () => {
    const vip = vipWith({
      enabled: false,
      datamuse: false,
      mobyThesaurus: true,
      thesaurusCom: true,
      wordHippo: true,
    });
    const ctx = { sourceLang: 'en', targetLang: 'es', timeoutMs: 1000, sentence: 'A house.' };
    expect(makeCacheKey('house', ctx, vip, 'card', new Set(['core', 'synonyms'])))
      .toBe(makeCacheKey('house', ctx, vip, 'card', new Set(['core'])));
  });
});

describe('R4B neededBuckets mapping helper', () => {
  it('keeps popover buckets free of images, YouGlish and heavy etymology scraping', async () => {
    const { POPOVER_BUCKETS } = await import('../../src/background/enrichment/needed-buckets');
    expect(POPOVER_BUCKETS.has('etymology')).toBe(false);
    expect(POPOVER_BUCKETS.has('image')).toBe(false);
    expect(POPOVER_BUCKETS.has('youglish')).toBe(false);
  });

  it('maps model fields and suppresses frame-fallback images for function words', async () => {
    const { neededBucketsForMapping, shouldUseWebImageFallback } = await import(
      '../../src/background/enrichment/needed-buckets'
    );
    const mapping = {
      ankiUrl: '', deckName: '', modelName: 'KivaraLingo',
      fieldSources: {
        word: 'selection', sentence: 'cue', meaning: 'bilingual', definition: 'monolingual',
        sentenceAudio: 'sentence-audio', synonymField: 'synonyms', collocationField: 'collocations',
        etymField: 'etymology', videoField: 'video-link', imageField: 'image', frameField: 'frame',
        nuance: 'ai-nuance', examples: 'examples', freq: 'frequency',
      },
    } as never;
    const concrete = neededBucketsForMapping(mapping, { hasFrame: false, token: 'house', pos: 'noun' });
    for (const bucket of ['core', 'image', 'synonyms', 'collocations', 'etymology', 'youglish', 'audio', 'examples', 'frequency']) {
      expect(concrete.has(bucket as never)).toBe(true);
    }
    // Valid frame: no web-image bucket at all.
    const withFrame = neededBucketsForMapping({
      ...(mapping as object),
      fieldSources: { Word: 'selection', Image: 'frame' },
    } as never, { hasFrame: true, token: 'house' });
    expect(withFrame.has('image')).toBe(false);
    // Fallback frame + function word: filtered; concrete expression allowed.
    const pronoun = neededBucketsForMapping({
      ankiUrl: '', deckName: '', modelName: 'KivaraLingo',
      fieldSources: { Word: 'selection', Image: 'frame' },
    }, { hasFrame: false, token: 'it', pos: 'pronoun' });
    expect(pronoun.has('image')).toBe(false);
    expect(shouldUseWebImageFallback({ token: 'it', pos: 'pronoun' })).toBe(false);
    expect(shouldUseWebImageFallback({ token: 'quickly' })).toBe(false);
    expect(shouldUseWebImageFallback({ token: 'turn it down' })).toBe(true);
    expect(shouldUseWebImageFallback({ token: 'chimes' })).toBe(true);
    // Explicit `image` field always asks for the image bucket.
    const explicit = neededBucketsForMapping({
      ankiUrl: '', deckName: '', modelName: 'KivaraLingo',
      fieldSources: { Word: 'selection', Image: 'image' },
    }, { hasFrame: false, token: 'it', pos: 'pronoun' });
    expect(explicit.has('image')).toBe(true);
  });
});
