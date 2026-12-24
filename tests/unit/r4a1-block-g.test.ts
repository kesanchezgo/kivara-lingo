import { describe, expect, it } from 'vitest';
import { tokenizeSentence } from '../../src/content/nlp/tokenize';
import { targetFromToken } from '../../src/content/nlp/lexical-target';
import { lookupDictionary } from '../../src/content/nlp/dictionary';
import { mergeFields } from '../../src/background/enrichment/merge';
import { buildResolvedSense, detectDomains } from '../../src/background/enrichment/sense';
import type { EnrichmentContext, EnrichmentSource, SourcePartial } from '../../src/background/enrichment/types';
import { validateCorpusV4, applyV4Overlay, type V4Case, type V4Overlay } from '../helpers/evaluator-v4';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function src(id: string): EnrichmentSource { return { id, label: id } as unknown as EnrichmentSource; }

function resolveOccurrence(sentence: string, surface: string, occurrence: number) {
  const tokens = tokenizeSentence(sentence).filter((t) => t.kind !== 'punct' && t.text === surface);
  const tok = tokens[occurrence - 1]!;
  const target = targetFromToken(tok, sentence)!;
  const entry = lookupDictionary(target.lookupKey);
  const partial: SourcePartial = entry ? {
    translations: entry.translation ? [entry.translation] : [],
    definitions: entry.monolingual ? [entry.monolingual] : [],
  } : {};
  const merged = mergeFields(tok.key, [{ source: src('bundled'), partial }], {
    sourceLang: 'en', targetLang: 'es', timeoutMs: 1000, sentence, target,
  } as EnrichmentContext);
  return { tok, target, entry, merged };
}

