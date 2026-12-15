/**
 * RED TESTS — round 9 P1: the saved state stays coherent through Undo.
 * The CARD_UNDONE_EVENT carries { token, identityKey } (never emitted when
 * the lemma still has a live note), and the overlay drops BOTH keys from its
 * saved marks — saving "running" paints the LEMMA "run", so deleting the raw
 * surface used to leave the green mark stuck.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { sendMessage } from 'webext-bridge/content-script';
import { CARD_UNDONE_EVENT, CARD_SAVED_EVENT, resetAudioHintForTests, resetUndoGuardForTests, undoSavedNote } from '../../src/content/ui/save-actions';
import { t } from '../../src/shared/i18n';
import { SubtitleOverlay } from '../../src/content/ui/SubtitleOverlay';

vi.mock('webext-bridge/content-script', () => ({
  sendMessage: vi.fn(async () => ({ ok: true })),
}));
vi.mock('sonner', () => {
  const toast = vi.fn();
  Object.assign(toast, { custom: vi.fn(), error: vi.fn(), success: vi.fn(), message: vi.fn(), dismiss: vi.fn(), loading: vi.fn(), warning: vi.fn() });
  return { toast, Toaster: () => null };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  resetAudioHintForTests();
  resetUndoGuardForTests();
});

/** Resolved once the undo listener would have run — the event is sync. */
function undoneDetails(): Array<Record<string, unknown>> {
  const details: Array<Record<string, unknown>> = [];
  window.addEventListener(CARD_UNDONE_EVENT, (e) => {
    details.push((e as CustomEvent<Record<string, unknown>>).detail ?? {});
  }, { once: true });
  return details;
}

describe('undoSavedNotice event contract', () => {
  it('emits { token, identityKey } after a successful undo', async () => {
    const details = undoneDetails();
    const ok = await undoSavedNote(42, 'running', 'card-1', 'run');
    expect(ok).toBe(true);
    expect(sendMessage).toHaveBeenCalledWith('ANKI_DELETE_NOTE', { noteId: 42, origin: 'undo', cardId: 'card-1' }, 'background');
    expect(details).toEqual([{ token: 'running', identityKey: 'run' }]);
  });

  it('a stillInDeck undo achieves the goal but emits NOTHING — the word is still saved', async () => {
    vi.mocked(sendMessage).mockResolvedValue({ ok: true, stillInDeck: true } as never);
    const details = undoneDetails();
    const ok = await undoSavedNote(42, 'running', 'card-1', 'run');
    expect(ok).toBe(true);
    expect(details).toEqual([]);
  });

  // Bloque 4 (auditoría 2026-12-15): a double-click on Undo fired TWO deletes.
  // The guard lives in the shared seam so every caller (toast included) is
  // covered; a FAILURE releases it so the user can retry from the toast.
  it('a second undo of the same note while the first is in flight sends nothing', async () => {
    let release: (v: { ok: boolean }) => void = () => {};
    vi.mocked(sendMessage).mockImplementation(
      () => new Promise<{ ok: boolean }>((resolve) => { release = resolve; }),
    );
    const first = undoSavedNote(42, 'running', 'card-1', 'run');
    const second = undoSavedNote(42, 'running', 'card-1', 'run');
    expect(sendMessage).toHaveBeenCalledTimes(1);
    release({ ok: true });
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(false);
  });

  it('a FAILED undo releases the guard so the toast can retry', async () => {
    vi.mocked(sendMessage)
      .mockResolvedValueOnce({ ok: false, error: 'Anki closed' } as never)
      .mockResolvedValueOnce({ ok: true } as never);
    await expect(undoSavedNote(42, 'running', 'card-1', 'run')).resolves.toBe(false);
    await expect(undoSavedNote(42, 'running', 'card-1', 'run')).resolves.toBe(true);
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });
});

describe('SubtitleOverlay saved state after undo (mock: in the word card)', () => {
  function renderRunCue(initialSavedWords: Set<string>): void {
    render(
      <div data-popover-boundary>
        <SubtitleOverlay
          subtitleStyles={{} as never}
          cue={{ id: 'c0', text: 'RUN is hard work', start: 0, end: 3000, language: 'en' }}
          altCue={null}
          mode="learning"
          onSaveCard={vi.fn(async () => ({ ok: true }) as never)}
          onTokenHoverChange={() => {}}
          initialSavedWords={initialSavedWords}
        />
      </div>,
    );
    fireEvent.mouseEnter(screen.getByText('RUN'));
  }

  it('undo by identityKey drops the saved state of the lemma', async () => {
    renderRunCue(new Set(['run']));
    await vi.waitFor(() => expect(screen.queryByText(t('wp.inYourDeck'))).not.toBeNull());
    fireEvent(window, new CustomEvent(CARD_UNDONE_EVENT, { detail: { token: 'running', identityKey: 'run' } }));
    await vi.waitFor(() => expect(screen.queryByText(t('wp.inYourDeck'))).toBeNull());
  });

  it('an undo whose lemma STILL has a note keeps the saved state', async () => {
    renderRunCue(new Set(['run']));
    await vi.waitFor(() => expect(screen.queryByText(t('wp.inYourDeck'))).not.toBeNull());
    // stillInDeck → no event sent; a bare token event must not touch it either.
    fireEvent(window, new CustomEvent(CARD_UNDONE_EVENT, { detail: { token: 'running' } }));
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText(t('wp.inYourDeck'))).not.toBeNull();
  });
});

// Bloque 4 (auditoría 2026-12-15): a retry that CREATES the note from the
// panel must paint the word saved on the page — today the green mark only
// ever comes from the save path itself, so a retried card stays unpainted
// on the very subtitle it was saved from.
describe('SubtitleOverlay saved state after a panel retry', () => {
  function renderRunCue(initialSavedWords: Set<string>): void {
    render(
      <div data-popover-boundary>
        <SubtitleOverlay
          subtitleStyles={{} as never}
          cue={{ id: 'c0', text: 'RUN is hard work', start: 0, end: 3000, language: 'en' }}
          altCue={null}
          mode="learning"
          onSaveCard={vi.fn(async () => ({ ok: true }) as never)}
          onTokenHoverChange={() => {}}
          initialSavedWords={initialSavedWords}
        />
      </div>,
    );
  }

  it('CARD_SAVED_EVENT paints the lemma saved', async () => {
    renderRunCue(new Set());
    fireEvent(window, new CustomEvent(CARD_SAVED_EVENT, { detail: { token: 'running', identityKey: 'run' } }));
    fireEvent.mouseEnter(screen.getByText('RUN'));
    await vi.waitFor(() => expect(screen.queryByText(t('wp.inYourDeck'))).not.toBeNull());
  });
});
