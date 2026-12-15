/**
 * Quick edit from the recent list: the row opens an inline (non-modal) editor
 * for the personal note/sense and the context sentence. Saving a SAVED row
 * sends ONE background message carrying the registry `noteId` and both values;
 * a pending row has no note to patch, so the same message only updates the
 * registry and the row still reflects the edit locally.
 *
 * The re-capture label is pinned here as well: the editor ships WITHOUT a
 * re-capture button (that action needs the live video element the content UI
 * owns), but the copy is part of the card dictionary contract.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { sendMessage } from 'webext-bridge/content-script';
import { t } from '../../src/shared/i18n';
import type { RecentCard } from '../../src/shared/cards';
import { RecentCards, RECENT_CARDS_KEY } from '../../src/app/components/tabs/RecentCards';
import { openCardEditor } from '../../src/content/ui/card-editor-event';

vi.mock('sonner', () => {
  const toast = vi.fn();
  Object.assign(toast, {
    custom: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    message: vi.fn(),
    dismiss: vi.fn(),
    loading: vi.fn(),
  });
  return { toast, Toaster: () => null };
});

function card(overrides: Partial<RecentCard> = {}): RecentCard {
  return {
    id: 'card-1',
    word: 'sane',
    sentence: 'That is sane.',
    note: 'reasonable',
    status: 'saved',
    kind: 'word',
    deck: 'Default',
    lang: 'en',
    createdAt: Date.now(),
    attempts: 0,
    tags: [],
    noteId: 4242,
    ...overrides,
  };
}

function installRegistry(cards: RecentCard[]) {
  const chromeMock = (globalThis as unknown as { chrome: Record<string, unknown> }).chrome;
  chromeMock.storage = {
    local: {
      get: vi.fn((_keys: string, callback: (res: Record<string, unknown>) => void) => {
        callback({ [RECENT_CARDS_KEY]: cards });
      }),
      set: vi.fn(),
      remove: vi.fn(),
    },
    onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
  };
}

type UpdateCall = [
  channel: string,
  payload: { cardId: string; noteId?: number; note?: string; sentence?: string },
  endpoint: string,
];

beforeEach(() => {
  cleanup();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('RecentCards · inline quick edit', () => {
  it('edits note + sentence, sends ONE message with the noteId, and updates the row', async () => {
    installRegistry([card()]);
    vi.mocked(sendMessage).mockResolvedValue({ ok: true } as never);
    render(<RecentCards />);

    fireEvent.click(screen.getByRole('button', { name: t('recent.edit') }));

    const note = screen.getByLabelText(t('recent.noteLabel')) as HTMLInputElement;
    const sentence = screen.getByLabelText(t('recent.sentenceLabel')) as HTMLInputElement;
    expect(note.value).toBe('reasonable');
    expect(sentence.value).toBe('That is sane.');

    fireEvent.change(note, { target: { value: 'of sound mind' } });
    fireEvent.change(sentence, { target: { value: 'Nobody is sane here.' } });
    fireEvent.click(screen.getByRole('button', { name: t('recent.saveChanges') }));

    // Opening a SAVED row first reads the live note (CARD_NOTE_FIELDS,
    // bloque 3); the save itself stays ONE write message.
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
    const writes = (vi.mocked(sendMessage).mock.calls as unknown as UpdateCall[])
      .filter(([channel]) => channel === 'CARD_UPDATE_DETAILS');
    expect(writes).toHaveLength(1);
    const [channel, payload, endpoint] = writes[0];
    expect(channel).toBe('CARD_UPDATE_DETAILS');
    expect(endpoint).toBe('background');
    expect(payload).toEqual({
      cardId: 'card-1',
      noteId: 4242,
      note: 'of sound mind',
      sentence: 'Nobody is sane here.',
    });

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t('recent.updatedToast')));
    // The note line appears on the row; the sentence lives in the editor, so
    // reopening proves the row itself carries both edits.
    await waitFor(() => expect(screen.getByText('of sound mind')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: t('recent.edit') }));
    expect((screen.getByLabelText(t('recent.noteLabel')) as HTMLInputElement).value).toBe('of sound mind');
    expect((screen.getByLabelText(t('recent.sentenceLabel')) as HTMLInputElement).value).toBe('Nobody is sane here.');
  });

  it('a pending row saves without a noteId and updates locally', async () => {
    installRegistry([card({
      id: 'card-q',
      status: 'queued',
      noteId: undefined,
      attempts: 1,
      nextRetryAt: Date.now() + 60_000,
    })]);
    vi.mocked(sendMessage).mockResolvedValue({ ok: true } as never);
    render(<RecentCards />);

    fireEvent.click(screen.getByRole('button', { name: t('recent.edit') }));
    fireEvent.change(screen.getByLabelText(t('recent.noteLabel')), {
      target: { value: 'queued sense' },
    });
    fireEvent.click(screen.getByRole('button', { name: t('recent.saveChanges') }));

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    const [, payload] = vi.mocked(sendMessage).mock.calls[0] as unknown as UpdateCall;
    expect(payload).toEqual({
      cardId: 'card-q',
      noteId: undefined,
      note: 'queued sense',
      sentence: 'That is sane.',
    });
    await waitFor(() => expect(screen.getByText('queued sense')).toBeTruthy());
  });

  // Bloque 3 (auditoría 2026-12-15): the editor opens on what the note
  // HOLDS in Anki. The registry snapshot is only the fallback when Anki
  // cannot be read — otherwise a hand edit in Anki is overwritten by the
  // stale snapshot on the next save.
  it('opens on the live Anki fields when the note read succeeds', async () => {
    installRegistry([card()]);
    vi.mocked(sendMessage).mockImplementation(async (channel: string) => {
      if (channel === 'CARD_NOTE_FIELDS') {
        return { ok: true, noteId: 4242, note: 'edited in Anki', sentence: 'Live line.' };
      }
      return { ok: true };
    });
    render(<RecentCards />);

    fireEvent.click(screen.getByRole('button', { name: t('recent.edit') }));

    const note = await screen.findByLabelText(t('recent.noteLabel')) as HTMLInputElement;
    expect(vi.mocked(sendMessage)).toHaveBeenCalledWith(
      'CARD_NOTE_FIELDS', { cardId: 'card-1' }, 'background',
    );
    await waitFor(() => expect(note.value).toBe('edited in Anki'));
    expect((screen.getByLabelText(t('recent.sentenceLabel')) as HTMLInputElement).value)
      .toBe('Live line.');
  });

  it('falls back to the registry snapshot when the note read fails', async () => {
    installRegistry([card()]);
    vi.mocked(sendMessage).mockResolvedValue({ ok: false, error: 'Anki is closed' } as never);
    render(<RecentCards />);

    fireEvent.click(screen.getByRole('button', { name: t('recent.edit') }));

    // The snapshot still opens the editor — a closed Anki never blocks editing.
    expect((screen.getByLabelText(t('recent.noteLabel')) as HTMLInputElement).value)
      .toBe('reasonable');
    expect((screen.getByLabelText(t('recent.sentenceLabel')) as HTMLInputElement).value)
      .toBe('That is sane.');
  });

  it('dispatches a per-card recapture when a video host is mounted', () => {
    installRegistry([card()]);
    const host = document.createElement('div');
    host.id = 'kivara-lingo-video-host';
    document.body.appendChild(host);
    const dispatched: string[] = [];
    const listener = (event: Event) => {
      dispatched.push((event as CustomEvent<{ cardId: string }>).detail.cardId);
    };
    window.addEventListener('kivara-recapture-card', listener);
    try {
      render(<RecentCards />);
      fireEvent.click(screen.getByRole('button', { name: t('recent.edit') }));
      fireEvent.click(screen.getByRole('button', { name: t('recent.recaptureBtn') }));
      expect(dispatched, 'the card id travels, not lastSavedNote').toEqual(['card-1']);
    } finally {
      window.removeEventListener('kivara-recapture-card', listener);
      host.remove();
    }
  });

  it('opens the requested row editor from the saved toast request', async () => {
    installRegistry([
      card(),
      card({ id: 'card-2', word: 'other', sentence: 'Another line.', note: 'other sense' }),
    ]);
    // The toast was clicked while the panel was closed: the request waits in
    // the one-slot queue and the first mount consumes it.
    act(() => openCardEditor('card-2'));
    render(<RecentCards />);

    // Every row keeps its editor mounted inside a Collapse (inert while
    // closed), so count only the open one.
    const notes = await screen.findAllByLabelText(t('recent.noteLabel')) as HTMLInputElement[];
    const open = notes.filter((input) => !input.closest('[inert]'));
    expect(open).toHaveLength(1);
    expect(open[0].value).toBe('other sense');
  });

  it('explains instead of dispatching when no video tab owns a player', () => {
    installRegistry([card()]);
    const dispatched: string[] = [];
    const listener = (event: Event) => {
      dispatched.push((event as CustomEvent<{ cardId: string }>).detail.cardId);
    };
    window.addEventListener('kivara-recapture-card', listener);
    try {
      render(<RecentCards />);
      fireEvent.click(screen.getByRole('button', { name: t('recent.edit') }));
      fireEvent.click(screen.getByRole('button', { name: t('recent.recaptureBtn') }));
      expect(dispatched).toEqual([]);
      expect(vi.mocked(toast.message)).toHaveBeenCalledWith(
        t('recent.recaptureNoVideo'),
        { duration: 2200 },
      );
    } finally {
      window.removeEventListener('kivara-recapture-card', listener);
    }
  });
});
