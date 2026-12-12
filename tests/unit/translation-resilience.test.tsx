/**
 * The dual caption's translation row must never be left blank, and a change of
 * the Visible / Blurred / Hidden preference must apply on the spot.
 *
 * The two owner-reported failures this file pins down:
 *
 *  • A) switching the mode sometimes did nothing live — the plate held an
 *    EMPTY answer tagged for the cue, and that stale empty tag SHADOWED the
 *    good value the rail/prefetch had since stored, so no re-render ever
 *    showed it.
 *  • B) the translation DISAPPEARED while "Visible", after interacting — an
 *    empty provider answer set the whole row's reservation (or left a phantom
 *    blank block in a multi-line cue) with no retry until the next cue.
 */
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const sendMessage = vi.fn();
vi.mock('webext-bridge/content-script', () => ({ sendMessage: (...args: unknown[]) => sendMessage(...args) }));

import { SubtitleOverlay } from '../../src/content/ui/SubtitleOverlay';
import { clearTranslationCache, readTranslation, rememberTranslation } from '../../src/content/ui/translation-cache';
import { useKivaraStore } from '../../src/shared/use-kivara-store';

afterEach(() => {
  cleanup();
  sendMessage.mockReset();
  clearTranslationCache();
  vi.useRealTimers();
  useKivaraStore.setState({
    study: { ...useKivaraStore.getState().study, translation: 'hidden', listenFirst: false },
    translate: { ...useKivaraStore.getState().translate, targetLanguage: 'es' },
  });
});

const styles = {
  keepNativeLineBreaks: true,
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
    cue: { ...cue, start: 0, end: 300000, language: 'en' },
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
  return (<div data-popover-boundary><SubtitleOverlay {...props(cue)} /></div>);
}

function setTranslation(mode: 'visible' | 'blur' | 'hidden'): void {
  useKivaraStore.setState({
    study: { ...useKivaraStore.getState().study, translation: mode },
    translate: { ...useKivaraStore.getState().translate, targetLanguage: 'es' },
  });
}

const dual = () => document.querySelector<HTMLElement>('[data-kivara-dual]');
const blocks = () => Array.from(dual()?.querySelectorAll(':scope > span.block') ?? []);
const pending = () => dual()?.hasAttribute('data-kivara-dual-pending') ?? false;

describe('dual caption: empty answers and late fills', () => {
  it('retries an empty answer once, then paints the good translation', async () => {
    setTranslation('visible');
    const resolvers: Array<(value: unknown) => void> = [];
    sendMessage.mockImplementation(() => new Promise((res) => { resolvers.push(res); }));

    render(overlay({ id: 'c0', text: 'Cold line' }));
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(pending()).toBe(true);

    // First answer is empty: the row stays reserved and the effect retries
    // ONCE with the same coalesced key.
    await act(async () => {
      resolvers[0]?.({ ok: true, translatedText: '' });
      await Promise.resolve();
    });
    expect(sendMessage).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolvers[1]?.({ ok: true, translatedText: 'Línea buena' });
      await Promise.resolve();
    });
    expect(dual()?.textContent).toContain('Línea buena');
    expect(pending()).toBe(false);
  });

  it('after a spent retry releases the row and keeps no phantom blank block', async () => {
    setTranslation('visible');
    const line1 = 'first member line here';
    const line2 = 'second member line here';
    const resolvers: Array<(value: unknown) => void> = [];
    sendMessage.mockImplementation(() => new Promise((res) => { resolvers.push(res); }));

    render(overlay({ id: 'c0', text: `${line1}\n${line2}` }));
    expect(sendMessage).toHaveBeenCalledTimes(2);
    await act(async () => {
      resolvers[0]?.({ ok: true, translatedText: 'primera' });
      resolvers[1]?.({ ok: true, translatedText: '' });
      await Promise.resolve();
    });
    // The failed line is retried once (its own line only — line 1 is cached).
    expect(sendMessage).toHaveBeenCalledTimes(3);
    await act(async () => {
      resolvers[2]?.({ ok: true, translatedText: '' }); // retry also empty
      await Promise.resolve();
    });
    // Reservation released: only the good line is painted, no blank block.
    expect(pending()).toBe(false);
    expect(blocks()).toHaveLength(1);
    expect(dual()?.textContent).toContain('primera');
  });

  it('repaints when another caller (the rail) fills the on-screen line late', async () => {
    setTranslation('visible');
    // The plate's own request never settles (a slow provider)...
    sendMessage.mockImplementation(() => new Promise(() => {}));

    render(overlay({ id: 'c0', text: 'On screen line' }));
    expect(pending()).toBe(true);
    expect((dual()?.textContent ?? '').trim()).toBe('');

    // ...and the transcript rail lands the answer in the SHARED cache. No
    // rerender is invoked by the test: the plate must subscribe to the cache
    // version and repaint itself.
    act(() => {
      rememberTranslation('On screen line', 'en', 'es', { ok: true, translatedText: 'En pantalla' } as never);
    });
    expect(dual()?.textContent).toContain('En pantalla');
    expect(pending()).toBe(false);
  });

  it('a good translation survives on screen even if the plate answered empty first', async () => {
    setTranslation('visible');
    const resolvers: Array<(value: unknown) => void> = [];
    sendMessage.mockImplementation(() => new Promise((res) => { resolvers.push(res); }));

    const view = render(overlay({ id: 'c0', text: 'Cold line' }));
    await act(async () => {
      resolvers[0]?.({ ok: true, translatedText: '' });
      await Promise.resolve();
    });
    // The rail answers the same line while the plate's retry is in flight.
    act(() => {
      rememberTranslation('Cold line', 'en', 'es', { ok: true, translatedText: 'Buena' } as never);
    });
    expect(dual()?.textContent).toContain('Buena');
    view.rerender(overlay({ id: 'c0', text: 'Cold line' }));
    expect(dual()?.textContent).toContain('Buena');
  });

  it('a repeated-text cue still reserves its own row after the previous one was released', async () => {
    setTranslation('visible');
    const resolvers: Array<(value: unknown) => void> = [];
    sendMessage.mockImplementation(() => new Promise((res) => { resolvers.push(res); }));

    const view = render(overlay({ id: 'c0', text: 'Same line twice' }));
    await act(async () => {
      resolvers[0]?.({ ok: true, translatedText: '' });
      await Promise.resolve();
    });
    await act(async () => {
      resolvers[1]?.({ ok: true, translatedText: '' }); // retry spent → released
      await Promise.resolve();
    });
    // Released with nothing to paint: no row at all (never a blank one).
    expect(dual()).toBeNull();

    // A NEW cue with the SAME text is a new instance: it must reserve again.
    view.rerender(overlay({ id: 'c1', text: 'Same line twice' }));
    expect(dual()).not.toBeNull();
    expect(pending()).toBe(true);
  });
});

