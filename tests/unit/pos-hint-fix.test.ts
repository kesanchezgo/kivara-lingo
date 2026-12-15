/**
 * Bloque 1 — sentencePosHint: sin adverbio incondicional, falsos -ly fuera,
 * COPULA sin more/most/less, y ningún adjetivo tras cópula para sustantivos
 * ni participios pasivos invariables.
 */
import { describe, expect, it } from 'vitest';
import { sentencePosHint } from '../../src/shared/pos-hint';

describe('falsos adverbios -ly', () => {
  it('"My family lives here" / family → noun', () => {
    expect(sentencePosHint('family', 'My family lives here.')).toBe('noun');
  });
  it('"Birds fly south" / fly → verb', () => {
    expect(sentencePosHint('fly', 'Birds fly south.')).toBe('verb');
  });
  it('"Please reply soon" / reply → verb', () => {
    expect(sentencePosHint('reply', 'Please reply soon.')).toBe('verb');
  });
  it('"She felt lonely" / lonely → adjective', () => {
    expect(sentencePosHint('lonely', 'She felt lonely.')).toBe('adjective');
  });
  it('"a friendly dog" / friendly → adjective', () => {
    expect(sentencePosHint('friendly', 'a friendly dog ran.')).toBe('adjective');
  });
  it('adverbs reales siguen siendo adverb', () => {
    expect(sentencePosHint('quickly', 'He quickly finished.')).toBe('adverb');
    expect(sentencePosHint('quickly', 'He finished quickly.')).toBe('adverb');
  });
  it('sustantivos -ly comunes nunca son adverb', () => {
    for (const w of ['family', 'reply', 'supply', 'apply', 'ally', 'bully', 'belly', 'jelly', 'rally']) {
      expect(sentencePosHint(w, `The ${w} was here.`), w).not.toBe('adverb');
    }
  });
  it('adjetivos -ly predicativos/atributivos no son adverb', () => {
    for (const w of ['lonely', 'friendly', 'lovely', 'ugly', 'silly', 'likely', 'holy', 'deadly', 'early', 'only']) {
      expect(sentencePosHint(w, `She felt ${w}.`), w).not.toBe('adverb');
    }
  });
});

describe('COPULA sin comparativos y sin falsos adjetivos', () => {
  it('"more time" / time → noun (no adjective por more)', () => {
    expect(sentencePosHint('time', 'I need more time.')).toBe('noun');
  });
  it('"Time is money" / money → noun (no adjective tras cópula)', () => {
    expect(sentencePosHint('money', 'Time is money.')).not.toBe('adjective');
  });
  it('"The door was shut" / shut → no adjective (participio pasivo)', () => {
    expect(sentencePosHint('shut', 'The door was shut.')).not.toBe('adjective');
  });
  it('"It was cut" / cut → no adjective', () => {
    expect(sentencePosHint('cut', 'It was cut.')).not.toBe('adjective');
  });
  it('adjetivo predicativo real sigue siendo adjective', () => {
    expect(sentencePosHint('beautiful', 'The sunset was beautiful.')).toBe('adjective');
    expect(sentencePosHint('happy', 'She felt happy.')).toBe('adjective');
  });
});
