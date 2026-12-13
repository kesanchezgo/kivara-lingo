/**
 * La identidad del vídeo en mapple.fun, que es lo que decide la búsqueda.
 *
 * Medido en la página: la URL lleva el id de TMDB y la temporada/episodio
 * (`/watch/tv/138501-1-1`), el `<h1>` es el título DEL EPISODIO («Encontrad la
 * Senda») y el nombre de la SERIE está en la cabecera de la ficha
 * («Agatha All Along · S1 E1») y en el chrome del reproductor
 * («S1 E1 · Agatha All Along»). Buscar por el título del episodio no encuentra
 * nada, así que el orden importa.
 */
import { describe, expect, it } from 'vitest';
import { readMappleIdentity, showNameFromPage } from '../../src/content/platform-adapters/mapple';
import { computeTrackOffsetMs } from '../../src/content/platform-adapters/external-subs';

function doc(body: string): Document {
  const parsed = new DOMParser().parseFromString(`<body>${body}</body>`, 'text/html');
  return parsed;
}

describe('mapple · identidad', () => {
  it('lee la serie de la cabecera estática (nombre antes del separador)', () => {
    const d = doc('<p class="mb-3 text-xs uppercase">Agatha All Along · S1 E1</p><h1>Encontrad la Senda</h1>');
    expect(showNameFromPage(d)).toBe('Agatha All Along');
  });

  it('si no hay cabecera, la lee del chrome del reproductor (nombre después)', () => {
    const d = doc('<p class="mapple-controls-subtitle truncate">S1 E1 · Agatha All Along</p>');
    expect(showNameFromPage(d)).toBe('Agatha All Along');
  });

  it('sin nombre todavía devuelve null (el adaptador reintenta)', () => {
    expect(showNameFromPage(doc('<h1>Encontrad la Senda</h1>'))).toBeNull();
  });

  it('la URL da tipo, temporada y episodio', () => {
    const d = doc('<p>Agatha All Along · S2 E3</p>');
    expect(readMappleIdentity({ href: '/watch/tv/138501-2-3', doc: d })).toEqual({
      kind: 'series',
      title: 'Agatha All Along',
      season: 2,
      episode: 3,
    });
    expect(readMappleIdentity({ href: '/watch/movie/634649', doc: doc('<p>Spider-Man · S1 E1</p>') })).toEqual({
      kind: 'movie',
      title: 'Spider-Man',
    });
  });

  it('una ruta que no es de reproducción no da identidad', () => {
    expect(readMappleIdentity({ href: '/browse', doc: doc('<p>Agatha All Along · S1 E1</p>') })).toBeNull();
  });
});

/**
 * El desfase entre las dos pistas, con los números MEDIDOS en Agatha S1E1
 * (2026-12-13): el inglés del addon trae 446 líneas y empieza en 13,333 s; el
 * español, 386 y empieza en 10,666 s. Ese 2,667 s NO es un desfase de pista: el
 * delta al cue más cercano es 0 ms en todos los tramos (inicio, ¼, medio, ¾,
 * final) y la diferencia está sólo en la PRIMERA línea del español.
 */
describe('sincronización entre las dos pistas', () => {
  it('estima el desfase con la mediana y lo aplica', () => {
    const source = [
      { start: 13_333 }, { start: 39_375 }, { start: 80_000 }, { start: 120_000 }, { start: 160_000 },
    ];
    // Un release movido entero: todas las líneas 2,5 s por delante.
    const native = source.map((cue) => ({ start: cue.start - 2_500 }));
    expect(computeTrackOffsetMs(source, native)).toBe(-2_500);
  });

  it('el caso real de mapple NO es un desfase: no mueve nada', () => {
    // Mismo cuerpo alineado; el español sólo añade UNA línea temprana.
    const source = [
      { start: 13_333 }, { start: 39_375 }, { start: 80_000 }, { start: 120_000 }, { start: 160_000 },
      { start: 200_000 },
    ];
    const native = [{ start: 10_666 }, ...source.map((cue) => ({ start: cue.start }))];
    expect(computeTrackOffsetMs(source, native)).toBe(0);
  });

  it('ruido de segmentación (medianas que no concuerdan) no mueve la pista', () => {
    const source = [
      { start: 10_000 }, { start: 20_000 }, { start: 30_000 }, { start: 40_000 }, { start: 50_000 },
      { start: 60_000 }, { start: 70_000 }, { start: 80_000 },
    ];
    // Cada línea cae a una distancia distinta (una pista fusiona, la otra no).
    const deltas = [-8_000, -1_500, 5_000, 8_000, -6_000, 2_200, -900, 3_500];
    const native = source.map((cue, index) => ({ start: cue.start - (deltas[index] ?? 0) }));
    expect(computeTrackOffsetMs(source, native)).toBe(0);
  });

  it('un desfase absurdo (otra pista) no se aplica', () => {
    const source = [{ start: 10_000 }, { start: 20_000 }, { start: 30_000 }, { start: 40_000 }];
    const native = source.map((cue) => ({ start: cue.start + 90_000 }));
    expect(computeTrackOffsetMs(source, native)).toBe(0);
  });

  it('con muy pocos cues no inventa nada', () => {
    expect(computeTrackOffsetMs([{ start: 1_000 }], [{ start: 2_000 }])).toBe(0);
  });
});
