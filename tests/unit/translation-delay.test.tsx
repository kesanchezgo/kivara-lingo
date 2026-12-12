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
import { cueTranslationText, prefetchWindowStart, warmCueTranslation } from '../../src/content/ui/cue-lines';
import { App } from '../../src/content/ui/App';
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

  it('paints a LONG wrapped cue from ONE prefetched unit in the first commit', () => {
    showTranslation();
    const line1 = 'This is the first half of a long subtitle line the platform wrapped';
    const line2 = 'and this is the second half, split by a hard line break';
    // ONE unit per cue — the prototype's `Cue.native` is a single string, and
    // the cache key collapses the wrap identically on both sides, so the warmer
    // and the plate name the same text.
    rememberTranslation(`${line1} ${line2}`, 'en', 'es', { ok: true, translatedText: 'Una sola frase traducida' } as never);
    sendMessage.mockImplementation(() => new Promise(() => {}));

    render(overlay({ id: 'c0', text: `${line1}\n${line2}` }));
    // No waitFor: the translation is in the FIRST painted frame.
    expect(dual()?.textContent).toContain('Una sola frase traducida');
    expect(dualPending()).toBe(false);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('holds ONE reserved paragraph while a wrapped cue translates, and asks the provider ONCE', async () => {
    showTranslation();
    const line1 = 'A long first subtitle line that goes on and on and on';
    const line2 = 'and a second long line underneath it, before the answer lands';
    let resolve!: (value: unknown) => void;
    sendMessage.mockImplementation(() => new Promise((res) => { resolve = res; }));

    render(overlay({ id: 'c0', text: `${line1}\n${line2}` }));
    const plate = document.querySelector<HTMLElement>('[data-kivara-caption-box]');
    const primaryBefore = plate?.querySelector<HTMLElement>(':scope > span')?.textContent;
    const row = dual()!;
    expect(row.hasAttribute('data-kivara-dual-pending')).toBe(true);
    // ONE block inside the row — the mock's shape. The platform's caption wrap
    // is the platform's: frozen into the translation it produced a two-row
    // second line under a one-row primary (the owner's report).
    const blocks = () => row.querySelectorAll(':scope > span').length;
    expect(blocks(), 'one paragraph, never one per caption line').toBe(1);
    expect((row.textContent ?? '').trim()).toBe('');
    // And ONE provider round trip for the whole cue, not one per caption line:
    // per-line requests also made the second row land a full latency late.
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect((sendMessage.mock.calls[0]?.[1] as { text?: string })?.text)
      .toBe(`${line1} ${line2}`);
    expect(plate?.querySelector(':scope > span')?.textContent, 'primary line untouched while in flight').toBe(primaryBefore);

    await act(async () => {
      resolve({ ok: true, translatedText: 'Toda la frase traducida de una vez' });
      await Promise.resolve();
    });
    // The row is re-keyed on its own text (the prototype replays `kvl-cue-fade`
    // for the translation), so the node captured BEFORE the answer is gone: read
    // the live one.
    expect(dual()?.textContent).toContain('Toda la frase traducida de una vez');
    expect(dual()?.hasAttribute('data-kivara-dual-pending')).toBe(false);
    expect(blocks()).toBe(1);
    expect(plate?.querySelector(':scope > span')?.textContent, 'the primary line never moves').toBe(primaryBefore);
  });

  it('reads a cue as ONE unit — the old per-line keys no longer answer it', () => {
    const text = 'First long line here\nSecond long line there';
    expect(cueTranslationText(text)).toBe('First long line here Second long line there');
    // The stale per-line entries a previous build wrote cannot paint a broken
    // two-row translation any more: the plate reads the cue's own text.
    rememberTranslation('First long line here', 'en', 'es', { ok: true, translatedText: 'primera' } as never);
    rememberTranslation('Second long line there', 'en', 'es', { ok: true, translatedText: 'segunda' } as never);
    expect(readTranslation(cueTranslationText(text), 'en', 'es')).toBeNull();
    rememberTranslation(cueTranslationText(text), 'en', 'es', { ok: true, translatedText: 'junta' } as never);
    expect(readTranslation(cueTranslationText(text), 'en', 'es')).toBe('junta');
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

/**
 * The three failures the on-screen-plus-prefetch fix pins down: the request has
 * to be OUT the moment a cue arrives (not one post-commit effect late), the
 * prefetch window has to COVER the cue on screen, and both must derive the very
 * same per-line key so a prefetched answer is the one the plate reads.
 */
describe('dual caption: the visible cue is warmed, and early', () => {
  it('starts ONE provider request the moment the cue arrives, for the whole cue', () => {
    // `start` is the provider call the App wires to the bridge. A never-settling
    // promise models a request still in flight when the plate mounts.
    // The mock takes the TEXT the bridge would receive, so the assertions on
    // `mock.calls[0]` below type-check (a 0-arg mock has an empty tuple).
    const start = vi.fn((_line?: string) => new Promise(() => {}));
    // Cue ARRIVAL fires this — synchronously, before any post-commit effect.
    warmCueTranslation('Line one here\nLine two here', 'en', 'es', start as unknown as (line: string) => Promise<unknown>);
    // ONE unit per cue (the prototype's `Cue.native` is a single string):
    // asking per caption line froze the platform's wrap into the translation and
    // doubled the round trips, so the second row landed a latency late.
    expect(start, 'the whole cue, requested once, at arrival').toHaveBeenCalledTimes(1);
    expect(start.mock.calls.map((call) => call[0])).toEqual(['Line one here Line two here']);

    // The plate's own request for the SAME text joins the in-flight one: a
    // second provider round trip is never started (coalesced, not duplicated).
    const plate = coalesceTranslation('Line one here Line two here', 'en', 'es', () => start('Line one here Line two here'));
    expect(start, 'the plate request coalesces with the arrival request').toHaveBeenCalledTimes(1);
    void plate;
  });

  it('skips a line already answered by the rail without a second request', () => {
    rememberTranslation('Warm line', 'en', 'es', { ok: true, translatedText: 'Caliente' } as never);
    // The mock takes the LINE the bridge would receive, so the assertions on
    // `mock.calls[0]` below type-check (a 0-arg mock has an empty tuple).
    const start = vi.fn((_line?: string) => new Promise(() => {}));
    warmCueTranslation('Warm line', 'en', 'es', start as unknown as (line: string) => Promise<unknown>);
    expect(start).not.toHaveBeenCalled();
  });

  it('the prefetch window includes the cue ON SCREEN', () => {
    const cues = [
      { start: 0, end: 1000 },
      { start: 1000, end: 2000 },
      { start: 2000, end: 3000 },
    ];
    // Anchored on the active cue's START (the active-cue path).
    expect(prefetchWindowStart(cues, 0)).toBe(0);
    expect(prefetchWindowStart(cues, 1000)).toBe(1);
    // Anchored mid-cue (a SEEK destination): the CONTAINING cue wins, so the
    // window is resolved from the new time, not the cue being left.
    expect(prefetchWindowStart(cues, 1500)).toBe(1);
    // The window slice therefore STARTS at the on-screen cue.
    const anchor = prefetchWindowStart(cues, 1500);
    expect(cues.slice(anchor, anchor + 7)[0]).toEqual(cues[1]);

    // Past the end there is nothing to warm.
    expect(prefetchWindowStart(cues, 9000)).toBe(-1);
  });

  it('prefetch and plate derive IDENTICAL keys for the same cue', async () => {
    const text = 'The first member line\nand the second member line';
    const start = vi.fn(async (_line?: string) => ({ ok: true, translatedText: 'x' }));
    warmCueTranslation(text, 'en', 'es', start as unknown as (line: string) => Promise<unknown>);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    // ONE unit, and the very text the plate reads during render — never a
    // per-caption-line key the plate would not look up (the two-row bug) nor a
    // joined blob under a different key.
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0]?.[0]).toBe('The first member line and the second member line');
    const plateKey = cueTranslationText(text);
    expect(plateKey).toBe('The first member line and the second member line');
    expect(readTranslation(plateKey, 'en', 'es'), 'the key the plate reads').not.toBeNull();
  });

  it('App fires the TRANSLATE from the cue-change callback, not from a post-commit effect', () => {
    useKivaraStore.setState({
      enabled: true,
      panelOpen: false,
      isPopupMode: false,
      study: { ...useKivaraStore.getState().study, translation: 'visible' },
      translate: { ...useKivaraStore.getState().translate, targetLanguage: 'es' },
    });
    const callbacks: Array<(cues: unknown[]) => void> = [];
    const adapter = {
      platform: 'netflix',
      hideNativeSubtitles: () => {},
      showNativeSubtitles: () => {},
      onCueChange: (cb: (cues: unknown[]) => void) => {
        callbacks.push(cb);
        return () => {};
      },
      getCurrentTime: () => 0,
      playback: null,
    } as unknown as Parameters<typeof App>[0]['adapter'];
    const overlay = document.createElement('div');
    document.body.append(overlay);
    render(
      <App
        adapter={adapter}
        videoElement={document.createElement('video')}
        videoOverlayRoot={overlay}
      />,
    );
    expect(callbacks.length, 'the adapter registered its cue listener').toBeGreaterThan(0);
    // Nothing on screen yet: no cue, so no request has fired. The provider call
    // stays in flight for the plate to join.
    sendMessage.mockClear();
    sendMessage.mockImplementation(() => new Promise(() => {}));
    let translate: unknown[] | undefined;
    act(() => {
      callbacks[callbacks.length - 1]([
        { id: 'c1', text: 'A brand new line', start: 0, end: 1000, language: 'en' },
      ]);
      // Asserted INSIDE the callback's own synchronous body: the request is out
      // the instant the cue arrives, a commit before the plate's post-commit
      // effect would have asked.
      translate = sendMessage.mock.calls.find((call) => call[0] === 'TRANSLATE');
    });
    expect(translate, 'a TRANSLATE was requested at cue arrival').toBeTruthy();
    expect((translate?.[1] as { text: string }).text).toBe('A brand new line');
    // And the plate's own request for the same line coalesced with it: one
    // provider round trip, never two.
    expect(sendMessage.mock.calls.filter((call) => call[0] === 'TRANSLATE')).toHaveLength(1);
    overlay.remove();
  });
});
