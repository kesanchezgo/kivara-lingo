/**
 * Bloque 3 — los tokens `number` conservan su `data-tok-idx` (texto de la
 * frase, box map, selección por rango) pero NUNCA son paradas de teclado
 * ni claves nuevas: «5 minutes left» no dispara «ya sé el resto» sobre el 5
 * y ArrowRight salta limpiamente sobre él.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { SubtitleOverlay } from '../../src/content/ui/SubtitleOverlay';

afterEach(() => cleanup());

const study = {
  statusOf: () => 'new',
  detailOf: () => ({ status: 'new', source: 'estimated' } as never),
  setStatus: vi.fn(),
  inAnki: () => false,
  userStatusOf: () => undefined,
};

function renderCue(text: string) {
  return render(
    <div data-popover-boundary>
      <SubtitleOverlay
        subtitleStyles={{} as never}
        cue={{ id: 'c0', text, start: 0, end: 3000, language: 'en' }}
        altCue={null}
        mode="learning"
        onSaveCard={vi.fn(async () => ({ ok: true }) as never)}
        onTokenHoverChange={() => {}}
        initialSavedWords={new Set()}
        study={study as never}
      />
    </div>,
  );
}

describe('number tokens are text, never vocabulary stops', () => {
  it('"5 minutes left": the 5 carries data-tok-idx but no tab stop', () => {
    renderCue('5 minutes left');
    const five = screen.getByText('5');
    expect(five.hasAttribute('data-tok-idx')).toBe(true);
    expect(five.getAttribute('tabindex')).not.toBe('0');
  });

  it('"Wait 5 minutes": ArrowRight from Wait lands on minutes, skipping 5', () => {
    const { container } = renderCue('Wait 5 minutes');
    const wait = container.querySelector<HTMLElement>('[data-tok-idx="0"]')!;
    expect(wait).toBeTruthy();
    wait.focus();
    fireEvent.keyDown(wait, { key: 'ArrowRight' });
    // Tokens: Wait(0) 5(2) minutes(4) — the number is skipped, never focused.
    const expected = container.querySelector<HTMLElement>('[data-tok-idx="4"]')!;
    expect(document.activeElement?.getAttribute('data-tok-idx')).toBe('4');
    expect(document.activeElement).toBe(expected);
  });
});
