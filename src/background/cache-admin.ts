/**
 * Cache administration — stats + clear for every IndexedDB cache the
 * extension keeps. Surfaced to the side-panel through the service
 * worker message bus so the user can see how much is cached and wipe
 * it on demand.
 *
 * Caches covered:
 *  - vip_cache         → multi-source enrichment results (popover + cards)
 *  - translation_cache → remote translator responses (MyMemory / DeepL / …)
 *  - ai_cache          → AI enrichment responses (OpenAI / Anthropic / Gemini)
 *  - subtitle_ai_cache → AI subtitle lookahead blocks (counted/cleared in `ai`)
 *  - explain_cache     → "Explain sentence" answers (F7, written by the SW)
 *  - media_cache       → audio/frame dedup hashes (tiny, kept for Anki dedup)
 *
 * NOTE: `dict_terms` (installed Yomitan packs) and `saved_notes`
 * (the Anki dedup ledger) are deliberately EXCLUDED — those are user
 * data, not caches, and wiping them would lose installed dictionaries
 * or re-create duplicate cards. They have their own management UI.
 */

import type { Table } from 'dexie';
import { getDB } from '../shared/db';
import { clearMemEnrichmentCache } from './enrichment/orchestrator';
import { t } from '../shared/i18n/sw';

export interface CacheBucketStats {
  /** Stable id used by the clear API. */
  id: 'enrichment' | 'translation' | 'ai' | 'explain' | 'media';
  /** Human label for the panel. */
  label: string;
  /** Number of rows. */
  count: number;
  /** Approximate serialized byte size. */
  bytes: number;
}

export interface CacheStatsResult {
  buckets: CacheBucketStats[];
  totalCount: number;
  totalBytes: number;
}


/**
 * One of the string-keyed cache tables, or `undefined` when the table is
 * absent on an old schema (Dexie only creates a table on first write — a
 * DB opened before `explain_cache` existed reads as undefined here). The
 * row type stays opaque: stats only serialises, clear only counts/clears,
 * and the concrete row types already live on `KivaraDB` (`src/shared/db.ts`,
 * the same tables `enrichment/cache.ts` uses typed).
 */
type CacheTable = Table<unknown, string>;

async function tableStats(
  table: CacheTable | undefined,
  approxRowBytes?: (row: unknown) => number,
): Promise<{ count: number; bytes: number }> {
  try {
    if (!table) return { count: 0, bytes: 0 };
    const rows = await table.toArray();
    if (!rows.length) return { count: 0, bytes: 0 };
    let bytes = 0;
    for (const r of rows) {
      try {
        bytes += approxRowBytes ? approxRowBytes(r) : JSON.stringify(r).length;
      } catch {
        // skip un-serialisable rows
      }
    }
    return { count: rows.length, bytes };
  } catch {
    return { count: 0, bytes: 0 };
  }
}

export async function getCacheStats(): Promise<CacheStatsResult> {

  const db = getDB();
  const subtitleAi = (db as unknown as { subtitle_ai_cache?: CacheTable }).subtitle_ai_cache;
  const [enrichment, translation, aiBase, explain, media, subtitle] = await Promise.all([
    tableStats(db.vip_cache),
    tableStats(db.translation_cache),
    tableStats(db.ai_cache),
    tableStats(db.explain_cache),
    tableStats(db.media_cache),
    tableStats(subtitleAi),
  ]);
  const ai = {
    count: aiBase.count + subtitle.count,
    bytes: aiBase.bytes + subtitle.bytes,
  };
  const buckets: CacheBucketStats[] = [
    { id: 'enrichment', label: t('cache.bucketEnrichment'), ...enrichment },
    { id: 'translation', label: t('cache.bucketTranslations'), ...translation },
    { id: 'ai', label: t('cache.bucketAi'), ...ai },
    { id: 'explain', label: t('cache.bucketExplain'), ...explain },
    { id: 'media', label: t('cache.bucketMedia'), ...media },
  ];
  return {
    buckets,
    totalCount: buckets.reduce((a, b) => a + b.count, 0),
    totalBytes: buckets.reduce((a, b) => a + b.bytes, 0),
  };
}

/**
 * Clear one or all cache buckets. `which === 'all'` wipes every cache
 * (but never user data — packs and saved-note ledger are untouched).
 * Returns the number of rows removed.
 */
export async function clearCaches(
  which: 'all' | CacheBucketStats['id'],
): Promise<number> {

  const db = getDB();
  const subtitleAi = (db as unknown as { subtitle_ai_cache?: CacheTable }).subtitle_ai_cache;
  const table: Record<CacheBucketStats['id'], CacheTable | undefined> = {
    enrichment: db.vip_cache,
    translation: db.translation_cache,
    ai: db.ai_cache,
    explain: db.explain_cache,
    media: db.media_cache,
  };
  let removed = 0;
  const targets =
    which === 'all'
      ? [table.enrichment, table.translation, table.ai, subtitleAi, table.explain, table.media]
      : which === 'ai'
        ? [table.ai, subtitleAi]
        : [table[which]];
  for (const t of targets) {
    try {
      if (!t) continue; // table absent on an old schema
      removed += (await t.count()) ?? 0;
      await t.clear();
    } catch {
      // ignore — best effort
    }
  }
  // Also drop the hot in-memory enrichment layer so a freshly-wiped cache
  // isn't shadowed by entries still warm in the service worker's memory.
  if (which === 'all' || which === 'enrichment') {
    try {
      clearMemEnrichmentCache();
    } catch {
      // ignore
    }
  }
  return removed;
}
