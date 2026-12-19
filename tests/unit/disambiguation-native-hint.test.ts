/**
 * Bloque 5 — Puente de desambiguación con `altCue`/nativeHint y definición.
 *
 * RED antes de tocar producción:
 *  - `nativeHint` viaja en ResolveWordStreamRequest / EnrichmentContext y
 *    desambigua polisémicas del mismo POS ("Llámame esta noche." → llamar/
 *    llamada; "Nos vemos en la orilla del río." → orilla).
 *  - Sin nativeHint, las señales de dominio de la definición/sentencia
 *    desambiguan ring, bank y right en modo Standard.
 */
import { describe, expect, it } from 'vitest';
import { pickLexicalTranslations, mergeFields } from '../../src/background/enrichment/merge';
import type { EnrichmentContext, EnrichmentSource } from '../../src/background/enrichment/types';

function src(id: string): EnrichmentSource {
  return { id, label: id } as unknown as EnrichmentSource;
}

describe('Bloque 5 — nativeHint (subtítulo nativo paralelo)', () => {
  it('"Llámame esta noche." hace ganar llamar/llamada para ring', () => {
    const ranked = pickLexicalTranslations('ring', [
      { source: 'bundled', text: 'anillo · llamada, llamar' },
      { source: 'cambridge', text: 'anillo' },
      { source: 'wordReference', text: 'llamar' },
      { source: 'wordReference', text: 'llamada' },
    ], {
      sentence: 'Give me a ring tonight.',
      targetLang: 'es',
      nativeHint: 'Llámame esta noche.',
    } as never);
    expect(/llam/.test(ranked[0])).toBe(true);
    expect(ranked[0]).not.toBe('anillo');
  });

  it('"Nos vemos en la orilla del río." hace ganar orilla para bank', () => {
    const ranked = pickLexicalTranslations('bank', [
      { source: 'bundled', text: 'banco · orilla' },
      { source: 'cambridge', text: 'banco' },
      { source: 'wordReference', text: 'orilla' },
    ], {
      sentence: 'Meet me by the river bank.',
      targetLang: 'es',
      nativeHint: 'Nos vemos en la orilla del río.',
    } as never);
    expect(ranked[0]).toBe('orilla');
  });

  it('sin nativeHint las señales de dominio desambiguan ring/bank/right', () => {
    const ring = pickLexicalTranslations('ring', [
      { source: 'cambridge', text: 'anillo' },
      { source: 'wordReference', text: 'llamar' },
      { source: 'wordReference', text: 'llamada' },
    ], { sentence: 'Give me a ring tonight.', targetLang: 'es' });
    expect(/llam/.test(ring[0])).toBe(true);

    const bank = pickLexicalTranslations('bank', [
      { source: 'cambridge', text: 'banco' },
      { source: 'wordReference', text: 'orilla' },
    ], { sentence: 'Meet me by the river bank.', targetLang: 'es' });
    expect(bank[0]).toBe('orilla');

    const rightCorrect = pickLexicalTranslations('right', [
      { source: 'cambridge', text: 'derecha' },
      { source: 'wordReference', text: 'correcto' },
      { source: 'wordReference', text: 'bien' },
    ], { sentence: "You're right, that's true.", targetLang: 'es' });
    expect(['correcto', 'bien']).toContain(rightCorrect[0]);

    const rightDirection = pickLexicalTranslations('right', [
      { source: 'cambridge', text: 'correcto' },
      { source: 'wordReference', text: 'derecha' },
    ], { sentence: 'Turn right at the corner.', targetLang: 'es' });
    expect(rightDirection[0]).toBe('derecha');
  });

  it('mergeFields usa la definición ganadora para desambiguar (ring telephone)', () => {
    const partials = [
      {
        source: src('cambridge'),
        partial: {
          definitions: ['A circular band worn on a finger.', 'To make a telephone call to someone.'],
          translations: ['anillo', 'llamar', 'llamada'],
        },
      },
      {
        source: src('bundled'),
        partial: { translations: ['anillo · llamada, llamar'] },
      },
    ];
    const merged = mergeFields('ring', partials, {
      sourceLang: 'en', targetLang: 'es', timeoutMs: 1000,
      sentence: 'Give me a ring tonight.',
    } as EnrichmentContext);
    expect(/llam/.test(merged.entry?.translation ?? '')).toBe(true);
  });

  it('EnrichmentContext acepta nativeHint sin romper la firma', () => {
    const ctx: EnrichmentContext = {
      sourceLang: 'en', targetLang: 'es', timeoutMs: 1000,
      sentence: 'Give me a ring tonight.',
      nativeHint: 'Llámame esta noche.',
    };
    expect(ctx.nativeHint).toBe('Llámame esta noche.');
  });
});
