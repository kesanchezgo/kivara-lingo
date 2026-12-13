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
