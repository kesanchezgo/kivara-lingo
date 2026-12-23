/**
 * PR #171 · the lift, RED-first.
 *
 * CI caught it: `measureLift` read `document.getElementById(...)?.shadowRoot`,
 * which is ALWAYS null because both hosts attach `mode: 'closed'` — so the host
 * height came back 0 and every caption box was measured against nothing (the
 * card never published a usable box: `boxesOf(...).card === null`).
 *
 * And the first cue of an episode arrives while the tray has ALREADY reported a
 * height: the component returns `null` with `cue === null`, the layer mounts
 * later, and with `barHeightPx` unchanged the lift effect never ran again — the
 * plate stayed at 0 and sat UNDER the tray (z-20 over z-10).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { SubtitleOverlay } from '../../src/content/ui/SubtitleOverlay';
import { __registerShadowRootForTests } from '../../src/content/shadow-host';
import type { StudyBinding } from '../../src/content/ui/study';

const study: StudyBinding = {
  statusOf: () => 'new',
  detailOf: () => ({ status: 'new' }) as never,
  setStatus: () => {},
  inAnki: () => false,
  userStatusOf: () => undefined,
};

const CUE = { id: 'c1', text: 'the quick fox jumps', start: 0, end: 3000, language: 'en' };

beforeEach(() => {
  // happy-dom does no layout: the plate needs a real height (in layout px, the
  // unit `measureLift` reads) or the lift is legitimately 0.
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute('data-kivara-caption-box') ? 40 : 0;
  });
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

/**
 * The production shape: the overlay lives INSIDE the video host's CLOSED root,
 * so `host.shadowRoot` is null to every page-side reader — the registry the
 * mount path writes is the only handle. That is the difference the CI failure
 * was made of.
 */
function closedHost() {
  const host = document.createElement('div');
  host.id = 'kivara-lingo-video-host';
  const root = host.attachShadow({ mode: 'closed' });
  __registerShadowRootForTests(host, root);
  document.body.appendChild(host);
  const boundary = document.createElement('div');
  boundary.setAttribute('data-popover-boundary', '');
  boundary.style.height = '360px';
  root.appendChild(boundary);
  return boundary;
}

const overlay = (cue: typeof CUE | null, barHeightPx: number, platform?: string, capturing = false) => (
  <SubtitleOverlay
    subtitleStyles={{ keepNativeLineBreaks: false } as never}
    cue={cue}
    altCue={null}
    mode="learning"
    saveRequestKey={null}
    onSaveCard={async () => ({ ok: true })}
    onTokenHoverChange={() => {}}
    initialSavedWords={new Set()}
    playing={false}
    study={study}
    barHeightPx={barHeightPx}
    platform={platform}
    capturing={capturing}
  />
);

/** The layer, wherever it ended up (inside the closed root in production). */
const layerIn = (root: ParentNode) => root.querySelector<HTMLElement>('[data-kvl-caption-layer]');
const liftOf = (el: HTMLElement | null) => Number(el?.getAttribute('data-kvl-lift') ?? 0);

describe('PR #171 · the caption lifts when the first cue arrives', () => {
  it('goes from no layer (lift 0) to a real lift once the cue mounts', async () => {
    const boundary = closedHost();
    const { rerender } = render(overlay(null, 98, 'netflix'), { container: boundary });
    // No cue: the overlay renders nothing, so there is no layer to lift.
    expect(layerIn(boundary), 'and nothing to measure').toBeNull();

    await act(async () => {
      rerender(overlay(CUE, 98, 'netflix'));
    });
    await act(async () => { await Promise.resolve(); });

    const layer = layerIn(boundary);
    expect(layer, 'the layer is mounted').not.toBeNull();
    expect(liftOf(layer), 'and the plate is lifted clear of the chrome').toBeGreaterThan(0);
  });

  it('keeps the plate anchored when transient controls visibility reports 0 height', async () => {
    // The caption's vertical anchor is the constant safe zone, not the bar's
    // transient visibility: a 98px measured bar keeps the same bottom edge
    // when a hide/capture transition reports height 0.
    const boundary = closedHost();
    const { rerender } = render(overlay(CUE, 98, 'netflix'), { container: boundary });
    await act(async () => { await Promise.resolve(); });
    const first = liftOf(layerIn(boundary));
    expect(first).toBe(98 + 12);
    const bottom = layerIn(boundary)?.style.bottom;
    expect(bottom).toBe('110px');

    await act(async () => { rerender(overlay(CUE, 0, 'netflix')); });
    await act(async () => { await Promise.resolve(); });
    expect(liftOf(layerIn(boundary)), 'zero-height transient keeps the constant anchor').toBe(first);
    expect(layerIn(boundary)?.style.bottom).toBe(bottom);

    await act(async () => { rerender(overlay(CUE, 0, 'netflix', true)); });
    await act(async () => { await Promise.resolve(); });
    expect(liftOf(layerIn(boundary)), 'clean capture keeps the same position').toBe(first);
    expect(layerIn(boundary)?.style.bottom).toBe(bottom);
  });
});