describe('R4A.1 Bloque G — generalización semántica sin reglas por frase', () => {
  it('She runs the bakery but runs five miles each Sunday → dirigir vs correr', () => {
    const s = 'She runs the bakery but runs five miles each Sunday.';
    const first = resolveOccurrence(s, 'runs', 1);
    const second = resolveOccurrence(s, 'runs', 2);
    expect(first.target.lookupKey).toBe('run');
    expect(first.merged.entry?.translation).toMatch(/dirig|gestion|administr/i);
    expect(first.merged.vip.sense?.contextualGloss).toMatch(/dirig|gestion|administr/i);
    expect(first.merged.entry?.monolingual ?? '').toMatch(/manage|control/i);
    expect(second.target.lookupKey).toBe('run');
    expect(second.merged.entry?.translation).toMatch(/corre|correr/i);
    expect(second.merged.vip.sense?.contextualGloss).toMatch(/corre|correr/i);
    expect(second.merged.entry?.monolingual ?? '').toMatch(/move quickly|on foot/i);
    expect(first.target.occurrenceIndex).toBe(1);
    expect(second.target.occurrenceIndex).toBe(2);
  });

  it('Ana runs at dawn and runs a charity by day → correr vs dirigir', () => {
    const s = 'Ana runs at dawn and runs a charity by day.';
    const tokens = tokenizeSentence(s).filter((t) => t.kind !== 'punct');
    expect(tokens.some((t) => t.key === 'run at')).toBe(false);
    const first = resolveOccurrence(s, 'runs', 1);
    const second = resolveOccurrence(s, 'runs', 2);
    expect(first.merged.vip.sense?.contextualGloss).toMatch(/corre|correr/i);
    expect(first.merged.entry?.monolingual ?? '').toMatch(/move quickly|on foot/i);
    expect(second.merged.vip.sense?.contextualGloss).toMatch(/dirig|gestion|administr/i);
    expect(second.merged.entry?.monolingual ?? '').toMatch(/manage|control/i);
  });

  it('From the river bank I saw a bank that offered loans → orilla vs banco', () => {
    const s = 'From the river bank I saw a bank that offered loans.';
    const first = resolveOccurrence(s, 'bank', 1);
    const second = resolveOccurrence(s, 'bank', 2);
    expect(first.merged.entry?.translation).toMatch(/orilla|ribera|margen/i);
    expect(first.merged.entry?.monolingual ?? '').toMatch(/river|lake|alongside/i);
    expect(first.merged.vip.sense?.senseId).toContain('water_edge');
    expect(second.merged.entry?.translation).toMatch(/banco/i);
    expect(second.merged.entry?.translation).not.toMatch(/orilla/i);
    expect(second.merged.entry?.monolingual ?? '').toMatch(/financial institution/i);
    expect(second.merged.vip.sense?.senseId).toContain('finance');
  });

  it('She watches the clock while fixing broken watches → ver/mirar vs reloj', () => {
    const s = 'She watches the clock while fixing broken watches.';
    const first = resolveOccurrence(s, 'watches', 1);
    const second = resolveOccurrence(s, 'watches', 2);
    expect(first.merged.entry?.translation).toMatch(/ver|mirar|observ/i);
    expect(first.merged.entry?.translation).not.toMatch(/reloj/i);
    expect(second.merged.entry?.translation).toMatch(/reloj/i);
    expect(second.merged.entry?.translation).not.toMatch(/ver|mirar/i);
    expect(second.merged.entry?.monolingual ?? '').toMatch(/timepiece/i);
  });

  it('Stay in the right lane → no dominio correct ni high (sustantivo espacial)', () => {
    const s = 'Stay in the right lane.';
    expect([...detectDomains(s, 'en')]).not.toContain('correct');
    const lane = resolveOccurrence(s, 'right', 1);
    expect(lane.merged.vip.sense?.confidence).toBe('low');
    expect(lane.merged.vip.sense?.senseId ?? '').not.toContain('correct');
    expect([...detectDomains('That is the right answer.', 'en')]).toContain('correct');
  });

  it('Turn right to find the right address → derecha vs correcta/correcto', () => {
    const s = 'Turn right to find the right address.';
    const first = resolveOccurrence(s, 'right', 1);
    const second = resolveOccurrence(s, 'right', 2);
    expect(first.merged.entry?.translation).toMatch(/^derecha/i);
    expect(first.merged.entry?.monolingual ?? '').toMatch(/right-hand|side/i);
    expect(first.merged.vip.sense?.senseId).toContain('direction');
    expect(second.merged.entry?.translation).toMatch(/correct/i);
    expect(second.merged.entry?.translation).not.toMatch(/^derecha/i);
    expect(second.merged.entry?.monolingual ?? '').toMatch(/correct|true/i);
    expect(second.merged.vip.sense?.senseId).toContain('correct');
    expect(second.merged.vip.sense?.contextualDefinition ?? '').not.toMatch(/entitlement/i);
  });

  it('generaliza a frases nuevas no incluidas en los corpus', () => {
    const a = 'She runs a bookstore while he runs every evening.';
    expect(resolveOccurrence(a, 'runs', 1).merged.entry?.translation).toMatch(/dirig|gestion|administr/i);
    expect(resolveOccurrence(a, 'runs', 2).merged.entry?.translation).toMatch(/corre|correr/i);

    const b = 'Choose the right path, then turn right at the bridge.';
    expect(resolveOccurrence(b, 'right', 1).merged.entry?.translation).toMatch(/correct/i);
    expect(resolveOccurrence(b, 'right', 2).merged.entry?.translation).toMatch(/^derecha/i);

    const c = 'My uncle repairs old watches, but he never watches films.';
    const first = resolveOccurrence(c, 'watches', 1);
    const second = resolveOccurrence(c, 'watches', 2);
    expect(first.merged.entry?.translation).toMatch(/reloj/i);
    expect(second.merged.entry?.translation).toMatch(/ver|mirar|observ/i);
    expect(second.merged.entry?.monolingual ?? '').toMatch(/look at/i);
  });
});

