/**
 * La línea que acabas de oír sigue en pantalla mientras el vídeo está PAUSADO.
 *
 * Medido en el Netflix del dueño con «Auto-pausa» activada: el reproductor se
 * detiene unos milisegundos DESPUÉS del fin del cue, y ese instante no
 * pertenece a ningún cue (entre líneas hay silencios normales en un TTML), así
 * que la placa —con su traducción— desaparecía justo cuando había que leerla.
 * Su queja: «active la alineacion y saltos de linea nativos y ya no aparecen los
 * subtitulos de traduccion».
 *
 * El prototipo nunca vacía la placa: `cueIndexAt(time)` devuelve el ÚLTIMO cue
 * cuyo `start` ya pasó, así que en el instante de la auto-pausa la línea que
 * acaba de sonar (y su traducción) siguen ahí. Aquí se replica esa regla para el
 * caso pausado, con un límite: sólo la línea que acaba de terminar, y un salto
 * mayor (un seek, otra escena) no resucita una línea vieja.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InterceptedTrack } from '../../src/content/platform-adapters/intercepted-bus';

const bus = vi.hoisted(() => ({
  track: null as InterceptedTrack | null,
  listeners: new Set<(t: InterceptedTrack) => void>(),
}));

vi.mock('../../src/content/platform-adapters/intercepted-bus', () => ({
  getTrackByLanguage: () => null,
  getLastTrack: () => bus.track,
  getKnownLanguages: () => [],
  onTrack: (listener: (t: InterceptedTrack) => void) => {
    bus.listeners.add(listener);
    return () => bus.listeners.delete(listener);
  },
}));

import { createInterceptedAdapter } from '../../src/content/platform-adapters/intercepted-adapter';

/** A track whose line ends at 4 s and whose next line starts at 4.6 s. */
const EN_TRACK: InterceptedTrack = {
  url: 'https://cdn.example/en.ttml',
  language: 'en',
  cues: [
    { start: 0, end: 4000, text: 'the line you just heard' },
    { start: 4600, end: 8000, text: 'the next line' },
  ],
};

function mountTrack(): HTMLVideoElement {
  const video = document.createElement('video');
  document.body.appendChild(video);
  // jsdom's media element cannot play: state the pause explicitly.
  let playing = false;
  Object.defineProperty(video, 'paused', { configurable: true, get: () => !playing });
  (video as unknown as { __setPlaying: (v: boolean) => void }).__setPlaying = (v: boolean) => { playing = v; };
  return video;
}

const play = (video: HTMLVideoElement, on: boolean) =>
  (video as unknown as { __setPlaying: (v: boolean) => void }).__setPlaying(on);

let adapter: ReturnType<typeof createInterceptedAdapter> | null = null;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  adapter?.destroy?.();
  adapter = null;
  bus.track = null;
  bus.listeners.clear();
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('la placa no se vacía al pausar', () => {
  it('keeps the line that just ended while the video is paused, in a gap', () => {
    const video = mountTrack();
    adapter = createInterceptedAdapter({ platform: 'netflix', hideNativeCss: '.player-timedtext' });
    bus.listeners.forEach((l) => l(EN_TRACK));

    // Playing inside the line.
    play(video, true);
    video.currentTime = 3.5;
    vi.advanceTimersByTime(60);
    expect(adapter.getActiveCue()?.text).toContain('just heard');

    // Audio pauses a tick past the end (the auto-pause), in the GAP before the
    // next line: 4.05 s belongs to no cue.
    video.currentTime = 4.05;
    play(video, false);
    vi.advanceTimersByTime(60);
    expect(adapter.getActiveCue()?.text, 'the line stays while paused').toContain('just heard');

    // RESUMING clears the hold: playback in the gap shows nothing, exactly as
    // the platform's own captions do.
    play(video, true);
    vi.advanceTimersByTime(60);
    expect(adapter.getActiveCue()).toBeNull();

    // And the next line takes over when it starts.
    video.currentTime = 4.7;
    vi.advanceTimersByTime(60);
    expect(adapter.getActiveCue()?.text).toContain('the next line');
  });

  it('con un seek, la línea es la del punto al que saltaste (la regla del mock)', () => {
    const video = mountTrack();
    adapter = createInterceptedAdapter({ platform: 'netflix', hideNativeCss: '.player-timedtext' });
    bus.listeners.forEach((l) => l(EN_TRACK));

    play(video, true);
    video.currentTime = 3.5;
    vi.advanceTimersByTime(60);
    expect(adapter.getActiveCue()?.text).toContain('just heard');

    // Pause 20 s later: the mock resolves the caption as the LAST cue whose
    // start has passed, so the plate shows the line that belongs to where the
    // playhead is — the second cue, not the one from before the jump.
    video.currentTime = 24;
    play(video, false);
    vi.advanceTimersByTime(60);
    expect(adapter.getActiveCue()?.text).toContain('the next line');

    // And before the first line there is nothing to hold.
    video.currentTime = 0.1;
    play(video, false);
    vi.advanceTimersByTime(60);
    expect(adapter.getActiveCue()?.text ?? '').not.toContain('the next line');
  });

  it('en pausa tras un silencio largo sigue mostrando la última línea (regla del mock)', () => {
    const video = mountTrack();
    adapter = createInterceptedAdapter({ platform: 'netflix', hideNativeCss: '.player-timedtext' });
    bus.listeners.forEach((l) => l(EN_TRACK));

    play(video, true);
    video.currentTime = 6;
    vi.advanceTimersByTime(60);
    expect(adapter.getActiveCue()?.text).toContain('the next line');

    // The prototype NEVER blanks: with the video paused it answers the last
    // cue whose start has passed, however long the silence has been.
    video.currentTime = 20;
    play(video, false);
    vi.advanceTimersByTime(60);
    expect(adapter.getActiveCue()?.text, 'la placa no se vacía en pausa').toContain('the next line');
  });
});
