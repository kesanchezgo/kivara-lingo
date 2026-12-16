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
    // `early`/`only` are the brief's special cases (post-verbal adverb /
    // never-verb), covered in their own test below — not predicative -ly here.
    for (const w of ['lonely', 'friendly', 'lovely', 'ugly', 'silly', 'likely', 'holy', 'deadly']) {
      expect(sentencePosHint(w, `She felt ${w}.`), w).not.toBe('adverb');
    }
  });
});

describe('categorías -ly separadas (regresión 37b19f4)', () => {
  it('sustantivos -ly tras determinante nunca son verb', () => {
    expect(sentencePosHint('family', 'We have a big family.')).toBe('noun');
    expect(sentencePosHint('family', 'Happy family dinner.')).toBe('noun');
    expect(sentencePosHint('reply', 'a quick reply')).toBe('noun');
    expect(sentencePosHint('supply', 'the water supply')).toBe('noun');
    expect(sentencePosHint('Italy', 'We visited Italy')).toBe('noun');
    expect(sentencePosHint('July', 'See you next July')).toBe('noun');
  });

  it('adjetivos -ly predicativos nunca son verb', () => {
    expect(sentencePosHint('lonely', 'She was really lonely.')).toBe('adjective');
    expect(sentencePosHint('friendly', 'Such friendly people.')).toBe('adjective');
  });

  it('only jamás es verb; early es adverb tras verbo y adjective atributivo', () => {
    expect(sentencePosHint('only', 'I only wanted to help.')).not.toBe('verb');
    expect(sentencePosHint('early', 'Wake up early tomorrow.')).toBe('adverb');
    expect(sentencePosHint('early', 'an early train')).toBe('adjective');
  });

  it('los verbos -ly reales conservan su rescate (fly/reply)', () => {
    expect(sentencePosHint('fly', 'Birds fly south')).toBe('verb');
    expect(sentencePosHint('reply', 'Please reply soon')).toBe('verb');
  });
});

describe('verbos -ly tras sujeto plural / to+verbo (sin [^.]*?)', () => {
  it('"The birds fly south" / fly → verb (nunca noun por distancia)', () => {
    expect(sentencePosHint('fly', 'The birds fly south.')).toBe('verb');
  });
  it('"My planes fly high" / fly → verb', () => {
    expect(sentencePosHint('fly', 'My planes fly high.')).toBe('verb');
  });
  it('"My friends rely on me" / rely → verb (verbo puro)', () => {
    expect(sentencePosHint('rely', 'My friends rely on me.')).toBe('verb');
  });
  it('"The students apply online" / apply → verb (verbo puro)', () => {
    expect(sentencePosHint('apply', 'The students apply online.')).toBe('verb');
  });
  it('"A user asked me to reply" / reply → verb (to + verbo primero)', () => {
    expect(sentencePosHint('reply', 'A user asked me to reply.')).toBe('verb');
  });
  it('pero con determinante siguen siendo noun', () => {
    expect(sentencePosHint('reply', 'He sent a quick reply.')).toBe('noun');
    expect(sentencePosHint('supply', 'Check the water supply.')).toBe('noun');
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