describe('R4A.1 Bloque G — confianza calibrada y sin high indebido', () => {
  it('POS en desacuerdo con la glosa impide high aunque el dominio coincida', () => {
    const sense = buildResolvedSense({
      token: 'watch', sentence: 'She watches birds.', targetLang: 'es',
      contextDomains: new Set(['timepiece']),
      glosses: ['reloj'], definitions: ['A portable timepiece.'],
      definitionCompatible: true, glossCompatible: true,
    });
    expect(sense.pos).toBe('verb');
    expect(sense.confidence).not.toBe('high');
    expect(sense.evidenceClasses?.gloss).toBe('contradictory');
  });

  it('definición contradictoria o ausencia de POS/dominio no permite high', () => {
    const neutral = buildResolvedSense({
      token: 'bank', sentence: 'She went there.', targetLang: 'es',
      glosses: ['banco'], definitions: ['A financial institution.'],
      definitionCompatible: true, glossCompatible: true,
    });
    expect(neutral.confidence).toBe('low');

    const contradictory = buildResolvedSense({
      token: 'bank', sentence: 'From the river bank I saw a bank that offered loans.', targetLang: 'es',
      contextDomains: new Set(['finance']),
      glosses: ['banco'], definitions: ['The land alongside a river or lake.'],
      definitionCompatible: false, glossCompatible: true,
    });
    expect(contradictory.confidence).toBe('low');
    expect(contradictory.evidenceClasses?.definition).toBe('contradictory');
  });
});

describe('R4A.1 Bloque G — set held-out y overlay', () => {
  it('held-out es válido, separado de V1/R3, y sin expectedCloze contradictorios en el overlay', () => {
    const raw = JSON.parse(readFileSync(resolve(process.cwd(), 'tests/golden/r4a1-heldout.json'), 'utf8')) as { cases: V4Case[] };
    const integrity = validateCorpusV4(raw.cases);
    expect(integrity.invalidOffsets).toEqual([]);
    expect(integrity.duplicateIds).toEqual([]);
    expect(raw.cases.length).toBeGreaterThanOrEqual(20);
    expect(raw.cases.some((c) => c.type === 'heldout-multi-occurrence')).toBe(true);
    expect(raw.cases.some((c) => c.type === 'heldout-discontinuous-cloze')).toBe(true);
    expect(raw.cases.some((c) => c.type === 'heldout-negative-contraction')).toBe(true);

    const overlay = JSON.parse(readFileSync(resolve(process.cwd(), 'tests/golden/r4a-v4-annotations.json'), 'utf8')) as V4Overlay;
    const v1 = JSON.parse(readFileSync(resolve(process.cwd(), 'tests/golden/subtitles-corpus.json'), 'utf8')) as { cases: V4Case[] };
    const patched = applyV4Overlay(v1.cases, overlay);
    const poly = patched.find((c) => c.id === 'polysemy-15-turn-off')!;
    const sep = patched.find((c) => c.id === 'separable-01-turn-off')!;
    expect(poly.expectedCloze).toBe(sep.expectedCloze);
    expect(poly.expectedCloze).toBe('Can you <b>turn</b> it <b>off</b>?');
  });
});

describe('R4A.1 Bloque G — pista nativa multi-cláusula no vuelve ambigua la ocurrencia', () => {
  it('las dos apariciones de runs en la misma oración conservan su dominio pese a un native-track que nombra ambos sentidos', () => {
    const s = 'He runs a company and runs every morning.';
    const nativeHint = 'Él dirige una empresa y corre todas las mañanas.';
    const tokens = tokenizeSentence(s).filter((t) => t.kind !== 'punct' && t.text === 'runs');
    const resolve = (tok: (typeof tokens)[number]) => {
      const target = targetFromToken(tok, s)!;
      const entry = lookupDictionary(target.lookupKey);
      const partial: SourcePartial = entry ? {
        translations: entry.translation ? [entry.translation] : [],
        definitions: entry.monolingual ? [entry.monolingual] : [],
      } : {};
      return mergeFields(tok.key, [{ source: src('bundled'), partial }], {
        sourceLang: 'en', targetLang: 'es', timeoutMs: 1000, sentence: s, target,
        nativeHint, nativeHintKind: 'native-track',
      } as EnrichmentContext);
    };
    expect(resolve(tokens[0]!).entry?.translation).toMatch(/dirig|gestion|administr/i);
    expect(resolve(tokens[1]!).entry?.translation).toMatch(/corre|correr/i);
  });
});
