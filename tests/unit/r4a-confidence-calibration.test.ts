import { describe, expect, it } from 'vitest';
import { buildResolvedSense } from '../../src/background/enrichment/sense';
import { mergeFields } from '../../src/background/enrichment/merge';
import type { EnrichmentContext, EnrichmentSource, SourcePartial } from '../../src/background/enrichment/types';

function src(id: string): EnrichmentSource { return { id, label: id } as unknown as EnrichmentSource; }

function mergeOne(token: string, sentence: string, partial: SourcePartial, nativeHint?: string, nativeHintKind?: EnrichmentContext['nativeHintKind']) {
  return mergeFields(token, [{ source: src('bundled'), partial }], {
    sourceLang: 'en', targetLang: 'es', timeoutMs: 1000, sentence, nativeHint, nativeHintKind,
  } as EnrichmentContext);
}

describe('R4A Bloque 7 — calibración mínima de confianza', () => {
  it('"They will charge a fee for delivery." → cobrar + "An electric charge." NO es high', () => {
    const m = mergeOne('charge', 'They will charge a fee for delivery.', {
      translations: ['cobrar'], definitions: ['An electric charge.'],
    });
    const sense = m.vip.sense!;
    expect(sense.confidence).not.toBe('high');
    expect(sense.fieldConfidence).toBeDefined();
    const defClass = sense.evidenceClasses?.definition;
    expect(defClass === 'neutral' || defClass === 'contradictory').toBe(true);
    expect(defClass).not.toBe('positive');
  });

  it('"The price was fair." → justo + "Favorable to a ship\'s course." NO es high', () => {
    const m = mergeOne('fair', 'The price was fair.', {
      translations: ['justo'], definitions: ["Favorable to a ship's course."],
    });
    const sense = m.vip.sense!;
    expect(sense.confidence).not.toBe('high');
    expect(sense.evidenceClasses?.definition).not.toBe('positive');
  });

  it('ausencia de contradicción sin evidencia positiva no produce high ni medium', () => {
    const sense = buildResolvedSense({
      token: 'bank', sentence: 'She went to the bank.', targetLang: 'es',
      glosses: ['banco'], definitions: ['Something neutral.'], definitionCompatible: true, glossCompatible: true,
    });
    expect(sense.confidence).toBe('low');
    expect(sense.evidenceClasses?.gloss).toBe('neutral');
    expect(sense.evidenceClasses?.definition).toBe('neutral');
  });

  it('evidencia positiva en glosa y definición sí permite high', () => {
    const sense = buildResolvedSense({
      token: 'bank', sentence: 'She went to the bank.', nativeHint: 'Fue a la orilla.',
      nativeHintKind: 'native-track', targetLang: 'es',
      glosses: ['orilla'], definitions: ['The land alongside a river or lake.'],
      definitionCompatible: true, glossCompatible: true,
    });
    expect(sense.confidence).toBe('high');
    expect(sense.evidenceClasses).toEqual({ gloss: 'positive', definition: 'positive' });
    expect(sense.fieldConfidence).toEqual({ sense: 'high', gloss: 'high', definition: 'high' });
  });

  it('una traducción ausente no se considera fiable', () => {
    const sense = buildResolvedSense({
      token: 'ring', sentence: 'Give me a ring tonight.', targetLang: 'es',
      glosses: [], definitions: ['A phone call.'], definitionCompatible: true, glossCompatible: true,
    });
    expect(sense.contextualGloss).toBeUndefined();
    expect(sense.confidence).not.toBe('high');
    expect(sense.confidence).not.toBe('medium');
    expect(sense.evidenceClasses?.gloss).toBe('absent');
  });

  it('definición nominal incompatible con verbo con POS suficiente no es high', () => {
    const sense = buildResolvedSense({
      token: 'charge', sentence: 'They will charge a fee for delivery.', targetLang: 'es',
      glosses: ['cobrar'], definitions: ['An electric charge.'],
      definitionCompatible: true, glossCompatible: true,
    });
    const pos = sense.pos;
    if (pos === 'verb') {
      expect(sense.evidenceClasses?.definition).toBe('contradictory');
      expect(sense.fieldConfidence?.definition).not.toBe('high');
      expect(sense.confidence).not.toBe('high');
    } else {
      expect(sense.confidence).not.toBe('high');
    }
  });

  it('evidencia contradictoria mantiene la confianza baja y se registra como contradictory', () => {
    const sense = buildResolvedSense({
      token: 'bank', sentence: 'Meet me by the river bank.', targetLang: 'es',
      glosses: ['banco'], definitions: ['A financial institution.'],
      definitionCompatible: false, glossCompatible: false,
    });
    expect(sense.confidence).toBe('low');
    expect(sense.evidenceClasses?.gloss).toBe('contradictory');
    expect(sense.evidenceClasses?.definition === 'contradictory' || sense.evidenceClasses?.definition === 'absent').toBe(true);
  });
});
