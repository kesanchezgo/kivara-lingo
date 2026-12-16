/**
 * Bloque 4 — siglas ambiguas, siglas con puntos y números en tokenización.
 *
 * 1. Lowercase "er" (hesitation interjection) must NOT resolve as the
 *    Emergency Room acronym; ALL-CAPS "ER"/"ID" still resolve offline.
 * 2. Dotted acronyms (U.S., I.D., F.B.I., a.m., p.m.) tokenize as ONE token
 *    whose lookup key is the undotted form ("id").
 * 3. Pure numbers are never vocabulary ('unknown').
 */
import { describe, expect, it } from 'vitest';
import { tokenizeSentence } from '../../src/content/nlp/tokenize';
import { lookupDictionary } from '../../src/content/nlp/dictionary';

function find(sentence: string, text: string) {
  return tokenizeSentence(sentence, new Set(), 'en').find((t) => t.text === text);
}

describe('ambiguous lowercase acronyms', () => {
  it('"Er, I don\'t know" — er is not the ER acronym', () => {
    const t = find("Er, I don't know", 'Er');
    expect(t).toBeTruthy();
    // 'ignored' = plain text, no popover/lookup: never "urgencias".
    expect(t!.kind).toBe('ignored');
  });

  it('"um, er, wait" — lowercase er mid-sentence is not ER', () => {
    const t = find('um, er, wait', 'er');
    expect(t).toBeTruthy();
    expect(t!.kind).toBe('ignored');
  });

  it('"ER" uppercase still resolves offline as urgencias', () => {
    const t = find('Take him to the ER now.', 'ER');
    expect(t!.kind).toBe('known');
    expect(t!.key).toBe('er');
    expect(lookupDictionary('ER', 'en')?.translation).toMatch(/urgencias/i);
  });

  it('"ID" uppercase still resolves offline as identificación', () => {
    const t = find('Did you ID the ring?', 'ID');
    expect(t!.kind).toBe('known');
    expect(lookupDictionary('ID', 'en')?.translation).toMatch(/identific/i);
  });
});

describe('dotted acronyms', () => {
  it('"U.S." is one token keyed to the country entry ("usa")', () => {
    const toks = tokenizeSentence('The U.S. government said so.', new Set(), 'en');
    const us = toks.find((t) => t.text.includes('U'));
    expect(us).toBeTruthy();
    expect(us!.text).toBe('U.S.');
    expect(us!.key).toBe('usa');
  });

  it('"I.D." normalizes to key "id" and resolves', () => {
    const toks = tokenizeSentence('Show your I.D. please.', new Set(), 'en');
    const tok = toks.find((t) => t.text === 'I.D.');
    expect(tok).toBeTruthy();
    expect(tok!.key).toBe('id');
    expect(lookupDictionary('I.D.', 'en')?.translation).toMatch(/identific/i);
  });

  it('"a.m." is one token', () => {
    const toks = tokenizeSentence('It was 8 a.m. yesterday.', new Set(), 'en');
    const tok = toks.find((t) => t.text === 'a.m.');
    expect(tok).toBeTruthy();
    expect(tok!.kind).not.toBe('unknown');
  });
});

describe('pure numbers are not vocabulary', () => {
  it('2024 / 100 / 5 are kind number (text token, never unknown/learnable)', () => {
    const toks = tokenizeSentence('In 2024, it cost 100 dollars, only 5 left.', new Set(), 'en');
    for (const n of ['2024', '100', '5']) {
      const t = toks.find((x) => x.text === n);
      expect(t, n).toBeTruthy();
      expect(t!.kind, n).toBe('number');
    }
  });
});
