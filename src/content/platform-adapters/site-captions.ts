/**
 * Los subtítulos PROPIOS del sitio, cuando los tiene.
 *
 * Medido en mapple.fun (2026-12-13): su reproductor no trae pistas, pero deja
 * SUBIR un archivo a mano en sus ajustes y lo pinta él mismo. Si el usuario lo
 * deja puesto mientras los nuestros están en pantalla, se verían los dos textos
 * encima. Este control apaga los suyos mientras los nuestros están puestos y
 * los devuelve SÓLO si fuimos nosotros quienes los apagamos.
 *
 * El interruptor se identifica por su etiqueta, que el sitio alterna:
 * `Show captions` cuando están apagados, `Hide captions` cuando están
 * encendidos (y sus variantes en español).
 */
const CAPTIONS_TOGGLE = [
  '[aria-label^="Show captions"]',
  '[aria-label^="Hide captions"]',
  '[aria-label^="Mostrar subtítulos"]',
  '[aria-label^="Ocultar subtítulos"]',
  '[aria-label^="Activar subtítulos"]',
  '[aria-label^="Desactivar subtítulos"]',
].join(', ');

/** Las etiquetas que significan «están ENCENDIDOS». */
const ON_LABEL = /hide|ocultar|desactivar/i;

export interface SiteCaptionsControl {
  /** Apaga los del sitio si estaban encendidos (recuerda que fuimos nosotros). */
  hide: () => void;
  /** Vuelve a encenderlos SÓLO si los apagamos nosotros. */
  show: () => void;
}

export function createSiteCaptionsControl(
  selector: string = CAPTIONS_TOGGLE,
): SiteCaptionsControl {
  let weTurnedThemOff = false;
  const button = (): HTMLElement | null => document.querySelector<HTMLElement>(selector);
  const areOn = (): boolean => ON_LABEL.test(button()?.getAttribute('aria-label') ?? '');
  return {
    hide: () => {
      if (!areOn()) return;
      button()?.click();
      weTurnedThemOff = true;
    },
    show: () => {
      if (!weTurnedThemOff) return;
      button()?.click();
      weTurnedThemOff = false;
    },
  };
}
