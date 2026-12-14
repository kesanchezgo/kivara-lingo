/**
 * ShadowingBar — the local practice loop (mock parity):
 *
 *  • record → stop → ready, with an 8 s cap that stops the take on its own;
 *  • a closed bar / unmount stops every stream track and revokes the take URL;
 *  • a cue change resets the bar to idle and drops the previous take;
 *  • no MediaRecorder / getUserMedia falls back to the simulated take.
 *
 * MediaRecorder, getUserMedia and the object-URL pair are stubbed: happy-dom
 * exposes none of them, and the real recorder cannot exist in a unit test.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, act } from '@testing-library/react';
import { ShadowingBar } from '../../src/content/ui/ShadowingBar';
import { t } from '../../src/shared/i18n';
import type { PlaybackController } from '../../src/content/platform-adapters/types';

interface FakeTrack {
  stop: ReturnType<typeof vi.fn>;
}

class FakeMediaRecorder {
  static instances: FakeMediaRecorder[] = [];

  state: 'inactive' | 'recording' = 'inactive';
  mimeType = 'audio/webm';
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;

  constructor(public readonly stream: unknown) {
    FakeMediaRecorder.instances.push(this);
  }

  start(): void {
    this.state = 'recording';
  }

  stop(): void {
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['take'], { type: 'audio/webm' }) });
    const stop = this.onstop;
    this.onstop = null;
    this.ondataavailable = null;
    stop?.();
  }
}

const createObjectURL = vi.fn(() => 'blob:shadow-take');
const revokeObjectURL = vi.fn();
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;
const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');

let tracks: FakeTrack[];

function flushRecordStart(): Promise<void> {
  return act(async () => {
    await Promise.resolve();
  });
}

function renderBar(sentence = 'Hello there, friend.', onClose = vi.fn()) {
  return render(<ShadowingBar sentence={sentence} onClose={onClose} />);
}

beforeEach(() => {
  FakeMediaRecorder.instances = [];
  tracks = [{ stop: vi.fn() }];
  const stream = { getTracks: () => tracks };
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: vi.fn().mockResolvedValue(stream) },
  });
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  if (originalMediaDevices) Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
  else Reflect.deleteProperty(navigator, 'mediaDevices');
  if (originalCreateObjectURL) {
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: originalCreateObjectURL });
  } else {
    Reflect.deleteProperty(URL, 'createObjectURL');
  }
  if (originalRevokeObjectURL) {
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: originalRevokeObjectURL });
  } else {
    Reflect.deleteProperty(URL, 'revokeObjectURL');
  }
});

describe('ShadowingBar recording state machine', () => {
  it('caps the take at 8 s: record → stop → ready without a manual stop', async () => {
    renderBar();
    fireEvent.click(screenButton(t('shadow.record')));
    await flushRecordStart();

    expect(screenButton(t('shadow.stop'))).toBeTruthy();
    expect(FakeMediaRecorder.instances).toHaveLength(1);
    expect(FakeMediaRecorder.instances[0].state).toBe('recording');

    act(() => {
      vi.advanceTimersByTime(7999);
    });
    expect(screenButton(t('shadow.stop'))).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screenButton(t('shadow.compare'))).toBeTruthy();
    expect(FakeMediaRecorder.instances[0].state).toBe('inactive');
    expect(tracks[0].stop).toHaveBeenCalled();
    expect(createObjectURL).toHaveBeenCalledTimes(1);
  });

  it('stops on demand and releases the take URL and tracks on unmount', async () => {
    const { unmount } = renderBar();
    fireEvent.click(screenButton(t('shadow.record')));
    await flushRecordStart();
    fireEvent.click(screenButton(t('shadow.stop')));

    expect(screenButton(t('shadow.compare'))).toBeTruthy();
    expect(tracks[0].stop).toHaveBeenCalled();

    unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:shadow-take');
  });

  it('releases mic, track and take when the bar closes', async () => {
    const onClose = vi.fn();
    renderBar('Hello there, friend.', onClose);
    fireEvent.click(screenButton(t('shadow.record')));
    await flushRecordStart();
    fireEvent.click(screenButton(t('shadow.stop')));

    fireEvent.click(screenButton(t('shadow.close')));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(tracks[0].stop).toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:shadow-take');
  });

  it('resets to idle when the cue changes', async () => {
    const onClose = vi.fn();
    const { rerender } = renderBar('First line.', onClose);
    fireEvent.click(screenButton(t('shadow.record')));
    await flushRecordStart();
    fireEvent.click(screenButton(t('shadow.stop')));
    expect(screenButton(t('shadow.compare'))).toBeTruthy();

    rerender(<ShadowingBar sentence="Second line." onClose={onClose} />);
    expect(screenButton(t('shadow.record'))).toBeTruthy();
    expect(tracks[0].stop).toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:shadow-take');
  });

  it('falls back to the simulated take when MediaRecorder is unavailable', async () => {
    vi.stubGlobal('MediaRecorder', undefined);
    Reflect.deleteProperty(navigator, 'mediaDevices');
    renderBar();

    fireEvent.click(screenButton(t('shadow.record')));
    expect(screenButton(t('shadow.stop'))).toBeTruthy();
    expect(screenText(t('shadow.simNote'))).toBeTruthy();
    expect(FakeMediaRecorder.instances).toHaveLength(0);

    act(() => {
      vi.advanceTimersByTime(1800);
    });
    expect(screenButton(t('shadow.compare'))).toBeTruthy();
    expect(createObjectURL).not.toHaveBeenCalled();
  });
});

/**
 * La fuente atascada no puede dejar la práctica sin salida.
 *
 * Medido en mapple.fun (2026-12-14) con el sitio fallando las fuentes:
 * `HTMLMediaElement.play()` no resuelve hasta que el vídeo reproduce de verdad,
 * así que `await controller.play()` dentro de `playScene` dejaba la barra en
 * «comparando…» para siempre (los botones, `disabled={busy}`). El arranque va
 * acotado por el presupuesto de la escena y, al agotarlo, la barra usa el mismo
 * respaldo que un seek rechazado: la voz.
 */
