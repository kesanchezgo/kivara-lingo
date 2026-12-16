/**
 * Regresión `37b19f4` (bloque 1): añadir "am"/"pm"/"us" horarios al léxico de
 * extensiones rompió vocabulario básico — "am" se traducía «de la mañana» en
 * vez del verbo be, y "us" minúscula olía a Estados Unidos.
 */
import { describe, expect, it } from 'vitest';
import { tokenizeSentence } from '../../src/content/nlp/tokenize';
import { lookupDictionary } from '../../src/content/nlp/dictionary';

function tok(sentence: string, text: string) {
  return tokenizeSentence(sentence, new Set(), 'en').find((t) => t.text.toLowerCase() === text.toLowerCase());
}

describe('"am" es el verbo be, no la hora', () => {
  it('"I am your father." → be (lemma be, gloss ser/estar)', () => {
    const t = tok('I am your father.', 'am');
    expect(t).toBeTruthy();
    expect(t!.kind).toBe('known');
    expect(t!.lemma ?? t!.key).toBe('be');
    const lk = lookupDictionary('am', 'en');
    expect(lk?.translation ?? lk?.bilingual ?? '').toMatch(/ser|estar/i);
  });

  it('"Am I late?" (inicial) → be', () => {
    const t = tok('Am I late?', 'Am');
    expect(t).toBeTruthy();
    expect(t!.kind).toBe('known');
    expect(t!.lemma ?? t!.key).toBe('be');
  });

  it('"Wake up at 7 a.m." → hora de la mañana, un token con clave punteada', () => {
    const t = tok('Wake up at 7 a.m.', 'a.m.');
    expect(t).toBeTruthy();
    expect(t!.key).toBe('a.m.');
    const lk = lookupDictionary('a.m.', 'en');
    expect(lk?.translation ?? '').toMatch(/mañana/i);
  });

  // Cadena completa tokenize → tok.key → lookupDictionary(tok.key), la misma
  // que recorren SubtitleOverlay/TranscriptRail al pasar lookupToken={tok.key}.
  it('"It was 8 a.m. yesterday." → known y lookup por clave da la hora', () => {
    const t = tok('It was 8 a.m. yesterday.', 'a.m.');
    expect(t).toBeTruthy();
    expect(t!.kind).toBe('known');
    const lk = lookupDictionary(t!.key, 'en');
    expect(lk?.translation ?? '').toMatch(/mañana/i);
    expect(lk?.translation ?? '').not.toMatch(/ser, estar/i);
  });

  it('"Meet me at 6 p.m. tonight." → known y lookup por clave da la tarde', () => {
    const t = tok('Meet me at 6 p.m. tonight.', 'p.m.');
    expect(t).toBeTruthy();
    expect(t!.kind).toBe('known');
    const lk = lookupDictionary(t!.key, 'en');
    expect(lk?.translation ?? '').toMatch(/tarde/i);
  });
});

describe('"us" pronombre vs país', () => {
  it('"Come with us now." → pronombre nosotros', () => {
    const t = tok('Come with us now.', 'us');
    expect(t).toBeTruthy();
    const lk = lookupDictionary(t!.text, 'en');
    // Nunca «Estados Unidos» para el pronombre minúscula.
    expect(lk?.translation ?? lk?.bilingual ?? '').not.toMatch(/Estados Unidos/i);
  });

  it('"The U.S. Senate voted." → país', () => {
    const t = tok('The U.S. Senate voted.', 'U.S.');
    expect(t).toBeTruthy();
    const lk = lookupDictionary(t!.text, 'en');
    expect(lk?.translation ?? lk?.bilingual ?? '').toMatch(/Estados Unidos/i);
  });

  it('"Flights to the US." → país (mayúsculas)', () => {
    const t = tok('Flights to the US.', 'US');
    expect(t).toBeTruthy();
    const lk = lookupDictionary(t!.text, 'en');
    expect(lk?.translation ?? lk?.bilingual ?? '').toMatch(/Estados Unidos/i);
  });
});
