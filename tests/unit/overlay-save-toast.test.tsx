/**
 * Overlay save notices: the prototype's «Tarjeta guardada» toast, its Undo and
 * the «Añadir esta escena» action.
 *
 * The service worker is out of unit range, so this renders the real toast JSX
 * (captured from `toast.custom`) and drives the same module App calls. What is
 * under test is the behaviour the review listed: Undo only with a note id, the
 * delete sent over the bridge, the failure surfaced, the scene's frame/audio,
 * the localized copy and the real kind/word travelling in the request.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import { toast } from 'sonner';
import { sendMessage } from 'webext-bridge/content-script';
import { t } from '../../src/shared/i18n';
import { buildCardTags } from '../../src/shared/cards';
import { SubtitleOverlay } from '../../src/content/ui/SubtitleOverlay';
import {
  OPEN_CARD_EDITOR_EVENT,
  clearCardEditorRequest,
  currentCardEditorRequest,
} from '../../src/content/ui/card-editor-event';
import {
  addSceneToNote,
  resetUndoGuardForTests,
  showCardSaved,
  showCardSaveError,
  undoSavedNote,
  type SceneContext,
} from '../../src/content/ui/save-actions';
import type { CreateCardKind } from '../../src/shared/types';

vi.mock('sonner', () => {
  // Sonner's `toast` is callable AND carries the helpers; the mock keeps both
  // shapes so `toast(...)` and `toast.error(...)` are both observable.
  const toast = vi.fn();
  Object.assign(toast, {
    custom: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
    message: vi.fn(),
    dismiss: vi.fn(),
    loading: vi.fn(),
  });
  return { toast, Toaster: () => null };
});

afterEach(() => {
  cleanup();
  vi.mocked(sendMessage).mockReset();
  resetUndoGuardForTests();
});

beforeEach(() => {
  vi.mocked(sendMessage).mockResolvedValue({} as never);
});

/** Render the saved notice App shows and return the rendered view. */
function renderSavedToast(noteId: number | undefined) {
  showCardSaved({ noteId, text: 'hello', deck: 'English', cardId: 'card-42' });
  const calls = vi.mocked(toast.custom).mock.calls;
  expect(calls.length).toBeGreaterThan(0);
  const renderFn = calls[calls.length - 1][0] as (id: string) => React.ReactElement;
  return render(renderFn('save-toast'));
}

function undoButton(): HTMLElement | null {
  return screen.queryByRole('button', { name: new RegExp(t('recent.undo')) });
}

const SCENE: SceneContext = {
  token: 'hello',
  sentence: 'Hello there, general.',
  kind: 'word',
  deck: 'English',
  fieldName: 'Front',
  tags: buildCardTags('word', undefined, 'en'),
};

describe('saved toast undo', () => {
  it('offers Undo when the save returned a note id', () => {
    renderSavedToast(42);
    expect(undoButton()).not.toBeNull();
  });

  it('offers Adjust and opens the registry card, not the Anki note id', () => {
    const opened: string[] = [];
    const listener = (event: Event) => {
      opened.push((event as CustomEvent<{ cardId: string }>).detail.cardId);
    };
    window.addEventListener(OPEN_CARD_EDITOR_EVENT, listener);
    try {
      renderSavedToast(42);
      fireEvent.click(screen.getByRole('button', { name: new RegExp(t('recent.edit')) }));
      // showCardSaved carries cardId 'card-42' and noteId 42; the editor rows
      // are keyed by the registry id, so sending '42' would open nothing.
      expect(opened).toEqual(['card-42']);
    } finally {
      window.removeEventListener(OPEN_CARD_EDITOR_EVENT, listener);
      const request = currentCardEditorRequest();
      if (request) clearCardEditorRequest(request);
    }
  });

  it('shows no Undo when the note id is unknown', () => {
    renderSavedToast(undefined);
    // The toast still renders (the card is saved); only the action is absent.
    expect(screen.getByText(t('app.cardSaved'))).not.toBeNull();
    expect(undoButton()).toBeNull();
  });

  it('sends ANKI_DELETE_NOTE with the note the save produced', async () => {
    vi.mocked(sendMessage).mockResolvedValue({ ok: true } as never);
    renderSavedToast(42);
    fireEvent.click(undoButton()!);
    await vi.waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith(
        'ANKI_DELETE_NOTE',
        { noteId: 42, origin: 'undo', cardId: 'card-42' },
        'background',
      );
    });
  });

  // Bloque 4 (auditoría 2026-12-15): a double-click on the toast's Undo fired
  // two deletes (the notice only closes on success, so the button stays live).
  it('a double-click on Undo sends ONE delete', async () => {
    let release: (v: { ok: boolean }) => void = () => {};
    vi.mocked(sendMessage).mockImplementation(
      () => new Promise<{ ok: boolean }>((resolve) => { release = resolve; }),
    );
    renderSavedToast(42);
    const btn = undoButton()!;
    fireEvent.click(btn);
    fireEvent.click(btn);
    const deletes = () => vi.mocked(sendMessage).mock.calls
      .filter(([channel]) => channel === 'ANKI_DELETE_NOTE');
    await vi.waitFor(() => expect(deletes()).toHaveLength(1));
    release({ ok: true });
  });

  it('surfaces the reason when Undo fails', async () => {
    vi.mocked(sendMessage).mockResolvedValue({ ok: false, error: 'Anki closed' } as never);
    renderSavedToast(42);
    fireEvent.click(undoButton()!);
    await vi.waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        t('queue.undoFailed'),
        expect.objectContaining({ description: 'Anki closed' }),
      );
    });
  });

  it('drops the overlay’s saved state after a successful undo (shown in the word card, per the mock)', async () => {
    vi.mocked(sendMessage).mockResolvedValue({ ok: true } as never);
    render(
      <div data-popover-boundary>
      <SubtitleOverlay
        subtitleStyles={{} as never}
        cue={{ id: 'c0', text: 'hello', start: 0, end: 3000, language: 'en' }}
        altCue={null}
        mode="learning"
        saveRequestKey={null}
        onSaveCard={vi.fn(async () => ({ ok: true }))}
        onTokenHoverChange={() => {}}
        initialSavedWords={new Set(['hello'])}
      />
      </div>,
    );
    // MOCK FIDELITY: the token has no invented green border/check; the saved
    // state lives in the word card it opens on hover.
    const token = screen.getByText('hello');
    expect(token.className).not.toContain('border-emerald');
    fireEvent.mouseEnter(token);
    await vi.waitFor(() => expect(screen.queryByText(t('wp.inYourDeck'))).not.toBeNull());
    await act(async () => {
      await undoSavedNote(42, 'hello');
    });
    await vi.waitFor(() => expect(screen.queryByText(t('wp.inYourDeck'))).toBeNull());
  });
});

