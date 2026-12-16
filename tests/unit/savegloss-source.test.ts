/**
 * Bloque 4 — saveGlossSource preciso: solo es 'contextual' el gloss IA corto
 * válido o el mostrado cuando ya llegó la entrada contextual
 * (hasContextualEntry). Guardar con solo la onda local cargada es
 * 'local-default' para que el ganador de runEnrichment pueda mandar.
 */
import { describe, expect, it } from 'vitest';
import { saveGlossSource } from '../../src/content/ui/WordPopover';

describe('saveGlossSource precision', () => {
  it('IA nuanced corto válido → contextual (aunque aún sin enrichment)', () => {
    expect(saveGlossSource(null, undefined, 'dirigir', false)).toBe('contextual');
  });

  it('solo local cargado (sin contextual, sin IA) → local-default aunque la mostrada exista', () => {
    // meta.translation puede ser el default del bundle pintado al instante;
    // sin enrichment no es contextual todavía.
    expect(saveGlossSource({ translation: 'correr' } as never, 'correr', undefined, false)).toBe('local-default');
  });

  it('con entrada contextual y mostrada válida → contextual', () => {
    expect(saveGlossSource(null, 'dirigir', undefined, true)).toBe('contextual');
  });

  it('definición IA larga no es gloss corto → sigue el camino mostrado/contextual', () => {
    const long = 'Dirigir una empresa u organización con éxito y responsabilidad.';
    expect(saveGlossSource(null, 'correr', long, false)).toBe('local-default');
    expect(saveGlossSource(null, 'dirigir', long, true)).toBe('contextual');
  });
});
