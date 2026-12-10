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
import { clearTranslationCache, coalesceTranslation, readTranslation, rememberTranslation } from '../../src/content/ui/translation-cache';
import { cueTranslationLines } from '../../src/content/ui/cue-lines';
import { cueLineSpans } from '../../src/content/ui/save-request';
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

  it('paints a LONG two-line cue prefetched PER LINE in the first commit', () => {
    showTranslation();
    const line1 = 'This is the first half of a long subtitle line the platform wrapped';
    const line2 = 'and this is the second half, split by a hard line break';
    // The prefetch stores one entry per member line (the keys the overlay
    // reads). The old code stored the JOINED text under one key, so a wrapped
    // cue missed the cache entirely and the row landed a round trip late.
    rememberTranslation(line1, 'en', 'es', { ok: true, translatedText: 'Primera mitad' } as never);
    rememberTranslation(line2, 'en', 'es', { ok: true, translatedText: 'Segunda mitad' } as never);
    sendMessage.mockImplementation(() => new Promise(() => {}));

    render(overlay({ id: 'c0', text: `${line1}\n${line2}` }));
    // No waitFor: both translated lines must be in the FIRST painted frame.
    expect(dual()?.textContent).toContain('Primera mitad');
    expect(dual()?.textContent).toContain('Segunda mitad');
    expect(dualPending()).toBe(false);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('holds one reserved block PER LINE while a LONG cue translates, so height never changes', async () => {
    showTranslation();
    const line1 = 'A long first subtitle line that goes on and on and on';
    const line2 = 'and a second long line underneath it, before the answer lands';
    const resolvers: Array<(value: unknown) => void> = [];
    sendMessage.mockImplementation(() => new Promise((res) => { resolvers.push(res); }));

    render(overlay({ id: 'c0', text: `${line1}\n${line2}` }));
    const plate = document.querySelector<HTMLElement>('[data-kivara-caption-box]');
    const primaryBefore = plate?.querySelector<HTMLElement>(':scope > span')?.textContent;
    const row = dual()!;
    expect(row.hasAttribute('data-kivara-dual-pending')).toBe(true);
    // The plate reserves ONE block per owed line up front: a two-line answer
    // cannot grow the row when it lands.
    const blocks = () => row.querySelectorAll(':scope > span.block').length;
    const before = blocks();
    expect(before, 'one block per member line, reserved up front').toBe(2);
    for (const block of Array.from(row.querySelectorAll(':scope > span.block'))) {
      expect((block.textContent ?? '').trim()).toBe('');
    }
    expect(plate?.querySelector(':scope > span')?.textContent, 'primary line untouched while in flight').toBe(primaryBefore);

    await act(async () => {
      resolvers[0]?.({ ok: true, translatedText: 'Primera línea' });
      resolvers[1]?.({ ok: true, translatedText: 'Segunda línea' });
      await Promise.resolve();
    });
    expect(row.textContent).toContain('Primera línea');
    expect(row.textContent).toContain('Segunda línea');
    expect(row.hasAttribute('data-kivara-dual-pending')).toBe(false);
    // Same shaped row before and after: the reserved height was the answer's.
    expect(blocks()).toBe(before);
    expect(plate?.querySelector(':scope > span')?.textContent, 'the primary line never moves').toBe(primaryBefore);
  });

  it('splits a cue into the very keys the overlay reads (prefetch/read agreement)', () => {
    const text = 'First long line here\nSecond long line there';
    expect(cueTranslationLines(text)).toEqual(cueLineSpans(text).map((span) => span.text));
    // The bug, pinned: a JOINED-key entry does not satisfy the per-line reads.
    rememberTranslation('First long line here Second long line there', 'en', 'es', {
      ok: true,
      translatedText: 'junta',
    } as never);
    for (const unit of cueTranslationLines(text)) {
      expect(readTranslation(unit, 'en', 'es'), `missing per-line key for ${JSON.stringify(unit)}`).toBeNull();
    }
  });

  it('shares ONE in-flight TRANSLATE between the plate, the prefetch and the rail', async () => {
    let resolve!: (value: unknown) => void;
    sendMessage.mockImplementation(() => new Promise((res) => { resolve = res; }));
    const start = () =>
      sendMessage('TRANSLATE', { text: 'Shared line', sourceLang: 'en', targetLang: 'es' }, 'background');
    const plate = coalesceTranslation('Shared line', 'en', 'es', start);
    const prefetch = coalesceTranslation('Shared line', 'en', 'es', start);
    const rail = coalesceTranslation('Shared line', 'en', 'es', start);
    // Three callers, one provider round trip.
    expect(sendMessage).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolve({ ok: true, translatedText: 'Línea compartida' });
      await Promise.resolve();
    });
    await expect(plate).resolves.toEqual({ ok: true, translatedText: 'Línea compartida' });
    await expect(prefetch).resolves.toEqual({ ok: true, translatedText: 'Línea compartida' });
    await expect(rail).resolves.toEqual({ ok: true, translatedText: 'Línea compartida' });
  });
});
