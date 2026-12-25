import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AiSettings } from '../../src/shared/types';
import { classifyAiTestError } from '../../src/shared/ai-test-errors';

const BASE: AiSettings = {
  provider: 'openai-compatible',
  apiKey: '',
  baseUrl: 'http://127.0.0.1:11434/v1',
  model: 'mock-good',
  enrichOnSave: false,
  enrichOnHover: false,
  cacheTtlDays: 30,
  preferAiMnemonic: true,
  preferAiEtymology: true,
  enableDalleFallback: false,
};

function classify(error: string, baseUrl = BASE.baseUrl, model = BASE.model) {
  return classifyAiTestError({
    provider: 'openai-compatible',
    apiKey: '',
    model,
    baseUrl,
    error,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('R4B.4 honest AI test-connection errors', () => {
  it('propagates model not found from a 404 JSON body and classifies it honestly', async () => {
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({ error: { message: "model 'bad-model' not found" } }),
      { status: 404, headers: { 'content-type': 'application/json' } },
    ));
    vi.stubGlobal('fetch', fetchMock);
    const { callAiJson } = await import('../../src/background/ai-providers');
    const result = await callAiJson(
      { system: 'JSON', input: { line: 'x' } },
      { ...BASE, model: 'bad-model' },
    );
    expect(result).toMatchObject({ ok: false, error: 'Endpoint 404: model not found' });
    expect(classify(result.ok ? '' : result.error, BASE.baseUrl, 'bad-model'))
      .toBe('aicompat.errModelNotFound');
  });

  it('keeps a generic 404 body as the endpoint-not-found classification', async () => {
    const fetchMock = vi.fn(async () => new Response('404 page not found', { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    const { callAiJson } = await import('../../src/background/ai-providers');
    const result = await callAiJson(
      { system: 'JSON', input: { line: 'x' } },
      { ...BASE, baseUrl: 'http://127.0.0.1:11434' },
    );
    expect(result).toMatchObject({ ok: false, error: 'Endpoint 404' });
    expect(classify(result.ok ? '' : result.error, 'http://127.0.0.1:11434', BASE.model))
      .toBe('aicompat.err404');
  });

  it('reports a closed loopback port as local server unreachable, not as CORS', async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    vi.stubGlobal('fetch', fetchMock);
    const { callAiJson } = await import('../../src/background/ai-providers');
    const result = await callAiJson(
      { system: 'JSON', input: { line: 'x' } },
      { ...BASE, baseUrl: 'http://127.0.0.1:11439/v1' },
    );
    expect(result).toMatchObject({ ok: false, error: 'Failed to fetch' });
    expect(classify(result.ok ? '' : result.error, 'http://127.0.0.1:11439/v1'))
      .toBe('aicompat.errUnreachable');
    expect(classify('net::ERR_CONNECTION_REFUSED', 'http://127.0.0.1:11439/v1'))
      .toBe('aicompat.errUnreachable');
  });

  it('keeps an explicit CORS failure as CORS', () => {
    expect(classify('CORS blocked by client', 'http://127.0.0.1:11434/v1'))
      .toBe('aicompat.errCors');
    expect(classify('Cross-Origin Request Blocked', 'http://127.0.0.1:11434/v1'))
      .toBe('aicompat.errCors');
  });
});