describe('ShadowingBar — el reproductor que no arranca', () => {
  it('deja de esperar y sigue con la voz en vez de quedarse ocupada', async () => {
    const controller = {
      seek: vi.fn().mockResolvedValue(undefined),
      play: vi.fn(() => new Promise<void>(() => {})),
      pause: vi.fn(),
      currentTimeMs: () => 0,
    } as unknown as PlaybackController;

    render(
      <ShadowingBar
        sentence="Hello there, friend."
        startMs={0}
        endMs={2_000}
        playback={controller}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screenButton(t('shadow.record')));
    await flushRecordStart();
    fireEvent.click(screenButton(t('shadow.stop')));
    fireEvent.click(screenButton(t('shadow.compare')));

    // Ocupada, esperando al vídeo que no arranca.
    expect(screenText(t('shadow.playingScene'))).toBeTruthy();

    // Presupuesto de la escena (2 s + 1,2 s de cola) y luego la voz (1,3 s).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000 + 1_200 + 1_300 + 200);
    });

    expect(controller.pause).toHaveBeenCalled();
    // La fase dejó de ser «reproduciendo la escena»: `playScene` volvió en vez
    // de quedarse esperando al `play()` que nunca resuelve.
    const pills = Array.from(document.querySelectorAll<HTMLElement>('span'))
      .map((node) => node.textContent);
    expect(pills).not.toContain(t('shadow.playingScene'));
  });
});

/**
 * The bar's tokens come verbatim from the prototype's `ShadowingBar`: the
 * `kvl-cinema-pill` capsule and the `kvl-control-text` typography on EVERY
 * control (label, listen, record, stop, comparing, compare) — the same token
 * the app's own `SubtitleOverlay` toolbar already carries.
 */
describe('ShadowingBar — prototype tokens', () => {
  const capsule = () => document.querySelector<HTMLElement>('[role="region"]')!;
  const controlText = (name: string) => screenButton(name).className.includes('kvl-control-text');

  it('uses the prototype capsule and puts kvl-control-text on every control', async () => {
    renderBar();

    const cls = capsule().className;
    for (const token of [
      'kvl-cinema-pill', 'kvl-pop-up-center', 'absolute -top-12 z-20',
      'overflow-x-auto', '!border-indigo-400/40', 'rounded-full',
    ]) {
      expect(cls, `capsule token missing: ${token}`).toContain(token);
    }
    expect(document.querySelector('.kvl-control-text')).toBeTruthy();
    expect(controlText(t('shadow.listenScene')), 'listen button').toBe(true);
    expect(controlText(t('shadow.record')), 'record button').toBe(true);

    fireEvent.click(screenButton(t('shadow.record')));
    await flushRecordStart();
    expect(controlText(t('shadow.stop')), 'stop button').toBe(true);

    fireEvent.click(screenButton(t('shadow.stop')));
    expect(controlText(t('shadow.compare')), 'compare button').toBe(true);
  });
});

function screenButton(name: string): HTMLElement {
  const found = Array.from(document.querySelectorAll<HTMLElement>('button'))
    .find((node) => node.getAttribute('aria-label') === name || node.textContent?.trim() === name);
  if (!found) throw new Error(`button not found: ${name}`);
  return found;
}

function screenText(text: string): HTMLElement {
  const found = Array.from(document.querySelectorAll<HTMLElement>('span'))
    .find((node) => node.textContent === text);
  if (!found) throw new Error(`text not found: ${text}`);
  return found;
}
