/**
 * El HUD de navegación de frases del prototipo, y la barra de progreso por
 * episodio: las dos cosas que el mock pinta y la app no tenía.
 *
 * Mock: `VideoPlayer.tsx` guarda `cueFlash { label, seq }`, lo pinta 900 ms en la
 * MISMA píldora del aviso de pausa (icono `RotateCcw`, label delante) y lo
 * prioriza por encima del aviso de fin de frase; `PlayerControls` lo dispara con
 * `−10 s`, `+10 s`, la frase anterior/siguiente, repetir, repetir más lento y
 * cada cambio de velocidad. `PlayerEpisodesPopover` pinta su barra de progreso
 * con `ep.progress` y la etiqueta «Reproduciendo» en el episodio en curso.
 */
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { StudyPausedPill } from '../../src/content/ui/App';
import { readProgress } from '../../src/content/platform-adapters/netflix-episodes';

afterEach(() => cleanup());

const pill = (overrides: Partial<Parameters<typeof StudyPausedPill>[0]> = {}) =>
  render(
    <StudyPausedPill
      atCueEnd={false}
      lookupPaused={false}
      peekActive={false}
      onResume={vi.fn()}
      {...overrides}
    />,
  );

describe('HUD de navegación de frases', () => {
  it('pinta la etiqueta de la acción con la píldora del mock', () => {
    const { container } = pill({ flash: '−10 s' });
    const hud = container.querySelector('[data-kvl-cue-nav]');
    expect(hud).not.toBeNull();
    expect(hud?.textContent).toContain('−10 s');
    // Misma piel que el aviso del mock: píldora del cine, pop-down y sin capturar clics.
    for (const cls of ['kvl-cinema-pill', 'kvl-pop-down-center', 'pointer-events-none']) {
      expect(hud?.classList.contains(cls), `el mock usa ${cls}`).toBe(true);
    }
  });

  it('manda sobre el aviso de fin de frase (el mock lo condiciona a `!cueFlash`)', () => {
    const { container } = pill({ flash: 'Frase anterior', atCueEnd: true, lookupPaused: true });
    expect(container.querySelector('[data-kvl-cue-nav]')?.textContent).toContain('Frase anterior');
    // El aviso que se pulsa para continuar NO aparece mientras hay flash.
    expect(container.textContent).not.toContain('Fin de frase');
  });

  it('sigue mostrando el aviso de pausa cuando no hay flash', () => {
    const { container } = pill({ lookupPaused: true });
    expect(container.querySelector('[data-kvl-cue-nav]')).toBeNull();
    expect(container.textContent).toContain('Pausa');
  });
});

describe('progreso por episodio', () => {
  it('normaliza el bookmark del grafo y descarta lo que no sirve', () => {
    // Segundos.
    expect(readProgress({ bookmarkPosition: 900 }, 1_800)).toBe(50);
    // Milisegundos (la misma ambigüedad que `runtime`).
    expect(readProgress({ bookmarkPosition: 900_000 }, 1_800)).toBe(50);
    // Alias por build.
    expect(readProgress({ bookmark: 450 }, 1_800)).toBe(25);
    // Sin bookmark, sin runtime o bookmark a cero → sin barra, como el mock.
    expect(readProgress({}, 1_800)).toBeUndefined();
    expect(readProgress({ bookmarkPosition: 900 }, undefined)).toBeUndefined();
    expect(readProgress({ bookmarkPosition: 0 }, 1_800)).toBeUndefined();
    // Nunca por encima del 100 %.
    expect(readProgress({ bookmarkPosition: 9_999 }, 1_800)).toBe(100);
  });
});
