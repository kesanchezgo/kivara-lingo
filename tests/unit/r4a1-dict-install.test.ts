import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { deleteDictTermGeneration, getDB, tempDictPackId } from '../../src/shared/db';
import { deleteYomitanPack, getYomitanHeadwords, importYomitanPackStreaming, listYomitanPacks, lookupYomitanTerm } from '../../src/content/nlp/yomitan';
import { isRecommendedPackInstalled, recommendedPackBasename } from '../../src/shared/dict-pack-installed';
import { isPacksCdnGranted } from '../../src/shared/dict-progress';
import { originsForPackUrl } from '../../src/shared/host-permissions';
import { providerHosts } from '../../src/shared/provider-hosts';
import { packIdFor } from '../../src/content/nlp/yomitan-parse';

async function resetDb(): Promise<void> {
  const db = getDB();
  await db.delete();
  await db.open();
}

beforeEach(async () => {
  await resetDb();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await resetDb();
});

const row = (expression: string, defs: unknown[]) => [expression, '', null, '', 10, defs, 0, null];

function packZip(files: Record<string, unknown>, raw: Record<string, Uint8Array> = {}): Uint8Array {
  const input: Record<string, Uint8Array> = { ...raw };
  for (const [name, value] of Object.entries(files)) {
    input[name] = typeof value === 'string' ? strToU8(value) : strToU8(JSON.stringify(value));
  }
  return zipSync(input);
}

