/**
 * Yomitan-compatible dictionary pack importer + lookup.
 *
 * A Yomitan pack is a ZIP file with this layout:
 *
 *   index.json                        — metadata (title, revision, format, …)
 *   term_bank_1.json                  — array of 8-tuples, see below
 *   term_bank_2.json                  — …
 *   …
 *   term_meta_bank_1.json             — optional frequency / pitch data
 *   kanji_bank_1.json                 — optional (JP only)
 *
 * Each term_bank entry is the 8-tuple:
 *   [ expression, reading, definitionTags, deinflectionRules,
 *     popularity, definitions, sequence, termTags ]
 *
 * `definitions` is either:
 *   • an array of plain strings (older "format: 1" packs), or
 *   • an array of structured "content" objects (format >= 3, with
 *     {type: "structured-content", content: [...]} entries).
 *
 * We store each entry as a `DictTermRow` and surface lookups via
 * `lookupYomitanTerm()` which returns the highest-popularity hit across all
 * enabled packs.
 *
 * Reference: https://github.com/yomidevs/yomitan/blob/master/docs/dictionaries.md
 */
import { getDB, TEMP_DICT_PACK_PREFIX, tempDictPackId } from '../../shared/db';
import { readZipDirectory, readZipEntryBytes, streamZipEntryBytes, type ZipDirectoryEntry } from './yomitan-zip';
import type { DictPackRow, DictTermRow } from '../../shared/dict-types';
import type { DictionaryEntry } from '../../shared/types';
import { lemmaCandidates } from './lemma';
import {
  cleanIpa,
  extractFirstIpa,
  isPhoneticTermRow,
  packIdFor as packId,
  type YomitanIndex,
} from './yomitan-parse';
import { deletePackStats, recordPackInstall } from '../../shared/telemetry';
// Worker-subset dictionary: the UI barrel would drag the full 1308-key dict
// and React (via useSyncExternalStore) into the service worker bundle.
import { t } from '../../shared/i18n/sw';

export interface ImportResult {
  ok: true;
  pack: DictPackRow;
  termsImported: number;
}

export interface ImportError {
  ok: false;
  error: string;
}

/**
 * Incremental JSON-array parser for huge term banks.
 *
 * A 183 MB `term_bank_1.json` cannot be held simultaneously as bytes, full
 * string, parsed array and row objects. This scanner accepts decoded text
 * chunks, extracts one top-level array element at a time and lets the caller
 * JSON.parse + insert + release it before the next element.
 */
class IncrementalJsonArrayParser {
  private state: 'start' | 'array' | 'item' | 'done' = 'start';
  private inString = false;
  private escaped = false;
  private depth = 0;
  private current = '';

  push(text: string): string[] {
    const out: string[] = [];
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i]!;
      if (this.state === 'done') {
        if (!/\s/.test(ch)) throw new Error('Unexpected trailing data after JSON array');
        continue;
      }
      if (this.state === 'start') {
        if (/\s/.test(ch)) continue;
        if (ch === '[') {
          this.state = 'array';
          continue;
        }
        throw new Error('Expected a JSON array');
      }
      if (this.state === 'array') {
        if (/\s/.test(ch) || ch === ',') continue;
        if (ch === ']') {
          this.state = 'done';
          continue;
        }
        if (ch !== '[' && ch !== '{') throw new Error('Expected a JSON array element');
        this.current = ch;
        this.depth = 1;
        this.inString = false;
        this.escaped = false;
        this.state = 'item';
        continue;
      }
      // state === 'item'
      this.current += ch;
      if (this.inString) {
        if (this.escaped) this.escaped = false;
        else if (ch === '\\') this.escaped = true;
        else if (ch === '"') this.inString = false;
        continue;
      }
      if (ch === '"') {
        this.inString = true;
      } else if (ch === '[' || ch === '{') {
        this.depth += 1;
      } else if (ch === ']' || ch === '}') {
        this.depth -= 1;
        if (this.depth === 0) {
          out.push(this.current);
          this.current = '';
          this.state = 'array';
        }
      }
    }
    return out;
  }

  finish(): void {
    if (this.state !== 'done') throw new Error('Incomplete JSON array');
  }
}

function naturalBankOrder(a: ZipDirectoryEntry, b: ZipDirectoryEntry): number {
  const na = Number(a.name.match(/_(\d+)\.json$/)?.[1] ?? 0);
  const nb = Number(b.name.match(/_(\d+)\.json$/)?.[1] ?? 0);
  return na - nb || a.name.localeCompare(b.name);
}

