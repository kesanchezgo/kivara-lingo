/**
 * Fase 2 + Fase 3 — coherencia semántica entre TODOS los campos.
 *
 * Evidencia RED (matriz de diagnóstico en vivo 2026-12-18, `runEnrichment`
 * real contra las fuentes):
 *  - `ring` "Give me a ring tonight." → bilingual `llamada` pero monolingual
 *    "A circular band worn on a finger; a phone call; to make a phone call." y
 *    sinónimo "band" (anillo).
 *  - `bank` "Meet me by the river bank." → `orilla` con definición
 *    "A financial institution; the land alongside a river or lake." y
 *    ejemplos financieros.
 *  - `run` "She runs the company." → `dirigir` con definición y ejemplos de
 *    movimiento ("She ran home.").
 *  - `run` "The engine is running." → definición de movimiento.
 *  - `right` "I'll be right back." → `correcto` + "Real; veritable…".
 *  - `turn off` "His attitude really turns me off." → `apagar`.
 *  - `date` "What is the date today?" → monolingual "The anus .".
 *
 * Contrato nuevo: un único `ResolvedSense` (vip.sense) decidido con evidencia
 * humana (frase + subtítulo nativo) gobierna traducción, definición, sinónimos
 * y ejemplos; una definición que contradice el sentido se OMITE (degradación
 * honesta) en lugar de publicarse.
 */
import { describe, expect, it } from 'vitest';
import { mergeFields } from '../../src/background/enrichment/merge';
import {
  buildResolvedSense,
  collectContextDomains,
  conflictsWithContext,
  detectDomains,
  domainCompatibilityScore,
  splitSenseClauses,
} from '../../src/background/enrichment/sense';
import type { EnrichmentContext, EnrichmentSource, SourcePartial } from '../../src/background/enrichment/types';

function src(id: string): EnrichmentSource {
  return { id, label: id } as unknown as EnrichmentSource;
}

function merge(token: string, partials: Array<[string, SourcePartial]>, ctx: Partial<EnrichmentContext>) {
  return mergeFields(
    token,
    partials.map(([id, partial]) => ({ source: src(id), partial })),
    { sourceLang: 'en', targetLang: 'es', timeoutMs: 1000, ...ctx } as EnrichmentContext,
  );
}

const RING_BUNDLE: SourcePartial = {
  translations: ['anillo · llamada, llamar · sonar'],
  definitions: ['A circular band worn on a finger; a phone call; to make a phone call; to produce a ringing sound.'],
  examples: [
    { text: 'Give me a ring tonight.' },
    { text: 'She wore a gold ring.' },
    { text: 'a benzene ring' },
  ],
};

const RUN_BUNDLE: SourcePartial = {
  translations: ['correr · dirigir, gestionar · funcionar · quedarse sin'],
  definitions: ['To move quickly on foot; to manage or control; to function or operate; to use up or exhaust.'],
  examples: [
    { text: 'She ran home.' },
    { text: 'She runs the company.' },
    { text: 'For a run in the car.' },
  ],
};

