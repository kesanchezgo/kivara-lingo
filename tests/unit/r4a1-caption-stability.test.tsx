import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SubtitleOverlay } from '../../src/content/ui/SubtitleOverlay';
import {
  CAPTION_BAR_CLEARANCE_PX,
  NATIVE_CONTROLS_SAFE_BOTTOM_PX,
  OWNED_BAR_NOMINAL_HEIGHT_PX,
  captionBottomCss,
  captionBottomPxAtHeight,
  captionSafeBottomPx,
  isLowerCaptionZone,
} from '../../src/content/ui/overlay-geometry';
import type { StudyBinding } from '../../src/content/ui/study';

const study: StudyBinding = {
  statusOf: () => 'new',
  detailOf: () => ({ status: 'new' }) as never,
  setStatus: () => {},
  inAnki: () => false,
  userStatusOf: () => undefined,
};

const CUE = { id: 'c1', text: 'the quick fox jumps', start: 0, end: 5000, language: 'en' };

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

function renderOverlay(overrides: Record<string, unknown> = {}) {
  return render(
    <div data-popover-boundary style={{ height: 360 }}>
      <SubtitleOverlay
        subtitleStyles={{
          keepNativeLineBreaks: false, fontSize: 20, color: '#fff',
          backgroundColor: '#000000', backgroundOpacity: 60,
          position: 'bottom', verticalOffset: 85, fontWeight: 500,
        } as never}
        cue={CUE}
        altCue={null}
        mode="learning"
        saveRequestKey={null}
        onSaveCard={async () => ({ ok: true })}
        onTokenHoverChange={() => {}}
        initialSavedWords={new Set()}
        playing={false}
        study={study}
        platform="netflix"
        barHeightPx={98}
        {...overrides}
      />
    </div>,
  );
}

const layer = () => document.querySelector<HTMLElement>('[data-kvl-caption-layer]')!;

