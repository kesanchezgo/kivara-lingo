import { describe, expect, it } from 'vitest';
import { tokenizeSentence } from '../../src/content/nlp/tokenize';
import { buildClozeHtml } from '../../src/shared/cloze';
import {
  makeLexicalTarget, occurrenceIndexAt, remapTargetToSentence, targetFromToken, validateTarget,
} from '../../src/content/nlp/lexical-target';
import { collectContextDomains } from '../../src/background/enrichment/sense';

const tokensOf = (s: string) => tokenizeSentence(s).filter((t) => t.kind !== 'punct' && t.kind !== 'number');

describe('R4A Bloque 2 — offsets y contrato de identidad de ocurrencia', () => {
  it('tokenizeSentence conserva start/end exactos sobre la oración original', () => {
    const sentence = "Show your I.D. please; He was talkin' about it.";
    const toks = tokenizeSentence(sentence);
    for (const t of toks) {
      expect(typeof t.start, t.text).toBe('number');
      expect(typeof t.end, t.text).toBe('number');
      expect(sentence.slice(t.start!, t.end!)).toBe(t.text);
    }
    const id = toks.find((t) => t.text === 'I.D.')!;
    expect(id.start).toBe(10);
    expect(id.end).toBe(14);
    const talkin = toks.find((t) => t.text === "talkin'")!;
    expect(sentence.slice(talkin.start!, talkin.end!)).toBe("talkin'");
  });

  it('conserva offsets con apóstrofes tipográficos, saltos y notas SDH', () => {
    const sentence = "[door slams]\nGive \u2019em a break.";
    const toks = tokenizeSentence(sentence);
    for (const t of toks) expect(sentence.slice(t.start!, t.end!)).toBe(t.text);
    const em = toks.find((t) => t.text === '\u2019em')!;
    expect(em.start).toBe(sentence.indexOf('\u2019em'));
    expect(toks.filter((t) => t.note).map((t) => t.text).join('')).toBe('[door slams]');
  });

  it('dos apariciones del mismo lema tienen offsets y occurrenceIndex distintos', () => {
    const sentence = 'I saw a saw in the workshop.';
    const saws = tokensOf(sentence).filter((t) => t.text.toLowerCase() === 'saw');
    expect(saws).toHaveLength(2);
    expect(saws.map((t) => [t.start, t.end])).toEqual([[2, 5], [8, 11]]);
    const first = targetFromToken(saws[0]!, sentence)!;
    const second = targetFromToken(saws[1]!, sentence)!;
    expect(first.occurrenceIndex).toBe(1);
    expect(second.occurrenceIndex).toBe(2);
    expect(second.startOffset).toBe(8);
    expect(second.surface).toBe('saw');
    expect(validateTarget(second, sentence).valid).toBe(true);
    expect(validateTarget({ ...second, startOffset: 2, endOffset: 5 }, sentence).valid).toBe(false);
    expect(occurrenceIndexAt(sentence, 'saw', 8)).toBe(2);
  });

  it('targetFromToken incluye lemma/lookupKey/lexicalUnit y spans', () => {
    const sentence = 'Can you turn it off?';
    const turn = tokensOf(sentence).find((t) => t.text === 'turn')!;
    const target = targetFromToken(turn, sentence)!;
    expect(target).toMatchObject({
      surface: 'turn', lookupKey: 'turn off', lexicalUnit: 'turn off',
      startOffset: 8, endOffset: 12, occurrenceIndex: 1,
    });
    expect(target.spans).toEqual([{ start: 8, end: 12 }, { start: 16, end: 19 }]);
    expect(makeLexicalTarget({
      sentence, surface: 'turn', lookupKey: 'turn off', lemma: 'turn off',
      lexicalUnit: 'turn off', start: 8, end: 12,
      spans: [{ start: 8, end: 12 }, { start: 16, end: 19 }],
    })).toMatchObject({ surface: 'turn', startOffset: 8, endOffset: 12, occurrenceIndex: 1 });
  });

  it('remap explícito de offsets al cambiar de oración; si no hay correspondencia devuelve null', () => {
    const from = 'Line one.\nShe picked him up at eight.';
    const to = 'She picked him up at eight.';
    const himIdx = from.indexOf('him');
    const target = makeLexicalTarget({
      sentence: from, surface: 'him', lookupKey: 'him', lemma: 'him', lexicalUnit: 'him',
      start: himIdx, end: himIdx + 3,
    })!;
    const remapped = remapTargetToSentence(target, from, to)!;
    expect(remapped.startOffset).toBe(to.indexOf('him'));
    expect(remapped.sentence).toBe(to);
    const missing = remapTargetToSentence(target, from, 'No pronoun here.');
    expect(missing).toBeNull();
  });
});

