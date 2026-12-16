/**
 * Bloque 3 — `hasContextualEntry` solo tras enriquecimiento contextual.
 *
 * La fase `translation` del stream llega en t≈1ms con el hit estático del
 * pack (sin contexto de la frase): NO debe marcar la entrada como
 * contextual. Guardar ahí sale 'local-default'; solo la fase
 * `enrichment` (o la onda remote CON entry en fallback) lo habilita.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';

type Handler = (msg: Record<string, unknown>) => void;
const handlers = vi.hoisted(() => ({ current: null as Handler | null }));

vi.mock('../../src/content/resolve-word-stream', () => ({
  openResolveWordStream: (_req: unknown, cbs: { onMessage: Handler }) => {
    handlers.current = cbs.onMessage;
    return { close: () => {} };
  },
}));

import { WordPopover } from '../../src/content/ui/WordPopover';

const baseProps = {
  visible: true,
  onMouseEnter: () => {},
  onMouseLeave: () => {},
  token: 'run',
  sentence: 'She runs the company.',
  sourceLang: 'en',
  includeAi: false,
  kind: 'known' as const,
  isExpanded: false,
  isSaved: false,
  parentMWE: null,
  onToggleExpand: () => {},
  onRejoinParent: () => {},
};

beforeEach(() => {
  handlers.current = null;
});

afterEach(() => cleanup());

function saveSource(onSave: ReturnType<typeof vi.fn>): string | undefined {
  fireEvent.click(screen.getByRole('button', { name: /guardar/i }));
  const call = onSave.mock.calls.at(-1) as unknown[] | undefined;
  return call?.[3] as string | undefined;
}

describe('hasContextualEntry gating', () => {
  it('translation phase (incl. pack:) does NOT mark contextual', () => {
    const onSave = vi.fn();
    render(<WordPopover {...baseProps} onSave={onSave} />);
    expect(handlers.current).toBeTruthy();
    handlers.current!({
      phase: 'translation',
      provider: 'pack:yomitan-es',
      cached: false,
      entry: { token: 'run', type: 'word', translation: 'correr' },
    });
    expect(saveSource(onSave)).toBe('local-default');
  });

  it('enrichment phase DOES mark contextual', () => {
    const onSave = vi.fn();
    render(<WordPopover {...baseProps} onSave={onSave} />);
    act(() => {
      handlers.current!({
        phase: 'enrichment',
        entry: { token: 'run', type: 'word', translation: 'dirigir' },
      });
    });
    expect(saveSource(onSave)).toBe('contextual');
  });
});
