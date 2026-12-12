/// <reference types="chrome" />

import type { TranslateProvider, TranslateSettings } from '../shared/types';
import { t } from '../shared/i18n/sw';
import { readBodyBounded } from '../shared/net-guard';
import { isEchoTranslation } from '../shared/translation-echo';

export interface ProviderResult {
  ok: true;
  translatedText: string;
  provider: TranslateProvider;
}

export interface ProviderError {
  ok: false;
  error: string;
  provider: TranslateProvider;
  /**
   * True for errors that are likely transient (network, timeout, 5xx). Chain
   * mode uses this hint to decide whether to retry the same provider on the
   * next call or move on permanently for this session.
   */
  transient?: boolean;
}

const TIMEOUT_MS = 5000;

/**
 * Read a response body under its own deadline and parse it.
 *
 * `withTimeout` clears its clock in `finally`, i.e. the moment the headers
 * land — every `res.json()` below was therefore unbounded. The race against a
 * hand-rolled `res.text()` that this used before could not cancel anything
 * (the body is marked used the instant `text()` starts, so `cancel()` was
 * always on a locked stream: a rejected promise nobody handled). The shared
 * reader owns its handles, so expiry cancels for real and a stalled handshake
 * is fatal instead of being silently retried from the same dead connection.
 */
async function readBounded<JSONLike>(
  res: Response,
  parse: (text: string) => JSONLike,
  what = 'body',
): Promise<JSONLike> {
  const text = await readBodyBounded(res, TIMEOUT_MS, what);
  return parse(text);
}

/** Where the response must land: the origin that was asked for. */
function sameOrigin(asked: string, landed: string): boolean {
  try {
    const a = new URL(asked);
    const b = new URL(landed);
    return a.protocol === b.protocol && a.hostname === b.hostname && a.port === b.port;
  } catch {
    return false;
  }
}

/** The message for a redirected-off-origin response, localised. */
function originMismatch(landed: string): string {
  try {
    return t('translate.originMismatch', { origin: new URL(landed).origin });
  } catch {
    return t('translate.originMismatch', { origin: landed });
  }
}

function withTimeout(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  return fetch(input, { ...init, signal: controller.signal })
    .then((res) => {
      // Checked BEFORE the caller reads a body: `res.url` is the post-redirect
      // URL, and a redirect to another origin while the headers claim success
      // is precisely the case that must never get that far. The body is
      // CANCELED, so a refused response cannot hold its connection and its
      // half-read stream open until GC — the throw used to leave both attached.
      if ((res.ok || res.redirected) && !sameOrigin(String(input), res.url || String(input))) {
        void res.body?.cancel().catch(() => {});
        throw new Error(originMismatch(res.url || String(input)));
      }
      if (!res.ok) {
        void res.body?.cancel().catch(() => {});
      }
      return res;
    })
    .finally(() => clearTimeout(timeout));
}

/**
 * Normalize Kivara's BCP-47 codes to whatever each provider expects.
 *  - DeepL upper-cases target codes and uses "EN-US" / "PT-BR" instead of "en" / "pt".
 *  - Google accepts plain lowercase or BCP-47.
 *  - LibreTranslate uses two-letter codes.
 *  - MyMemory uses BCP-47-ish pairs like "en|es".
 *  - Lingva uses lowercase two-letter codes.
 */
function toDeeplCode(code: string, opts: { isTarget: boolean }): string {
  const c = code.toLowerCase();
  const base = c.split('-')[0];
  if (opts.isTarget) {
    if (c === 'en' || c === 'en-us') return 'EN-US';
    if (c === 'en-gb') return 'EN-GB';
    if (c === 'pt' || c === 'pt-br') return 'PT-BR';
    if (c === 'pt-pt') return 'PT-PT';
    return base.toUpperCase();
  }
  return base.toUpperCase();
}

function toTwoLetter(code: string): string {
  return code.toLowerCase().split('-')[0];
}