describe('dual caption: preference applies on the spot', () => {
  it('visible → blurred → hidden repaints in the same commit', () => {
    setTranslation('visible');
    rememberTranslation('Warm line', 'en', 'es', { ok: true, translatedText: 'Línea' } as never);
    sendMessage.mockImplementation(() => new Promise(() => {}));
    render(overlay({ id: 'c0', text: 'Warm line' }));

    expect(dual()?.textContent).toContain('Línea');
    expect(dual()?.style.filter ?? '').not.toContain('blur');

    act(() => setTranslation('blur'));
    // Blurred, not gone: the words are still rendered, only filtered.
    expect(dual()?.textContent).toContain('Línea');
    expect(dual()?.style.filter).toContain('blur');

    act(() => setTranslation('hidden'));
    expect(dual()).toBeNull();

    act(() => setTranslation('visible'));
    expect(dual()?.textContent).toContain('Línea');
  });
});

describe('translation cache: an empty answer settles nothing', () => {
  it('does not overwrite a good value with an empty one', () => {
    rememberTranslation('hola', 'en', 'es', { ok: true, translatedText: 'hello' } as never);
    expect(readTranslation('hola', 'en', 'es')).toBe('hello');
    rememberTranslation('hola', 'en', 'es', { ok: true, translatedText: '   ' } as never);
    rememberTranslation('hola', 'en', 'es', { ok: false, translatedText: 'nope' } as never);
    expect(readTranslation('hola', 'en', 'es')).toBe('hello');
  });

  it('leaves an empty key unresolved so a later caller can still request it', () => {
    rememberTranslation('adios', 'en', 'es', { ok: true, translatedText: '' } as never);
    expect(readTranslation('adios', 'en', 'es')).toBeNull();
  });
});

/**
 * The odd states the row must survive without a hole, a jump or a phantom
 * blank: a provider that is DOWN (rejects), a HIDDEN preference held open by
 * peek, and Listen-first (which blurs, never unmounts).
 */
