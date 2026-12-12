/**
 * La segunda línea debe ser el subtítulo DEL STREAM siempre que exista; la
 * traducción automática es sólo el respaldo.
 *
 * Medido en el Netflix real: la sesión del reproductor SÓLO hidrata la pista
 * seleccionada (`…tracks.timedTextTrack.urls`, una URL firmada del CDN) y el
 * manifest que podemos interceptar no trae URL por pista (cuatro pistas `es`
 * con `ttDownloadUrl: ""`). Por eso, para tener los subtítulos nativos de la
 * plataforma, hay que pedírselos al reproductor: seleccionar un instante la
 * pista del idioma que aprende, leer la URL firmada que la sesión hidrata,
 * descargar su TTML y devolver la selección a la pista del usuario.
 *
 * Este módulo decide CUÁNDO pedirlo, y lo hace una sola vez por idioma:
 *
 *  - nunca con el idioma de origen y el de destino iguales (no hay nada que
 *    traer),
 *  - nunca si ya tenemos esa pista (`hasNativeTrack`), que es el caso normal
 *    después de la primera hidratación,
 *  - sólo en un momento SEGURO: con el vídeo EN REPRODUCCIÓN — medido en la
 *    página real, Netflix no hidrata la URL firmada de una pista recién
 *    seleccionada mientras el vídeo está en pausa (`urls: []`), y sí lo hace en
 *    cuanto reproduce. El cambio es invisible de todos modos: Kivara oculta la
 *    capa de subtítulos propia de la plataforma, así que la única línea que se
 *    ve es la nuestra,
 *  - y a lo sumo unos pocos intentos, porque la lista de pistas del reproductor
 *    puede no estar lista en el primer intento.
 */
export interface NativeTrackHydrationDeps {
  sourceLanguage: () => string;
  targetLanguage: () => string;
  /** ¿Tenemos ya la pista auxiliar de ese idioma? (`getTrackByLanguage`) */
  hasNativeTrack: (primary: string) => boolean;
  isPaused: () => boolean;
  currentTimeMs: () => number;
  /** Pide la hidratación al reproductor (puente al MAIN world). */
  hydrate: (primary: string) => Promise<unknown>;
  enabled?: () => boolean;
  log?: (...args: unknown[]) => void;
}

/** Cuántos intentos por idioma antes de rendirse con esta sesión. */
const MAX_ATTEMPTS = 4;

export function createNativeTrackHydrator(deps: NativeTrackHydrationDeps): {
  /** Devuelve `true` cuando ya hay pista nativa (el llamador puede parar su reloj). */
  tick: () => boolean;
  attempts: () => number;
} {
  const attempts = new Map<string, number>();
  let inFlight = false;
  const primary = (lang: string): string => (lang ?? '').trim().toLowerCase().split(/[-_]/)[0];

  return {
    attempts: () => [...attempts.values()].reduce((a, b) => a + b, 0),
    tick(): boolean {
      if (deps.enabled && !deps.enabled()) return false;
      const target = primary(deps.targetLanguage());
      const source = primary(deps.sourceLanguage());
      if (!target || target === source) return true; // nada que traer: ya está resuelto
      if (deps.hasNativeTrack(target)) return true; // los subtítulos del stream, en su sitio
      if (inFlight) return false;
      const spent = attempts.get(target) ?? 0;
      if (spent >= MAX_ATTEMPTS) return false;
      // Momento útil: REPRODUCIENDO. En pausa el reproductor no hidrata la URL
      // firmada de la pista nativa y la petición se quedaría esperando en vano.
      if (deps.isPaused()) return false;
      attempts.set(target, spent + 1);
      inFlight = true;
      // The call happens INSIDE the tick (the caller's clock is what bounds the
      // retries), and a synchronous throw from the bridge must not escape it.
      try {
        const pending = Promise.resolve(deps.hydrate(target));
        void pending
          .catch((err) => deps.log?.('native track hydration failed', err))
          .then(() => {
            inFlight = false;
          });
      } catch (err) {
        inFlight = false;
        deps.log?.('native track hydration threw', err);
      }
      return false;
    },
  };
}