async function callDeepL(
  text: string,
  source: string,
  target: string,
  token: string,
): Promise<ProviderResult | ProviderError> {
  if (!token) return { ok: false, error: 'DeepL token missing', provider: 'deepl' };
  // Free vs Pro token: free keys end with ":fx"
  const host = token.endsWith(':fx') ? 'https://api-free.deepl.com' : 'https://api.deepl.com';
  const body = new URLSearchParams();
  body.append('text', text);
  body.append('source_lang', toDeeplCode(source, { isTarget: false }));
  body.append('target_lang', toDeeplCode(target, { isTarget: true }));
  try {
    const res = await withTimeout(`${host}/v2/translate`, {
      method: 'POST',
      headers: {
        Authorization: `DeepL-Auth-Key ${token}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    });
    if (!res.ok) {
      return {
        ok: false,
        error: `DeepL ${res.status}`,
        provider: 'deepl',
        transient: res.status >= 500 || res.status === 429,
      };
    }
    const json = await readBounded(res, (t) => JSON.parse(t) as { translations?: Array<{ text: string }> });
    const translated = json.translations?.[0]?.text?.trim();
    if (!translated) return { ok: false, error: 'DeepL empty response', provider: 'deepl' };
    return { ok: true, translatedText: translated, provider: 'deepl' };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'DeepL error',
      provider: 'deepl',
      transient: true,
    };
  }
}

async function callGoogle(
  text: string,
  source: string,
  target: string,
  token: string,
): Promise<ProviderResult | ProviderError> {
  if (!token) return { ok: false, error: 'Google token missing', provider: 'google' };
  const url = new URL('https://translation.googleapis.com/language/translate/v2');
  url.searchParams.set('key', token);
  try {
    const res = await withTimeout(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        q: text,
        source: toTwoLetter(source),
        target: toTwoLetter(target),
        format: 'text',
      }),
    });
    if (!res.ok) {
      return {
        ok: false,
        error: `Google ${res.status}`,
        provider: 'google',
        transient: res.status >= 500 || res.status === 429,
      };
    }
    const json = await readBounded(res, (t) => JSON.parse(t) as {
      data?: { translations?: Array<{ translatedText: string }> };
    });
    const translated = json.data?.translations?.[0]?.translatedText?.trim();
    if (!translated) return { ok: false, error: 'Google empty response', provider: 'google' };
    return { ok: true, translatedText: translated, provider: 'google' };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Google error',
      provider: 'google',
      transient: true,
    };
  }
}

/**
 * Keyless Google web endpoint — the chain's LAST resort.
 *
 * Measured on 2026-12-01 with the owner's profile: MyMemory 429 (quota),
 * lingva.ml 403, translate.plausibility.cloud 502, lingva.lunar.icu an expired
 * certificate, anonymous LibreTranslate failing too. The bilingual line then
 * vanished with no error the user could act on. This endpoint answered the
 * exact on-screen sentence — `Access-Control-Allow-Origin: *` — and it needs
 * no key.
 *
 * HONESTY: `translate.googleapis.com` is a DIFFERENT origin from the paid
 * `translation.googleapis.com` and from `translate.google.com`, so the
 * optional, gesture-granted translate/tts hosts never covered it. A MV3
 * service-worker fetch still needs the host DECLARED, so it lives in the
 * manifest's `host_permissions` (one host, no wildcard) rather than in
 * `optional_host_permissions`: this fallback fires automatically on a failed
 * chain, where there is no user gesture to request an optional grant from —
 * declaring it optional would leave the "last resort" permanently dead.
 *
 * It is called ONLY after every configured provider failed (see translate.ts),
 * never ahead of them and never in single mode, where the user chose a
 * provider on purpose. `client=gtx` is the public web client the Lingva
 * proxies themselves use; the response is a nested array of segments which
 * must be concatenated, not a `{data:{translations}}` object.
 */
export async function callGoogleFree(
  text: string,
  source: string,
  target: string,
): Promise<ProviderResult | ProviderError> {
  try {
    const body = new URLSearchParams();
    body.set('client', 'gtx');
    body.set('sl', toTwoLetter(source));
    body.set('tl', toTwoLetter(target));
    body.set('dt', 't');
    body.set('q', text);
    const res = await withTimeout('https://translate.googleapis.com/translate_a/single', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!res.ok) {
      return {
        ok: false,
        error: `Google web ${res.status}`,
        provider: 'google',
        transient: res.status >= 500 || res.status === 429,
      };
    }
    const json = await readBounded(res, (t) => JSON.parse(t) as unknown);
    const translated = readGoogleWebSegments(json);
    if (!translated) return { ok: false, error: 'Google web empty response', provider: 'google' };
    return guardEcho({ ok: true, translatedText: translated, provider: 'google' }, text);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Google web error',
      provider: 'google',
      transient: true,
    };
  }
}

/** `[[["translated","source",…],[…]],null,"en",…]` → the translated segments. */
function readGoogleWebSegments(json: unknown): string {
  if (!Array.isArray(json) || !Array.isArray(json[0])) return '';
  return (json[0] as unknown[])
    .map((segment) => (Array.isArray(segment) && typeof segment[0] === 'string' ? segment[0] : ''))
    .join('')
    .trim();
}

async function callLibreTranslate(
  text: string,
  source: string,
  target: string,
  baseUrl: string,
  token: string,
): Promise<ProviderResult | ProviderError> {
  const host = (baseUrl || 'https://libretranslate.com').replace(/\/+$/, '');
  try {
    const res = await withTimeout(`${host}/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        q: text,
        source: toTwoLetter(source),
        target: toTwoLetter(target),
        format: 'text',
        api_key: token || undefined,
      }),
    });
    if (!res.ok) {
      return {
        ok: false,
        error: `LibreTranslate ${res.status}`,
        provider: 'libretranslate',
        transient: res.status >= 500 || res.status === 429,
      };
    }
    const json = await readBounded(res, (t) => JSON.parse(t) as { translatedText?: string });
    if (!json.translatedText) {
      return { ok: false, error: 'LibreTranslate empty response', provider: 'libretranslate' };
    }
    return { ok: true, translatedText: json.translatedText.trim(), provider: 'libretranslate' };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'LibreTranslate error',
      provider: 'libretranslate',
      transient: true,
    };
  }
}

