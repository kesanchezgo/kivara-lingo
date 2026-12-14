/**
 * El chip de opciones de la barra superior: las acciones del SITIO dibujadas con
 * nuestro diseño.
 *
 * Medido en mapple.fun (2026-12-13): su cabecera pinta, encima del vídeo, las
 * migas («Home › TV Shows › Agatha All Along») y un menú «Watch options» con
 * siete acciones (volver a detalles, siguiente episodio, favorito, ver juntos,
 * comentario, cambiar servidor, info). Nuestra barra superior (diseño del
 * prototipo: volver + título + chips) ofrece eso mismo en un chip, y el sitio
 * se pulsa por detrás para leerlo y para ejecutar la acción elegida.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PlayerTopBar } from '../../src/content/ui/PlayerTopBar';

const MAPPLE_HEADER = `
  <div class="watch-player-layout">
    <nav class="watch-breadcrumb" aria-label="Breadcrumb">
      <ol>
        <li><a href="/">Home</a></li>
        <li>TV Shows</li>
        <li>Agatha All Along</li>
      </ol>
    </nav>
    <nav class="watch-options" aria-label="Watch actions" data-watch-chrome="true">
      <button type="button" class="watch-options-trigger" aria-expanded="false">Watch options</button>
      <div class="watch-options-menu" role="group" aria-label="Watch options">
        <p class="watch-options-heading">Watch &amp; connect</p>
        <a class="watch-options-item" aria-label="Volver a detalles" href="/tv/138501">Volver a detalles</a>
        <a class="watch-options-item" aria-label="Next: S1E2" href="/watch/tv/138501-1-2">Next: S1E2</a>
        <button type="button" class="watch-options-item" aria-label="Añadir a favoritos">Añadir a favorito</button>
        <button type="button" class="watch-options-item" aria-label="Ver juntos">Ver junto</button>
        <button type="button" class="watch-options-item" aria-label="Comentarios">Comentario</button>
        <button type="button" class="watch-options-item" aria-label="Cambiar servidor">Cambiar servidor</button>
        <button type="button" class="watch-options-item" aria-label="Info">Info</button>
      </div>
    </nav>
  </div>`;

const barProps = () => ({
  visible: true,
  title: 'Agatha All Along',
  subtitle: 'T1 E1',
});

beforeEach(() => {
  document.body.innerHTML = MAPPLE_HEADER;
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('chip de opciones de la barra superior', () => {
  it('en mapple ofrece las acciones del sitio y sus migas, con nuestro diseño', async () => {
    render(<PlayerTopBar {...barProps()} platform="mapple" />);
    const chip = screen.getByRole('button', { name: 'Opciones de visionado' });
    fireEvent.click(chip);
    await waitFor(() => expect(document.querySelector('[data-kvl-platform-menu="actions"]')).not.toBeNull(), { timeout: 2_000 });
    // La lista se pinta cuando su tamaño se repite entre dos lecturas (el sitio
    // monta sus filas tarde): hasta entonces se enseña «leyendo…».
    await waitFor(() => expect(document.querySelector('[data-kvl-platform-menu-row]')).not.toBeNull(), { timeout: 2_000 });
    const rows = [...document.querySelectorAll('[data-kvl-platform-menu-row]')].map((r) => r.getAttribute('data-kvl-platform-menu-row'));
    // Las siete acciones del sitio…
    expect(rows).toContain('action:volver-a-detalles');
    expect(rows).toContain('action:next-s1e2');
    expect(rows).toContain('action:cambiar-servidor');
    // …y el tramo de miga que lleva a algún sitio (el título actual NO: ya estamos).
    expect(rows).toContain('crumb:home');
    expect(rows).not.toContain('crumb:agatha-all-along');
  });

  it('elegir una acción pulsa el nodo REAL del sitio y cierra el menú', async () => {
    const next = document.querySelector<HTMLAnchorElement>('[aria-label="Next: S1E2"]')!;
    const clicked = vi.fn((event: Event) => event.preventDefault());
    next.addEventListener('click', clicked);
    render(<PlayerTopBar {...barProps()} platform="mapple" />);
    fireEvent.click(screen.getByRole('button', { name: 'Opciones de visionado' }));
    await waitFor(() => expect(document.querySelector('[data-kvl-platform-menu-row="action:next-s1e2"]')).not.toBeNull(), { timeout: 2_000 });
    fireEvent.click(document.querySelector('[data-kvl-platform-menu-row="action:next-s1e2"]')!);
    await waitFor(() => expect(clicked).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(document.querySelector('[data-kvl-platform-menu="actions"]')).toBeNull());
  });

  it('se cierra al pulsar fuera, y NO al pulsar dentro', async () => {
    render(<PlayerTopBar {...barProps()} platform="mapple" />);
    fireEvent.click(screen.getByRole('button', { name: 'Opciones de visionado' }));
    await waitFor(() => expect(document.querySelector('[data-kvl-platform-menu-row]')).not.toBeNull(), { timeout: 2_000 });

    // Dentro no cierra (el popover se queda con sus clics).
    fireEvent.pointerDown(document.querySelector('[data-kvl-platform-menu="actions"]')!);
    expect(document.querySelector('[data-kvl-platform-menu="actions"]')).not.toBeNull();

    // Fuera sí: era lo que faltaba («se abren… y luego no se cierran»).
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(document.querySelector('[data-kvl-platform-menu="actions"]')).toBeNull());
  });

  it('el propio chip tampoco lo cierra antes de alternarlo', async () => {
    render(<PlayerTopBar {...barProps()} platform="mapple" />);
    const chip = screen.getByRole('button', { name: 'Opciones de visionado' });
    fireEvent.click(chip);
    await waitFor(() => expect(document.querySelector('[data-kvl-platform-menu="actions"]')).not.toBeNull(), { timeout: 2_000 });
    // El pulsado del disparador lo ignora el cierre: de eso se encarga su onClick.
    fireEvent.pointerDown(chip);
    expect(document.querySelector('[data-kvl-platform-menu="actions"]')).not.toBeNull();
    fireEvent.click(chip);
    await waitFor(() => expect(document.querySelector('[data-kvl-platform-menu="actions"]')).toBeNull());
  });

  it('en Netflix no hay chip de acciones: el prototipo no dibuja ahí ninguna del sitio', () => {
    render(<PlayerTopBar {...barProps()} platform="netflix" />);
    expect(screen.queryByRole('button', { name: 'Opciones de visionado' })).toBeNull();
  });

  it('la bandera de Netflix se ofrece arriba SOLO mientras el control existe', async () => {
    // Vista minimizada (medido): su chrome de arriba no está montado.
    render(<PlayerTopBar {...barProps()} platform="netflix" />);
    expect(screen.queryByRole('button', { name: 'Reportar un problema' }), 'sin nodo nativo, sin botón').toBeNull();
    cleanup();

    // Y con su bandera en la página, el chip aparece y la pulsa de verdad.
    const flag = document.createElement('button');
    flag.setAttribute('data-uia', 'control-flag-button');
    const clicked = vi.fn();
    flag.addEventListener('click', clicked);
    document.body.appendChild(flag);
    render(<PlayerTopBar {...barProps()} platform="netflix" />);
    const chip = await screen.findByRole('button', { name: 'Reportar un problema' });
    vi.useFakeTimers();
    fireEvent.click(chip);
    // El puente despierta la fila y pulsa a los 80 ms (su nodo puede re-montarse).
    await act(async () => { await vi.advanceTimersByTimeAsync(120); });
    expect(clicked).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
    flag.remove();
  });
});
