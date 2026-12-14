/**
 * Controles NATIVOS: presencia y pulsación, para las dos barras.
 *
 * Vivían dentro de `PlayerBar`. La barra superior necesita lo mismo para
 * ofrecer los controles del sitio que le corresponden (hoy, el «reportar un
 * problema» de Netflix), así que se quedan en un solo sitio: mismo
 * comportamiento, misma piel, y una única definición de «despertar y pulsar».
 */
import { useEffect, useRef, useState } from 'react';
import { onDomChanged } from './dom-observer';

/**
 * Despierta la fila nativa (algunos reproductores la desmontan cuando el
 * puntero se queda quieto) y pulsa el control de verdad. El retardo de 80 ms es
 * el que necesita el sitio para volver a montar su nodo.
 */
export function nativeClick(selector: string | null, wake: () => void): void {
  if (!selector) return;
  wake();
  window.setTimeout(() => {
    document.querySelector<HTMLElement>(selector)?.click();
  }, 80);
}

/** ¿Ese nodo está ahora en la página? (Para no pintar botones muertos.) */
function nativeControlPresent(selector: string | null): boolean {
  return !!selector && !!document.querySelector(selector);
}

/**
 * Presencia PEGAJOSA durante un episodio: los reproductores montan sus botones
 * con la actividad y los retiran al quedarse quietos, así que una respuesta
 * «¿está ahora?» haría desaparecer el botón mientras lo usas. Una vez visto, se
 * mantiene hasta que cambia `resetKey` (episodio/medio).
 */
export function useStickyNativeControl(selector: string | null, resetKey: string): boolean {
  const [present, setPresent] = useState(() => nativeControlPresent(selector));
  const seen = useRef(false);
  useEffect(() => {
    seen.current = false;
    if (!selector) {
      setPresent(false);
      return;
    }
    setPresent(nativeControlPresent(selector));
    const check = () => {
      const found = nativeControlPresent(selector);
      if (found) seen.current = true;
      setPresent(found || seen.current);
    };
    check();
    return onDomChanged(check);
  }, [selector, resetKey]);
  return present;
}

/** La clave de «este episodio/medio»: ruta + fuente del vídeo. */
export function nativeControlResetKey(video?: HTMLVideoElement | null): string {
  return `${window.location.pathname}#${video?.currentSrc ?? ''}`;
}