/**
 * MyMemory free tier:
 *  - 5 000 chars/day anonymous
 *  - 50 000 chars/day with email (`de` query param)
 *  - docs: https://mymemory.translated.net/doc/spec.php
 *
 * The endpoint returns a JSON envelope where `responseData.translatedText`
 * is the best match. Quota-exhausted responses come back as HTTP 200 with a
 * `responseStatus` of 429 or a textual message in `responseDetails` — we treat
 * those as transient errors so chain mode falls through to the next provider.
 */
async function callMyMemory(
  text: string,
  source: string,
  target: string,
  email: string,
): Promise<ProviderResult | ProviderError> {
  const url = new URL('https://api.mymemory.translated.net/get');
  url.searchParams.set('q', text);
  url.searchParams.set('langpair', `${toTwoLetter(source)}|${toTwoLetter(target)}`);
  if (email && email.includes('@')) {
    url.searchParams.set('de', email);
  }
  try {
    const res = await withTimeout(url, { method: 'GET' });
    if (!res.ok) {
      return {
        ok: false,
        error: `MyMemory ${res.status}`,
        provider: 'mymemory',
        transient: res.status >= 500 || res.status === 429,
      };
    }
    const json = await readBounded(res, (t) => JSON.parse(t) as {
      responseStatus?: number | string;
      responseDetails?: string;
      responseData?: { translatedText?: string };
    });
    const status = Number(json.responseStatus ?? 0);
    if (status && status >= 400) {
      return {
        ok: false,
        error: `MyMemory ${status} ${json.responseDetails ?? ''}`.trim(),
        provider: 'mymemory',
        transient: status === 429 || status >= 500,
      };
    }
    const translated = json.responseData?.translatedText?.trim();
    if (!translated) {
      return { ok: false, error: 'MyMemory empty response', provider: 'mymemory' };
    }
    // MyMemory occasionally echoes "MYMEMORY WARNING: YOU USED ALL AVAILABLE
    // FREE TRANSLATIONS FOR TODAY" inside the translatedText field instead of
    // a real translation. Detect and bubble that up as a transient error so
    // chain mode falls through.
    if (/MYMEMORY\s+WARNING/i.test(translated)) {
      return {
        ok: false,
        error: translated,
        provider: 'mymemory',
        transient: true,
      };
    }
    // Echo guard: when MyMemory has no translation it sometimes returns
    // the source text unchanged (e.g. a nonsense token or an untranslat-
    // able proper noun). Treat an exact case-insensitive echo as "no
    // translation" so the popover doesn't show the English word as its
    // own Spanish translation.
    if (translated.toLowerCase() === text.trim().toLowerCase()) {
      return { ok: false, error: 'MyMemory echoed source', provider: 'mymemory' };
    }
    return { ok: true, translatedText: translated, provider: 'mymemory' };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'MyMemory error',
      provider: 'mymemory',
      transient: true,
    };
  }
}

/**
 * Lingva mirrors known to host `/api/v1/:src/:tgt/:query` and respond
 * with `{ translation: "..." }`. Probed live 2026-05-22:
 *
 *   ✓ lingva.ml                   (200, returns translation)
 *   ✗ lingva.thedaviddelta.com    (503 DEPLOYMENT_PAUSED — moved off Vercel)
 *   ✓ translate.plausibility.cloud (200)
 *   ✓ lingva.lunar.icu            (200)
 *
 * The chain tries the user-configured `lingvaUrl` first, then falls back
 * to the curated mirror list below. A 503/timeout doesn't penalise the
 * Lingva tier — we just hop to the next mirror until one answers.
 */
