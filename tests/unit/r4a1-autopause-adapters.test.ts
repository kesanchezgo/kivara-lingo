import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RawCue } from '../../src/content/platform-adapters/parsers';
import type { InterceptedTrack } from '../../src/content/platform-adapters/intercepted-bus';

const bus = vi.hoisted(() => ({ last: null as InterceptedTrack | null }));

vi.mock('../../src/content/platform-adapters/intercepted-bus', () => ({
  getTrackByLanguage: () => bus.last,
  getLastTrack: () => bus.last,
  getActiveTrackCues: () => bus.last?.cues ?? null,
  getKnownLanguages: () => (bus.last?.language ? [bus.last.language] : []),
  onTrack: () => () => {},
}));

import { attachYouTube } from '../../src/content/platform-adapters/youtube';
import { attachGenericHtml5 } from '../../src/content/platform-adapters/generic-html5';

const CUES: RawCue[] = [
  { start: 0, end: 4000, text: 'the line you just heard' },
  { start: 4600, end: 8000, text: 'the next line' },
];

function videoWithPaused(paused: () => boolean, atSeconds: number): HTMLVideoElement {
  const video = document.createElement('video');
  document.body.appendChild(video);
  video.currentTime = atSeconds;
  Object.defineProperty(video, 'paused', { configurable: true, get: paused });
  return video;
}

function fakeTrack(
  active: Array<{ text: string; startTime: number; endTime: number }>,
  allCues: Array<{ text: string; startTime: number; endTime: number }> = [],
) {
  const handlers: Array<() => void> = [];
  const track = {
    mode: 'disabled' as string,
    kind: 'subtitles' as const,
    language: 'en',
    activeCues: active,
    cues: allCues,
    addEventListener: (_t: string, cb: () => void) => handlers.push(cb),
    removeEventListener: (_t: string, cb: () => void) => {
      const i = handlers.indexOf(cb);
      if (i >= 0) handlers.splice(i, 1);
    },
    fire: () => handlers.forEach((h) => h()),
  };
  return track;
}

function withTrack(track: ReturnType<typeof fakeTrack>, video: HTMLVideoElement) {
  const list = Object.create(Array.prototype);
  Object.defineProperty(list, '0', { value: track, enumerable: true });
  Object.defineProperty(list, 'length', { value: 1, enumerable: true });
  list.addEventListener = () => {};
  list.removeEventListener = () => {};
  Object.defineProperty(video, 'textTracks', { value: list, configurable: true });
  return video;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  bus.last = null;
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('R4A.1 Bloque B — retención en pausa en adaptadores', () => {
  it('YouTube conserva la línea al pausar en el hueco posterior al fin del cue', () => {
    bus.last = {
      url: 'https://www.youtube.com/api/timedtext?x',
      language: 'en',
      cues: CUES,
    };
    let paused = true;
    const video = videoWithPaused(() => paused, 4.05);
    const adapter = attachYouTube()!;
    expect(adapter).not.toBeNull();
    vi.advanceTimersByTime(130);
    expect(adapter.getActiveCue()?.text).toContain('the line you just heard');

    // Al reanudar en el hueco, la placa se vacía (mismo contrato que Netflix).
    paused = false;
    vi.advanceTimersByTime(130);
    expect(adapter.getActiveCue()).toBeNull();
    adapter.destroy!();
  });

  it('generic-html5 conserva la última línea en pausa y la libera al reanudar', () => {
    const first = { text: 'generic line', startTime: 0, endTime: 1 };
    const track = fakeTrack([first]);
    let paused = true;
    const video = withTrack(track, videoWithPaused(() => paused, 1.1));
    const adapter = attachGenericHtml5(video);
    expect(adapter.getActiveCue()?.text).toBe('generic line');

    // Cuechange after the cue ended, while paused (AutoPause/manual pause).
    track.activeCues = [];
    track.fire();
    expect(adapter.getActiveCue()?.text).toBe('generic line');

    // Playing in the gap empties the plate.
    paused = false;
    track.fire();
    expect(adapter.getActiveCue()).toBeNull();
    adapter.destroy!();
  });

  it('generic-html5: un seek manual en pausa actualiza al cue del destino', () => {
    const first = { text: 'first line', startTime: 0, endTime: 1 };
    const second = { text: 'destination line', startTime: 4, endTime: 6 };
    const track = fakeTrack([first], [first, second]);
    let paused = true;
    const video = withTrack(track, videoWithPaused(() => paused, 0.5));
    const adapter = attachGenericHtml5(video);
    expect(adapter.getActiveCue()?.text).toBe('first line');

    // Pause after the first cue ends: the paused plate retains first line.
    track.activeCues = [];
    track.fire();
    expect(adapter.getActiveCue()?.text).toBe('first line');

    // A manual seek while paused must recompute at the destination.
    video.currentTime = 4.5;
    video.dispatchEvent(new Event('seeked'));
    expect(adapter.getActiveCue()?.text).toBe('destination line');
    adapter.destroy!();
  });
});
