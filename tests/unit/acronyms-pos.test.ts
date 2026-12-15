/**
 * Bloque 5 — siglas conversacionales consultables, POS cableado y sync F5.
 *
 * 1. `ID` (and the essential film/TV acronyms) must resolve offline like any
 *    other word: the bundled extensions lexicon carries them, and a 2–5
 *    letter ALL-CAPS token mid-sentence is a consultable acronym, never a
 *    proper-noun ignore.
 * 2. `resolveContextGloss` returns the unambiguous POS hint so
 *    `kivara::pos::*` tags stop being dead code.
 * 3. `onCardSaved` (App) records the save in F5 with the CUE language.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  delete (globalThis as { chrome?: unknown }).chrome;
});

describe('conversational acronyms (offline lexicon)', () => {
  it('ID resolves with gloss, level and definition from the bundle', async () => {
    const { lookupDictionary } = await import('../../src/content/nlp/dictionary');
    const id = lookupDictionary('ID', 'en');
    expect(id).toBeTruthy();
    expect(id!.translation).toMatch(/identific/i);
    expect(id!.level).toBeTruthy();
    expect((id!.monolingual ?? '').length).toBeGreaterThan(10);
  });

  it('the essential film/TV set resolves', async () => {
    const { lookupDictionary } = await import('../../src/content/nlp/dictionary');
    for (const word of ['TV', 'OK', 'ER', 'VIP', 'CEO', 'DNA', 'ASAP', 'FYI', 'ETA', 'ATM']) {
      const entry = lookupDictionary(word, 'en');
      expect(entry, `${word} should resolve offline`).toBeTruthy();
      expect(entry!.translation.trim(), `${word} gloss`).not.toBe('');
      expect(entry!.translation).not.toBe('—');
    }
  });

  it('an ALL-CAPS acronym mid-sentence is consultable, not ignored', async () => {
    const { tokenizeSentence } = await import('../../src/content/nlp/tokenize');
    const toks = tokenizeSentence('Did you ID the ring?', new Set(), 'en');
    const id = toks.find((t) => t.text === 'ID');
    expect(id).toBeTruthy();
    expect(id!.kind).not.toBe('ignored');
  });
});

describe('resolveContextGloss returns POS when unambiguous', () => {
  it('verb hint for "She runs the company." / run', async () => {
    const sendMessage = vi.fn(async () => ({ ok: true, entry: { token: 'run', type: 'word', translation: 'dirigir' } }));
    vi.doMock('webext-bridge/content-script', () => ({ sendMessage }));
    vi.doMock('../../src/content/nlp/dictionary', () => ({
      lookupDictionary: vi.fn(() => ({ token: 'run', type: 'word', translation: 'correr' })),
    }));
    const { resolveContextGloss } = await import('../../src/content/resolve-context-gloss');
    const out = await resolveContextGloss('run', 'She runs the company.', 'en');
    expect(out.gloss).toBe('dirigir');
    expect(out.pos).toBe('verb');
  });

  it('noun hint for "the ring" / ring', async () => {
    const sendMessage = vi.fn(async () => ({ ok: true, entry: { token: 'ring', type: 'word', translation: 'anillo' } }));
    vi.doMock('webext-bridge/content-script', () => ({ sendMessage }));
    vi.doMock('../../src/content/nlp/dictionary', () => ({
      lookupDictionary: vi.fn(() => ({ token: 'ring', type: 'word', translation: 'anillo' })),
    }));
    const { resolveContextGloss } = await import('../../src/content/resolve-context-gloss');
    const out = await resolveContextGloss('ring', 'Did you ID the ring or anything?', 'en');
    expect(out.pos).toBe('noun');
  });
});
