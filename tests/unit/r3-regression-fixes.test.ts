/**
 * Ronda 3 — regresiones de las correcciones aplicadas sobre los defectos
 * observados en R2 y en el corpus R3 (talk/wait/piece of cake/run/bank/ring/
 * turn off) + búsqueda general fuera de dominio.
 */
import { describe, expect, it } from 'vitest';
import { mergeFields, pickLexicalTranslations, pickExamples } from '../../src/background/enrichment/merge';
import { collectContextDomains, exampleBelongsToContext } from '../../src/background/enrichment/sense';
import { normalizeDefinition } from '../../src/background/enrichment/normalize-definition';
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

describe('Ronda 3 — glosas cortas y etiquetas', () => {
  it('conserva traducciones de una sola palabra corta (con, en, no)', () => {
    expect(normalizeDefinition('con', 'with')).toBe('con');
    expect(normalizeDefinition('en', 'in')).toBe('en');
    expect(normalizeDefinition('no', "don't")).toBe('no');
  });

  it('quita etiquetas entre paréntesis antes de la guarda de puntuación', () => {
    const ranked = pickLexicalTranslations('gonna', [
      { source: 'bundled', text: 'ir a (informal de "going to")' },
    ], { sentence: "I'm gonna call you.", targetLang: 'es' });
    expect(ranked[0]).toBe('ir a');
  });
});

describe('Ronda 3 — ejemplos y POS', () => {
  it('un ejemplo nominal no ilustra una escena verbal (wait)', () => {
    const domains = collectContextDomains({ sentence: "Wait 'til tomorrow.", token: 'wait' });
    expect(exampleBelongsToContext({ text: "we're in for a long wait" }, 'wait', "Wait 'til tomorrow.", domains, 'en')).toBe(false);
    expect(exampleBelongsToContext({ text: 'Wait here until your car arrives.' }, 'wait', "Wait 'til tomorrow.", domains, 'en')).toBe(true);
  });

  it('un ejemplo con dominio en conflicto en la traducción se descarta (run)', () => {
    const domains = collectContextDomains({ sentence: 'She runs the company.', token: 'run' });
    expect(exampleBelongsToContext({ text: 'She runs the company.', translation: 'Ella corre rápido todas las mañanas.' }, 'run', 'She runs the company.', domains, 'es')).toBe(false);
  });

  it('rechaza fragmentos infinitivos de diccionario ("to wait dinner")', () => {
    const ranked = pickExamples('wait', [
      { source: 'wiktionary', text: 'to wait dinner' },
      { source: 'tatoeba', text: 'Wait here until your car arrives.' },
    ], "Wait 'til tomorrow.");
    expect(ranked.map((e) => e.text)).toEqual(['Wait here until your car arrives.']);
  });

  it('no publica "time wasted" como sinónimo de esperar', () => {
    const m = merge('wait', [
      ['wiktionary', { translations: ['esperar'], definitions: ['To delay movement or action until some event or time.'] }],
      ['thesaurusCom', { synonyms: ['time wasted', 'await'] }],
    ], { sentence: "Wait 'til tomorrow.", nativeHint: 'Espera hasta mañana.' });
    expect(m.entry?.synonyms ?? []).not.toContain('time wasted');
  });
});

describe('Ronda 3 — definiciones editoriales y remisiones', () => {
  it('una remisión "See also close to." pierde frente a una definición real', () => {
    const m = merge('close', [['wiktionaryApi', {
      translations: ['cerca'],
      definitions: ['See also close to.', 'Near in space or distance.'],
    }]], { sentence: 'The store is close to my house.' });
    expect(m.entry?.monolingual).toBe('Near in space or distance.');
  });

  it('talk about elige hablar/discutir sobre algo y no dar un discurso ni hablar un idioma', () => {
    const m = merge('talk', [['longman', {
      translations: ['hablar'],
      definitions: [
        'to give a speech',
        'to discuss something serious or important with someone',
        'to say things to someone as part of a conversation',
        '(transitive) To speak (a certain language).',
      ],
    }]], { sentence: "What are you talkin' about?" });
    expect(m.entry?.monolingual).toMatch(/discuss|conversation|speak about/i);
    expect(m.entry?.monolingual).not.toMatch(/speech|certain language/i);
  });

  it('piece of cake prefiere la definición breve a la paráfrasis larga', () => {
    const m = merge('piece of cake', [
      ['wiktionaryApi', { translations: ['pan comido'], definitions: ['(idiomatic) A job, task or other activity that is pleasant or, by extension, easy or simple.'] }],
      ['bundled', { translations: ['pan comido'], definitions: ['Something very easy to do.'] }],
    ], { sentence: 'The exam was a piece of cake.' });
    expect(m.entry?.monolingual).toBe('Something very easy to do.');
  });
});

describe('Ronda 3 — ResolvedSense no vacía el campo principal por un POS dudoso', () => {
  it('under the weather conserva sus glosas compatibles', () => {
    const m = merge('under the weather', [['wiktionaryApi', {
      translations: ['mal · indispuesto'],
      definitions: ['slightly ill'],
    }]], { sentence: 'I feel a bit under the weather.' });
    expect(m.entry?.bilingual).toContain('mal');
    expect(m.vip.sense?.compatibleTranslations.length).toBeGreaterThan(0);
  });
});