function termTupleToRow(t: unknown, packId: string): { row: DictTermRow; hasDefinitions: boolean } | null {
  if (!Array.isArray(t) || t.length < 6) return null;
  const expression = String(t[0] ?? '').trim().toLowerCase();
  if (!expression) return null;
  const reading = String(t[1] ?? '').trim();
  const definitionTags = (t[2] as string | null) ?? undefined;
  const popularity = Number(t[4] ?? 0) || 0;
  const definitions = Array.isArray(t[5]) ? t[5] : [];
  const termTags = (t[7] as string | null) ?? undefined;
  const row: DictTermRow = {
    packId,
    expression,
    reading: reading || undefined,
    definitions,
    popularity,
    definitionTags: definitionTags || undefined,
    termTags: termTags || undefined,
  };
  return { row, hasDefinitions: definitions.length > 0 && !isPhoneticTermRow(row) };
}

function metaEntryToRow(entry: unknown, packId: string): DictTermRow | null {
  if (!Array.isArray(entry) || entry.length < 3) return null;
  const expression = String(entry[0] ?? '').trim().toLowerCase();
  const mode = String(entry[1] ?? '');
  if (!expression || mode !== 'ipa') return null;
  const ipa = extractFirstIpa(entry[2]);
  if (!ipa) return null;
  return {
    packId,
    expression,
    reading: ipa,
    definitions: [],
    popularity: 0,
    termTags: 'ipa',
  };
}

async function storageQuotaError(requiredBytes: number): Promise<string | null> {
  const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined;
  if (!storage || typeof storage.estimate !== 'function' || requiredBytes <= 0) return null;
  try {
    const { quota, usage } = await storage.estimate();
    if (typeof quota !== 'number' || quota <= 0) return null;
    const free = Math.max(0, quota - (typeof usage === 'number' ? usage : 0));
    if (free < requiredBytes) {
      return t('dictpack.insufficientStorage', { needed: requiredBytes, free });
    }
  } catch {
    // The estimate API is advisory; an unavailable estimate must not block.
  }
  return null;
}

/** Conservative IndexedDB overhead multiplier for quota estimation. */
const INDEXEDDB_STORAGE_MULTIPLIER = 1.8;
/** Rows removed per key batch when dropping a superseded generation. */
const OLD_GENERATION_DELETE_BATCH = 20_000;
/** Monotonic stamp so two re-imports in the same ms still get a unique generation key. */
let lastGenerationMs = 0;

function nextGenerationId(id: string): string {
  lastGenerationMs = Math.max(Date.now(), lastGenerationMs + 1);
  return `${id}@${lastGenerationMs.toString(36)}`;
}

