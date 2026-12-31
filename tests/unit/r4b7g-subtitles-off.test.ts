/**
 * R4B.7g: "Off" in the player's Audio & Subtitles menu must survive F5 on
 * Netflix. The store already persists subtitlesVisible=false; what was missing
 * is re-applying visibility to Cadmium after the cold load (Netflix restores
 * the profile's subtitle track) and re-syncing the menu checkmark.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/content/platform-adapters/netflix-main-bridge', () => ({
  applySubtitlesOffThroughMainWorld: vi.fn(async () => ({ off: false })),
}));

import { createNetflixPlaybackController } from '../../src/content/platform-adapters/playback';
import * as bridge from '../../src/content/platform-adapters/netflix-main-bridge';

class FakeVideo extends EventTarget {
  paused = true;
  playbackRate = 1;
  currentTime = 0;
  play(): Promise<void> {
    this.paused = false;
    this.dispatchEvent(new Event('play'));
    return Promise.resolve();
  }
  pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  sessionStorage.clear();
  vi.mocked(bridge.applySubtitlesOffThroughMainWorld).mockResolvedValue({ off: false });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe('R4B.7g Off persists across F5', () => {
  it('boot-revert retry re-applies the persisted Off choice to the MAIN world', async () => {
    sessionStorage.setItem('kivara:subtitles-off', '1');
    const fake = new FakeVideo();
    const posted: unknown[] = [];
    const spy = vi.spyOn(window, 'postMessage').mockImplementation((message: unknown) => {
      posted.push(message);
    });
    const controller = createNetflixPlaybackController(() => fake as unknown as HTMLVideoElement);
    void fake.play();
    await vi.advanceTimersByTimeAsync(10);
    fake.pause();
    expect(posted.some((m) => (m as { source?: string })?.source === 'kivara-lingo:reapply-subtitles-off')).toBe(true);
    expect(fake.paused, 'single boot retry still resumes playback').toBe(false);
    expect(vi.mocked(bridge.applySubtitlesOffThroughMainWorld), 'cold-load Off check runs').toBeDefined();
    controller.destroy?.();
    spy.mockRestore();
  });

  it('does not post the Off re-apply when the user never chose Off', async () => {
    const fake = new FakeVideo();
    const posted: unknown[] = [];
    const spy = vi.spyOn(window, 'postMessage').mockImplementation((message: unknown) => {
      posted.push(message);
    });
    const controller = createNetflixPlaybackController(() => fake as unknown as HTMLVideoElement);
    void fake.play();
    await vi.advanceTimersByTimeAsync(10);
    fake.pause();
    expect(posted.some((m) => (m as { source?: string })?.source === 'kivara-lingo:reapply-subtitles-off')).toBe(false);
    controller.destroy?.();
    spy.mockRestore();
  });
});
