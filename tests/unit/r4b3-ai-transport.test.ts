import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AiSettings } from '../../src/shared/types';

const BASE: AiSettings = {
  provider: 'openai',
  apiKey: 'sk-test',
  model: 'gpt-4o-mini',
  enrichOnSave: false,
  enrichOnHover: false,
  cacheTtlDays: 30,
  preferAiMnemonic: true,
  preferAiEtymology: true,
  enableDalleFallback: false,
};

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function bodyOf(fetchMock: { mock: { calls: unknown[][] } }, call = 0): Record<string, unknown> {
  return JSON.parse(String((fetchMock.mock.calls[call]![1] as RequestInit).body)) as Record<string, unknown>;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('R4B.3 AI token budgets and Anthropic prefill', () => {
  it('gives Gemini Pro room for hidden thinking and keeps Flash at the requested budget', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return jsonResponse({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] });
    });
    vi.stubGlobal('fetch', fetchMock);
    const { callAiJson } = await import('../../src/background/ai-providers');

    await callAiJson({ system: 'JSON', input: { line: 'x' }, maxTokens: 600 }, {
      ...BASE, provider: 'google-ai', apiKey: 'k', model: 'gemini-2.5-pro',
    });
    const pro = bodies[0]!.generationConfig as Record<string, unknown>;
    expect(Number(pro.maxOutputTokens)).toBeGreaterThanOrEqual(1500);
    expect('thinkingConfig' in pro).toBe(false);

    await callAiJson({ system: 'JSON', input: { line: 'x' }, maxTokens: 600 }, {
      ...BASE, provider: 'google-ai', apiKey: 'k', model: 'gemini-2.5-flash',
    });
    const flash = bodies[1]!.generationConfig as Record<string, unknown>;
    expect(flash.maxOutputTokens).toBe(600);
    expect(flash.thinkingConfig).toEqual({ thinkingBudget: 0 });
  });

  it('gives o-series models reasoning + response headroom', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({
      choices: [{ message: { content: '{"ok":true}' } }],
    }));
    vi.stubGlobal('fetch', fetchMock);
    const { callAiJson } = await import('../../src/background/ai-providers');
    await callAiJson({ system: 'JSON', input: { line: 'x' }, maxTokens: 600 }, {
      ...BASE, model: 'o4-mini',
    });
    const body = bodyOf(fetchMock);
    expect(Number(body.max_completion_tokens)).toBeGreaterThanOrEqual(1600);
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('max_tokens');
  });

  it.each(['claude-sonnet-4-6', 'claude-opus-4-7'])(
    '%s does not send assistant prefill and parses a complete JSON answer',
    async (model) => {
      const fetchMock = vi.fn(async () => jsonResponse({
        content: [{ type: 'text', text: '{"ok":true}' }],
      }));
      vi.stubGlobal('fetch', fetchMock);
      const { callAiJson } = await import('../../src/background/ai-providers');
      const res = await callAiJson({ system: 'JSON', input: { line: 'x' } }, {
        ...BASE, provider: 'anthropic', apiKey: 'sk-ant', model,
      });
      expect(res).toEqual({ ok: true, text: '{"ok":true}' });
      const messages = bodyOf(fetchMock).messages as Array<{ role: string }>;
      expect(messages).toHaveLength(1);
      expect(messages[0]!.role).toBe('user');
    },
  );

  it('keeps prefill on claude-haiku-4-5 and retries once without it on HTTP 400', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      if (bodies.length === 1) return new Response('prefill unsupported', { status: 400 });
      return jsonResponse({ content: [{ type: 'text', text: '{"ok":true}' }] });
    });
    vi.stubGlobal('fetch', fetchMock);
    const { callAiJson } = await import('../../src/background/ai-providers');
    const res = await callAiJson({ system: 'JSON', input: { line: 'x' } }, {
      ...BASE, provider: 'anthropic', apiKey: 'sk-ant', model: 'claude-custom-4',
    });
    expect(res).toEqual({ ok: true, text: '{"ok":true}' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((bodies[0]!.messages as unknown[]).length).toBe(2);
    expect((bodies[1]!.messages as unknown[]).length).toBe(1);

    bodies.length = 0;
    fetchMock.mockClear();
    fetchMock.mockImplementation(async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return jsonResponse({ content: [{ type: 'text', text: '"ok":true}' }] });
    });
    const haiku = await callAiJson({ system: 'JSON', input: { line: 'x' } }, {
      ...BASE, provider: 'anthropic', apiKey: 'sk-ant', model: 'claude-haiku-4-5',
    });
    expect(haiku).toEqual({ ok: true, text: '{"ok":true}' });
    expect((bodies[0]!.messages as unknown[]).length).toBe(2);
  });

  it('openai-compatible anthropic-messages: no prefill for Claude 4.6+, retry once on 400 otherwise', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return jsonResponse({ content: [{ type: 'text', text: '{"ok":true}' }] });
    });
    vi.stubGlobal('fetch', fetchMock);
    const { callAiJson } = await import('../../src/background/ai-providers');
    const settings: AiSettings = {
      ...BASE,
      provider: 'openai-compatible',
      baseUrl: 'https://api.together.xyz/v1',
      apiFormat: 'anthropic-messages',
      apiKey: 'sk-t',
      model: 'claude-sonnet-4-6',
    };
    const res = await callAiJson({ system: 'JSON', input: { line: 'x' } }, settings);
    expect(res).toEqual({ ok: true, text: '{"ok":true}' });
    expect((bodies[0]!.messages as unknown[]).length).toBe(1);

    bodies.length = 0;
    fetchMock.mockClear();
    fetchMock.mockImplementation(async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      if (bodies.length === 1) return new Response('prefill unsupported', { status: 400 });
      return jsonResponse({ content: [{ type: 'text', text: '{"ok":true}' }] });
    });
    const retried = await callAiJson({ system: 'JSON', input: { line: 'x' } }, {
      ...settings, model: 'claude-custom-4',
    });
    expect(retried).toEqual({ ok: true, text: '{"ok":true}' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((bodies[0]!.messages as unknown[]).length).toBe(2);
    expect((bodies[1]!.messages as unknown[]).length).toBe(1);
  });
});
