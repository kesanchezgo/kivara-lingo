/**
 * Sentence-shape sense selection — oral elision, imperatives and form-of
 * glosses.
 *
 * RED evidence: the live QA probe (2026-12-17) published, for real
 * enrichment runs, `talk` = "A lecture." / `wait` = "Hautboys, or oboes,
 * played by town musicians." / `turn off` = "(transitive) To bore, repulse,
 * disgust, or discourage (someone)." — the wrong sense in each case, with the
 * curated verb gloss sitting right there in the payload. The rules below are
 * the general mechanisms that fix those three classes (clipped `-in'`
 * gerunds, sentence-initial imperatives, form-of/cross-reference glosses and
 * the inanimate separable action frame), not per-word patches.
 */
import { describe, expect, it } from 'vitest';
import {
  definitionContextReasons,
  pickDefinitions,
  pickLexicalTranslations,
  sentencePosHint,
} from '../../src/background/enrichment/merge';

describe('sentencePosHint — gerundio elidido (-in\')', () => {
  it('"What are you talkin\' about?" → verb', () => {
    expect(sentencePosHint('talk', "What are you talkin' about?")).toBe('verb');
  });
  it('cubre la consonante doblada y la -e muda', () => {
    expect(sentencePosHint('run', "He's runnin' late.")).toBe('verb');
    expect(sentencePosHint('come', "I'm comin' home.")).toBe('verb');
  });
  it('no confunde la elisión con un sustantivo', () => {
    // "tin" aparece como palabra suelta: no debe marcar `t` como verbo.
    expect(sentencePosHint('t', 'A tin of beans.')).not.toBe('verb');
  });
});

describe('sentencePosHint — imperativo al inicio de la frase', () => {
  it('"Wait \'til tomorrow." / wait → verb', () => {
    expect(sentencePosHint('wait', "Wait 'til tomorrow.")).toBe('verb');
  });
  it('"Turn it off, please." / turn off → verb', () => {
    expect(sentencePosHint('turn off', 'Turn it off, please.')).toBe('verb');
  });
  it('"Ring me tonight." / ring → verb', () => {
    expect(sentencePosHint('ring', 'Ring me tonight.')).toBe('verb');
  });
  it('un sintagma nominal al inicio NO es imperativo', () => {
    expect(sentencePosHint('bank', 'The bank of the river.')).toBe('noun');
    expect(sentencePosHint('time', 'Time is money.')).not.toBe('verb');
  });
});

describe('pickDefinitions — glosas de forma y de POS', () => {
  it('prefiere la glosa verbal cuando la frase es verbal (talk)', () => {
    const ranked = pickDefinitions([
      { source: 'wiktApi', text: 'A lecture.' },
      { source: 'bundled', text: 'To communicate, usually by means of speech.' },
    ], 'talk', "What are you talkin' about?");
    expect(ranked[0].text).toBe('To communicate, usually by means of speech.');
  });

  it('prefiere la glosa verbal en un imperativo (wait)', () => {
    const ranked = pickDefinitions([
      { source: 'wiktApi', text: 'Hautboys, or oboes, played by town musicians.' },
      { source: 'bundled', text: 'To delay movement or action until some event or time.' },
    ], 'wait', "Wait 'til tomorrow.");
    expect(ranked[0].text).toBe('To delay movement or action until some event or time.');
  });

  it('penaliza las glosas de forma (form-of) frente a una definición real', () => {
    expect(definitionContextReasons('Ellipsis of wait state.', 'wait', "Wait 'til tomorrow."))
      .toContain('penalty-form-of-gloss');
    const ranked = pickDefinitions([
      { source: 'wiktApi', text: 'Ellipsis of wait state.' },
      { source: 'bundled', text: 'To delay movement or action until some event or time.' },
    ], 'wait', "Wait 'til tomorrow.");
    expect(ranked[0].text).toBe('To delay movement or action until some event or time.');
  });

  it('prefiere la acepción de aparato en el marco de acción separable (turn off)', () => {
    const ranked = pickDefinitions([
      { source: 'wiktApi', text: '(transitive) To bore, repulse, disgust, or discourage (someone).' },
      { source: 'bundled', text: 'To switch off a device.' },
    ], 'turn off', 'Turn it off, please.');
    expect(ranked[0].text).toBe('To switch off a device.');
  });
});

describe('pickLexicalTranslations — marco de acción separable', () => {
  it('apagar gana sobre la acepción idiomática para turn off', () => {
    const ranked = pickLexicalTranslations('turn off', [
      { source: 'bundled', text: 'apagar' },
      { source: 'wiktApi', text: 'aburrir' },
    ], { sentence: 'Turn it off, please.', targetLang: 'es' } as never);
    expect(ranked[0]).toBe('apagar');
  });
});
