/**
 * La barra en mapple: sus controles, los del sitio, sin duplicar ni sobrar.
 *
 * Reportado por el dueño: «para mapple aún veo que faltan cosas de su
 * reproductor nativo y aún veo cosas de su reproductor nativo en nuestra app».
 * Medido en vivo (2026-12-13), su reproductor tiene, además de lo común:
 * Episodios, Ajustes (velocidad/fuente 4K/multi-audio), Fuentes de vídeo (11
 * servidores) e imagen en imagen; y «Fuentes de vídeo» y «Enviar a
 * dispositivo» viven en un cluster ARRIBA a la derecha que seguía visible.
 *
 * Estas pruebas fijan las dos direcciones del arreglo:
 *   1. los controles del sitio están en NUESTRA barra (puente a su menú real),
 *   2. y no se cuela nada que sea de Netflix.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PlayerBar } from '../../src/content/ui/PlayerBar';
import { applyOwnedBarCss } from '../../src/content/ui/cleanup-css';

vi.mock('../../src/content/platform-adapters/netflix-main-bridge', () => ({
  syncNetflixManifestThroughMainWorld: vi.fn(async () => undefined),
  listEpisodesThroughMainWorld: vi.fn(async () => null),
  listAudioTracks: vi.fn(async () => ({ tracks: [], current: null })),
  listSubtitleTracks: vi.fn(async () => ({ tracks: [], current: null })),
  selectAudioTrackThroughMainWorld: vi.fn(async () => ({ applied: true })),
  selectSubtitleTrackByIdThroughMainWorld: vi.fn(async () => ({ applied: true })),
}));

const barProps = () => ({
  playing: true,
  duration: 2_389_000,
  autoPauseCue: false,
  loopCue: false,
  speed: 1,
  railOpen: false,
  panelOpen: false,
  onTogglePlay: vi.fn(),
  onPrev: vi.fn(),
  onReplay: vi.fn(),
  onReplaySlow: vi.fn(),
  onNext: vi.fn(),
  onToggleAutoPause: vi.fn(),
  onToggleLoop: vi.fn(),
  onSpeed: vi.fn(),
  onToggleRail: vi.fn(),
  onTogglePanel: vi.fn(),
  onSeek: vi.fn(),
  onWakeNative: vi.fn(),
});

/** Los botones de puente que la tabla pinta para esta plataforma. */
const bridgeButtons = () =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-kvl-bridge]'))
    .map((node) => node.getAttribute('data-kvl-bridge'));

beforeEach(() => {
  // El reproductor de mapple: su fila y su cluster de arriba, como en el sitio.
  document.body.innerHTML = `
    <div class="watch-player-layout">
      <div class="mapple-netflix-player">
        <video></video>
        <div class="absolute"><button aria-label="Seleccionar fuente de vídeo: Athena"></button>
          <button aria-label="Enviar a dispositivo"></button></div>
        <div class="mapple-controls">
          <button aria-label="Episodes, season 1, episode 1 of 9"></button>
          <button aria-label="Settings"></button>
        </div>
      </div>
    </div>`;
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  document.getElementById('kivara-owned-bar-mapple')?.remove();
  vi.restoreAllMocks();
});