describe('R4A.1 Bloque A — instalación fiable de diccionarios', () => {
  it('installed-pack matching is exact by title or ZIP basename, never substring', () => {
    expect(recommendedPackBasename('https://cdn.example/kty-en-es.zip?x=1')).toBe('kty-en-es');
    expect(isRecommendedPackInstalled(
      { title: 'Wiktionary EN→ES', url: 'https://cdn.example/kty-en-es.zip' },
      [{ title: 'kty-en-es' }],
    )).toBe(true);
    expect(isRecommendedPackInstalled(
      { title: 'Wiktionary EN→ES', url: 'https://cdn.example/kty-en-es.zip' },
      [{ title: 'EN' }],
    )).toBe(false);
    expect(isRecommendedPackInstalled(
      { title: 'Wiktionary EN→ES', url: 'https://cdn.example/kty-en-es.zip' },
      [{ title: 'Other', id: 'kty-en-es' }],
    )).toBe(true);
  });

  it('requests only declared hosts: R2 uses packs:cdn, external manual HTTPS hosts return []', () => {
    vi.stubGlobal('chrome', {
      runtime: {
        getManifest: () => ({
          optional_host_permissions: ['https://*.r2.dev/*', 'https://raw.githubusercontent.com/*'],
        }),
      },
    });
    expect(originsForPackUrl('https://pub-abc.r2.dev/releases/kty-en-es.zip')).toEqual(providerHosts('packs:cdn'));
    expect(originsForPackUrl('https://raw.githubusercontent.com/u/r/main/pack.zip'))
      .toEqual(['https://raw.githubusercontent.com/*']);
    expect(originsForPackUrl('https://huggingface.co/datasets/u/d/pack.zip')).toEqual([]);
    expect(originsForPackUrl('https://dict.example.com/packs/a.zip')).toEqual([]);
    expect(isPacksCdnGranted(['https://*.r2.dev/*'])).toBe(true);
    expect(isPacksCdnGranted(['https://example.com/*'])).toBe(false);
  });

  it('streams multiple banks + IPA meta one by one and commits atomically under the final id', async () => {
    const zip = packZip({
      'index.json': { title: 'Stream Pack', revision: '1', format: 3, sourceLanguage: 'en', targetLanguage: 'es' },
      'term_bank_1.json': [row('run', ['correr']), row('run', ['dirigir'])],
      'term_bank_2.json': [row('bank', ['banco [orilla] "quote"'])],
      'term_meta_bank_1.json': [['run', 'ipa', { transcriptions: [{ ipa: '/rʌn/', tags: ['US'] }] }]],
    });
    const progress: Array<{ stage: string; termsParsed: number }> = [];
    const res = await importYomitanPackStreaming(zip, (p) => progress.push(p));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.pack.title).toBe('Stream Pack');
    expect(res.pack.packType).toBe('bilingual');
    expect(res.pack.termCount).toBe(4);
    expect(res.termsImported).toBe(4);
    const packs = await listYomitanPacks();
    expect(packs).toHaveLength(1);
    expect(packs[0]!.id).toBe(res.pack.id);
    const db = getDB();
    const termKey = res.pack.termsPackId ?? res.pack.id;
    expect(termKey).toContain('@');
    expect(await db.dict_terms.where('packId').equals(termKey).count()).toBe(4);
    expect(await db.dict_terms.where('packId').equals(tempDictPackId(res.pack.id)).count()).toBe(0);
    expect(await db.dict_packs.get(tempDictPackId(res.pack.id))).toBeUndefined();
    expect(progress.some((p) => p.stage === 'parsing')).toBe(true);
    expect(progress.some((p) => p.stage === 'writing')).toBe(true);
    expect(progress.at(-1)?.stage).toBe('done');
    // A definition containing brackets/quotes survived the incremental parser.
    const bankRow = await db.dict_terms.where('expression').equals('bank').first();
    expect(bankRow?.definitions).toEqual(['banco [orilla] "quote"']);
  });

  it('a corrupt second bank leaves the previous install intact and cleans only tmp-<id>', async () => {
    const goodZip = packZip({
      'index.json': { title: 'Atomic Pack', revision: '1', format: 3 },
      'term_bank_1.json': [row('old', ['viejo'])],
    });
    const first = await importYomitanPackStreaming(goodZip);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const oldId = first.pack.id;

    const badZip = packZip({
      'index.json': { title: 'Atomic Pack', revision: '1', format: 3 },
      'term_bank_1.json': [row('new', ['nuevo'])],
    }, {
      'term_bank_2.json': strToU8('[["broken",'),
    });
    const failed = await importYomitanPackStreaming(badZip);
    expect(failed.ok).toBe(false);

    const db = getDB();
    const packs = await listYomitanPacks();
    expect(packs).toHaveLength(1);
    expect(packs[0]!.id).toBe(oldId);
    const oldTermKey = packs[0]!.termsPackId ?? packs[0]!.id;
    expect(await db.dict_terms.where('packId').equals(oldTermKey).count()).toBe(1);
    const oldRow = await db.dict_terms.where('packId').equals(oldTermKey).first();
    expect(oldRow?.expression).toBe('old');
    expect(await db.dict_terms.where('packId').equals(tempDictPackId(oldId)).count()).toBe(0);
    expect(await db.dict_packs.get(tempDictPackId(oldId))).toBeUndefined();
  });

  it('reinstalling the same title+revision swaps metadata O(1) and removes the previous generation', async () => {
    const firstZip = packZip({
      'index.json': { title: 'Generation Pack', revision: '1', format: 3, sourceLanguage: 'en', targetLanguage: 'es' },
      'term_bank_1.json': [row('oldword', ['viejo']), row('oldword2', ['viejo2'])],
    });
    const first = await importYomitanPackStreaming(firstZip);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.pack.termsPackId).toMatch(/^.+@[a-z0-9]+$/);
    const oldKey = first.pack.termsPackId!;
    const db = getDB();
    const modifyCalls: unknown[] = [];
    const originalWhere = db.dict_terms.where.bind(db.dict_terms);
    const whereSpy = vi.spyOn(db.dict_terms, 'where').mockImplementation((selector: Parameters<typeof db.dict_terms.where>[0]) => {
      const collection = originalWhere(selector) as unknown as {
        modify?: (...args: unknown[]) => unknown;
      };
      if (collection && typeof collection.modify === 'function') {
        const realModify = collection.modify.bind(collection);
        collection.modify = (...args: unknown[]) => {
          modifyCalls.push(args);
          return realModify(...args);
        };
      }
      return collection as unknown as ReturnType<typeof db.dict_terms.where>;
    });

    const secondZip = packZip({
      'index.json': { title: 'Generation Pack', revision: '1', format: 3, sourceLanguage: 'en', targetLanguage: 'es' },
      'term_bank_1.json': [row('newword', ['nuevo'])],
    });
    const second = await importYomitanPackStreaming(secondZip);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.pack.id).toBe(first.pack.id);
    expect(second.pack.termsPackId).not.toBe(oldKey);
    expect(modifyCalls).toEqual([]);
    expect(await db.dict_terms.where('packId').equals(oldKey).count()).toBe(0);
    expect(await db.dict_terms.where('packId').equals(second.pack.termsPackId!).count()).toBe(1);
    const hit = await lookupYomitanTerm('newword', 'en');
    expect(hit?.entry.translation).toBe('nuevo');
    whereSpy.mockRestore();
  });

  it('counts IndexedDB overhead in the quota check (1.8x multiplier)', async () => {
    const bank = JSON.stringify([row('run', ['correr'])]);
    const rawBytes = strToU8(bank).length;
    vi.stubGlobal('navigator', {
      storage: { estimate: async () => ({ quota: Math.floor(rawBytes * 1.5), usage: 0 }) },
    });
    const zip = packZip({
      'index.json': { title: 'Quota Overhead', revision: '1', format: 3 },
      'term_bank_1.json': [row('run', ['correr'])],
    });
    const res = await importYomitanPackStreaming(zip);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toMatch(/Espacio insuficiente|Not enough storage/i);
    expect(await getDB().dict_packs.count()).toBe(0);
  });

  it('headwords, lookup and delete resolve the pack termsPackId generation key', async () => {
    const zip = packZip({
      'index.json': { title: 'Generation Lookup', revision: '1', format: 3, sourceLanguage: 'en', targetLanguage: 'es' },
      'term_bank_1.json': [row('run', ['correr'])],
    });
    const res = await importYomitanPackStreaming(zip);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const key = res.pack.termsPackId!;
    expect(key).toContain('@');
    expect(await getYomitanHeadwords('en')).toContain('run');
    expect((await lookupYomitanTerm('run', 'en'))?.entry.translation).toBe('correr');
    await deleteYomitanPack(res.pack.id);
    const db = getDB();
    expect(await db.dict_terms.where('packId').equals(key).count()).toBe(0);
    expect(await db.dict_packs.get(res.pack.id)).toBeUndefined();
  });

  it('deleteYomitanPack hides the pack row first and removes 20k+ term rows in bounded batches', async () => {
    const db = getDB();
    const id = 'pack-batch-delete';
    const termKey = `${id}@gen`;
    await db.dict_packs.put({
      id, title: 'Batch delete pack', revision: '1', format: 3,
      sourceLang: 'en', targetLang: 'es', termCount: 20_005,
      enabled: true, createdAt: 1, termsPackId: termKey,
    });
    const rows = Array.from({ length: 20_005 }, (_, i) => ({
      packId: termKey, expression: `w${i}`, definitions: [], popularity: 0,
    }));
    for (let i = 0; i < rows.length; i += 5000) await db.dict_terms.bulkAdd(rows.slice(i, i + 5000));

    const order: string[] = [];
    const monolithic: unknown[] = [];
    const originalWhere = db.dict_terms.where.bind(db.dict_terms);
    const whereSpy = vi.spyOn(db.dict_terms, 'where').mockImplementation((selector: Parameters<typeof db.dict_terms.where>[0]) => {
      const collection = originalWhere(selector) as unknown as { delete?: (...args: unknown[]) => unknown };
      if (collection && typeof collection.delete === 'function') {
        const realDelete = collection.delete.bind(collection);
        collection.delete = (...args: unknown[]) => {
          monolithic.push(args);
          return realDelete(...args);
        };
      }
      return collection as unknown as ReturnType<typeof db.dict_terms.where>;
    });
    const originalPackDelete = db.dict_packs.delete.bind(db.dict_packs);
    const packSpy = vi.spyOn(db.dict_packs, 'delete').mockImplementation((key: string) => {
      order.push('pack-row');
      return originalPackDelete(key);
    });
    const originalBulkDelete = db.dict_terms.bulkDelete.bind(db.dict_terms);
    const bulkSpy = vi.spyOn(db.dict_terms, 'bulkDelete').mockImplementation((keys) => {
      order.push(`terms:${keys.length}`);
      return originalBulkDelete(keys);
    });
    try {
      await deleteYomitanPack(id);
    } finally {
      whereSpy.mockRestore();
      packSpy.mockRestore();
      bulkSpy.mockRestore();
    }
    expect(order[0], 'pack row disappears first').toBe('pack-row');
    expect(order).toEqual(['pack-row', 'terms:20000', 'terms:5']);
    expect(monolithic, 'no monolithic where(...).delete()').toEqual([]);
    expect(await db.dict_packs.get(id)).toBeUndefined();
    expect(await db.dict_terms.where('packId').equals(termKey).count()).toBe(0);
  });

  it('deleteDictTermGeneration honours caller batchSize and returns the exact deleted count', async () => {
    const db = getDB();
    const termKey = 'pack-helper@gen';
    await db.dict_terms.bulkAdd(Array.from({ length: 5 }, (_, i) => ({
      packId: termKey, expression: `h${i}`, definitions: [], popularity: 0,
    })));
    const batchSizes: number[] = [];
    const originalBulkDelete = db.dict_terms.bulkDelete.bind(db.dict_terms);
    const bulkSpy = vi.spyOn(db.dict_terms, 'bulkDelete').mockImplementation((keys) => {
      batchSizes.push(keys.length);
      return originalBulkDelete(keys);
    });
    try {
      expect(await deleteDictTermGeneration(termKey, 2)).toBe(5);
    } finally {
      bulkSpy.mockRestore();
    }
    expect(batchSizes).toEqual([2, 2, 1]);
    expect(await db.dict_terms.where('packId').equals(termKey).count()).toBe(0);
  });

  it('rejects up-front with a clear quota error before writing anything', async () => {
    const estimate = vi.fn(async () => ({ quota: 16, usage: 0 }));
    vi.stubGlobal('navigator', { storage: { estimate } });
    expect((navigator as unknown as { storage?: { estimate?: unknown } }).storage?.estimate).toBe(estimate);
    const zip = packZip({
      'index.json': { title: 'Huge Pack', revision: '1', format: 3 },
      'term_bank_1.json': [row('run', ['correr'])],
    });
    const res = await importYomitanPackStreaming(zip);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toMatch(/Espacio insuficiente|Not enough storage/i);
    expect(estimate).toHaveBeenCalled();
    const db = getDB();
    expect(await db.dict_packs.count()).toBe(0);
    expect(await db.dict_terms.count()).toBe(0);
  });

  it('a phonetic-only pack is marked phonetic and only overlays IPA, never wins as translation', async () => {
    const ipaZip = packZip({
      'index.json': { title: 'IPA Test', revision: '1', format: 3 },
      'term_meta_bank_1.json': [['run', 'ipa', { transcriptions: [{ ipa: '/rʌn/', tags: ['US'] }] }]],
    });
    const ipaRes = await importYomitanPackStreaming(ipaZip);
    expect(ipaRes.ok).toBe(true);
    if (!ipaRes.ok) return;
    expect(ipaRes.pack.packType).toBe('phonetic');

    const db = getDB();
    // Only IPA exists for this headword: the result carries phonetic data
    // but never presents IPA as a bilingual translation.
    const solo = await lookupYomitanTerm('run');
    expect(solo?.entry.translation).toBe('—');
    expect(solo?.entry.phonetic).toBe('/rʌn/');

    // Add a bilingual pack with definitions; it must be the primary hit and
    // still receive the IPA overlay.
    const biZip = packZip({
      'index.json': { title: 'Bilingual Test', revision: '1', format: 3, sourceLanguage: 'en', targetLanguage: 'es' },
      'term_bank_1.json': [row('run', ['correr'])],
    });
    const biRes = await importYomitanPackStreaming(biZip);
    expect(biRes.ok).toBe(true);
    const hit = await lookupYomitanTerm('run');
    expect(hit?.entry.translation).toBe('correr');
    expect(hit?.entry.phonetic).toBe('/rʌn/');
    const allRows = await db.dict_terms.toArray();
    expect(allRows.some((r) => r.termTags === 'ipa')).toBe(true);
  });

  it('an IPA row for the inflected surface does not cut the lemma lookup; a disabled IPA pack never contributes', async () => {
    const ipaZip = packZip({
      'index.json': { title: 'IPA Running', revision: '1', format: 3 },
      'term_meta_bank_1.json': [['running', 'ipa', { transcriptions: [{ ipa: '/ˈɹʌnɪŋ/' }] }]],
    });
    const ipaRes = await importYomitanPackStreaming(ipaZip);
    expect(ipaRes.ok).toBe(true);
    if (!ipaRes.ok) return;
    const biZip = packZip({
      'index.json': { title: 'Bilingual Run', revision: '1', format: 3, sourceLanguage: 'en', targetLanguage: 'es' },
      'term_bank_1.json': [row('run', ['correr'])],
    });
    const biRes = await importYomitanPackStreaming(biZip);
    expect(biRes.ok).toBe(true);

    const hit = await lookupYomitanTerm('running', 'en');
    expect(hit?.entry.translation).toBe('correr');
    expect(hit?.entry.phonetic).toBe('/ˈɹʌnɪŋ/');
    expect(hit?.pack.title).toBe('Bilingual Run');

    const db = getDB();
    await db.dict_packs.update(ipaRes.pack.id, { enabled: false });
    const disabled = await lookupYomitanTerm('running', 'en');
    expect(disabled?.entry.translation).toBe('correr');
    expect(disabled?.entry.phonetic).toBeUndefined();
    expect(disabled?.pack).toBeDefined();
    // A word with only a disabled IPA row returns no hit at all, never `{ pack: undefined }`.
    expect(await lookupYomitanTerm('walking', 'en')).toBeUndefined();
  });

  it('backward-compatible legacy IPA rows (no packType, en→es) are still excluded from primary translation', async () => {
    const db = getDB();
    const legacyId = packIdFor('Legacy IPA', '0');
    await db.dict_packs.put({
      id: legacyId,
      title: 'Legacy IPA',
      revision: '0',
      format: 3,
      sourceLang: 'en',
      targetLang: 'es',
      termCount: 1,
      enabled: true,
      createdAt: 1,
    });
    await db.dict_terms.add({
      packId: legacyId,
      expression: 'run',
      reading: '/rʌn/',
      definitions: [],
      popularity: 0,
      termTags: 'ipa',
    });
    const hit = await lookupYomitanTerm('run');
    expect(hit?.entry.translation).toBe('—');
    expect(hit?.entry.phonetic).toBe('/rʌn/');
  });
});
