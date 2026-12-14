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
function mountToggle(on: boolean, labelOn = 'Hide captions', labelOff = 'Show captions'): { clicks: () => number; isOn: () => boolean } {
  document.body.innerHTML = `<div class="mapple-controls"><button type="button" aria-label="${on ? labelOn : labelOff}"></button></div>`;
  const button = document.querySelector<HTMLButtonElement>('button')!;
  let clicks = 0;
  let state = on;
  button.addEventListener('click', () => {
    clicks += 1;
    state = !state;
    button.setAttribute('aria-label', state ? labelOn : labelOff);
  });
  return { clicks: () => clicks, isOn: () => state };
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

  it('sin el botón en la página no hace nada ni lanza', () => {
    document.body.innerHTML = '';
    const control = createSiteCaptionsControl();
    expect(() => { control.hide(); control.show(); }).not.toThrow();
  });
});
