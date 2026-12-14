/**
 * Los subtítulos propios del sitio (mapple deja subir uno a mano).
 *
 * Medido: su interruptor alterna la etiqueta — `Show captions` cuando están
 * apagados, `Hide captions` cuando están encendidos. Lo que hay que garantizar:
 *  1. con los suyos APAGADOS, nuestra app no los enciende jamás;
 *  2. con los suyos encendidos, los apaga mientras los nuestros están puestos;
 *  3. al retirar los nuestros, sólo los devuelve si fuimos nosotros.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSiteCaptionsControl } from '../../src/content/platform-adapters/site-captions';

/** El botón del sitio, con la etiqueta que le toca según su estado. */
interface FakeToggle {
  clicks: () => number;
  isOn: () => boolean;
  /** El SITIO los enciende por su cuenta (p. ej. al leer un archivo subido). */
  turnOn: () => void;
  /** Y los apaga por su cuenta. */
  turnOff: () => void;
}

function mountToggle(on: boolean, labelOn = 'Hide captions', labelOff = 'Show captions'): FakeToggle {
  document.body.innerHTML = `<div class="mapple-controls"><button type="button" aria-label="${on ? labelOn : labelOff}"></button></div>`;
  const button = document.querySelector<HTMLButtonElement>('button')!;
  let clicks = 0;
  let state = on;
  const paint = (): void => { button.setAttribute('aria-label', state ? labelOn : labelOff); };
  button.addEventListener('click', () => {
    clicks += 1;
    state = !state;
    paint();
  });
  return {
    clicks: () => clicks,
    isOn: () => state,
    turnOn: () => { state = true; paint(); },
    turnOff: () => { state = false; paint(); },
  };
}

afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });

describe('subtítulos propios del sitio', () => {
  it('si están apagados, no los enciende', () => {
    const toggle = mountToggle(false);
    const control = createSiteCaptionsControl();
    control.hide();
    control.show();
    expect(toggle.clicks()).toBe(0);
    expect(toggle.isOn()).toBe(false);
  });

  it('los apaga cuando están encendidos y los devuelve al retirar los nuestros', () => {
    const toggle = mountToggle(true);
    const control = createSiteCaptionsControl();
    control.hide();
    expect(toggle.isOn()).toBe(false);
    control.show();
    expect(toggle.isOn()).toBe(true);
  });

  it('un `show` de más no vuelve a alternarlos', () => {
    const toggle = mountToggle(true);
    const control = createSiteCaptionsControl();
    control.hide();
    control.show();
    control.show();
    expect(toggle.clicks()).toBe(2);
    expect(toggle.isOn()).toBe(true);
  });

  it('dos `hide` seguidos alternan una sola vez', () => {
    const toggle = mountToggle(true);
    const control = createSiteCaptionsControl();
    control.hide();
    control.hide();
    expect(toggle.clicks()).toBe(1);
    control.show();
    expect(toggle.isOn()).toBe(true);
  });

  it('reconoce las etiquetas en español', () => {
    const toggle = mountToggle(true, 'Ocultar subtítulos', 'Mostrar subtítulos');
    const control = createSiteCaptionsControl();
    control.hide();
    expect(toggle.isOn()).toBe(false);
  });

  it('holdOffFor insiste: si el sitio los enciende tarde, los vuelve a apagar', () => {
    vi.useFakeTimers();
    try {
      // El sitio los enciende DESPUÉS (medido al subir un archivo).
      const toggle = mountToggle(false);
      const control = createSiteCaptionsControl(undefined, 100);
      control.holdOffFor(600);
      expect(toggle.isOn()).toBe(false);
      expect(toggle.clicks()).toBe(0);
      // El sitio los enciende ahora, como cuando lee el archivo subido.
      toggle.turnOn();
      vi.advanceTimersByTime(150);
      expect(toggle.isOn(), 'la ventana vuelve a apagarlos').toBe(false);
      expect(toggle.clicks()).toBe(1);
      // Y la ventana termina: un encendido posterior ya es del usuario.
      vi.advanceTimersByTime(1_000);
      toggle.turnOn();
      vi.advanceTimersByTime(500);
      expect(toggle.isOn()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sin el botón en la página no hace nada ni lanza', () => {
    document.body.innerHTML = '';
    const control = createSiteCaptionsControl();
    expect(() => { control.hide(); control.show(); }).not.toThrow();
  });
});
