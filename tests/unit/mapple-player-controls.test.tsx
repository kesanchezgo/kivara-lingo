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

/** La barra mide su ancho con un `ResizeObserver`: así se le dice cuánto mide. */
class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  constructor(private cb: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this);
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
  trigger(width: number): void {
    this.cb([{
      contentRect: { width, height: 120 },
      borderBoxSize: [{ inlineSize: width, blockSize: 148 }],
    } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
}

beforeEach(() => {
  FakeResizeObserver.instances = [];
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('la barra en mapple', () => {
  it('ofrece los controles que sólo el sitio sabe hacer', () => {
    render(<PlayerBar {...barProps()} isSeries seriesTitle="Agatha All Along" platform="mapple" />);
    expect(bridgeButtons().sort()).toEqual(['cast', 'episodes', 'settings', 'sources']);
    // Y su imagen en imagen (el sitio la tiene; el nuestro manda).
    expect(screen.queryByRole('button', { name: 'Imagen en imagen' })).not.toBeNull();
  });

  it('cada botón despierta el chrome del sitio y pulsa SU control', async () => {
    vi.useFakeTimers();
    const native = document.querySelector<HTMLElement>('[aria-label="Settings"]')!;
    const clicked = vi.fn();
    native.addEventListener('click', clicked);
    const onWakeNative = vi.fn();
    render(<PlayerBar {...barProps()} isSeries platform="mapple" onWakeNative={onWakeNative} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ajustes de vídeo' }));
    // El puente despierta la fila y pulsa en el siguiente turno (80 ms), como
    // Netflix: el nodo nativo puede estar a punto de re-montarse.
    expect(onWakeNative).toHaveBeenCalled();
    expect(clicked).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(120); });
    expect(clicked).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('los episodios van al menú del sitio cuando no hay catálogo propio', async () => {
    const native = document.querySelector<HTMLElement>('[aria-label^="Episodes"]')!;
    const clicked = vi.fn();
    native.addEventListener('click', clicked);
    render(<PlayerBar {...barProps()} isSeries platform="mapple" />);
    fireEvent.click(screen.getByRole('button', { name: 'Episodios' }));
    await waitFor(() => expect(clicked).toHaveBeenCalledTimes(1));
  });

  it('no se cuela nada que sólo exista en Netflix', () => {
    render(<PlayerBar {...barProps()} isSeries platform="mapple" />);
    // «Siguiente episodio» es de la fila de Netflix (`control-next`): en mapple
    // su reproductor no lo tiene, así que la barra no pinta un botón muerto.
    expect(screen.queryByRole('button', { name: 'Siguiente episodio' })).toBeNull();
    // Nuestro menú de audio/subtítulos sí está: es NUESTRO, no de la plataforma.
    expect(screen.getByRole('button', { name: 'Audio y subtítulos' })).toBeTruthy();
  });

  it('con la barra estrecha los extras no se pintan (medido a 900 px)', () => {
    const { rerender } = render(<PlayerBar {...barProps()} isSeries platform="mapple" />);
    expect(bridgeButtons().length).toBe(4);
    // Medido: con los tres extras la fila se pasa 87 px a 900 px de ancho.
    act(() => { FakeResizeObserver.instances.at(-1)?.trigger(900); });
    rerender(<PlayerBar {...barProps()} isSeries platform="mapple" />);
    expect(bridgeButtons().sort()).toEqual(['episodes']);
    expect(screen.queryByRole('button', { name: 'Imagen en imagen' })).toBeNull();
    // A 1000 px (el ancho medido en el que la fila ya encaja) vuelven.
    act(() => { FakeResizeObserver.instances.at(-1)?.trigger(1000); });
    rerender(<PlayerBar {...barProps()} isSeries platform="mapple" />);
    expect(bridgeButtons().sort()).toEqual(['cast', 'episodes', 'settings', 'sources']);
  });

  it('su fila se oculta y no se toca el contenedor del menú de fuentes', () => {
    applyOwnedBarCss(true, 'mapple');
    const css = document.getElementById('kivara-owned-bar-mapple')?.textContent ?? '';
    expect(css).toContain('.mapple-controls');
    expect(css).toContain('[aria-label="Enviar a dispositivo"]');
    // El menú «Fuentes de vídeo» se monta DENTRO del contenedor del cluster:
    // ocultar el contenedor lo dejaría invisible al abrirlo desde nuestra barra.
    expect(css).not.toContain('div.absolute');
  });
});
