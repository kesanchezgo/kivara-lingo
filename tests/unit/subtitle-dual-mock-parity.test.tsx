/**
 * La segunda línea es UN párrafo, con la alineación y los saltos del mock.
 *
 * Lo que el dueño vio en su Netflix: el primario en UNA línea y la traducción en
 * DOS, cada fila con el corte de la plataforma congelado dentro. La causa: la
 * app pedía la traducción (y la pintaba) por línea de subtítulo, cuando en el
 * prototipo `Cue.native` es UN string por cue. Estas comprobaciones son la red
 * que impide que vuelva: un solo bloque, el mismo `textAlign` que la placa, el
 * `whiteSpace` del ajuste, y las clases/color del mock.
 */
import { cleanup, render } from '@testing-library/react';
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

const study = {
  statusOf: () => 'known' as const,
  detailOf: () => ({ status: 'known', source: 'estimated' } as never),
  setStatus: () => {},
  inAnki: () => false,
  userStatusOf: () => undefined,
} as never;

function overlayProps(
  cueText: string,
  styles: Record<string, unknown> = {},
): Parameters<typeof SubtitleOverlay>[0] {
  return {
    subtitleStyles: {
      keepNativeLineBreaks: false,
      keepNativeAlignment: false,
      fontSize: 20,
      color: '#fff',
      bgOpacity: 0.7,
      position: 'bottom',
      fontWeight: 500,
      ...styles,
    },
    cue: { id: 'c0', text: cueText, start: 0, end: 3000, language: 'en' },
    altCue: null,
    mode: 'learning' as const,
    saveRequestKey: 0,
    onSaveCard: vi.fn(async () => ({ ok: true, noteId: 1 })),
    onTokenHoverChange: () => {},
    initialSavedWords: new Set<string>(),
    study,
  } as never;
}

function showTranslation(): void {
  useKivaraStore.setState({
    study: { ...useKivaraStore.getState().study, translation: 'visible' },
    translate: { ...useKivaraStore.getState().translate, targetLanguage: 'es' },
  });
}

const plate = () => document.querySelector<HTMLElement>('[data-kivara-caption-box]');
const dual = () => document.querySelector<HTMLElement>('[data-kivara-dual]');

const WRAPPED = 'When all this is over\nyou will not have to keep eating junk food';

describe('segunda línea · un párrafo, como el mock', () => {
  it('paints the translation as ONE block, never one per caption line', () => {
    showTranslation();
    rememberTranslation(
      'When all this is over you will not have to keep eating junk food',
      'en',
      'es',
      { ok: true, translatedText: 'Cuando todo esto termine no tendrás que seguir comiendo porquerías' } as never,
    );
    render(<div data-popover-boundary><SubtitleOverlay {...overlayProps(WRAPPED)} /></div>);

    const line = dual()!;
    expect(line).not.toBeNull();
    // ONE child: the prototype renders `<span>{native}</span>`, a single string
    // that wraps by WIDTH. The platform's caption wrap must not become a
    // two-row translation under a one-row primary.
    expect(line.children).toHaveLength(1);
    expect(line.textContent).toBe('Cuando todo esto termine no tendrás que seguir comiendo porquerías');
  });

  it('keeps the mock classes and ink for the line', () => {
    showTranslation();
    rememberTranslation('Primary line', 'en', 'es', { ok: true, translatedText: 'Línea secundaria' } as never);
    render(<div data-popover-boundary><SubtitleOverlay {...overlayProps('Primary line')} /></div>);

    const line = dual()!;
    // Sin `kvl-cue-fade`: la animación abre a opacidad 0.42 y axe mide 2.82:1
    // en esa línea atenuada (a11y.spec.ts:135 / netflix-popovers.spec.ts:160).
    // El resto de la fila es la del mock, clase por clase.
    for (const cls of ['mt-1', 'text-[0.62em]', 'font-normal', 'tracking-[-0.005em]', 'leading-snug', 'overflow-hidden', 'max-h-20']) {
      expect(line.classList.contains(cls), `el mock usa ${cls}`).toBe(true);
    }
    // `text-zinc-200/85` is the prototype's own ink for this line.
    expect(line.firstElementChild?.classList.contains('text-zinc-200/85')).toBe(true);
  });

  it('aligns the translation exactly like the plate', () => {
    showTranslation();
    rememberTranslation('Primary line', 'en', 'es', { ok: true, translatedText: 'Línea secundaria' } as never);
    // keepNativeAlignment off → centre, both lines.
    const off = render(<div data-popover-boundary><SubtitleOverlay {...overlayProps('Primary line')} /></div>);
    expect(plate()!.style.textAlign).toBe('center');
    expect(dual()!.style.textAlign).toBe('center');
    off.unmount();

    // on → the cue's alignment, on BOTH lines (the mock states one expression).
    render(
      <div data-popover-boundary>
        <SubtitleOverlay
          {...overlayProps('Primary line', { keepNativeAlignment: true })}
        />
      </div>,
    );
    expect(plate()!.style.textAlign).toBe(dual()!.style.textAlign);
  });

  it('only hard-breaks the translation when the mock setting keeps the file breaks', () => {
    showTranslation();
    rememberTranslation(
      'First line here Second line there',
      'en',
      'es',
      { ok: true, translatedText: 'Primera línea\nSegunda línea' } as never,
    );
    const collapsed = render(
      <div data-popover-boundary><SubtitleOverlay {...overlayProps('First line here\nSecond line there')} /></div>,
    );
    // Setting off: the answer's break is NOT a hard break (natural wrapping).
    expect(dual()!.style.whiteSpace).toBe('');
    collapsed.unmount();

    render(
      <div data-popover-boundary>
        <SubtitleOverlay
          {...overlayProps('First line here\nSecond line there', { keepNativeLineBreaks: true })}
        />
      </div>,
    );
    expect(dual()!.style.whiteSpace).toBe('pre-line');
    expect(dual()!.textContent).toContain('\n');
  });
});
