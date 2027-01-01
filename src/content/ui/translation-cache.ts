/**
 * Bounded synchronous read-through cache for the MT fallback used by the dual
 * caption. Keys are the canonical TRANSLATE request — (source language, target
 * language, normalized source text) — so changing target language can never
 * serve a previous language's answer, and locale tags like es-ES / en-US
 * collapse to the same bucket as es / en. Insertion-order Map gives LRU with a
 * fixed cap; the oldest entry is evicted on overflow.
 */
import type { TranslateResponse } from '../../shared/types';
import { isEchoTranslation } from '../../shared/translation-echo';

const CAPACITY = 512;
interface CacheEntry { value: string; priority: number; }
/** Priority 2 = subtitle AI scene translation (authoritative over MT). */
const cache = new Map<string, CacheEntry>();

/**
 * TRANSLATE requests already in flight, keyed by the same canonical key as the
 * cache. Two callers racing on one cold line — the video plate and the
 * transcript rail, or the App prefetch and either — await ONE provider round
 * trip instead of two: whoever starts it owns the entry, late joiners get the
 * same promise, and the owner clears it when it settles. The answer itself is
 * written to the shared `cache`, so the second caller then reads it for free.
 */
const pending = new Map<string, Promise<unknown>>();

/**
 * A monotonic version of the cache, so consumers that read it during render
 * (the rail) can re-render the instant any translation lands. `useSyncExternalStore`
 * subscribes with `subscribeTranslations` / `translationVersion`.
 */
let version = 0;
const listeners = new Set<() => void>();

function bump(): void {
  version += 1;
  listeners.forEach((listener) => listener());
}

export function subscribeTranslations(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function translationVersion(): number {
  return version;
}

const PRIMARY_LANG_CACHE = new Map<string, string>();
function language(lang: string): string {
  // PR #176: locale tags arrive as es_419, en_US, padded, or empty — the
  // PRIMARY subtag is the bucket, and an empty one reads as the default 'en'.
  const key = lang ?? '';
  const hit = PRIMARY_LANG_CACHE.get(key);
  if (hit !== undefined) return hit;
  const primary = key.trim().split(/[-_]/)[0]!.toLowerCase() || 'en';
  if (PRIMARY_LANG_CACHE.size > 64) PRIMARY_LANG_CACHE.clear();
  PRIMARY_LANG_CACHE.set(key, primary);
  return primary;
}

/** Normalization changes the text only when whitespace is irregular. */
const NORMALIZE_NEEDED = /[\r\n\t]|\s{2}|^\s|\s$/;

export function translationCacheKey(
  text: string,
  sourceLang: string,
  targetLang: string,
): string {
  const normalized = NORMALIZE_NEEDED.test(text)
    ? text.replace(/\r\n?/g, '\n').replace(/\s+/g, ' ').trim()
    : text;
  return `${language(sourceLang)}\u0000${language(targetLang)}\u0000${normalized}`;
}

export function readTranslation(
  text: string,
  sourceLang: string,
  targetLang: string,
): string | null {
  const key = translationCacheKey(text, sourceLang, targetLang);
  const entry = cache.get(key);
  if (entry === undefined) return null;
  // Touch on read: Map preserves insertion order, so delete+set makes this MRU.
  cache.delete(key);
  cache.set(key, entry);
  return entry.value;
}

function storeEntry(
  text: string,
  sourceLang: string,
  targetLang: string,
  value: string,
  priority: number,
): void {
  if (!value || isEchoTranslation(value, text)) return;
  const key = translationCacheKey(text, sourceLang, targetLang);
  const previous = cache.get(key);
  // A machine translation must never overwrite a newer AI scene translation.
  if (previous && previous.priority > priority) return;
  cache.delete(key);
  cache.set(key, { value, priority });
  if (cache.size > CAPACITY) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  // Only a NEW value is news: re-saving the same translation (the rail and the
  // plate both remember the same answer) must not wake every subscriber.
  if (previous?.value !== value) bump();
}

export function rememberTranslation(
  text: string,
  sourceLang: string,
  targetLang: string,
  response: TranslateResponse | null,
): void {
  if (!response?.ok) return;
  const value = response.translatedText?.trim();
  if (!value) return;
  // NEVER store an echo. A provider with no answer hands the source back —
  // sometimes labelled with the target language (`«es» …`) — and this cache is
  // read straight into the second caption line, so an echo stored once would be
  // painted for the rest of the session. The durable (IndexedDB) cache has the
  // same guard on its read, where a row written by an older build can survive.
  storeEntry(text, sourceLang, targetLang, value, 1);
}

/**
 * R4B: remember a validated AI subtitle translation. It outranks MT for the
 * same cue (priority 2), so a late MT response can never shadow it.
 */
export function rememberAiTranslation(
  text: string,
  sourceLang: string,
  targetLang: string,
  translatedText: string,
): void {
  const value = translatedText.trim();
  if (!value) return;
  storeEntry(text, sourceLang, targetLang, value, 2);
}

/**
 * Run one TRANSLATE for `text`, sharing the in-flight request with any caller
 * that asks for the same line while it is pending. `start` performs the actual
 * provider call (it lives at the call site, not here, so this module stays free
 * of the bridge transport).
 */
export function coalesceTranslation<T>(
  text: string,
  sourceLang: string,
  targetLang: string,
  start: () => Promise<T>,
): Promise<T> {
  const key = translationCacheKey(text, sourceLang, targetLang);
  const existing = pending.get(key);
  if (existing) return existing as Promise<T>;
  const promise = start().finally(() => {
    // Only the owner clears the slot: a late joiner must not delete a newer
    // entry created after ours settled.
    if (pending.get(key) === promise) pending.delete(key);
  });
  pending.set(key, promise);
  return promise;
}

export function clearTranslationCache(): void {
  cache.clear();
  pending.clear();
  bump();
}
