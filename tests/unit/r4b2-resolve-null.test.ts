import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/content/nlp/yomitan', () => ({
  lookupYomitanTerm: async () => null,
}));
vi.mock('../../src/content/nlp/dictionary', () => ({
  lookupDictionary: () => null,
}));
vi.mock('../../src/background/translate', () => ({
  translateText: async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { ok: false, error: 'offline' };
  },
}));
vi.mock('../../src/background/vip-settings', () => ({
  getVipSettings: async () => ({ enabled: false, perSourceTimeoutMs: 4000, cacheTtlDays: 14 }),
  loadTranslateTargetLang: async () => 'es',
}));
vi.mock('../../src/background/enrichment/orchestrator', () => ({
  runEnrichment: async () => ({
    entry: { token: 'zqplups', type: 'word', translation: 'raro', bilingual: 'raro' },
    fieldStates: {},
  }),
}));
vi.mock('../../src/background/ai-enrich', () => ({
  getAiSettings: async () => ({ provider: 'disabled' }),
  getResolvedNativeLang: async () => 'es',
  enrichWithAi: async () => ({ ok: false, error: 'disabled' }),
}));
vi.mock('../../src/background/phonetic-augment', () => ({
  getMissingPhonetic: async () => '',
}));
vi.mock('../../src/shared/telemetry', () => ({
  BUNDLE_PACK_ID: 'bundle',
  MISS_PACK_ID: 'miss',
  REMOTE_PACK_ID: 'remote',
  recordLookupHit: async () => undefined,
  recordMiss: async () => undefined,
}));

describe('R4B.2 resolve-word with no local dictionary hit', () => {
  it('emits the enrichment phase instead of throwing on a null local entry', async () => {
    const { resolveWordStreaming } = await import('../../src/background/resolve-word');
    const phases: Array<{ phase: string; scope?: string; entry?: Record<string, unknown> | null }> = [];
    await resolveWordStreaming(
      {
        token: 'zqplups',
        sentence: 'A zqplups appeared in the fog.',
        sourceLang: 'en',
        includeAi: false,
      },
      (msg) => phases.push(msg as { phase: string; scope?: string; entry?: Record<string, unknown> | null }),
    );
    expect(phases.some((p) => p.phase === 'error' && p.scope === 'enrichment')).toBe(false);
    const enrichment = phases.find((p) => p.phase === 'enrichment');
    expect(enrichment?.entry).toMatchObject({ translation: 'raro', bilingual: 'raro' });
    expect(phases.at(-1)?.phase).toBe('done');
  });
});
