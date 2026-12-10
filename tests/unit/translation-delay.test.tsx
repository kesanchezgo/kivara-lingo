/**
 * The secondary caption is data of the cue in the prototype (`Cue.native`), so
 * both lines are born in the same commit. In the app the fallback line is an
 * async TRANSLATE, which must never make the plate look half-painted:
 *
 *  - a cue App prefetched (or seen before) has both lines on the FIRST frame,
 *    read from the cache DURING RENDER (not one effect-commit late);
 *  - while a request is in flight the plate still OWES the row, so it holds a
 *    blank one and the answer changes text, never the layout;
 *  - a slow answer can never land under a LATER cue's primary line.
 */
import { act, cleanup, render } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const sendMessage = vi.fn();
vi.mock('webext-bridge/content-script', () => ({ sendMessage: (...args: unknown[]) => sendMessage(...args) }));

import { SubtitleOverlay } from '../../src/content/ui/SubtitleOverlay';
import { clearTranslationCache, rememberTranslation } from '../../src/content/ui/translation-cache';
import { useKivaraStore } from '../../src/shared/use-kivara-store';

afterEach(() => {
  cleanup();
  sendMessage.mockReset();
  clearTranslationCache();
});

const styles = {
  keepNativeLineBreaks: false,
  keepNativeAlignment: false,
  fontSize: 20,
  color: '#fff',
  bgOpacity: 0.7,
  position: 'bottom',
  fontWeight: 500,
} as never;

const study = {
  statusOf: () => 'known' as const,
  detailOf: () => ({ status: 'known', source: 'estimated' } as never),
  setStatus: () => {},
  inAnki: () => false,
  userStatusOf: () => undefined,
} as never;

function props(cue: { id: string; text: string }) {
  return {
    subtitleStyles: styles,
    cue: { ...cue, start: 0, end: 3000, language: 'en' },
    altCue: null,
    mode: 'learning' as const,
    saveRequestKey: 0,
    onSaveCard: vi.fn(async () => ({ ok: true, noteId: 1 })),
    onTokenHoverChange: () => {},
    initialSavedWords: new Set<string>(),
    study,
  } as unknown as Parameters<typeof SubtitleOverlay>[0];
}

function overlay(cue: { id: string; text: string }) {
  return (
    <div data-popover-boundary>
      <SubtitleOverlay {...props(cue)} />
    </div>
  );
}

function showTranslation(): void {
  useKivaraStore.setState({
    study: { ...useKivaraStore.getState().study, translation: 'visible' },
    translate: { ...useKivaraStore.getState().translate, targetLanguage: 'es' },
  });
}

const dual = () => document.querySelector<HTMLElement>('[data-kivara-dual]');
const dualPending = () => dual()?.hasAttribute('data-kivara-dual-pending') ?? false;

describe('dual caption timing', () => {
  it('paints a prefetched translation on the first frame without a round trip', () => {
    showTranslation();
    rememberTranslation('Primary line', 'en', 'es', {
      ok: true,
      translatedText: 'Línea secundaria',
    } as never);
    sendMessage.mockImplementation(() => new Promise(() => {}));

    render(overlay({ id: 'c0', text: 'Primary line' }));
    // No waitFor: the prefetched line must be in the FIRST painted frame.
    expect(dual()?.textContent).toContain('Línea secundaria');
    expect(dualPending()).toBe(false);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('reads the cache during render — the row exists before any passive effect runs', () => {
    showTranslation();
    rememberTranslation('Primary line', 'en', 'es', {
      ok: true,
      translatedText: 'Línea secundaria',
    } as never);
    sendMessage.mockImplementation(() => new Promise(() => {}));

    // Bypass RTL's act() (which flushes effects): a raw synchronous commit
    // isolates what RENDER produced. The old code filled the row from a
    // useEffect, so this DOM was empty here.
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    flushSync(() => {
      root.render(<div data-popover-boundary><SubtitleOverlay {...props({ id: 'c0', text: 'Primary line' })} /></div>);
    });
    const line = container.querySelector<HTMLElement>('[data-kivara-dual]');
    expect(line?.textContent).toContain('Línea secundaria');
    act(() => root.unmount());
    container.remove();
  });

  it('holds a blank row while the MT is in flight so the plate never half-paints', () => {
    showTranslation();
    sendMessage.mockImplementation(() => new Promise(() => {}));

    render(overlay({ id: 'c0', text: 'Cold line' }));
    const line = dual();
    // The row is present (reserved) even though the answer has not landed...
    expect(line).not.toBeNull();
    expect(dualPending()).toBe(true);
    // ...blank (a single line-height placeholder), and the primary is there.
    expect((line?.textContent ?? '').trim()).toBe('');
    expect(document.querySelector('[data-kivara-caption-box]')?.textContent).toContain('Cold line');
    expect(sendMessage).toHaveBeenCalled();
  });

  it('never shows the previous cue translation under a new primary line', () => {
    showTranslation();
    rememberTranslation('First cue', 'en', 'es', {
      ok: true,
      translatedText: 'Primer subtítulo',
    } as never);
    sendMessage.mockImplementation(() => new Promise(() => {}));

    const view = render(overlay({ id: 'c0', text: 'First cue' }));
    expect(dual()?.textContent).toContain('Primer subtítulo');

    vi.mocked(sendMessage).mockClear();
    view.rerender(overlay({ id: 'c1', text: 'Second cue' }));
    // The stale pair is gone: no 'Primer subtítulo' under the new source line.
    expect(dual()?.textContent ?? '').not.toContain('Primer subtítulo');
    expect(document.querySelector('[data-kivara-caption-box]')?.textContent).toContain('Second cue');
    // It is the reserved (pending) row, not a vanished second line.
    expect(dualPending()).toBe(true);
  });

  it('swaps the reserved row for the answer when the MT resolves', async () => {
    showTranslation();
    let resolve!: (value: unknown) => void;
    sendMessage.mockImplementation(() => new Promise((res) => { resolve = res; }));

    render(overlay({ id: 'c0', text: 'Cold line' }));
    expect(dualPending()).toBe(true);

    await act(async () => {
      resolve({ ok: true, translatedText: 'Línea traducida' });
      await Promise.resolve();
    });
    expect(dual()?.textContent).toContain('Línea traducida');
    expect(dualPending()).toBe(false);
  });
});