/** Delete one superseded term generation in bounded batches, yielding to the event loop. */
async function deleteTermGeneration(termKey: string): Promise<void> {
  const db = getDB();
  for (;;) {
    const keys = await db.dict_terms
      .where('packId')
      .equals(termKey)
      .limit(OLD_GENERATION_DELETE_BATCH)
      .primaryKeys();
    if (keys.length === 0) break;
    await db.dict_terms.bulkDelete(keys);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

/**
 * Streaming importer for very large archives.
 *
 * Reads ONLY the ZIP Central Directory from `zipBytes`, validates index.json
 * first, then processes one `term_bank_*` / `term_meta_bank_*` member at a
 * time: its compressed slice is inflated in chunks, parsed element-by-element
 * and written in batches under a `tmp-<id>` staging pack. Peak memory is
 * bounded by one chunk + one JSON tuple, not by an entire 183 MB bank or the
 * whole 3 GB decompressed archive.
 *
 * The previous install is replaced atomically only after every bank succeeds
 * and `termsParsed > 0`; a failure or cancellation cleans ONLY the staging id.
 */
export async function importYomitanPackStreaming(
  zipBytes: Uint8Array,
  onProgress?: (info: {
    stage: 'unzipping' | 'parsing' | 'writing' | 'done';
    fileName?: string;
    filesDone: number;
    filesTotal?: number;
    termsParsed: number;
  }) => void,
): Promise<ImportResult | ImportError> {
  const db = getDB();
  let stagingId: string | null = null;
  let genId: string | null = null;
  const abortStaging = async () => {
    const termKey = genId ?? stagingId;
    if (!termKey) return;
    try {
      await db.transaction('rw', db.dict_packs, db.dict_terms, async () => {
        await db.dict_terms.where('packId').equals(termKey).delete();
        if (stagingId) await db.dict_packs.delete(stagingId);
      });
    } catch {
      // Best-effort cleanup; the startup orphan sweep also removes tmp-*.
    }
  };

  try {
    let entries: ZipDirectoryEntry[];
    try {
      entries = readZipDirectory(zipBytes);
    } catch (err) {
      return { ok: false, error: t('yomitan.unzipFailed', { reason: (err as Error).message }) };
    }
    if (entries.length === 0) return { ok: false, error: t('yomitan.emptyZip') };

    const indexEntry = entries.find((e) => e.name.endsWith('index.json'));
    if (!indexEntry) return { ok: false, error: 'Missing index.json in pack' };
    let indexBytes: Uint8Array;
    try {
      indexBytes = readZipEntryBytes(zipBytes, indexEntry);
    } catch (err) {
      return { ok: false, error: t('yomitan.unzipFailed', { reason: (err as Error).message }) };
    }
    if (indexBytes.length === 0) return { ok: false, error: t('yomitan.emptyIndex') };
    let index: YomitanIndex;
    try {
      index = JSON.parse(new TextDecoder('utf-8').decode(indexBytes)) as YomitanIndex;
    } catch (err) {
      return { ok: false, error: `Bad index.json: ${(err as Error).message}` };
    }

    const indexPrefix = indexEntry.name.replace(/index\.json$/, '');
    const title = (index.title || '').trim();
    const revision = (index.revision || '').trim();
    if (!title) return { ok: false, error: 'index.json missing "title"' };
    if (!revision) return { ok: false, error: 'index.json missing "revision"' };
    const format = Number(index.format ?? index.version ?? 1);
    const sourceLang = index.sourceLanguage || 'en';
    const targetLang = index.targetLanguage || sourceLang;
    const id = packId(title, revision);

    const termEntries = entries
      .filter((e) => e.name.startsWith(indexPrefix) && /term_bank_\d+\.json$/.test(e.name))
      .sort(naturalBankOrder);
    const metaEntries = entries
      .filter((e) => e.name.startsWith(indexPrefix) && /term_meta_bank_\d+\.json$/.test(e.name))
      .sort(naturalBankOrder);
    if (termEntries.length === 0 && metaEntries.length === 0) {
      return { ok: false, error: t('yomitan.noTermBanks') };
    }

    const filesTotal = termEntries.length + metaEntries.length;
    const requiredBytes = Math.ceil(
      [...termEntries, ...metaEntries]
        .reduce((sum, e) => sum + (e.uncompressedSize || 0), 0) * INDEXEDDB_STORAGE_MULTIPLIER,
    );
    const quotaError = await storageQuotaError(requiredBytes);
    if (quotaError) return { ok: false, error: quotaError };

    genId = nextGenerationId(id);
    stagingId = tempDictPackId(genId);
    const packBase = {
      id,
      title,
      revision,
      format,
      sourceLang,
      targetLang,
      enabled: true,
      author: index.author,
      description: index.description,
      createdAt: Date.now(),
    };
    await db.transaction('rw', db.dict_packs, async () => {
      await db.dict_packs.put({ ...packBase, id: stagingId!, termCount: 0, termsPackId: genId! });
    });

    let termsParsed = 0;
    let hasDefinitions = false;
    let hasPhonetic = false;
    let filesDone = 0;
    const BATCH = 5000;

    const processEntry = async (
      entry: ZipDirectoryEntry,
      kind: 'term' | 'meta',
    ): Promise<void> => {
      onProgress?.({
        stage: 'parsing',
        fileName: entry.name,
        filesDone,
        filesTotal,
        termsParsed,
      });
      const parser = new IncrementalJsonArrayParser();
      let batch: DictTermRow[] = [];
      const flushBatch = async () => {
        if (batch.length === 0) return;
        const rows = batch;
        batch = [];
        for (let i = 0; i < rows.length; i += BATCH) {
          await db.dict_terms.bulkAdd(rows.slice(i, i + BATCH));
        }
        termsParsed += rows.length;
        onProgress?.({
          stage: 'writing',
          fileName: entry.name,
          filesDone,
          filesTotal,
          termsParsed,
        });
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      };

      const decoder = new TextDecoder('utf-8');
      const handleText = async (text: string) => {
        const items = parser.push(text);
        for (const raw of items) {
          const parsed = JSON.parse(raw) as unknown;
          if (kind === 'term') {
            const out = termTupleToRow(parsed, genId!);
            if (out) {
              if (out.hasDefinitions) hasDefinitions = true;
              if (isPhoneticTermRow(out.row)) hasPhonetic = true;
              batch.push(out.row);
            }
          } else {
            const row = metaEntryToRow(parsed, genId!);
            if (row) {
              hasPhonetic = true;
              batch.push(row);
            }
          }
          if (batch.length >= BATCH) await flushBatch();
        }
      };

      await streamZipEntryBytes(zipBytes, entry, async (chunk) => {
        const text = decoder.decode(chunk, { stream: true });
        if (text) await handleText(text);
      });
      const tail = decoder.decode();
      if (tail) await handleText(tail);
      parser.finish();
      await flushBatch();
      filesDone += 1;
    };

    for (const entry of termEntries) await processEntry(entry, 'term');
    for (const entry of metaEntries) await processEntry(entry, 'meta');

    if (termsParsed === 0) {
      await abortStaging();
      stagingId = null;
      return { ok: false, error: 'Pack contains zero usable terms' };
    }

    const src2 = (sourceLang || '').slice(0, 2).toLowerCase();
    const tgt2 = (targetLang || '').slice(0, 2).toLowerCase();
    const packType = !hasDefinitions && hasPhonetic
      ? 'phonetic' as const
      : src2 === tgt2 ? 'monolingual' as const : 'bilingual' as const;
    const committed = await db.transaction('rw', db.dict_packs, async () => {
      const prevPack = await db.dict_packs.get(id);
      const previousTermsKey = prevPack?.termsPackId ?? prevPack?.id;
      const pack: DictPackRow = {
        ...packBase,
        id,
        termCount: termsParsed,
        packType,
        termsPackId: genId!,
      };
      await db.dict_packs.put(pack);
      await db.dict_packs.delete(stagingId!);
      return { pack, previousTermsKey };
    });
    stagingId = null;
    genId = null;
    if (committed.previousTermsKey && committed.previousTermsKey !== committed.pack.termsPackId) {
      // After the O(1) metadata swap, drop the superseded generation in
      // 20k-key batches so IndexedDB never blocks the MV3 worker for 30 s.
      await deleteTermGeneration(committed.previousTermsKey).catch(() => undefined);
    }

    const committedPack = committed.pack;
    void recordPackInstall(id, committedPack.title);
    onProgress?.({
      stage: 'done',
      filesDone,
      filesTotal,
      termsParsed,
    });
    return { ok: true, pack: committedPack, termsImported: termsParsed };
  } catch (err) {
    await abortStaging();
    stagingId = null;
    return {
      ok: false,
      error: t('yomitan.parseFailed', {
        name: 'zip',
        reason: err instanceof Error ? err.message : String(err),
      }),
    };
  }
}

/** Delete a pack and all of its term rows. */
export async function deleteYomitanPack(id: string): Promise<void> {
  const db = getDB();
  const pack = await db.dict_packs.get(id);
  const termKey = pack?.termsPackId ?? id;
  await db.transaction('rw', db.dict_packs, db.dict_terms, async () => {
    await db.dict_terms.where('packId').equals(termKey).delete();
    await db.dict_packs.delete(id);
  });
  // Drop any telemetry row so the coverage widget doesn't keep showing the
  // pack as a phantom "0 hits" row. Best-effort.
  void deletePackStats(id);
}

/** Toggle a pack's `enabled` flag without touching its terms. */
export async function setPackEnabled(id: string, enabled: boolean): Promise<void> {
  await getDB().dict_packs.update(id, { enabled });
}

/** List installed packs (in install order). Staging packs are not installed. */
export async function listYomitanPacks(): Promise<DictPackRow[]> {
  const packs = await getDB().dict_packs.orderBy('createdAt').toArray();
  return packs.filter((p) => !p.id.startsWith(TEMP_DICT_PACK_PREFIX));
}

/**
 * Return every headword (lowercased) covered by the user's currently
 * ENABLED packs, for the given source language. Used by the content-script
 * tokenizer so words like `excuse`, `pee`, `pants`, `seventh`, `grade`
 * — which are NOT in the bundled `en.json` but ARE in the Wiktionary
 * EN→ES pack — are correctly classified as `known` instead of `unknown`.
 *
 * The full set for a 1.8M-row Wiktionary EN→EN pack is ~1.5M unique
 * lowercased strings. Each string is roughly 8 bytes of overhead in V8,
 * so the in-memory Set is ~12-15 MB on the heap. That's a one-time
 * cost shared across the whole tab; the tokenizer reads from it via
 * `O(1)` Set.has() per token.
 */
export async function getYomitanHeadwords(lang = 'en'): Promise<string[]> {
  const db = getDB();
  // Same caveat as `lookupYomitanTerm` — IndexedDB doesn't index booleans
  // reliably, so we scan and filter in JS. The `dict_packs` table is tiny.
  const allPacks = (await db.dict_packs.toArray()).filter((p) => !p.id.startsWith(TEMP_DICT_PACK_PREFIX));
  const packs = allPacks.filter(
    (p) =>
      p.enabled &&
      (p.sourceLang === lang || p.sourceLang.startsWith(lang)),
  );
  if (packs.length === 0) return [];
  const packIds = new Set(packs.map((p) => p.termsPackId ?? p.id));

  // Pull every distinct headword from the enabled packs in one pass.
  // Using `dict_terms.where('packId').equals(id).uniqueKeys()` would scan
  // the `packId` index but return its own keys (the auto-incrementing
  // primary id), which is useless to us. We want the `expression`
  // strings, so we go through `[packId+expression]` compound index keys
  // and drop the prefix.
  const out = new Set<string>();
  for (const id of packIds) {
    // Dexie types `uniqueKeys()` as the broad `IndexableTypeArray`, which
    // doesn't structurally overlap our compound-key tuple, so route through
    // `unknown`. The shape is guaranteed by the `[packId+expression]` compound
    // index, and the loop below still guards each key defensively at runtime.
    const compoundKeys = (await db.dict_terms
      .where('[packId+expression]')
      .between([id, ''], [id, '\uffff'], true, true)
      .uniqueKeys()) as unknown as Array<[string, string]>;
    for (const k of compoundKeys) {
      if (Array.isArray(k) && typeof k[1] === 'string' && k[1]) {
        out.add(k[1]);
      }
    }
  }
  return Array.from(out);
}

/**
 * Look up a term across all *enabled* packs in the given source language.
 *
 * Returns the highest-popularity match (ties broken by pack install order).
 * Lemma-aware: if the literal token has no hit, we walk lemma candidates and
 * return the first match so "running" can find "run".
 */
export async function lookupYomitanTerm(
  token: string,
  lang = 'en',
): Promise<{ entry: DictionaryEntry; pack: DictPackRow } | undefined> {
  const db = getDB();
  // 1. List enabled packs for the right source language.
  //    IndexedDB does NOT index boolean values — depending on the
  //    Chrome version the `where('enabled').equals(1)` query either
  //    throws (caught below) or silently returns an empty cursor. We
  //    can't rely on the index, so we always scan and filter in JS.
  //    The `dict_packs` table is small (a handful of rows even for
  //    power users) so the scan is essentially free.
  const allPacks = (await db.dict_packs.toArray()).filter((p) => !p.id.startsWith(TEMP_DICT_PACK_PREFIX));
  const packs = allPacks.filter(
    (p) =>
      p.enabled &&
      (p.sourceLang === lang || p.sourceLang.startsWith(lang)),
  );
  if (packs.length === 0) return undefined;
  const packByTermKey = new Map(packs.map((p) => [p.termsPackId ?? p.id, p]));
  const packOrder = new Map([...packByTermKey.keys()].map((key, index) => [key, index]));
  // Convenience map for kind lookup. A pack is *bilingual* when its
  // source ≠ target (EN→ES) and *monolingual* when source == target
  // (EN→EN). The popover renders the translation from the bilingual
  // hit and the long-form definition from the monolingual hit.
  const packKind = new Map<string, 'bilingual' | 'monolingual' | 'phonetic'>();
  for (const [termKey, p] of packByTermKey) {
    const src = (p.sourceLang || '').slice(0, 2).toLowerCase();
    const tgt = (p.targetLang || '').slice(0, 2).toLowerCase();
    packKind.set(
      termKey,
      p.packType ?? (src === tgt ? 'monolingual' : 'bilingual'),
    );
  }

  // 2. Try literal then lemma candidates.
  const candidates = lang === 'en' ? lemmaCandidates(token) : [token.trim().toLowerCase()];
  // A pronunciation row found under an inflected surface ("running") must not
  // stop the lemma search ("run"): keep it aside and overlay it on the first
  // primary definition hit from any candidate. Only enabled packs count.
  let fallbackIpa: DictTermRow | undefined;
  let fallbackIpaLemma: string | undefined;
  for (let i = 0; i < candidates.length; i += 1) {
    const exp = candidates[i];
    if (!exp) continue;
    const rows = await db.dict_terms.where('expression').equals(exp).toArray();
    const filtered = rows.filter((r) => packByTermKey.has(r.packId));
    if (filtered.length === 0) continue;
    // IPA / pronunciation rows are NEVER a bilingual/monolingual primary
    // source: they only carry a reading and empty definitions. This also
    // recognises legacy IPA packs imported before `packType` existed (their
    // rows have termTags 'ipa' / empty definitions).
    const primaryRows = filtered.filter(
      (r) => !isPhoneticTermRow(r) && r.definitions.length > 0
        && packKind.get(r.packId) !== 'phonetic',
    );
    const ipaRow = filtered.find((r) => isPhoneticTermRow(r) && Boolean(r.reading));

    if (primaryRows.length === 0) {
      if (ipaRow && !fallbackIpa) {
        fallbackIpa = ipaRow;
        if (i > 0) fallbackIpaLemma = exp;
      }
      continue;
    }

    // Prefer bilingual rows over monolingual ones — the popover's
    // primary line is the *translation*, which only the bilingual pack
    // can provide. Within each kind, sort by popularity and install
    // order. We pick the first bilingual hit when one exists, and
    // otherwise the best monolingual hit.
    const sorted = [...primaryRows].sort((a, b) => {
      const ka = packKind.get(a.packId) === 'bilingual' ? 0 : 1;
      const kb = packKind.get(b.packId) === 'bilingual' ? 0 : 1;
      if (ka !== kb) return ka - kb;
      if (a.popularity !== b.popularity) return b.popularity - a.popularity;
      const pa = packOrder.get(a.packId) ?? 0;
      const pb = packOrder.get(b.packId) ?? 0;
      return pa - pb;
    });
    const hit = sorted[0]!;
    const pack = packByTermKey.get(hit.packId)!;
    const hitKind = (packKind.get(hit.packId) ?? 'bilingual') as 'bilingual' | 'monolingual';
    const entry = dictTermToEntry(token, hit, hitKind, i > 0 ? exp : undefined);

    // Overlay a monolingual definition from the EN→EN pack when the
    // primary hit came from a bilingual pack.
    if (hitKind === 'bilingual' && !entry.monolingual) {
      const monoRow = sorted.find(
        (r) => packKind.get(r.packId) === 'monolingual' && r.definitions.length > 0,
      );
      if (monoRow) {
        const monoEntry = dictTermToEntry(token, monoRow, 'monolingual');
        if (monoEntry.monolingual) entry.monolingual = monoEntry.monolingual;
        if ((!entry.examples || entry.examples.length === 0) && monoEntry.examples) {
          entry.examples = monoEntry.examples;
        }
      }
    }

    // Overlay IPA from a pronunciation-only pack when the primary hit does
    // not carry phonetic data; never replaces the bilingual translation.
    const ipaSource = ipaRow ?? fallbackIpa;
    if (!entry.phonetic && ipaSource?.reading) {
      entry.phonetic = cleanIpa(ipaSource.reading) ?? entry.phonetic;
    }

    return { pack, entry };
  }
  if (fallbackIpa) {
    return {
      pack: packByTermKey.get(fallbackIpa!.packId)!,
      entry: dictTermToEntry(token, fallbackIpa, 'phonetic', fallbackIpaLemma),
    };
  }
  return undefined;
}

/**
 * Flatten a Yomitan term row into our internal `DictionaryEntry` shape so the
 * popover doesn't need to know about Yomitan internals.
 *
 * Yomitan definitions can be:
 *   • plain strings (legacy format 1)                   → joined with " · "
 *   • structured-content objects (format 3)             → text extracted recursively
 *   • {type:"text", text:"…"} singletons                → text used directly
 *   • {type:"image", …}                                 → ignored
 *
 * We surface the first sense as `monolingual` and the rest as `bilingual` so
 * the popover renders meaningfully even when the pack doesn't ship explicit
 * fields.
 *
 * Examples buried inside `details-entry-examples` / `example-sentence`
 * structured-content nodes are extracted into `entry.examples` and stripped
 * from the definition text so the `monolingual` / `bilingual` fields don't
 * leak the source-language sentence into the Spanish gloss.
 */
function dictTermToEntry(
  surfaceToken: string,
  row: DictTermRow,
  kind: 'bilingual' | 'monolingual' | 'phonetic' = 'bilingual',
  lemmaOf?: string,
): DictionaryEntry {
  const senses: string[] = [];
  const exampleAccum: string[] = [];
  for (const def of row.definitions) {
    const parts = extractDefinitionParts(def);
    if (parts.text) senses.push(parts.text);
    for (const ex of parts.examples) {
      if (!exampleAccum.includes(ex)) exampleAccum.push(ex);
    }
  }
  // For a *bilingual* pack (EN→ES, EN→FR…), `senses[0]` is the
  // primary translation. The remaining senses are alternative
  // translations and we expose them in the `bilingual` field as
  // a "·"-separated short list so the popover can render them
  // under the headline.
  // For a *monolingual* pack (EN→EN), `senses[0]` is a definition
  // in the source language — it goes into `monolingual` and the
  // `translation` slot is left empty so the bilingual hit (if any)
  // can supply it via overlay later.
  if (kind === 'phonetic') {
    return {
      token: surfaceToken,
      type: 'word',
      phonetic: row.reading ? (cleanIpa(row.reading) ?? undefined) : undefined,
      translation: '—',
      lemmaOf,
    };
  }
  if (kind === 'monolingual') {
    return {
      token: surfaceToken,
      type: 'word',
      phonetic: row.reading ? (cleanIpa(row.reading) ?? undefined) : undefined,
      translation: '—',
      monolingual: trimGloss(senses[0]),
      examples: exampleAccum.length > 0 ? exampleAccum.slice(0, 5) : undefined,
      lemmaOf,
    };
  }
  const translation = trimGloss(senses[0]) ?? '—';
  const bilingual = senses.length > 1
    ? senses.slice(1, 4).map(trimGloss).filter(Boolean).join(' · ')
    : undefined;
  return {
    token: surfaceToken,
    type: 'word',
    phonetic: row.reading ? (cleanIpa(row.reading) ?? undefined) : undefined,
    translation,
    bilingual: bilingual || undefined,
    examples: exampleAccum.length > 0 ? exampleAccum.slice(0, 5) : undefined,
    lemmaOf,
  };
}

/**
 * Trim a single Yomitan gloss down to a popover-friendly line:
 *  - drop trailing whitespace
 *  - keep only the first sentence (so multi-sense Wiktionary entries
 *    don't dump four senses into one line)
 *  - cap at 180 chars + ellipsis as a last resort for runaway entries
 */
function trimGloss(s: string | undefined): string | undefined {
  if (!s) return undefined;
  let t = s.trim();
  if (!t) return undefined;
  // First sentence — `. `, `! `, `? ` (keep the punctuation in the result).
  const m = t.match(/^[\s\S]*?[.!?](?=\s|$)/);
  if (m && m[0].length > 8) t = m[0];
  if (t.length > 180) t = t.slice(0, 177).replace(/\s+\S*$/, '') + '…';
  return t;
}

/**
 * Walk a Yomitan structured-content node and split it into:
 *  - `text`     — the natural-language definition with example wrappers
 *                 and inline grammatical tags removed
 *  - `examples` — the source-language example sentences (and their
 *                 translations when present) found anywhere under the node
 *
 * The two known kaikki-to-yomitan / wiktionary-to-yomitan example shapes are
 * recognised:
 *
 *  - `{ tag: "div", data: { content: "example-sentence" }, content: [...] }`
 *    contains paired children:
 *      `{ data: { content: "example-sentence-a" }, content: "<source>" }`
 *      `{ data: { content: "example-sentence-b" }, content: "<translation>" }`
 *    rendered as `<source> — <translation>` so the Anki card surfaces both.
 *
 *  - `{ tag: "details", data: { content: "details-entry-examples" }, ... }`
 *    wraps one or more `example-sentence` nodes plus a `summary-entry`
 *    label like "1 ejemplo" we want to drop from the definition text.
 *
 * Inline grammatical tags (`{ data: { content: "tags" }, ... }`, e.g. the
 * `obs` / `col` Wiktionary markers) are also stripped from the definition
 * text — they were polluting the `monolingual` field with abbreviations
 * the learner doesn't care about.
 *
 * Exported for tests so we can pin the contract against real-world entries.
 */
export function extractDefinitionParts(d: unknown): {
  text: string;
  examples: string[];
} {
  const examples: string[] = [];
  const text = walkForText(d, examples).trim().replace(/\s+/g, ' ');
  return { text, examples };
}

function walkForText(d: unknown, examples: string[]): string {
  if (typeof d === 'string') return d;
  if (!d || typeof d !== 'object') return '';
  if (Array.isArray(d)) {
    return (d as unknown[]).map((c) => walkForText(c, examples)).join(' ');
  }
  const obj = d as {
    type?: string;
    text?: string;
    tag?: string;
    content?: unknown;
    structuredContent?: unknown;
    data?: { content?: string };
  };
  const dataContent = obj.data?.content;

  // 1. Dedicated example-sentence container — collect, do not contribute text.
  if (dataContent === 'example-sentence') {
    const example = collectExampleSentence(obj.content);
    if (example) examples.push(example);
    return '';
  }
  // 2. Wrapper around one or more example sentences plus a summary like
  //    "2 ejemplos" — recurse into the children but emit no text of our own.
  if (
    dataContent === 'details-entry-examples' ||
    dataContent === 'extra-info' ||
    dataContent === 'summary-entry'
  ) {
    if (obj.content !== undefined) walkForText(obj.content, examples);
    return '';
  }
  // 3. Inline grammatical-tag wrapper — drop entirely. The `obs`, `col`
  //    badges read as noise inside the `monolingual` field.
  if (dataContent === 'tags' || dataContent === 'tag') {
    return '';
  }
  // 4. Wiktionary metadata sections shipped by kty-en-en (the EN→EN
  //    monolingual pack) — Etymology, Grammar, Pronunciation,
  //    Conjugation, Inflection, Synonyms, Antonyms, Translations,
  //    Quotations, References, Anagrams, Trivia, See also, Notes, etc.
  //    These are wrapped in `details-entry-<Section>` and their inner
  //    content lives in `<Section>-content`. None of them belong in the
  //    one-line monolingual gloss the popover renders, and they're the
  //    reason hovering `pants` showed half a page of Proto-Indo-
  //    European etymology. We drop the whole subtree.
  if (typeof dataContent === 'string') {
    if (
      /^details-entry-(?!definitions?$|examples?$)/i.test(dataContent) ||
      /-content$/i.test(dataContent) && !/^definition/i.test(dataContent) ||
      dataContent === 'preamble' ||
      dataContent === 'glosses-source' ||
      dataContent === 'wikilink' ||
      dataContent === 'backlink'
    ) {
      return '';
    }
  }

  // Plain text leaf or text-typed node.
  if (obj.type === 'text' && typeof obj.text === 'string') return obj.text;
  if (typeof obj.text === 'string') return obj.text;

  // structured-content wrappers.
  if (obj.type === 'structured-content' && obj.content !== undefined) {
    return walkForText(obj.content, examples);
  }
  if (obj.structuredContent !== undefined) {
    return walkForText(obj.structuredContent, examples);
  }
  if (obj.content !== undefined) return walkForText(obj.content, examples);
  return '';
}

/**
 * Render a single `example-sentence` node into a `"source — translation"`
 * string. When only the source is present, return it alone. When neither is
 * present, return the empty string so the caller skips the entry.
 */
function collectExampleSentence(content: unknown): string {
  let source = '';
  let translation = '';
  const visit = (node: unknown): void => {
    if (!node) return;
    if (Array.isArray(node)) {
      for (const c of node) visit(c);
      return;
    }
    if (typeof node !== 'object') return;
    const obj = node as {
      content?: unknown;
      data?: { content?: string };
    };
    const dc = obj.data?.content;
    if (dc === 'example-sentence-a') {
      const text = flattenText(obj.content);
      if (text) source = text;
      return;
    }
    if (dc === 'example-sentence-b') {
      const text = flattenText(obj.content);
      if (text) translation = text;
      return;
    }
    if (obj.content !== undefined) visit(obj.content);
  };
  visit(content);
  if (!source && !translation) return '';
  if (source && translation) return `${source} — ${translation}`;
  return source || translation;
}

function flattenText(node: unknown): string {
  if (typeof node === 'string') return node.trim();
  if (Array.isArray(node)) return node.map(flattenText).filter(Boolean).join(' ').trim();
  if (!node || typeof node !== 'object') return '';
  const obj = node as { text?: string; content?: unknown };
  if (typeof obj.text === 'string') return obj.text.trim();
  if (obj.content !== undefined) return flattenText(obj.content);
  return '';
}