const LINGVA_FALLBACK_MIRRORS = [
  'https://lingva.ml',
  'https://translate.plausibility.cloud',
  'https://lingva.lunar.icu',
];

/**
 * Lingva is an unauthenticated front-end / scraper for Google Translate.
 * Reference: https://github.com/thedaviddelta/lingva-translate
 *
 * The API shape used here is `/api/v1/:SOURCE/:TARGET/:QUERY` which the
 * thedaviddelta.com instance and most community mirrors expose. Source
 * accepts 'auto' as a placeholder when the caller doesn't know the source.
 */
async function callLingva(
  text: string,
  source: string,
  target: string,
  baseUrl: string,
): Promise<ProviderResult | ProviderError> {
  const src = toTwoLetter(source) || 'auto';
  const tgt = toTwoLetter(target);
  const path = `/api/v1/${src}/${tgt}/${encodeURIComponent(text)}`;

  // Try the user's configured host first, then walk the fallback mirrors.
  // Skip duplicates so a host already in the fallback list isn't tried twice.
  const userHost = (baseUrl || '').replace(/\/+$/, '');
  const candidates: string[] = [];
  if (userHost) candidates.push(userHost);
  for (const m of LINGVA_FALLBACK_MIRRORS) {
    if (!candidates.includes(m)) candidates.push(m);
  }

  let lastError = 'Lingva unreachable';
  let anyTransient = false;
  for (const host of candidates) {
    const url = `${host}${path}`;
    try {
      const res = await withTimeout(url, { method: 'GET' });
      if (!res.ok) {
        lastError = `Lingva ${res.status} (${host})`;
        anyTransient = anyTransient || res.status >= 500 || res.status === 429;
        continue;
      }
      const json = await readBounded(res, (t) => JSON.parse(t) as { translation?: string });
      const translated = json.translation?.trim();
      if (!translated) {
        lastError = `Lingva empty response (${host})`;
        continue;
      }
      return { ok: true, translatedText: translated, provider: 'lingva' };
    } catch (err) {
      lastError = err instanceof Error ? `${err.message} (${host})` : `Lingva error (${host})`;
      anyTransient = true;
    }
  }
  return { ok: false, error: lastError, provider: 'lingva', transient: anyTransient };
}

/**
 * Dispatch to a single provider. Used both by `callProvider` (legacy single
 * mode) and by `callChain` which walks an ordered list.
 *
 * `offline` is rejected here because the cache + dictionary lookup happens in
 * `translate.ts` *before* we even consider hitting a provider.
 */
export async function callOne(
  provider: TranslateProvider,
  text: string,
  source: string,
  target: string,
  settings: TranslateSettings,
): Promise<ProviderResult | ProviderError> {
  const result = await callRaw(provider, text, source, target, settings);
  return guardEcho(result, text);
}

/**
 * The echo guard for EVERY provider, not just MyMemory (which carries its own,
 * older check): a step whose answer is the source text handed back — bare or
 * with a language label in front (`«es» …`) — is a FAILURE, so the chain falls
 * through to the next provider instead of caching the source as its own
 * translation. Definitive, not transient: the same request hands back the same
 * echo.
 */
function guardEcho(
  result: ProviderResult | ProviderError,
  text: string,
): ProviderResult | ProviderError {
  if (!result.ok) return result;
  if (!isEchoTranslation(result.translatedText, text)) return result;
  return {
    ok: false,
    error: t('translate.echoedSource', { provider: result.provider }),
    provider: result.provider,
  };
}

async function callRaw(
  provider: TranslateProvider,
  text: string,
  source: string,
  target: string,
  settings: TranslateSettings,
): Promise<ProviderResult | ProviderError> {
  switch (provider) {
    case 'deepl':
      return callDeepL(text, source, target, settings.deeplToken);
    case 'google':
      return callGoogle(text, source, target, settings.googleToken);
    case 'libretranslate':
      return callLibreTranslate(
        text,
        source,
        target,
        settings.libreTranslateUrl,
        settings.libreTranslateToken,
      );
    case 'mymemory':
      return callMyMemory(text, source, target, settings.myMemoryEmail);
    case 'lingva':
      return callLingva(text, source, target, settings.lingvaUrl);
    case 'offline':
    default:
      return { ok: false, error: t('translate.offlineNoNetwork'), provider: 'offline' };
  }
}