describe('la barra en mapple', () => {
  it('ofrece los controles que sólo el sitio sabe hacer', () => {
    render(<PlayerBar {...barProps()} isSeries seriesTitle="Agatha All Along" platform="mapple" />);
    expect(bridgeButtons().sort()).toEqual(['cast', 'episodes', 'settings', 'sources']);
    // Y su imagen en imagen (el sitio la tiene; el nuestro manda).
    expect(screen.queryByRole('button', { name: 'Imagen en imagen' })).not.toBeNull();
  });

  it('un control que la plataforma ESPEJJA abre nuestro menú, no el suyo', async () => {
    render(<PlayerBar {...barProps()} isSeries platform="mapple" />);
    // Ajustes, fuentes y episodios se dibujan con nuestras clases (espejo): el
    // menú del sitio se abre por detrás para leerlo, no para enseñarlo.
    fireEvent.click(screen.getByRole('button', { name: 'Ajustes de vídeo' }));
    await waitFor(() => expect(document.querySelector('[data-kvl-platform-menu="settings"]')).not.toBeNull());
  });

  it('un control SIN espejo sigue pulsando su nodo (con retardo de 80 ms)', async () => {
    vi.useFakeTimers();
    // Dos nodos con esa etiqueta: el del SITIO y el de nuestra barra.
    const buttons = [...document.querySelectorAll<HTMLElement>('[aria-label="Enviar a dispositivo"]')];
    const native = buttons.find((b) => !b.closest('[data-kvl-player-bar]'))!;
    const ours = buttons.find((b) => b.closest('[data-kvl-player-bar]'))!;
    const clicked = vi.fn();
    native.addEventListener('click', clicked);
    const onWakeNative = vi.fn();
    render(<PlayerBar {...barProps()} isSeries platform="mapple" onWakeNative={onWakeNative} />);
    fireEvent.click(document.querySelector<HTMLElement>('[data-kvl-bridge="cast"]') ?? ours);
    expect(onWakeNative).toHaveBeenCalled();
    expect(clicked).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(120); });
    expect(clicked).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('los episodios se leen del sitio y se dibujan con nuestras clases', async () => {
    // El diálogo del sitio, como lo monta mapple (recortado a lo que se lee).
    document.body.insertAdjacentHTML('beforeend', `
      <div role="dialog" aria-modal="true" aria-label="Episodios" class="mapple-player-glass">
        <h2>Agatha All Along</h2>
        <button type="button" aria-label="Close episodes"></button>
        <button type="button" role="tab" title="9 episodios">Miniseries9</button>
        <input type="search" aria-label="Buscar episodios..." />
        <button type="button" class="group relative flex w-full gap-3 rounded-xl p-2 text-left">
          <div class="relative aspect-video w-32 shrink-0"></div>
          <div class="min-w-0 flex-1"><p class="mt-0.5">E1·42mEncontrad la Senda</p><p class="line-clamp-2">En Westview, la inspectora Agnes...</p></div>
        </button>
      </div>`);
    const trigger = document.querySelector<HTMLElement>('[aria-label^="Episodes"]')!;
    const openSpy = vi.fn();
    trigger.addEventListener('click', openSpy);
    render(<PlayerBar {...barProps()} isSeries platform="mapple" />);
    fireEvent.click(screen.getByRole('button', { name: 'Episodios' }));
    // El sitio SÍ se pulsa (para que monte su lista), pero lo que se enseña es
    // nuestro menú con lo leído: el lector reintenta mientras el sitio monta.
    await waitFor(() => expect(openSpy).toHaveBeenCalled(), { timeout: 2_000 });
    await waitFor(() => expect(document.querySelector('[data-kvl-platform-menu="episodes"]')).not.toBeNull(), { timeout: 2_000 });
    await waitFor(() => expect(document.querySelector('[data-kvl-platform-menu-row="episode:1"]')).not.toBeNull(), { timeout: 2_000 });
    // Y el título es el del sitio («Agatha All Along»), no una cadena nuestra.
    expect(document.querySelector('[data-kvl-platform-menu="episodes"]')?.textContent).toContain('Agatha All Along');
  });

  it('no se cuela nada que sólo exista en Netflix', () => {
    render(<PlayerBar {...barProps()} isSeries platform="mapple" />);
    // «Siguiente episodio» es de la fila de Netflix (`control-next`): en mapple
    // su reproductor no lo tiene, así que la barra no pinta un botón muerto.
    expect(screen.queryByRole('button', { name: 'Siguiente episodio' })).toBeNull();
    // Nuestro menú de audio/subtítulos sí está: es NUESTRO, no de la plataforma.
    expect(screen.getByRole('button', { name: 'Audio y subtítulos' })).toBeTruthy();
  });

  it('oculta su fila, su cluster ENTERO y su cabecera, y exime los dos menús', () => {
    applyOwnedBarCss(true, 'mapple');
    const css = document.getElementById('kivara-owned-bar-mapple')?.textContent ?? '';
    expect(css).toContain('.mapple-controls');
    // El cluster entero: con los botones ocultos su pastilla de cristal quedaba
    // VACÍA sobre el vídeo (un botón fantasma).
    expect(css).toContain(':has([aria-label^="Seleccionar fuente"])');
    // La cabecera del sitio (migas + Watch options): la sustituye la nuestra.
    expect(css).toContain('nav.watch-breadcrumb');
    expect(css).toContain('nav.watch-options');
    // Los diálogos que el espejo dibuja por nosotros tampoco se enseñan.
    expect(css).toContain('[data-player-settings="panel"]');
    expect(css).toContain('[role="dialog"][aria-label="Episodes"], [role="dialog"][aria-label="Episodios"]');
    // Y NINGÚN menú del sitio se re-muestra: se abren por detrás para leerlos y
    // los dibuja nuestro espejo. Enseñarlos sería duplicarlos.
    expect(css).not.toContain('mapple-player-glass');
    expect(css).not.toContain('watch-options-menu');
    expect(css).not.toContain('mapple-volume-popover');
  });
});