describe('R4A.1 Bloque C — geometría estable de subtítulos', () => {
  it('safe bottom is constant per platform geometry, not visibility or capture', () => {
    expect(isLowerCaptionZone({ position: 'bottom', verticalOffset: 85 })).toBe(true);
    expect(isLowerCaptionZone({ position: 'middle', verticalOffset: 50 })).toBe(false);
    expect(isLowerCaptionZone({ position: 'top', verticalOffset: 15 })).toBe(false);
    expect(isLowerCaptionZone({ position: 'bottom', verticalOffset: 15 })).toBe(false);
    expect(isLowerCaptionZone({})).toBe(true);
    expect(captionSafeBottomPx({ platform: 'netflix', barHeightPx: 90 })).toBe(90 + CAPTION_BAR_CLEARANCE_PX);
    expect(captionSafeBottomPx({ platform: 'netflix', barHeightPx: 0 })).toBe(OWNED_BAR_NOMINAL_HEIGHT_PX + CAPTION_BAR_CLEARANCE_PX);
    expect(captionSafeBottomPx({ platform: 'youtube' })).toBe(NATIVE_CONTROLS_SAFE_BOTTOM_PX.youtube);
    expect(captionSafeBottomPx({ platform: 'generic', position: 'bottom' })).toBe(0);
  });

  it.each([
    ['learning', 'visible'],
    ['learning', 'blur'],
    ['learning', 'hidden'],
    ['reading', 'visible'],
    ['reading', 'blur'],
    ['reading', 'hidden'],
  ])('keeps bottom anchored across %s / translation=%s and visibility toggles', (mode, translation) => {
    const { rerender } = renderOverlay({ mode });
    const bottom = layer().style.bottom;
    expect(bottom).toBe('110px');
    expect(layer().style.top).toBe('');
    expect(layer().style.transform).toBe('');
    expect(layer().getAttribute('data-kvl-caption-anchor')).toBe('bottom');

    // Simulate controls hidden → shown → hidden (transient barHeight 0/98).
    for (const barHeightPx of [0, 98, 0]) {
      rerender(
        <div data-popover-boundary style={{ height: 360 }}>
          <SubtitleOverlay
            subtitleStyles={{
              keepNativeLineBreaks: false, fontSize: 20, color: '#fff',
              backgroundColor: '#000000', backgroundOpacity: 60,
              position: 'bottom', verticalOffset: 85, fontWeight: 500,
            } as never}
            cue={CUE}
            altCue={null}
            mode={mode as never}
            peek={false}
            saveRequestKey={null}
            onSaveCard={async () => ({ ok: true })}
            onTokenHoverChange={() => {}}
            initialSavedWords={new Set()}
            playing={translation === 'visible'}
            study={study}
            platform="netflix"
            barHeightPx={barHeightPx}
            capturing={false}
          />
        </div>,
      );
      expect(layer().style.bottom).toBe(bottom);
    }
  });

  it('R4A.3: controls show/hide keeps 0px jump at 70/80/85/90 and lower offsets move monotonically', () => {
    const stylesFor = (verticalOffset: number) => ({
      keepNativeLineBreaks: false, fontSize: 20, color: '#fff',
      backgroundColor: '#000000', backgroundOpacity: 60,
      position: 'bottom', verticalOffset, fontWeight: 500,
    }) as never;
    for (const offset of [70, 80, 85, 90]) {
      const view = renderOverlay({ subtitleStyles: stylesFor(offset), platform: 'netflix', barHeightPx: 98 });
      const shown = layer().style.bottom;
      expect(shown, `offset ${offset}`).toBe(captionBottomCss(110, offset));
      expect(layer().getAttribute('data-kvl-caption-anchor')).toBe('bottom');
      view.rerender(
        <div data-popover-boundary style={{ height: 360 }}>
          <SubtitleOverlay
            subtitleStyles={stylesFor(offset)}
            cue={CUE} altCue={null} mode="learning" saveRequestKey={null}
            onSaveCard={async () => ({ ok: true })} onTokenHoverChange={() => {}}
            initialSavedWords={new Set()} playing={false} study={study}
            platform="netflix" barHeightPx={0}
          />
        </div>,
      );
      expect(layer().style.bottom, `offset ${offset} while controls hidden`).toBe(shown);
      view.unmount();
    }
    // 70% > 78% > 85% bottom (strictly higher plate at lower offset).
    const at70 = captionBottomPxAtHeight(110, 70, 720);
    const at78 = captionBottomPxAtHeight(110, 78, 720);
    const at85 = captionBottomPxAtHeight(110, 85, 720);
    expect(at70).toBeGreaterThan(at78);
    expect(at78).toBeGreaterThan(at85);
    expect(at85).toBe(110);
    expect(captionBottomPxAtHeight(110, 90, 720)).toBe(110);
    // 65↔66 stays in the same lower branch and moves by one slider step (1%).
    expect(isLowerCaptionZone({ position: 'middle', verticalOffset: 65 })).toBe(true);
    expect(isLowerCaptionZone({ position: 'middle', verticalOffset: 66 })).toBe(true);
    const at65 = captionBottomPxAtHeight(110, 65, 720);
    const at66 = captionBottomPxAtHeight(110, 66, 720);
    expect(at65 - at66).toBeCloseTo(7.2, 5);
    expect(captionBottomCss(110, 85)).toBe('110px');
    expect(captionBottomCss(110, 70)).toBe('calc(110px + 15%)');
    expect(captionBottomCss(110, 90)).toBe('110px');
    // Default 85% rests on the safe floor above the 98px bar + 12px clearance.
    const safeDefault = captionSafeBottomPx({ platform: 'netflix', barHeightPx: 98, position: 'bottom', verticalOffset: 85 });
    expect(safeDefault).toBeGreaterThanOrEqual(OWNED_BAR_NOMINAL_HEIGHT_PX + CAPTION_BAR_CLEARANCE_PX);
  });

  it('native platforms use a constant reserve and top/middle/custom stay centered without jump', () => {
    const { rerender } = renderOverlay({ platform: 'youtube', barHeightPx: 0 });
    expect(layer().style.bottom).toBe(`${NATIVE_CONTROLS_SAFE_BOTTOM_PX.youtube}px`);
    rerender(
      <div data-popover-boundary style={{ height: 360 }}>
        <SubtitleOverlay
          subtitleStyles={{ keepNativeLineBreaks: false, fontSize: 20, color: '#fff', backgroundColor: '#000', backgroundOpacity: 60, position: 'bottom', verticalOffset: 85, fontWeight: 500 } as never}
          cue={CUE} altCue={null} mode="learning" saveRequestKey={null}
          onSaveCard={async () => ({ ok: true })} onTokenHoverChange={() => {}}
          initialSavedWords={new Set()} playing={false} study={study}
          platform="youtube" barHeightPx={98}
        />
      </div>,
    );
    expect(layer().style.bottom).toBe(`${NATIVE_CONTROLS_SAFE_BOTTOM_PX.youtube}px`);

    rerender(
      <div data-popover-boundary style={{ height: 360 }}>
        <SubtitleOverlay
          subtitleStyles={{ keepNativeLineBreaks: false, fontSize: 20, color: '#fff', backgroundColor: '#000', backgroundOpacity: 60, position: 'middle', verticalOffset: 50, fontWeight: 500 } as never}
          cue={CUE} altCue={null} mode="learning" saveRequestKey={null}
          onSaveCard={async () => ({ ok: true })} onTokenHoverChange={() => {}}
          initialSavedWords={new Set()} playing={false} study={study}
          platform="netflix" barHeightPx={98}
        />
      </div>,
    );
    expect(layer().style.top).toBe('50%');
    expect(layer().style.bottom).toBe('');
    expect(layer().style.transform).toBe('translateY(-50%)');
    expect(layer().getAttribute('data-kvl-caption-anchor')).toBe('center');
  });
});
