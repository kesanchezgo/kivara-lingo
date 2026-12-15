/**
 * The two one-click sentence actions on the subtitle plate (parity with the
 * mock's floating capsule): repeat the cue at the slow rate and save the whole
 * line without going through the word card or Shift-selecting tokens.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { t } from '../../src/shared/i18n';
import { SubtitleOverlay } from '../../src/content/ui/SubtitleOverlay';

vi.mock('sonner', () => {
  const toast = vi.fn();
  Object.assign(toast, {
    custom: vi.fn(), error: vi.fn(), success: vi.fn(),
    dismiss: vi.fn(), loading: vi.fn(), message: vi.fn(),
  });
  return { toast, Toaster: () => null };
});

afterEach(() => cleanup());

const CUE = { id: 'c1', text: 'the quick fox', start: 0, end: 3000, language: 'en' };

function renderOverlay(overrides: Partial<React.ComponentProps<typeof SubtitleOverlay>> = {}) {
  const onSaveCard = vi.fn(async () => ({ ok: true }));
  const onReplaySlow = vi.fn();
  render(
    <SubtitleOverlay
      subtitleStyles={{ keepNativeLineBreaks: false } as never}
      cue={CUE}
      altCue={null}
      mode="learning"
      saveRequestKey={null}
      onSaveCard={onSaveCard}
      onReplaySlow={onReplaySlow}
      onTokenHoverChange={() => {}}
      initialSavedWords={new Set()}
      playing={false}
      {...overrides}
    />,
  );
  return { onSaveCard, onReplaySlow };
}

function openToolbar(): void {
  const plate = document.querySelector('[data-kivara-hover-zone="true"]') as HTMLElement;
  expect(plate).not.toBeNull();
  fireEvent.mouseEnter(plate);
}

describe('sentence toolbar actions', () => {
  it('repeats the cue slowly with the shared controller callback', () => {
    const { onReplaySlow } = renderOverlay();
    openToolbar();
    fireEvent.click(screen.getByRole('button', { name: /Repetir esta frase|Replay this cue/i }));
    expect(onReplaySlow).toHaveBeenCalledTimes(1);
  });

  it('saves the whole line in ONE click, as a phrase-level card', () => {
    const { onSaveCard } = renderOverlay();
    openToolbar();
    fireEvent.click(screen.getByRole('button', { name: t('player.saveLine') }));
    expect(onSaveCard).toHaveBeenCalledWith(undefined, 'the quick fox', undefined, undefined, undefined, true);
  });

  it('la frase se guarda CON su significado (la segunda línea de la placa)', () => {
    // Medido en vivo (mapple): la nota salía con `Front`/`Sentence` y el campo
    // del significado VACÍO aunque la traducción estuviera en pantalla.
    const { onSaveCard } = renderOverlay({
      altCue: { id: 'alt', text: 'el zorro rápido', start: 0, end: 3000, language: 'es' },
    });
    openToolbar();
    fireEvent.click(screen.getByRole('button', { name: t('player.saveLine') }));
    expect(onSaveCard).toHaveBeenCalledWith(undefined, 'the quick fox', undefined, 'el zorro rápido', 'el zorro rápido', true);
  });

  it('hides the save action in Reading mode (there are no cards to make)', () => {
    renderOverlay({ mode: 'reading' });
    openToolbar();
    expect(screen.queryByRole('button', { name: t('player.saveLine') })).toBeNull();
  });
});
