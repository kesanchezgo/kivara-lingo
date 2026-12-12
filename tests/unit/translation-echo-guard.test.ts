/**
 * «es» when all this is over, you won't have to keep eating junk food
 *
 * That was the owner's second caption line: the ENGLISH source handed straight
 * back with a language label in front, on screen as if it were the translation.
 * The plate's own guard (`normalized !== line`) only caught the BARE echo, so
 * the labelled one was cached and served for the rest of the session.
 *
 * Two defences, both pinned here:
 *   1. the provider chain treats an echo as a FAILURE and falls through to the
 *      next provider (the labelled echo came from the QA stub, and the keyless
 *      Google fallback had a real answer all along);
 *   2. the caption cache refuses to store or serve one — including an entry a
 *      previous build already wrote.
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isEchoTranslation, stripLanguageTag } from '../../src/shared/translation-echo';
import {
  clearTranslationCache,
  readTranslation,
  rememberTranslation,
} from '../../src/content/ui/translation-cache';

const SOURCE = 'when all this is over, you won\'t have to keep eating junk food';

describe('isEchoTranslation · lo que no es una traducción', () => {
  it('rejects the source text handed back verbatim', () => {
    expect(isEchoTranslation(SOURCE, SOURCE)).toBe(true);
    expect(isEchoTranslation(`  ${SOURCE}  `, SOURCE)).toBe(true);
    expect(isEchoTranslation(SOURCE.toUpperCase(), SOURCE)).toBe(true);
  });

  it('rejects it with a language label in front — the shape the owner saw', () => {
    expect(isEchoTranslation(`«es» ${SOURCE}`, SOURCE)).toBe(true);
    expect(isEchoTranslation(`[es] ${SOURCE}`, SOURCE)).toBe(true);
    expect(isEchoTranslation(`(ES) ${SOURCE}`, SOURCE)).toBe(true);
    expect(isEchoTranslation(`es: ${SOURCE}`, SOURCE)).toBe(true);
    // Providers can stack a label per attempt.
    expect(isEchoTranslation(`«es» [en] ${SOURCE}`, SOURCE)).toBe(true);
  });

  it('accepts a real translation, however short', () => {
    expect(isEchoTranslation('cuando todo esto termine', SOURCE)).toBe(false);
    expect(isEchoTranslation('junk food', SOURCE)).toBe(false);
    // An EMPTY answer is not an echo: it has its own (empty-answer) handling.
    expect(isEchoTranslation('', SOURCE)).toBe(false);
    expect(isEchoTranslation(null, SOURCE)).toBe(false);
  });

  it('strips the label without eating the text', () => {
    expect(stripLanguageTag(`«es» ${SOURCE}`)).toBe(SOURCE);
    expect(stripLanguageTag(SOURCE)).toBe(SOURCE);
  });
});

describe('caption cache · un eco no entra', () => {
  afterEach(() => clearTranslationCache());

  it('refuses to store one', () => {
    rememberTranslation(SOURCE, 'en', 'es', { ok: true, translatedText: `«es» ${SOURCE}` } as never);
    expect(readTranslation(SOURCE, 'en', 'es')).toBeNull();
  });

  it('keeps a real translation', () => {
    rememberTranslation(SOURCE, 'en', 'es', { ok: true, translatedText: 'cuando todo esto termine' } as never);
    expect(readTranslation(SOURCE, 'en', 'es')).toBe('cuando todo esto termine');
  });
});

describe('durable cache · un eco guardado por una build vieja no se sirve', () => {
  beforeEach(async () => {
    vi.resetModules();
    const { getDB } = await import('../../src/shared/db');
    await getDB().translation_cache.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('drops the stored echo and translates for real instead', async () => {
    stubChrome({ mode: 'single', provider: 'mymemory' });
    const { getDB, translationCacheKey } = await import('../../src/shared/db');
    const db = getDB();
    const key = translationCacheKey('mymemory', 'en', 'es', SOURCE);
    // The row an older build wrote: the stub's answer (the English source with
    // the target language glued in front), inside its TTL.
    await db.translation_cache.put({
      key,
      provider: 'mymemory',
      sourceLang: 'en',
      targetLang: 'es',
      sourceText: SOURCE,
      translatedText: `«es» ${SOURCE}`,
      expiresAt: Date.now() + 60_000,
      createdAt: Date.now(),
    });
    installEchoFetch('Cuando todo esto termine, no tendrás que seguir comiendo porquerías.');
    const { translateText } = await import('../../src/background/translate');

    const res = await translateText({ text: SOURCE, sourceLang: 'en', targetLang: 'es' });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.translatedText, 'never the source text as its own translation').not.toContain(SOURCE);
    // And the poisoned row is replaced by the real answer, not re-served for
    // the rest of its 30-day TTL.
    expect((await db.translation_cache.get(key))?.translatedText).toBe(res.translatedText);
  });
});

const STORE_KEY = 'kivara-lingo-state';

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
                freeChain: ['mymemory'],
                premiumChain: [],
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

/** The QA stub's exact behaviour: echo the source, tagged with the target. */
function installEchoFetch(echoBody: string, gtxBody?: string): string[] {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      if (url.includes('mymemory')) {
        return new Response(
          JSON.stringify({ responseStatus: 200, responseData: { translatedText: echoBody } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('translate.googleapis.com') && gtxBody) {
        return new Response(gtxBody, { status: 200, headers: { 'content-type': 'application/json' } });
      }
      throw new Error(`unexpected fetch: ${url}`);
    }),
  );
  return calls;
}

describe('translation chain · un eco no se da por bueno', () => {
  beforeEach(async () => {
    vi.resetModules();
    clearTranslationCache();
    // The durable cache survives `resetModules` (fake-indexeddb keeps the
    // storage), so one test's real answer must not answer the next one.
    const { getDB } = await import('../../src/shared/db');
    await getDB().translation_cache.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('falls through to the next provider when the labelled echo is the answer', async () => {
    stubChrome({});
    // The stub echoes the source with the target language glued in front, and
    // the keyless Google endpoint has the real translation.
    installEchoFetch(
      `«es» ${SOURCE}`,
      JSON.stringify([[['cuando todo esto termine, no tendrás que seguir comiendo porquerías', SOURCE, null, null, 3]], null, 'en']),
    );
    const { translateText } = await import('../../src/background/translate');

    const res = await translateText({ text: SOURCE, sourceLang: 'en', targetLang: 'es' });

    expect(res.ok, 'the echo never becomes the second line').toBe(true);
    if (!res.ok) return;
    expect(res.translatedText).not.toContain(SOURCE);
    expect(res.provider, 'the answer came from the next provider').toBe('google');
  });

  it('reports a failure when the only provider echoes (nothing to cache)', async () => {
    stubChrome({ mode: 'single', provider: 'mymemory' });
    installEchoFetch(`«es» ${SOURCE}`);
    const { translateText } = await import('../../src/background/translate');

    const res = await translateText({ text: SOURCE, sourceLang: 'en', targetLang: 'es' });

    // Single mode has no fallback by design: an echo is a failure, not an
    // answer, so the plate shows no second line rather than the English text.
    expect(res.ok).toBe(false);
  });

  it('does not touch a real translation', async () => {
    stubChrome({ mode: 'single', provider: 'mymemory' });
    installEchoFetch('Cuando todo esto termine, no tendrás que seguir comiendo porquerías.');
    const { translateText } = await import('../../src/background/translate');

    const res = await translateText({ text: SOURCE, sourceLang: 'en', targetLang: 'es' });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.translatedText).toBe('Cuando todo esto termine, no tendrás que seguir comiendo porquerías.');
  });
});
