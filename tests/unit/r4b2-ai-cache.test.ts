import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiEnrichResponse, AiSettings } from '../../src/shared/types';
import { PERSIST_STORE_KEY } from '../../src/shared/store';

const h = vi.hoisted(() => ({
  provider: vi.fn(),
  cache: new Map<string, Record<string, unknown>>(),
  gets: 0,
  puts: 0,
  settings: null as AiSettings | null,
}));

function baseSettings(model: string, baseUrl: string): AiSettings {
  return {
    provider: 'openai-compatible',
    apiKey: 'sk-test',
    baseUrl,
    apiFormat: 'openai-chat',
    model,
    enrichOnSave: false,
    enrichOnHover: false,
    cacheTtlDays: 30,
    preferAiMnemonic: true,
    preferAiEtymology: true,
    enableDalleFallback: false,
  };
}

const DATA = {
  contextualDefinition: 'saludo',
  synonyms: [],
  collocations: [],
  nuancedTranslation: 'hola',
  register: 'neutral' as const,
  appropriateness: '',
  mnemonic: '',
  etymology: '',
};

beforeEach(() => {
  vi.resetModules();
  h.cache.clear();
  h.gets = 0;
  h.puts = 0;
  h.provider.mockReset();
  (chrome.storage.sync.get as unknown as {
    mockImplementation: (fn: () => Promise<unknown>) => void;
  }).mockImplementation(async () => {
    if (!h.settings) return {};
    return { [PERSIST_STORE_KEY]: JSON.stringify({ state: { ai: h.settings } }) };
  });
  vi.doMock('../../src/shared/secret-store', () => ({
    resolveSecret: async (_scope: string, _field: string, fallback: string) => fallback,
  }));
  vi.doMock('../../src/shared/db', () => ({
    aiCacheKey: (provider: string, source: string, native: string, token: string, sentence: string, model = '', baseUrl = '', apiFormat = '') =>
      `${provider}|${source}|${native}|${token}|${sentence}|${model}|${baseUrl}|${apiFormat}`,
    getDB: () => ({
      ai_cache: {
        get: async (key: string) => {
          h.gets += 1;
          return h.cache.get(key);
        },
        put: async (row: Record<string, unknown>) => {
          h.puts += 1;
          h.cache.set(String(row.key), row);
        },
      },
    }),
  }));
  vi.doMock('../../src/background/ai-providers', () => ({
    callAiProvider: (...args: unknown[]) => h.provider(...args),
  }));
});

describe('R4B.2 aiCacheKey model/endpoint separation and bypassCache', () => {
  it('does not serve model A cache when testing model/endpoint B', async () => {
    h.provider.mockImplementation(async (_req: unknown, settings: AiSettings): Promise<AiEnrichResponse> => {
      if (settings.model === 'model-b') {
        return { ok: false, error: 'Endpoint 401', provider: 'openai-compatible' };
      }
      return {
        ok: true,
        data: { ...DATA, provider: settings.provider, latencyMs: 5, cached: false },
      };
    });

    h.settings = baseSettings('model-a', 'https://api.deepseek.com/v1');
    const { enrichWithAi } = await import('../../src/background/ai-enrich');
    const first = await enrichWithAi({ token: 'hello', sentence: 'Hello there.', sourceLang: 'en', nativeLang: 'es' });
    expect(first.ok).toBe(true);
    expect(h.puts).toBe(1);

    h.settings = baseSettings('model-b', 'https://api.deepseek.com/v1');
    const second = await enrichWithAi({ token: 'hello', sentence: 'Hello there.', sourceLang: 'en', nativeLang: 'es' });
    expect(second).toEqual({ ok: false, error: 'Endpoint 401', provider: 'openai-compatible' });
    expect(h.provider).toHaveBeenCalledTimes(2);

    h.settings = baseSettings('model-a', 'https://api.deepseek.com/v1');
    const cached = await enrichWithAi({ token: 'hello', sentence: 'Hello there.', sourceLang: 'en', nativeLang: 'es' });
    expect(cached.ok && cached.data.cached).toBe(true);
    expect(h.provider).toHaveBeenCalledTimes(2);
  });

  it('bypassCache skips read/write and forces a real provider call', async () => {
    h.provider.mockImplementation(async (_req: unknown, settings: AiSettings): Promise<AiEnrichResponse> => ({
      ok: true,
      data: { ...DATA, provider: settings.provider, latencyMs: 5, cached: false },
    }));
    h.settings = baseSettings('model-a', 'https://api.deepseek.com/v1');
    const { enrichWithAi } = await import('../../src/background/ai-enrich');

    await enrichWithAi({ token: 'hello', sentence: 'Hello there.', sourceLang: 'en', nativeLang: 'es' });
    expect(h.puts).toBe(1);
    h.gets = 0;
    const probe = await enrichWithAi({
      token: 'hello', sentence: 'Hello there.', sourceLang: 'en', nativeLang: 'es', bypassCache: true,
    });
    expect(probe.ok && probe.data.cached).toBe(false);
    expect(h.provider).toHaveBeenCalledTimes(2);
    expect(h.gets).toBe(0);
    expect(h.puts).toBe(1);
  });
});