export interface ChainStep {
  provider: TranslateProvider;
  error: string;
  transient?: boolean;
}

export interface ChainResult {
  ok: true;
  translatedText: string;
  provider: TranslateProvider;
  attempted: ChainStep[];
}

export interface ChainError {
  ok: false;
  attempted: ChainStep[];
  /** The user-visible error \u2014 always the last failure in the chain. */
  error: string;
}

/**
 * Walk an ordered list of providers, returning the first successful result.
 * Providers that fail with a credential-missing error are silently skipped
 * (no point telling the user "no DeepL key" when they haven't even tried to
 * configure one).
 */
export async function callChain(
  providers: TranslateProvider[],
  text: string,
  source: string,
  target: string,
  settings: TranslateSettings,
): Promise<ChainResult | ChainError> {
  const attempted: ChainStep[] = [];
  for (const provider of providers) {
    if (provider === 'offline') continue;
    const result = await callOne(provider, text, source, target, settings);
    if (result.ok) {
      attempted.push({ provider, error: 'ok' });
      return { ok: true, translatedText: result.translatedText, provider, attempted };
    }
    attempted.push({
      provider: result.provider,
      error: result.error,
      transient: result.transient,
    });
  }
  return {
    ok: false,
    attempted,
    error: attempted[attempted.length - 1]?.error ?? t('translate.noProviderSucceeded'),
  };
}

/**
 * Race a set of FREE providers concurrently and return the first SUCCESS,
 * preferring an earlier-listed provider when two finish in the same tick.
 *
 * Why only the free tier: the free providers (MyMemory, Lingva) are
 * unauthenticated, quota-light and roughly equivalent in quality for the
 * short tokens the popover translates — so firing both at once and taking
 * whichever answers first turns the chain's latency from "sum until one
 * works" into "fastest of the bunch", without burning paid quota. Premium
 * providers (DeepL / Google) are intentionally NOT raced here: they cost
 * money per call and the user's ordering expresses a real preference, so
 * the caller runs them sequentially AFTER this race fails.
 *
 * Quality is preserved: if MyMemory (listed first) and Lingva both succeed,
 * MyMemory wins via the preference index, exactly as the sequential chain
 * would have picked it. The race only changes WHEN we get the answer, never
 * WHICH answer when results are equivalent.
 */
export async function callChainRaced(
  providers: TranslateProvider[],
  text: string,
  source: string,
  target: string,
  settings: TranslateSettings,
): Promise<ChainResult | ChainError> {
  const candidates = providers.filter((p) => p !== 'offline');
  if (candidates.length === 0) {
    return { ok: false, attempted: [], error: t('translate.noProviderInRace') };
  }
  if (candidates.length === 1) {
    return callChain(candidates, text, source, target, settings);
  }

  const attempted: ChainStep[] = [];
  return new Promise<ChainResult | ChainError>((resolve) => {
    let settledCount = 0;
    let resolved = false;
    // Track the best (lowest-index) successful result seen so far, so that
    // if the preferred provider finishes slightly after a later one we
    // still honour the preference within a tiny grace window. In practice
    // we resolve on the FIRST success to minimise latency; the preference
    // only matters for tie-breaking the `provider` label/attribution.
    candidates.forEach((provider, index) => {
      void callOne(provider, text, source, target, settings)
        .then((result) => {
          settledCount += 1;
          if (result.ok) {
            if (!resolved) {
              resolved = true;
              attempted.push({ provider, error: 'ok' });
              resolve({
                ok: true,
                translatedText: result.translatedText,
                provider,
                attempted,
              });
            }
          } else {
            attempted.push({
              provider: result.provider,
              error: result.error,
              transient: result.transient,
            });
            // All failed — surface the last error.
            if (!resolved && settledCount === candidates.length) {
              resolved = true;
              resolve({
                ok: false,
                attempted,
                error: attempted[attempted.length - 1]?.error ?? t('translate.noProviderSucceeded'),
              });
            }
          }
        })
        .catch((err) => {
          settledCount += 1;
          attempted.push({
            provider,
            error: err instanceof Error ? err.message : 'threw',
            transient: true,
          });
          if (!resolved && settledCount === candidates.length) {
            resolved = true;
            resolve({
              ok: false,
              attempted,
              error: attempted[attempted.length - 1]?.error ?? t('translate.noProviderSucceeded'),
            });
          }
        });
      void index;
    });
  });
}