describe('dual caption: transient failures retry with a growing backoff', () => {
  /**
   * A 429 (or a 5xx/timeout/rejected call) is TRANSIENT: the line is NOT
   * settled, the row stays reserved, and the plate retries on a growing
   * schedule (300/900/2000 ms) instead of the old "one retry then release at
   * 4 s" — which dropped the second caption on a provider hiccup.
   */
  it('a 429 does not settle the line and is retried with a growing backoff', async () => {
    vi.useFakeTimers();
    setTranslation('visible');
    sendMessage.mockImplementation(() => Promise.resolve({ ok: false, error: '429', transient: true } as never));

    render(overlay({ id: 'c0', text: 'Cold line' }));
    expect(sendMessage).toHaveBeenCalledTimes(1);

    // Let the first (transient) answer settle: still reserved, NOT released.
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(pending(), 'a transient 429 keeps the row reserved').toBe(true);

    // 300 ms later the second attempt is out.
    await act(async () => { vi.advanceTimersByTime(300); await Promise.resolve(); await Promise.resolve(); });
    expect(sendMessage.mock.calls.length, 'retried after 300 ms').toBe(2);
    expect(pending()).toBe(true);

    // 900 ms later the third.
    await act(async () => { vi.advanceTimersByTime(900); await Promise.resolve(); await Promise.resolve(); });
    expect(sendMessage.mock.calls.length, 'retried after 900 ms').toBe(3);
    expect(pending()).toBe(true);

    // 2000 ms later the fourth.
    await act(async () => { vi.advanceTimersByTime(2000); await Promise.resolve(); await Promise.resolve(); });
    expect(sendMessage.mock.calls.length, 'retried after 2000 ms').toBe(4);

    // Only once the schedule is spent does the row let go — never a hole first.
    await act(async () => { vi.advanceTimersByTime(2000); await Promise.resolve(); });
    expect(pending(), 'released only after the backoff is spent').toBe(false);
    expect(dual()).toBeNull();
  });

  it('a TRANSIENT failure that recovers paints the line without ever releasing it', async () => {
    vi.useFakeTimers();
    setTranslation('visible');
    let call = 0;
    sendMessage.mockImplementation(() =>
      Promise.resolve(
        (call += 1) === 1
          ? ({ ok: false, error: '503', transient: true } as never)
          : ({ ok: true, translatedText: 'Recuperada' } as never),
      ),
    );
    render(overlay({ id: 'c0', text: 'Cold line' }));

    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(pending()).toBe(true);
    // The row never blinked away: it goes straight from reserved to filled.
    await act(async () => { vi.advanceTimersByTime(300); await Promise.resolve(); await Promise.resolve(); });
    expect(dual()?.textContent).toContain('Recuperada');
    expect(pending()).toBe(false);
  });

  it('a rejected call is transient: the row is held through the backoff, then released', async () => {
    vi.useFakeTimers();
    setTranslation('visible');
    sendMessage.mockImplementation(() => Promise.reject(new Error('provider down')));
    render(overlay({ id: 'c0', text: 'Down line' }));

    await act(async () => {
      for (let i = 0; i < 8; i += 1) await Promise.resolve();
    });
    // A rejected request is a transient network failure: the row is still owed.
    expect(sendMessage.mock.calls.length, 'the provider was asked').toBeGreaterThanOrEqual(1);
    expect(pending(), 'a rejected call does not drop the row').toBe(true);

    // Walk the whole backoff; only then is the row released.
    for (const delay of [300, 900, 2000, 2000]) {
      await act(async () => { vi.advanceTimersByTime(delay); await Promise.resolve(); await Promise.resolve(); });
    }
    expect(pending()).toBe(false);
    expect(dual()).toBeNull();
  });
});

describe('dual caption: no holes in the odd states', () => {

  it('peek reveals a hidden translation row in place, never blurred', () => {
    setTranslation('hidden');
    rememberTranslation('Peek line', 'en', 'es', { ok: true, translatedText: 'Espiado' } as never);
    sendMessage.mockImplementation(() => new Promise(() => {}));
    render(
      <div data-popover-boundary>
        <SubtitleOverlay {...props({ id: 'c0', text: 'Peek line' })} peek />
      </div>,
    );
    expect(dual()?.textContent).toContain('Espiado');
    expect(dual()?.style.filter ?? '').not.toContain('blur');
  });

  it('listen-first keeps the row mounted and blurs it, never dropping it', () => {
    useKivaraStore.setState({
      study: { ...useKivaraStore.getState().study, translation: 'visible', listenFirst: true },
    });
    rememberTranslation('Listen line', 'en', 'es', { ok: true, translatedText: 'Escucha' } as never);
    sendMessage.mockImplementation(() => new Promise(() => {}));
    render(
      <div data-popover-boundary>
        <SubtitleOverlay {...props({ id: 'c0', text: 'Listen line' })} playing />
      </div>,
    );
    expect(dual()?.textContent).toContain('Escucha');
    expect(dual()?.style.filter).toContain('blur');
  });
});