describe('sense.ts — conceptos y compatibilidad', () => {
  it('detecta dominios bilingües en frase y subtítulo nativo', () => {
    expect([...detectDomains('Meet me by the river bank.', 'en')]).toContain('water_edge');
    expect([...detectDomains('Llámame esta noche.', 'es')]).toContain('telephone');
    expect([...detectDomains('Ella dirige la empresa.', 'es')]).toContain('manage');
    expect(collectContextDomains({ sentence: 'Turn right at the corner.', targetLang: 'es' }).has('direction')).toBe(true);
  });

  it('una definición de otro dominio choca con el contexto', () => {
    const domains = collectContextDomains({ sentence: 'Give me a ring tonight.', nativeHint: 'Llámame esta noche.' });
    expect(conflictsWithContext('A circular band worn on a finger.', 'en', domains)).toBe(true);
    expect(conflictsWithContext('To make a phone call.', 'en', domains)).toBe(false);
    expect(conflictsWithContext('Something neutral.', 'en', domains)).toBe(false);
  });

  it('la compatibilidad premia coincidir y penaliza chocar', () => {
    const domains = new Set(['telephone']);
    const [match] = domainCompatibilityScore('To make a phone call.', 'en', domains);
    const [conflict] = domainCompatibilityScore('A circular band worn on a finger.', 'en', domains);
    const [neutral] = domainCompatibilityScore('Something neutral.', 'en', domains);
    expect(match).toBeLessThan(neutral);
    expect(conflict).toBeGreaterThan(neutral);
  });

  it('una definición curada con varias acepciones se parte en cláusulas', () => {
    expect(splitSenseClauses('A circular band worn on a finger; a phone call; to make a phone call.'))
      .toEqual(['A circular band worn on a finger.', 'A phone call.', 'To make a phone call.']);
    // Prosa con punto y coma y una cláusula de una palabra: no se toca.
    expect(splitSenseClauses('(slang) Money; profit.')).toEqual(['(slang) Money; profit.']);
  });

  it('ResolvedSense ordena compatibles vs alternativas y registra evidencia humana', () => {
    const sense = buildResolvedSense({
      token: 'ring',
      sentence: 'Give me a ring tonight.',
      nativeHint: 'Llámame esta noche.',
      nativeHintKind: 'native-track',
      targetLang: 'es',
      glosses: ['anillo', 'llamar', 'llamada'],
      definitions: ['A phone call.'],
      definitionCompatible: true,
      glossCompatible: true,
    });
    expect(sense.compatibleTranslations[0]).toMatch(/llam/);
    expect(sense.alternativeTranslations).toContain('anillo');
    expect(sense.contextualDefinition).toBe('A phone call.');
    expect(sense.evidence.some((e) => e.source === 'nativeHint')).toBe(true);
    expect(sense.confidence).toBe('high');
  });
});

