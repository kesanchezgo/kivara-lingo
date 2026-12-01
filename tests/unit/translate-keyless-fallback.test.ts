/**
 * The free chain can be down in full at once. Measured on 2026-12-01 with the
 * owner's profile: MyMemory answered 429 (quota exhausted), lingva.ml 403,
 * translate.plausibility.cloud 502, lingva.lunar.icu an expired certificate,
 * and anonymous LibreTranslate failed too. The bilingual line then vanished
 * silently — the cue kept its source text and no second line.
 *
 * The keyless Google web endpoint (`translate_a/single?client=gtx`) is
 * CORS-open (`Access-Control-Allow-Origin: *`, verified from the extension
 * worker with no host grant) and returned the exact sentence on screen.
 *
 * It is wired as the chain's LAST resort only: never when the user picked a
 * provider in single mode, and never ahead of any configured provider.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const STORE_KEY = 'kivara-lingo-state';
const GTX_BODY = JSON.stringify([
  [['Aún estoy esperando esa invitación, Perry.', 'Still waiting on that invite, Perry.', null, null, 3]],
  null,
  'en',
]);

function stubChrome(translate: Record<string, unknown>): void {
  (globalThis as { chrome?: unknown }).chrome = {
    storage: {
      sync: {
        get: async () => ({
          [STORE_KEY]: JSON.stringify({
            state: {
              translate: {
                mode: 'chain',
                sourceLang: 'en',
                targetLanguage: 'es',
                tiersEnabled: { free: true, premium: true },
                freeChain: ['mymemory', 'lingva'],
                premiumChain: ['deepl', 'google', 'libretranslate'],
                cacheTtlDays: 30,
                ...translate,
              },
            },
            version: 3,
          }),
        }),
      },
    },
  };
}

interface FetchScript {
  mymemory?: 'ok' | 'quota';
  gtx?: 'ok' | 'down';
}

function installFetch(script: FetchScript): string[] {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      if (url.includes('api.mymemory.translated.net')) {
        if (script.mymemory === 'ok') {
          return new Response(
            JSON.stringify({ responseStatus: 200, responseData: { translatedText: 'Hola mundo' } }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response('{"responseStatus":429}', { status: 429 });
      }
      if (url.includes('lingva')) throw new TypeError('Failed to fetch');
      if (url.includes('libretranslate')) return new Response('', { status: 502 });
      if (url.includes('translate.googleapis.com')) {
        if (script.gtx === 'down') return new Response('', { status: 503 });
        return new Response(GTX_BODY, { status: 200, headers: { 'content-type': 'application/json' } });
      }
      throw new Error('unexpected fetch: ' + url);
    }),
  );
  return calls;
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('translation chain · keyless Google as last resort', () => {
  it('translates when every configured provider failed', async () => {
    stubChrome({});
    const calls = installFetch({ mymemory: 'quota', gtx: 'ok' });
    const { translateText } = await import('../../src/background/translate');

    const res = await translateText({
      text: 'Still waiting on that invite, Perry.',
      sourceLang: 'en',
      targetLang: 'es',
    });

    expect(res.ok, 'the bilingual line has text again').toBe(true);
    if (!res.ok) return;
    expect(res.translatedText).toBe('Aún estoy esperando esa invitación, Perry.');
    expect(calls.some((u) => u.includes('translate.googleapis.com')), 'the fallback ran').toBe(true);
  });

  it('does not call the fallback when a configured provider already answered', async () => {
    stubChrome({});
    const calls = installFetch({ mymemory: 'ok', gtx: 'ok' });
    const { translateText } = await import('../../src/background/translate');

    const res = await translateText({
      text: 'A different sentence entirely.',
      sourceLang: 'en',
      targetLang: 'es',
    });

    expect(res.ok).toBe(true);
    expect(calls.some((u) => u.includes('translate.googleapis.com')), 'not a single extra request').toBe(false);
  });

  it('leaves single mode alone — an explicit provider choice is not overridden', async () => {
    stubChrome({ mode: 'single', provider: 'lingva' });
    const calls = installFetch({ gtx: 'ok' });
    const { translateText } = await import('../../src/background/translate');

    const res = await translateText({
      text: 'A third sentence for single mode.',
      sourceLang: 'en',
      targetLang: 'es',
    });

    expect(res.ok).toBe(false);
    expect(calls.some((u) => u.includes('translate.googleapis.com'))).toBe(false);
  });

  it('reports the chain failure when the fallback is down too', async () => {
    stubChrome({});
    installFetch({ mymemory: 'quota', gtx: 'down' });
    const { translateText } = await import('../../src/background/translate');

    const res = await translateText({
      text: 'A fourth sentence, fallback down.',
      sourceLang: 'en',
      targetLang: 'es',
    });

    expect(res.ok).toBe(false);
  });
});
