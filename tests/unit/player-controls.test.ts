/**
 * La tabla de controles por plataforma (`src/content/ui/player-controls.ts`) es
 * la ÚNICA lista de «qué botones nativos tiene este sitio». Estas pruebas fijan
 * las dos cosas que se rompían cada vez que se integraba una plataforma nueva:
 *
 *   1. Cada plataforma está declarada (TypeScript ya lo obliga; aquí se fija
 *      para que un `Record` incompleto no pase como «vacío = sin controles»).
 *   2. Los selectores son los MEDIDOS en el sitio, y ninguna etiqueta se queda
 *      sin cadena en los dos idiomas.
 */
import { describe, expect, it } from 'vitest';
import {
  NATIVE_BRIDGES, OWN_CONTROLS, bridgeSelector, hasOwnControl, nativeBridge,
} from '../../src/content/ui/player-controls';
import { ALL_MESSAGES } from '../../src/shared/i18n';
import type { MediaPlatform } from '../../src/shared/types';

const PLATFORMS: MediaPlatform[] = ['netflix', 'youtube', 'disney', 'hbo', 'prime', 'mapple', 'generic'];

describe('tabla de controles por plataforma', () => {
  it('toda plataforma tiene fila (puentes y controles propios)', () => {
    for (const platform of PLATFORMS) {
      expect(NATIVE_BRIDGES[platform], `puentes de ${platform}`).toBeDefined();
      expect(OWN_CONTROLS[platform], `controles propios de ${platform}`).toBeDefined();
    }
  });

  it('mapple declara los controles medidos en su reproductor', () => {
    // Medido en vivo: `[aria-label^="Episodes"]` abre su diálogo de episodios,
    // `[aria-label="Settings"]` el de ajustes (velocidad, fuente 4K, multi-audio),
    // `[aria-label^="Seleccionar fuente"]` el de los 11 servidores y
    // `[aria-label="Enviar a dispositivo"]` el envío a dispositivo.
    expect(bridgeSelector('mapple', 'episodes')).toBe('[aria-label^="Episodes"], [aria-label^="Episodios"]');
    expect(bridgeSelector('mapple', 'settings')).toBe('[aria-label="Settings"], [aria-label="Ajustes"]');
    expect(bridgeSelector('mapple', 'sources')).toBe('[aria-label^="Seleccionar fuente"], [aria-label^="Select video source"]');
    expect(bridgeSelector('mapple', 'cast')).toBe('[aria-label="Enviar a dispositivo"], [aria-label="Send to device"]');
    // Imagen en imagen la implementamos nosotros (el sitio también la tiene).
    expect(hasOwnControl('mapple', 'pip')).toBe(true);
  });

  it('netflix conserva sus selectores y no hereda los de mapple', () => {
    expect(bridgeSelector('netflix', 'tracks')).toBe('[data-uia="control-audio-subtitle"]');
    expect(bridgeSelector('netflix', 'episodes'))
      .toBe('[data-uia="control-episodes-selector"], [data-uia="control-episodes"]');
    // La lista completa además de la moderna: `querySelector` toma la primera.
    expect(bridgeSelector('netflix', 'nextEpisode'))
      .toBe('[data-uia="control-next"], [data-uia="next-episode-seamless-button"]');
    expect(bridgeSelector('netflix', 'settings')).toBeNull();
    expect(bridgeSelector('netflix', 'sources')).toBeNull();
    expect(hasOwnControl('netflix', 'pip')).toBe(false);
  });

  it('una plataforma sin el control devuelve null (no hay botón muerto)', () => {
    for (const platform of ['youtube', 'disney', 'hbo', 'prime', 'generic'] as MediaPlatform[]) {
      expect(bridgeSelector(platform, 'settings')).toBeNull();
      expect(bridgeSelector(platform, 'cast')).toBeNull();
      expect(hasOwnControl(platform, 'pip')).toBe(false);
    }
  });

  it('la pantalla completa tiene respaldo por plataforma (no fijo a Netflix)', () => {
    // Antes `toggleFullscreen` pedía el fullscreen a `resolvePlayerRoot('netflix')`
    // y su respaldo pulsaba `[data-uia^="control-fullscreen-"]`: en mapple no
    // hacía NADA. Ahora el respaldo sale de la tabla.
    expect(bridgeSelector('mapple', 'fullscreen')).toContain('[aria-label="Enter fullscreen"]');
    expect(bridgeSelector('netflix', 'fullscreen')).toContain('[data-uia^="control-fullscreen-"]');
    // Y el elemento al que se le pide sale de la tabla del reproductor de la
    // plataforma (`native-bar-slot.test.ts` cubre ese resolvedor).
  });

  it('cada puente tiene al menos un selector y una etiqueta traducida', () => {
    for (const platform of PLATFORMS) {
      for (const bridge of NATIVE_BRIDGES[platform]) {
        expect(bridge.selectors.length, `${platform}/${bridge.id}`).toBeGreaterThan(0);
        expect(nativeBridge(platform, bridge.id)?.labelKey).toBe(bridge.labelKey);
        expect(ALL_MESSAGES.es[bridge.labelKey], `es ${bridge.labelKey}`).toBeTruthy();
        expect(ALL_MESSAGES.en[bridge.labelKey], `en ${bridge.labelKey}`).toBeTruthy();
      }
    }
  });

  it('las etiquetas de los controles propios también están en los dos idiomas', () => {
    for (const key of ['player.pip', 'player.pipExit']) {
      expect(ALL_MESSAGES.es[key], `es ${key}`).toBeTruthy();
      expect(ALL_MESSAGES.en[key], `en ${key}`).toBeTruthy();
    }
  });
});