describe('failed save copy', () => {
  it('uses the localized prototype copy with the reason', () => {
    showCardSaveError('AnkiConnect not responding');
    expect(toast.error).toHaveBeenCalledWith(
      t('app.ankiSaveError'),
      expect.objectContaining({ description: 'AnkiConnect not responding' }),
    );
  });

  it('says the card waits in the retry queue when it was queued', () => {
    showCardSaveError('AnkiConnect not responding', true);
    expect(toast.error).toHaveBeenCalledWith(
      t('app.ankiSaveError'),
      expect.objectContaining({
        description: `AnkiConnect not responding ${t('queue.willRetry')}`,
      }),
    );
  });
});

describe('add this scene', () => {
  it('carries the captured frame and sentence audio', async () => {
    vi.mocked(sendMessage).mockResolvedValue({ ok: true, noteId: 7 } as never);
    const ok = await addSceneToNote(SCENE, async () => ({
      frame: 'data:image/jpeg;base64,AAAA',
      audio: 'data:audio/mp3;base64,BBBB',
    }));
    expect(ok).toBe(true);
    expect(sendMessage).toHaveBeenCalledWith(
      'ANKI_ADD_CONTEXT',
      expect.objectContaining({
        token: 'hello',
        sentence: 'Hello there, general.',
        deck: 'English',
        fieldName: 'Front',
        tags: SCENE.tags,
        frame: 'data:image/jpeg;base64,AAAA',
        audio: 'data:audio/mp3;base64,BBBB',
      }),
      'background',
    );
    expect(toast.success).toHaveBeenCalledWith(
      t('queue.contextAdded'),
      expect.objectContaining({ description: 'hello' }),
    );
  });

  it('still adds the sentence when the capture fails, without media', async () => {
    vi.mocked(sendMessage).mockResolvedValue({ ok: true, noteId: 7 } as never);
    const ok = await addSceneToNote(SCENE, async () => {
      throw new Error('no frame');
    });
    expect(ok).toBe(true);
    const payload = vi.mocked(sendMessage).mock.calls[0][1] as Record<string, unknown>;
    expect(payload.token).toBe('hello');
    expect(payload.sentence).toBe('Hello there, general.');
    expect(payload.frame).toBeUndefined();
    expect(payload.audio).toBeUndefined();
    // Soft warning: the note was updated, the toast says what is missing.
    expect(toast.success).toHaveBeenCalledWith(
      t('queue.contextAdded'),
      expect.objectContaining({
        description: expect.stringContaining(t('app.noMedia')),
      }),
    );
  });

  it('travels the real kind: an expression builds expression tags', async () => {
    vi.mocked(sendMessage).mockResolvedValue({ ok: true, noteId: 7 } as never);
    const kind: CreateCardKind = 'expression';
    const expression: SceneContext = {
      ...SCENE,
      token: 'give up',
      sentence: 'Never give up.',
      kind,
      tags: buildCardTags(kind, undefined, 'en'),
    };
    await addSceneToNote(expression, async () => ({}));
    const payload = vi.mocked(sendMessage).mock.calls[0][1] as {
      token: string;
      tags: string[];
    };
    expect(payload.token).toBe('give up');
    expect(payload.tags).toContain('kivara::expression');
    expect(payload.tags).not.toContain('kivara::word');
  });

  it('says the scene was already there when the worker added nothing', async () => {
    vi.mocked(sendMessage).mockResolvedValue({ ok: true, noteId: 7, already: true } as never);
    const ok = await addSceneToNote(SCENE, async () => ({}));
    expect(ok).toBe(true);
    expect(toast.message).toHaveBeenCalledWith(
      t('queue.contextAlready'),
      expect.objectContaining({ description: SCENE.token, duration: 1800 }),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('reports a failed update with its reason', async () => {
    vi.mocked(sendMessage).mockResolvedValue({ ok: false, error: 'note not found' } as never);
    const ok = await addSceneToNote(SCENE, async () => ({}));
    expect(ok).toBe(false);
    expect(toast.error).toHaveBeenCalledWith(
      t('app.addSceneError'),
      expect.objectContaining({ description: 'note not found' }),
    );
  });
});