describe('Fase 3 — coherencia de campos (regresiones obligatorias)', () => {
  describe('RING', () => {
    it('"Give me a ring tonight." → llamada + definición de llamada, sin anillo ni ejemplos de joyería', () => {
      const m = merge('ring', [['bundled', RING_BUNDLE]], {
        sentence: 'Give me a ring tonight.',
        nativeHint: 'Llámame esta noche.',
      });
      expect(m.entry?.translation).toBe('llamada');
      expect(m.entry?.monolingual).toBe('A phone call.');
      expect(m.entry?.synonyms ?? []).not.toContain('band');
      expect(m.entry?.examples ?? []).not.toContain('She wore a gold ring.');
      expect(m.vip.sense?.contextualDefinition).toBe('A phone call.');
    });

    it('"She wore a gold ring." → anillo + definición de anillo, sin ejemplos de llamada', () => {
      const m = merge('ring', [['bundled', RING_BUNDLE], ['wiktionaryApi', {
        definitions: ['A solid object in the shape of a circle.'],
        translations: ['anillo'],
      }]], {
        sentence: 'She wore a gold ring.',
        nativeHint: 'Ella llevaba un anillo de oro.',
      });
      expect(m.entry?.translation).toBe('anillo');
      expect(m.entry?.monolingual).toBe('A circular band worn on a finger.');
      expect(m.entry?.examples ?? []).not.toContain('Give me a ring tonight.');
    });

    it('"The phone started to ring." → sonar + definición de sonido', () => {
      const m = merge('ring', [['bundled', RING_BUNDLE], ['wiktApi', {
        definitions: ['To make a phone call.'],
        translations: ['llamar'],
      }]], {
        sentence: 'The phone started to ring.',
        nativeHint: 'El teléfono empezó a sonar.',
      });
      expect(m.entry?.translation).toBe('sonar');
      expect(m.entry?.monolingual).toBe('To produce a ringing sound.');
    });
  });

  describe('BANK', () => {
    const BANK_BUNDLE: SourcePartial = {
      translations: ['banco · orilla · contar con'],
      definitions: ['A financial institution; the land alongside a river or lake; to rely on or depend on.'],
      examples: [{ text: 'Meet me by the river bank.' }, { text: 'She works at a bank.' }],
    };

    it('orilla del río → orilla + definición de ribera', () => {
      const m = merge('bank', [['bundled', BANK_BUNDLE], ['cambridge', { translations: ['banco'] }]], {
        sentence: 'Meet me by the river bank.',
        nativeHint: 'Nos vemos en la orilla del río.',
      });
      expect(m.entry?.translation).toBe('orilla');
      expect(m.entry?.monolingual).toBe('The land alongside a river or lake.');
      expect(m.entry?.examples ?? []).not.toContain('She works at a bank.');
    });

    it('"She works at a bank." → banco + institución financiera', () => {
      const m = merge('bank', [['bundled', BANK_BUNDLE]], {
        sentence: 'She works at a bank.',
        nativeHint: 'Ella trabaja en un banco.',
      });
      expect(m.entry?.translation).toBe('banco');
      expect(m.entry?.monolingual).toBe('A financial institution.');
    });

    it('"You can bank on me." → contar con + definición de confiar', () => {
      const m = merge('bank', [['bundled', BANK_BUNDLE]], {
        sentence: 'You can bank on me.',
        nativeHint: 'Puedes contar conmigo.',
      });
      expect(m.entry?.translation).toBe('contar con');
      expect(m.entry?.monolingual).toBe('To rely on or depend on.');
    });
  });

  describe('RUN', () => {
    it('"She runs the company." → dirigir + gestionar', () => {
      const m = merge('run', [['bundled', RUN_BUNDLE]], {
        sentence: 'She runs the company.',
        nativeHint: 'Ella dirige la empresa.',
      });
      expect(m.entry?.translation).toBe('dirigir');
      expect(m.entry?.monolingual).toBe('To manage or control.');
      expect(m.entry?.examples ?? []).not.toContain('She ran home.');
    });

    it('"He runs every morning." → correr + movimiento', () => {
      const m = merge('run', [['bundled', RUN_BUNDLE]], {
        sentence: 'He runs every morning.',
        nativeHint: 'Él corre todas las mañanas.',
      });
      expect(m.entry?.translation).toBe('correr');
      expect(m.entry?.monolingual).toBe('To move quickly on foot.');
    });

    it('"The engine is running." → funcionar + operar', () => {
      const m = merge('run', [['bundled', RUN_BUNDLE]], {
        sentence: 'The engine is running.',
        nativeHint: 'El motor está en marcha.',
      });
      expect(m.entry?.translation).toBe('funcionar');
      expect(m.entry?.monolingual).toBe('To function or operate.');
    });

    it('"We ran out of time." → quedarse sin + agotar', () => {
      const m = merge('run', [['bundled', RUN_BUNDLE]], {
        sentence: 'We ran out of time.',
        nativeHint: 'Nos quedamos sin tiempo.',
      });
      expect(m.entry?.translation).toBe('quedarse sin');
      expect(m.entry?.monolingual).toBe('To use up or exhaust.');
    });
  });

  describe('RIGHT', () => {
    const RIGHT_BUNDLE: SourcePartial = {
      translations: ['correcto, bien, derecha, enseguida'],
      definitions: ['Correct or true; the right-hand side; a legal or moral entitlement; immediately or exactly.'],
    };

    it('"That ain\'t right." → correcto/bien + Correct or true', () => {
      const m = merge('right', [['bundled', RIGHT_BUNDLE]], {
        sentence: "That ain't right.",
        nativeHint: 'Eso no está bien.',
      });
      expect(['correcto', 'bien']).toContain(m.entry?.translation);
      expect(m.entry?.monolingual).toBe('Correct or true.');
    });

    it('"Turn right at the corner." → derecha', () => {
      const m = merge('right', [['bundled', RIGHT_BUNDLE]], {
        sentence: 'Turn right at the corner.',
        nativeHint: 'Gira a la derecha en la esquina.',
      });
      expect(m.entry?.translation).toBe('derecha');
      expect(m.entry?.monolingual).toBe('The right-hand side.');
    });

    it('"I\'ll be right back." → enseguida + inmediatamente', () => {
      const m = merge('right', [['bundled', RIGHT_BUNDLE]], {
        sentence: "I'll be right back.",
        nativeHint: 'Vuelvo enseguida.',
      });
      expect(m.entry?.translation).toBe('enseguida');
      expect(m.entry?.monolingual).toBe('Immediately or exactly.');
    });

    it('"You have the right to remain silent." → derecho + entitlement legal', () => {
      const m = merge('right', [['bundled', RIGHT_BUNDLE], ['wiktApi', { translations: ['derecho'] }]], {
        sentence: 'You have the right to remain silent.',
        nativeHint: 'Tienes derecho a guardar silencio.',
      });
      expect(m.entry?.translation).toBe('derecho');
      expect(m.entry?.monolingual).toBe('A legal or moral entitlement.');
    });
  });

  describe('TURN OFF', () => {
    const TURN_OFF_BUNDLE: SourcePartial = {
      translations: ['apagar · desagradar · salir de'],
      definitions: ['To switch off a device; to repel or disgust; to leave a road.'],
    };

    it('"Can you turn it off?" → apagar + dispositivo', () => {
      const m = merge('turn off', [['bundled', TURN_OFF_BUNDLE]], {
        sentence: 'Can you turn it off?',
        nativeHint: '¿Puedes apagarlo?',
      });
      expect(m.entry?.translation).toBe('apagar');
      expect(m.entry?.monolingual).toBe('To switch off a device.');
    });

    it('"His attitude really turns me off." → desagradar + repeler', () => {
      const m = merge('turn off', [['bundled', TURN_OFF_BUNDLE]], {
        sentence: 'His attitude really turns me off.',
        nativeHint: 'Su actitud realmente me desagrada.',
      });
      expect(m.entry?.translation).toBe('desagradar');
      expect(m.entry?.monolingual).toBe('To repel or disgust.');
    });

    it('"Turn off the main road." → salir de + dejar la carretera', () => {
      const m = merge('turn off', [['bundled', TURN_OFF_BUNDLE]], {
        sentence: 'Turn off the main road.',
        nativeHint: 'Sal de la carretera principal.',
      });
      expect(m.entry?.translation).toBe('salir de');
      expect(m.entry?.monolingual).toBe('To leave a road.');
    });
  });
});

describe('Fase 3 — degradación honesta', () => {
  it('si toda definición disponible contradice la escena, el campo queda vacío', () => {
    const m = merge('ring', [['cambridge', {
      definitions: ['A circular band worn on a finger.'],
      translations: ['llamada'],
    }]], {
      sentence: 'Give me a ring tonight.',
      nativeHint: 'Llámame esta noche.',
    });
    expect(m.entry?.translation).toBe('llamada');
    expect(m.entry?.monolingual).toBeUndefined();
    expect(m.vip.sense?.contextualDefinition).toBeUndefined();
    expect(m.vip.sense?.confidence).not.toBe('high');
  });

  it('un ejemplo de otro dominio nunca entra aunque la escena sea ambigua', () => {
    const m = merge('bank', [['bundled', {
      translations: ['banco · orilla'],
      definitions: ['The land alongside a river or lake.'],
      examples: [{ text: 'Meet me by the river bank.' }, { text: 'He robbed a bank yesterday.' }],
    }]], {
      sentence: 'Meet me by the river bank.',
      nativeHint: 'Nos vemos en la orilla del río.',
    });
    expect(m.entry?.examples ?? []).not.toContain('He robbed a bank yesterday.');
  });
});
