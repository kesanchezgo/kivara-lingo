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