describe('R4A Bloque 3 — phrasal verbs separables con spans discontinuos', () => {
  const positives: Array<[string, string, { surface: string; key: string }]> = [
    ['Can you turn it off?', 'turn', { surface: 'turn', key: 'turn off' }],
    ['He turned the television off.', 'turned', { surface: 'turned', key: 'turn off' }],
    ['She picked him up.', 'picked', { surface: 'picked', key: 'pick up' }],
    ['Please write the number down.', 'write', { surface: 'write', key: 'write down' }],
    ['We figured it out.', 'figured', { surface: 'figured', key: 'figure out' }],
    ["Don't give it up.", 'give', { surface: 'give', key: 'give up' }],
    ['His attitude really turns me off.', 'turns', { surface: 'turns', key: 'turn off' }],
    ['She handed the form in.', 'handed', { surface: 'handed', key: 'hand in' }],
    ['Can you put it back?', 'put', { surface: 'put', key: 'put back' }],
  ];

  for (const [sentence, verb, expected] of positives) {
    it(`positive: ${sentence}`, () => {
      const toks = tokensOf(sentence);
      const tok = toks.find((t) => t.text === verb)!;
      expect(tok, `token ${verb} in ${sentence}`).toBeTruthy();
      expect(tok.text).toBe(expected.surface);
      expect(tok.key).toBe(expected.key);
      expect(tok.mweKind).toBe('phrasal');
      expect(tok.spans).toHaveLength(2);
      for (const sp of tok.spans!) {
        expect(sp.start).toBeGreaterThanOrEqual(0);
        expect(sp.end).toBeLessThanOrEqual(sentence.length);
        expect(sp.end).toBeGreaterThan(sp.start);
      }
      expect(tok.spans![0]).toEqual({ start: tok.start, end: tok.end });
      const particleText = sentence.slice(tok.spans![1]!.start, tok.spans![1]!.end);
      expect(particleText).toMatch(/^(up|down|off|on|out|in|away|back|over)$/);
      // El objeto intermedio sigue siendo token propio y seleccionable.
      const between = toks.filter((t) => t.start! > tok.end! && t.end! <= tok.spans![1]!.start);
      expect(between.length).toBeGreaterThan(0);
    });
  }

  const negatives = [
    'He put the book on the shelf.',
    'He left the book on the table.',
    'She watched the birds in the garden.',
    'I found a coin in my pocket.',
    'We met the teacher at school.',
    'He ran the company in London.',
    'She looked into his eyes.',
  ];
  for (const sentence of negatives) {
    it(`negative/ambiguous sin spans discontinuos: ${sentence}`, () => {
      const toks = tokensOf(sentence);
      const discontinuous = toks.filter((t) => (t.spans?.length ?? 0) > 1);
      expect(discontinuous, `${sentence} no debe inventar phrasal separable`).toEqual([]);
      for (const t of toks) {
        expect(sentence.slice(t.start!, t.end!)).toBe(t.text);
      }
    });
  }

  it('He put the book on the shelf no enlaza put on ni book on', () => {
    const toks = tokensOf('He put the book on the shelf.');
    expect(toks.find((t) => t.text === 'put')!.key).toBe('put');
    expect(toks.find((t) => t.text === 'book')!.key).toBe('book');
  });

  it('I saw a saw in the workshop: primera see, segunda saw, sin phrasal falso', () => {
    const toks = tokensOf('I saw a saw in the workshop.');
    const saws = toks.filter((t) => t.text.toLowerCase() === 'saw');
    expect(saws[0]!.key).toBe('see');
    expect(saws[1]!.key).toBe('saw');
    expect(saws.every((t) => !t.spans || t.spans.length <= 1)).toBe(true);
  });

  it('cloze discontinuo marca verbo y partícula con la misma identidad', () => {
    expect(buildClozeHtml({
      sentence: 'Can you turn it off?', token: 'turn off',
      spans: [{ start: 8, end: 12 }, { start: 16, end: 19 }],
    })).toBe('Can you <b>turn</b> it <b>off</b>?');
    expect(buildClozeHtml({
      sentence: 'Can you turn it off?', token: 'turn off',
      spans: [{ start: 8, end: 12 }, { start: 16, end: 19 }], clozeSyntax: true,
    })).toBe('Can you {{c1::turn}} it {{c1::off}}?');
    expect(buildClozeHtml({
      sentence: 'His attitude really turns me off.', token: 'turn off',
      spans: [{ start: 20, end: 25 }, { start: 29, end: 32 }],
    })).toBe('His attitude really <b>turns</b> me <b>off</b>.');
    expect(buildClozeHtml({
      sentence: 'Can you turn it off?', token: 'turn off',
      spans: [{ start: 0, end: 999 }],
    })).toBe('Can you turn it off?');
  });

  it('WSD usa la ocurrencia seleccionada por offsets, no siempre la primera', () => {
    const sentence = 'He runs a company and runs every morning.';
    const toks = tokensOf(sentence).filter((t) => t.text === 'runs');
    expect(toks).toHaveLength(2);
    const first = targetFromToken(toks[0]!, sentence)!;
    const second = targetFromToken(toks[1]!, sentence)!;
    const d1 = [...collectContextDomains({ sentence, token: 'runs', target: first })];
    const d2 = [...collectContextDomains({ sentence, token: 'runs', target: second })];
    expect(d1).toContain('manage');
    expect(d2).toContain('motion');
    expect(d2).not.toContain('manage');
    // offsets inválidos no caen silenciosamente en la primera aparición
    const invalid = { ...second, startOffset: 999, endOffset: 1003 };
    expect([...collectContextDomains({ sentence, token: 'runs', target: invalid })]).toEqual([]);
  });
});
