/**
 * PR #177 — DRM swapchain stability, in contracts:
 *
 *  1. The synthetic `Event('resize')` NEVER reaches a DRM player (netflix,
 *     disney, hbo, prime) — YouTube keeps it, and only when the CSS really
 *     changed (real idempotency, no style invalidation for a same-CSS apply).
 *  2. A viewport change with the rail open on Netflix updates the reservation
 *     sheet IN PLACE: the `<style>` node is never removed in an intermediate
 *     step (0 `calc → 100% → calc` oscillations on the DRM swapchain), and it
 *     is removed only when App actually unmounts.
 *  3. (webkit)fullscreenchange in App re-measures innerWidth WITHOUT emitting
 *     any synthetic resize to the page.
 *  4. The Netflix adapter defers its Cadmium probe: nothing at t = 0 while
 *     `video.readyState === 0`, one sync 1500 ms after `loadedmetadata`, and
 *     the listener + timer die with the adapter.
 *  5. Mounting PlayerBar wakes nobody: zero automatic `onWakeNative`.
 *  6. The caption lift listens ONLY to the caption plate (a SeekBar/TimeReadout
 *     text mutation must not force 10 Hz layout reads), and the DRM plane
 *     carries no `transition-all` / animated `filter` transitions.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { applyColumnsCss } from '../../src/content/ui/columns-css';
import { App } from '../../src/content/ui/App';
import { railOpenStore } from '../../src/content/ui/ui-state';
import { useKivaraStore } from '../../src/shared/use-kivara-store';
import { PlayerBar } from '../../src/content/ui/PlayerBar';
import { SubtitleOverlay } from '../../src/content/ui/SubtitleOverlay';
import { createNetflixAdapter } from '../../src/content/platform-adapters/netflix';

const syncNetflixManifestThroughMainWorld = vi.fn(async () => undefined);

vi.mock('../../src/content/platform-adapters/netflix-main-bridge', () => ({
  syncNetflixManifestThroughMainWorld: () => syncNetflixManifestThroughMainWorld(),
  listEpisodesThroughMainWorld: () => Promise.resolve(null),
  listAudioTracks: () => Promise.resolve({ tracks: [], current: null }),
  listSubtitleTracks: () => Promise.resolve({ tracks: [], current: null }),
  mediaThroughMainWorld: () => Promise.resolve(null),
}));

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  for (const style of Array.from(document.querySelectorAll('style[id^="kivara-"]'))) style.remove();
  document.documentElement.removeAttribute('data-kvl-columns');
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function spyWindowResize(): () => number {
  let count = 0;
  const listener = () => { count += 1; };
  window.addEventListener('resize', listener);
  return () => count;
}

const RAIL_ONLY = { rail: true, panel: false };
const NONE = { rail: false, panel: false };

describe('PR #177 · no synthetic resize reaches a DRM player', () => {
  it('netflix/disney/hbo/prime are never nudged; youtube is, only on a real change', () => {
    const count = spyWindowResize();
    for (const platform of ['netflix', 'disney', 'hbo', 'prime'] as const) {
      applyColumnsCss({ platform, state: RAIL_ONLY, viewportWidth: 1920 });
      applyColumnsCss({ platform, state: NONE, viewportWidth: 1920 });
    }
    expect(count(), 'DRM players are never resized synthetically').toBe(0);

    applyColumnsCss({ platform: 'youtube', state: RAIL_ONLY, viewportWidth: 1920 });
    const afterOpen = count();
    expect(afterOpen, 'YouTube keeps its own re-measure path').toBeGreaterThan(0);
    // Same CSS again: real idempotency — no re-write, no second nudge.
    applyColumnsCss({ platform: 'youtube', state: RAIL_ONLY, viewportWidth: 1920 });
    expect(count(), 'an unchanged apply is a no-op, not another resize').toBe(afterOpen);
  });
});

describe('PR #177 · the reservation sheet updates in place on Netflix', () => {
  const netflixAdapter = {
    platform: 'netflix',
    hideNativeSubtitles: () => {},
    showNativeSubtitles: () => {},
    onCueChange: () => () => {},
    playback: null,
  } as unknown as Parameters<typeof App>[0]['adapter'];

  function mountApp() {
    const player = document.createElement('div');
    player.className = 'watch-video';
    document.body.append(player);
    const overlay = document.createElement('div');
    document.body.append(overlay);
    return render(
      <App adapter={netflixAdapter} videoElement={document.createElement('video')} videoOverlayRoot={overlay} />,
    );
  }

  beforeEach(() => {
    useKivaraStore.setState({ enabled: true, panelOpen: false, isPopupMode: false });
    railOpenStore.set(true);
  });

  it('a viewport change never removes the style node in an intermediate step', async () => {
    const removals: number[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of Array.from(record.removedNodes)) {
          if (node instanceof HTMLElement && node.id === 'kivara-columns-netflix') removals.push(Date.now());
        }
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: false });
    const page = mountApp();
    const sheet = document.getElementById('kivara-columns-netflix');
    expect(sheet, 'the reservation is in with the rail open').not.toBeNull();

    // The video playing (1920 → 1919): the app re-applies. In place.
    Object.defineProperty(window, 'innerWidth', { value: 1919, configurable: true });
    window.dispatchEvent(new Event('resize'));
    await act(async () => { await Promise.resolve(); });
    Object.defineProperty(window, 'innerWidth', { value: 1918, configurable: true });
    window.dispatchEvent(new Event('resize'));
    await act(async () => { await Promise.resolve(); });

    expect(removals, 'the sheet is updated in place — zero removals while mounted').toEqual([]);
    expect(document.getElementById('kivara-columns-netflix')).not.toBeNull();

    // Only the real unmount removes it.
    page.unmount();
    expect(document.getElementById('kivara-columns-netflix'), 'and unmount takes it down').toBeNull();
    observer.disconnect();
    delete (window as { innerWidth?: number }).innerWidth;
  });

  it('(webkit)fullscreenchange emits no synthetic resize on window', async () => {
    const count = spyWindowResize();
    mountApp();
    const before = count();
    document.dispatchEvent(new Event('fullscreenchange'));
    document.dispatchEvent(new Event('webkitfullscreenchange'));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(count(), 'no synthetic resize reaches the page player').toBe(before);
  });
});

describe('PR #177 · the Cadmium probe waits for the media', () => {
  function drmVideo(readyState: number): HTMLVideoElement {
    const video = document.createElement('video');
    Object.defineProperty(video, 'readyState', { value: readyState, configurable: true });
    document.body.appendChild(video);
    return video;
  }

  it('nothing at t = 0 while readyState === 0; one sync 1500 ms after loadedmetadata', async () => {
    vi.useFakeTimers();
    try {
      const video = drmVideo(0);
      const adapter = createNetflixAdapter();
      await act(async () => { await Promise.resolve(); });
      await vi.advanceTimersByTimeAsync(3_000);
      expect(syncNetflixManifestThroughMainWorld, 'the player is still negotiating: no probe')
        .not.toHaveBeenCalled();

      video.dispatchEvent(new Event('loadedmetadata'));
      await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
      expect(syncNetflixManifestThroughMainWorld, 'one probe, after the media settled')
        .toHaveBeenCalledTimes(1);

      adapter.destroy?.();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(syncNetflixManifestThroughMainWorld, 'destroy cancels the pending probe').toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a settled video (readyState >= 1) probes after the delay, cleaned on destroy', async () => {
    vi.useFakeTimers();
    try {
      drmVideo(1);
      const adapter = createNetflixAdapter();
      await act(async () => { await Promise.resolve(); });
      expect(syncNetflixManifestThroughMainWorld, 'still nothing at t = 0').not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_500);
      expect(syncNetflixManifestThroughMainWorld).toHaveBeenCalledTimes(1);
      adapter.destroy?.();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(syncNetflixManifestThroughMainWorld).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('PR #177 · the tray wakes nobody on its own', () => {
  const barProps = () => ({
    playing: true,
    duration: 3_725_000,
    autoPauseCue: false,
    loopCue: false,
    speed: 1,
    railOpen: false,
    panelOpen: false,
    onTogglePlay: vi.fn(),
    onPrev: vi.fn(),
    onReplay: vi.fn(),
    onReplaySlow: vi.fn(),
    onNext: vi.fn(),
    onToggleAutoPause: vi.fn(),
    onToggleLoop: vi.fn(),
    onSpeed: vi.fn(),
    onToggleRail: vi.fn(),
    onTogglePanel: vi.fn(),
    onSeek: vi.fn(),
    onWakeNative: vi.fn(),
  });

  it('mounting PlayerBar never calls onWakeNative', async () => {
    const onWakeNative = vi.fn();
    render(<PlayerBar {...barProps()} onWakeNative={onWakeNative} />);
    await act(async () => { await Promise.resolve(); });
    expect(onWakeNative, 'synthetic activity on a DRM player at t = 0 is how the TDR starts').not.toHaveBeenCalled();
  });
});

describe('PR #177 · the caption lift listens only to the plate', () => {
  const observeCalls: Array<{ target: string; options: MutationObserverInit }> = [];
  const OriginalMutationObserver = MutationObserver;

  beforeEach(() => {
    observeCalls.length = 0;
    class RecordingObserver extends OriginalMutationObserver {
      observe(target: Node, options?: MutationObserverInit): void {
        observeCalls.push({
          target: target instanceof HTMLElement ? target.getAttribute('data-kivara-caption-box') ?? target.tagName : String(target),
          options: options ?? {},
        });
        super.observe(target, options);
      }
    }
    window.MutationObserver = RecordingObserver;
  });

  afterEach(() => {
    window.MutationObserver = OriginalMutationObserver;
  });

  const overlayProps = {
    subtitleStyles: { keepNativeLineBreaks: false } as never,
    cue: { text: 'Hello there', language: 'en', start: 0, end: 9000 },
    altCue: null,
    mode: 'learning' as const,
    saveRequestKey: null,
    onSaveCard: vi.fn(async () => ({ ok: true })),
    onTokenHoverChange: () => {},
  };

  it('the lift observer targets the caption plate, never the whole root', async () => {
    const overlay = document.createElement('div');
    document.body.append(overlay);
    render(
      <div data-popover-boundary>
        <SubtitleOverlay {...(overlayProps as unknown as Parameters<typeof SubtitleOverlay>[0])} />
      </div>,
    );
    await act(async () => { await Promise.resolve(); });
    const liftObserves = observeCalls.filter(
      (call) => typeof call.options.characterData === 'boolean' && call.options.characterData === true,
    );
    expect(liftObserves.length, 'exactly one characterData observer: the lift').toBe(1);
    expect(liftObserves[0].target, 'and it watches the CAPTION PLATE').toBe('true');
  });

  it('no transition-all and no animated filter over the DRM plane', () => {
    for (const file of [
      'src/content/ui/SubtitleOverlay.tsx',
      'src/content/ui/PlayerBar.tsx',
    ]) {
      const source = readFileSync(file, 'utf-8');
      expect(source, `${file}: transition-all`).not.toContain('transition-all');
      expect(source, `${file}: animated filter`).not.toContain("transition: 'filter");
    }
  });
});
