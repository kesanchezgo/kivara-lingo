/**
 * La línea nativa se pide al reproductor UNA vez y en un momento seguro.
 *
 * Netflix firma la URL del CDN sólo para la pista seleccionada, así que los
 * subtítulos del stream (la fuente principal de la segunda línea; la traducción
 * es el respaldo) se obtienen pidiéndole al reproductor que hidrate la pista
 * del idioma que aprendes. Este módulo decide cuándo: nunca con origen y destino
 * iguales, nunca si ya la tenemos, sólo en pausa o antes de la primera línea, y
 * a lo sumo unos pocos intentos.
 */
import { describe, expect, it, vi } from 'vitest';
import { createNativeTrackHydrator } from '../../src/content/platform-adapters/native-track-hydration';

function deps(overrides: Partial<Parameters<typeof createNativeTrackHydrator>[0]> = {}) {
  const calls: string[] = [];
  const base = {
    sourceLanguage: () => 'en',
    targetLanguage: () => 'es',
    hasNativeTrack: () => false,
    isPaused: () => false,
    currentTimeMs: () => 30_000,
    hydrate: (lang: string) => {
      calls.push(lang);
      return Promise.resolve({ url: true });
    },
  };
  return { hydrator: createNativeTrackHydrator({ ...base, ...overrides }), calls };
}

describe('hidratación de la pista nativa del stream', () => {
  it('pide la pista del idioma que aprendes cuando aún no la tenemos', async () => {
    const { hydrator, calls } = deps();
    expect(hydrator.tick()).toBe(false); // todavía no está: el reloj sigue
    await Promise.resolve();
    expect(calls).toEqual(['es']);
  });

  it('no pide nada si origen y destino son el mismo idioma', () => {
    const { hydrator, calls } = deps({ targetLanguage: () => 'en' });
    expect(hydrator.tick()).toBe(true); // resuelto: nada que traer
    expect(calls).toEqual([]);
  });

  it('deja de pedirla en cuanto la tenemos', () => {
    const { hydrator, calls } = deps({ hasNativeTrack: () => true });
    expect(hydrator.tick()).toBe(true);
    expect(calls).toEqual([]);
  });

  it('sólo lo pide con el vídeo reproduciendo (en pausa el reproductor no hidrata la URL)', () => {
    // Medido en la página real: con el vídeo en pausa la pista recién
    // seleccionada se queda sin `urls`, así que pedirla en pausa es gastar un
    // intento para nada.
    const paused = deps({ isPaused: () => true });
    expect(paused.hydrator.tick()).toBe(false);
    expect(paused.calls).toEqual([]);

    const playing = deps({ isPaused: () => false });
    expect(playing.hydrator.tick()).toBe(false);
    expect(playing.calls).toEqual(['es']);
  });

  it('no vuelve a pedirla mientras una petición está en vuelo', () => {
    let resolve!: (value: unknown) => void;
    const calls: string[] = [];
    const hydrator = createNativeTrackHydrator({
      sourceLanguage: () => 'en',
      targetLanguage: () => 'es',
      hasNativeTrack: () => false,
      isPaused: () => false,
      currentTimeMs: () => 30_000,
      hydrate: (lang: string) => {
        calls.push(lang);
        return new Promise((res) => {
          resolve = res;
        });
      },
    });
    hydrator.tick();
    hydrator.tick();
    hydrator.tick();
    expect(calls).toEqual(['es']);
    resolve({ url: true });
    return Promise.resolve().then(() => expect(hydrator.attempts()).toBe(1));
  });

  it('se rinde tras unos pocos intentos si el reproductor no la da', async () => {
    const calls: string[] = [];
    const { hydrator } = deps({
      hydrate: (lang: string) => {
        calls.push(lang);
        return Promise.resolve({ url: false });
      },
    });
    for (let i = 0; i < 10; i += 1) {
      hydrator.tick();
      await Promise.resolve();
      await Promise.resolve();
    }
    expect(calls).toHaveLength(4);
    expect(hydrator.attempts()).toBe(4);
  });

  it('respeta el interruptor general', () => {
    const off = deps({ enabled: () => false });
    expect(off.hydrator.tick()).toBe(false);
    expect(off.calls).toEqual([]);
  });

  it('un fallo del puente no se propaga', async () => {
    const log = vi.fn();
    const { hydrator } = deps({
      hydrate: () => Promise.reject(new Error('bridge down')),
      log,
    });
    hydrator.tick();
    await Promise.resolve();
    await Promise.resolve();
    expect(log).toHaveBeenCalled();
  });
});
