import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { getDB, tempDictPackId } from '../../src/shared/db';
import { importYomitanPackStreaming, listYomitanPacks, lookupYomitanTerm } from '../../src/content/nlp/yomitan';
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
    expect(await db.dict_terms.where('packId').equals(res.pack.id).count()).toBe(4);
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
    expect(await db.dict_terms.where('packId').equals(oldId).count()).toBe(1);
    const oldRow = await db.dict_terms.where('packId').equals(oldId).first();
    expect(oldRow?.expression).toBe('old');
    expect(await db.dict_terms.where('packId').equals(tempDictPackId(oldId)).count()).toBe(0);
    expect(await db.dict_packs.get(tempDictPackId(oldId))).toBeUndefined();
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
