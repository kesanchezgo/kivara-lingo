/**
 * Las esperas del pase de audio del guardado.
 *
 * La regla que fija este fichero: **guardar nunca se queda colgado**. Medido en
 * mapple.fun (2026-12-14), con el sitio fallando las fuentes: la fila del panel
 * se quedaba en «Guardando…» y la nota no llegaba a Anki, y el ÚNICO `await` de
 * ese camino sin tope era el `play()` del pase de audio — `play()` no resuelve
 * hasta que el vídeo reproduce de verdad, así que una fuente atascada lo deja
 * pendiente para siempre.
 *
 * Las tres primeras pruebas son de comportamiento (quitar la carrera de
 * `playWithinDeadline` las deja en timeout); la última fija que el guardado
 * llame a la espera acotada y no a un `await` pelado, que es el cuelgue.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { playWithinDeadline, waitForVideoTime } from '../../src/content/ui/media-wait';

/** Un vídeo de mentira: sólo lo que estas dos funciones tocan. */
function fakeVideo(play: () => unknown = () => Promise.resolve()) {
  return { play, currentTime: 0 } as unknown as HTMLVideoElement;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('playWithinDeadline', () => {
  it('no espera para siempre cuando la promesa del reproductor nunca se resuelve', async () => {
    // La fuente caída: `play()` queda pendiente y NO rechaza.
    const never = new Promise<void>(() => {});
    const video = fakeVideo(() => never);

    const pending = playWithinDeadline(video, 2_000, 'la reproducción no arrancó');
    const rechazo = expect(pending).rejects.toThrow('la reproducción no arrancó');
    await vi.advanceTimersByTimeAsync(2_000);
    await rechazo;
  });

  it('propaga el fallo del propio play() sin gastar el presupuesto', async () => {
    const video = fakeVideo(() => Promise.reject(new Error('NotAllowedError')));

    await expect(playWithinDeadline(video, 5_000, 'la reproducción no arrancó')).rejects.toThrow(
      'NotAllowedError',
    );
    // Nada quedó armado esperando el tope.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('resuelve cuando el reproductor arranca, sin dejar temporizadores vivos', async () => {
    const video = fakeVideo(() => Promise.resolve());

    await expect(playWithinDeadline(video, 5_000, 'no arrancó')).resolves.toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('no deja sin manejar un rechazo tardío de la promesa abandonada', async () => {
    // El tope gana la carrera y, después, el reproductor rechaza (la fuente
    // murió del todo). Sin el `void attempt.catch(...)` esto sería un
    // unhandled rejection y el runner de vitest lo reporta como fallo.
    let rejectLate: (err: Error) => void = () => {};
    const late = new Promise<void>((_resolve, reject) => {
      rejectLate = reject;
    });
    const video = fakeVideo(() => late);

    const pending = playWithinDeadline(video, 1_000, 'la reproducción no arrancó');
    const rechazo = expect(pending).rejects.toThrow('la reproducción no arrancó');
    await vi.advanceTimersByTimeAsync(1_000);
    await rechazo;
    rejectLate(new Error('la fuente murió después del tope'));
    await vi.advanceTimersByTimeAsync(0);
  });

  it('acepta un reproductor que devuelve undefined en vez de promesa', async () => {
    const video = fakeVideo(() => undefined);

    await expect(playWithinDeadline(video, 1_000, 'no arrancó')).resolves.toBeUndefined();
  });
});

describe('waitForVideoTime', () => {
  it('resuelve al alcanzar el instante pedido', async () => {
    const video = fakeVideo();
    video.currentTime = 12;

    await expect(waitForVideoTime(video, 11, 5_000)).resolves.toBeUndefined();
  });

  it('resuelve al agotar el presupuesto si el playhead no avanza (nunca rechaza)', async () => {
    const video = fakeVideo();
    video.currentTime = 3;

    const pending = waitForVideoTime(video, 40, 1_500);
    await vi.advanceTimersByTimeAsync(1_500);
    await expect(pending).resolves.toBeUndefined();
  });
});

describe('el enganche en el guardado', () => {
  it('el pase de audio pide reproducir con tope, no con un await pelado', () => {
    const app = readFileSync(join(process.cwd(), 'src/content/ui/App.tsx'), 'utf8');
    expect(app).toContain('await playWithinDeadline(videoElement, timeoutMs,');
    // El `await videoElement.play()` pelado es exactamente el cuelgue: sobre un
    // stream atascado esa promesa no resuelve nunca.
    expect(app).not.toMatch(/await\s+videoElement\.play\(\)/);
  });
});
