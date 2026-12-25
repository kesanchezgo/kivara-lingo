import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiSettings } from '../../src/shared/types';

const mocks = vi.hoisted(() => ({
  callAiJson: vi.fn(),
  settings: null as AiSettings | null,
  rows: new Map<string, Record<string, unknown>>(),
}));

beforeEach(() => {
  vi.resetModules();
  mocks.callAiJson.mockReset();
  mocks.rows.clear();
  mocks.settings = {
    provider: 'openai-compatible',
    apiKey: '',
    baseUrl: 'http://127.0.0.1:6660/v1',
    model: 'tr/deepseek/deepseek-v4.1-flash-1214-free',
    enrichOnSave: false,
    enrichOnHover: false,
    cacheTtlDays: 30,
    preferAiMnemonic: true,
    preferAiEtymology: true,
    enableDalleFallback: false,
    preanalyzeSubtitles: true,
  };
  vi.doMock('../../src/background/ai-providers', () => ({
    callAiJson: (...args: unknown[]) => mocks.callAiJson(...args),
  }));
  vi.doMock('../../src/background/ai-enrich', () => ({
    getAiSettings: async () => mocks.settings,
  }));
  vi.doMock('../../src/shared/db', () => ({
    getDB: () => ({
      subtitle_ai_cache: {
        get: async (key: string) => mocks.rows.get(key),
        put: async (row: Record<string, unknown>) => { mocks.rows.set(String(row.key), row); },
        where: () => ({ belowOrEqual: () => ({ delete: async () => 0 }) }),
      },
    }),
  }));
});

afterEach(() => {
  vi.useRealTimers();
});

const WINDOW = {
  cues: [
    { index: 0, text: 'Turn it down.' },
    { index: 1, text: 'She runs the company.' },
  ],
  sourceLang: 'en',
  targetLang: 'es',
};

const VALID = JSON.stringify({
  translations: { '0': 'Bájale el volumen.', '1': 'Ella dirige la empresa.' },
  mwes: [{
    cueIndex: 0, surface: 'turn down', spans: [[0, 4], [8, 12]], lemma: 'turn down',
    category: 'phrasal_verb', gloss: 'bajar el volumen', nuance: 'separable',
  }],
  words: [
    { cueIndex: 1, surface: 'runs', lemma: 'run', pos: 'verb', gloss: 'dirige', senseNote: 'gestionar' },
  ],
});

describe('R4B subtitle AI lookahead service', () => {
  it('calls the model with INPUT data, 15 s timeout, strips thinking and caches 30 days', async () => {
    mocks.callAiJson.mockResolvedValue({
      ok: true,
      text: `<think>private reasoning</think>\n\`\`\`json\n${VALID}\n\`\`\``,
    });
    const { analyzeSubtitleWindow } = await import('../../src/background/subtitle-ai-lookahead');
    const before = Date.now();
    const res = await analyzeSubtitleWindow(WINDOW);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.cached).toBe(false);
    expect(res.block.translations[0]).toBe('Bájale el volumen.');
    expect(res.block.mwes[0]!.spans).toEqual([[0, 4], [8, 12]]);
    expect(mocks.callAiJson).toHaveBeenCalledTimes(1);
    const [call, settings] = mocks.callAiJson.mock.calls[0]! as [
      { system: string; input: { cues: Array<{ text: string }> }; timeoutMs: number },
      AiSettings,
    ];
    expect(call.timeoutMs).toBe(15_000);
    expect(call.system).not.toContain('Turn it down.');
    expect(call.input.cues[0]!.text).toBe('Turn it down.');
    // Keyless loopback is accepted by aiConfigured.
    expect(settings.apiKey).toBe('');
    expect(settings.baseUrl).toBe('http://127.0.0.1:6660/v1');
    const row = [...mocks.rows.values()][0] as { expiresAt: number; promptVersion: number };
    expect(row.expiresAt - before).toBeGreaterThan(29 * 24 * 3600 * 1000);
    expect(row.promptVersion).toBe(1);
  });

  it('serves a cached block with 0 ms and no second provider call', async () => {
    mocks.callAiJson.mockResolvedValue({ ok: true, text: VALID });
    const { analyzeSubtitleWindow } = await import('../../src/background/subtitle-ai-lookahead');
    const first = await analyzeSubtitleWindow(WINDOW);
    expect(first.ok).toBe(true);
    mocks.callAiJson.mockClear();
    const second = await analyzeSubtitleWindow(WINDOW);
    expect(second).toMatchObject({ ok: true, cached: true, latencyMs: 0 });
    expect(mocks.callAiJson).not.toHaveBeenCalled();
  });

  it('does not cache an unreadable answer and drops invented spans/indices', async () => {
    mocks.callAiJson.mockResolvedValue({ ok: true, text: 'not json at all' });
    const { analyzeSubtitleWindow } = await import('../../src/background/subtitle-ai-lookahead');
    const bad = await analyzeSubtitleWindow(WINDOW);
    expect(bad.ok).toBe(false);
    expect(mocks.rows.size).toBe(0);

    mocks.callAiJson.mockResolvedValue({
      ok: true,
      text: JSON.stringify({
        translations: { '0': 'ok', '99': 'bad' },
        mwes: [{ cueIndex: 0, surface: 'invented', lemma: 'x', category: 'idiom', gloss: 'x' }],
        words: [],
      }),
    });
    const partial = await analyzeSubtitleWindow(WINDOW);
    expect(partial.ok).toBe(true);
    if (partial.ok) {
      expect(partial.block.translations).toEqual({ 0: 'ok' });
      expect(partial.block.mwes).toEqual([]);
    }
  });

  it('coalesces concurrent identical windows into one model call', async () => {
    let resolveCall!: (value: unknown) => void;
    mocks.callAiJson.mockImplementation(() => new Promise((resolve) => { resolveCall = resolve; }));
    const { analyzeSubtitleWindow } = await import('../../src/background/subtitle-ai-lookahead');
    const a = analyzeSubtitleWindow(WINDOW);
    const b = analyzeSubtitleWindow(WINDOW);
    await vi.waitFor(() => expect(mocks.callAiJson).toHaveBeenCalledTimes(1));
    resolveCall({ ok: true, text: VALID });
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra.ok).toBe(true);
    expect(rb.ok).toBe(true);
    expect(mocks.callAiJson).toHaveBeenCalledTimes(1);
  });

  it('degrades silently when disabled, same language or preanalysis toggled off', async () => {
    const { analyzeSubtitleWindow } = await import('../../src/background/subtitle-ai-lookahead');
    mocks.settings = { ...mocks.settings!, provider: 'disabled' };
    expect(await analyzeSubtitleWindow(WINDOW)).toEqual({ ok: false, error: 'AI disabled' });
    mocks.settings = { ...mocks.settings!, provider: 'openai-compatible', preanalyzeSubtitles: false };
    expect(await analyzeSubtitleWindow(WINDOW)).toEqual({ ok: false, error: 'Subtitle pre-analysis disabled' });
    mocks.settings = { ...mocks.settings!, preanalyzeSubtitles: true };
    expect(await analyzeSubtitleWindow({ ...WINDOW, targetLang: 'en' })).toEqual({ ok: false, error: 'same-language' });
    expect(mocks.callAiJson).not.toHaveBeenCalled();
  });
});
