/**
 * Las dos esperas sobre el elemento de vídeo que usa el guardado, con tope.
 *
 * Viven juntas y fuera del componente porque cada una cierra un cuelgue
 * concreto y las dos se prueban sin montar React:
 *
 *  - `waitForVideoTime` alcanza un instante del reproductor. Las plataformas
 *    MSE mueven el playhead sin avisar, así que se sondea `currentTime` y se
 *    resuelve al agotar el presupuesto: NUNCA rechaza, quien espera se queda
 *    con el instante que haya.
 *  - `playWithinDeadline` ARRANCA la reproducción. `HTMLMediaElement.play()`
 *    resuelve cuando el vídeo arranca de verdad, de modo que sobre un stream
 *    atascado (fuente caída, buffering sin datos) la promesa se queda
 *    PENDIENTE PARA SIEMPRE. En mapple (2026-12-14), con el sitio fallando las
 *    fuentes, la fila del panel se quedaba en «Guardando…» sin llegar a Anki, y
 *    ese `await` pelado era el único punto sin tope de todo el camino. Con el
 *    tope, el guardado cae al respaldo que YA preveía (ancla en la posición
 *    original + TTS) y la nota se crea igual.
 */

/** Espera a que el vídeo alcance `targetSeconds`, o al presupuesto agotado. */
export function waitForVideoTime(
  video: HTMLVideoElement,
  targetSeconds: number,
  timeoutMs: number,
): Promise<void> {
  const start = performance.now();
  return new Promise<void>((resolve) => {
    const tick = () => {
      if (video.currentTime >= targetSeconds || performance.now() - start >= timeoutMs) {
        resolve();
        return;
      }
      window.setTimeout(tick, 60);
    };
    tick();
  });
}

/**
 * Resuelve con `promise`, o rechaza con `message` al agotar `timeoutMs`.
 *
 * Es la forma genérica del tope: cualquier operación del reproductor que un
 * camino de usuario ESPERE (y no pueda cancelar) tiene que poder vencer.
 */
export async function withDeadline<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  let timer = 0;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = window.setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } catch (err) {
    // La promesa abandonada no debe quedar sin manejar si el reproductor
    // rechaza después de que el tope ganara la carrera.
    void promise.catch(() => {});
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * Pide reproducir y espera a que arranque, como MUCHO `timeoutMs`.
 *
 * Rechaza con `message` si el reproductor no arranca dentro del presupuesto, y
 * propaga el error del propio `play()` si falla de inmediato (autoplay
 * bloqueado, elemento desprendido): los dos casos son «no hay audio del vídeo»
 * y quien llama ya tiene su respaldo.
 */
export async function playWithinDeadline(
  video: HTMLVideoElement,
  timeoutMs: number,
  message: string,
): Promise<void> {
  const attempt = video.play();
  // `typeof …?.then` en vez de `attempt && …`: una promesa en posición
  // condicional es justo la forma que prohíbe no-misused-promises. Los
  // motores viejos devuelven `undefined` y no hay nada que esperar.
  if (typeof (attempt as Promise<void> | undefined)?.then !== 'function') return;
  await withDeadline(attempt, timeoutMs, message);
}
